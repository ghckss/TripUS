import { retainedVisits } from '../domain/retained-visits';
import { itineraryFingerprint, plannerSourceFingerprint, type GenerationPrecondition } from '../domain/itinerary-fingerprint';
import { bindVerification, readVerification, verificationKey, type BoundVisitVerification } from '../domain/visit-verification';
import { serializeItineraryActivity, type ItineraryActivity } from '../domain/itinerary-activity';
import { Inject, Injectable, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { DataSource, In, Repository, type EntityManager } from 'typeorm';

import { IDENTITY_PORT, type IdentityPort } from '../../identity/domain/identity.port';
import { SavedPlaceEntity, PlaceTag } from '../../places/domain/entities/saved-place.entity';
import { TripEntity } from '../../trips/domain/entities/trip.entity';
import { ItineraryItemEntity, ItinerarySource } from '../domain/entities/itinerary-item.entity';
import { ItineraryItemResponseDto, ItineraryBoundaryType, ItineraryResponseDto, ItineraryUpdateResultDto, ItineraryUpdateStatus, ReplaceItineraryItemDto } from './dto/itinerary.dto';

@Injectable()
export class ItinerariesService {

  constructor(
    @InjectRepository(ItineraryItemEntity) private readonly items: Repository<ItineraryItemEntity>,
    @InjectRepository(SavedPlaceEntity) private readonly places: Repository<SavedPlaceEntity>,
    @InjectRepository(TripEntity) private readonly trips: Repository<TripEntity>,
    @Inject(DataSource) private readonly dataSource: DataSource,
    @Inject(IDENTITY_PORT) private readonly identity: IdentityPort,
  ) {}

  async get(tripId: string): Promise<ItineraryResponseDto> {
    const trip = await this.assertOwnedActiveTrip(tripId);
    return this.read(trip);
  }

  async replace(tripId: string, input: ReplaceItineraryItemDto[], source = ItinerarySource.Manual, activities?: ItineraryActivity[], trustedVerification?: ReadonlyMap<string, BoundVisitVerification | null>, expectedFingerprint?: GenerationPrecondition): Promise<ItineraryUpdateResultDto> {
    const trip = await this.assertOwnedActiveTrip(tripId);
    const conflicts = await this.findConflicts(trip, input, activities);
    if (conflicts.length > 0) {
      return { status: ItineraryUpdateStatus.Conflict, conflicts, itinerary: await this.read(trip) };
    }

    const verification = trustedVerification ?? await this.retainedVerification(tripId, input);
    let changedDuringGeneration = false;
    let ambiguousVisit = false;
    await this.dataSource.transaction(async (manager) => {
      // All itinerary writers use the same parent-row lock, including an empty itinerary.
      await manager.query('SELECT id FROM trips WHERE id = $1 FOR UPDATE', [tripId]);
      if (expectedFingerprint !== undefined) {
        const current = await manager.find(ItineraryItemEntity, { where: { tripId }, relations: { savedPlace: true } });
        const currentTrip = await manager.findOneByOrFail(TripEntity, { id: tripId });
        // Existing-place updates/deletes wait until the comparison and write commit.
        await manager.query('SELECT id FROM saved_places WHERE trip_id = $1 ORDER BY id FOR SHARE', [tripId]);
        const currentPlaces = await manager.find(SavedPlaceEntity, { where: { tripId } });
        if (itineraryFingerprint(current.map((item) => ItineraryItemResponseDto.fromEntity(item)), undefined) !== expectedFingerprint.itinerary
          || plannerSourceFingerprint(currentTrip, currentPlaces, expectedFingerprint.placeIds, expectedFingerprint.includeNewUserPlaces) !== expectedFingerprint.sources) {
          changedDuringGeneration = true;
          return;
        }
      }
      const previous = await manager.find(ItineraryItemEntity, { where: { tripId } });
      const retained = retainedVisits(previous, input);
      if (!retained) { ambiguousVisit = true; return; }
      if (activities !== undefined) await manager.update(TripEntity, { id: tripId }, { itineraryActivities: activities });
      await this.deleteRemovedVisits(manager, tripId, previous, retained);
      if (input.length > 0) {
        await manager.save(ItineraryItemEntity, input.map((item, index) => manager.create(ItineraryItemEntity, {
          id: retained[index]?.id,
          tripId,
          savedPlaceId: item.savedPlaceId,
          date: item.date,
          position: item.position,
          scheduledTime: item.scheduledTime ?? null,
          durationMinutes: item.durationMinutes ?? null,
          activitySummary: item.activitySummary ?? null,
          travelMethod: item.travelMethod ?? null,
          travelDurationMinutes: item.travelDurationMinutes ?? null,
          locked: item.locked ?? false,
          source,
          verification: verification.get(verificationKey(item)) ?? null,
          visitStatus: retained[index]?.visitStatus ?? null,
          rating: retained[index]?.rating ?? null,
          review: retained[index]?.review ?? null,
        })));
      }
    });

    if (ambiguousVisit) return { status: ItineraryUpdateStatus.Conflict, conflicts: ['AMBIGUOUS_VISIT_IDENTITY'], itinerary: await this.get(tripId) };
    if (changedDuringGeneration) return {
      status: ItineraryUpdateStatus.Conflict, conflicts: ['ITINERARY_CHANGED_DURING_GENERATION'], itinerary: await this.get(tripId),
    };
    if (activities !== undefined) trip.itineraryActivities = activities;
    return { status: ItineraryUpdateStatus.Updated, conflicts: [], itinerary: await this.read(trip) };
  }

  async replaceDay(
    tripId: string,
    date: string,
    input: ReplaceItineraryItemDto[],
    source = ItinerarySource.Manual,
    activities?: ItineraryActivity[],
    trustedVerification?: ReadonlyMap<string, BoundVisitVerification | null>,
    expectedFingerprint?: GenerationPrecondition,
  ): Promise<ItineraryUpdateResultDto> {
    const trip = await this.assertOwnedActiveTrip(tripId);
    const conflicts = input.some((item) => item.date !== date) || activities?.some((item) => item.date !== date)
      ? ['DATE_SCOPE_MISMATCH']
      : await this.findConflicts(trip, input, activities);
    if (conflicts.length > 0) {
      return { status: ItineraryUpdateStatus.Conflict, conflicts, itinerary: await this.read(trip) };
    }

    const verification = trustedVerification ?? await this.retainedVerification(tripId, input);
    let changedDuringGeneration = false;
    let ambiguousVisit = false;
    let lockedActivities = trip.itineraryActivities ?? [];
    await this.dataSource.transaction(async (manager) => {
      // All itinerary writers use the same parent-row lock, including an empty itinerary.
      const lockedRows = await manager.query<Array<{ itinerary_activities: ItineraryActivity[] | null }>>('SELECT id, itinerary_activities FROM trips WHERE id = $1 FOR UPDATE', [tripId]);
      lockedActivities = lockedRows[0]?.itinerary_activities ?? lockedActivities;
      if (expectedFingerprint !== undefined) {
        const current = await manager.find(ItineraryItemEntity, { where: { tripId }, relations: { savedPlace: true } });
        const currentTrip = await manager.findOneByOrFail(TripEntity, { id: tripId });
        // Existing-place updates/deletes wait until the comparison and write commit.
        await manager.query('SELECT id FROM saved_places WHERE trip_id = $1 ORDER BY id FOR SHARE', [tripId]);
        const currentPlaces = await manager.find(SavedPlaceEntity, { where: { tripId } });
        if (itineraryFingerprint(current.map((item) => ItineraryItemResponseDto.fromEntity(item)), date) !== expectedFingerprint.itinerary
          || plannerSourceFingerprint(currentTrip, currentPlaces, expectedFingerprint.placeIds, expectedFingerprint.includeNewUserPlaces, date) !== expectedFingerprint.sources) {
          changedDuringGeneration = true;
          return;
        }
      }
      const previous = await manager.find(ItineraryItemEntity, { where: { tripId, date } });
      const retained = retainedVisits(previous, input);
      if (!retained) { ambiguousVisit = true; return; }
      if (activities !== undefined) await manager.update(TripEntity, { id: tripId }, { itineraryActivities: [...lockedActivities.filter((item) => item.date !== date), ...activities] });
      await this.deleteRemovedVisits(manager, tripId, previous, retained);
      if (input.length > 0) {
        await manager.save(ItineraryItemEntity, input.map((item, index) => manager.create(ItineraryItemEntity, {
          id: retained[index]?.id,
          tripId,
          savedPlaceId: item.savedPlaceId,
          date: item.date,
          position: item.position,
          scheduledTime: item.scheduledTime ?? null,
          durationMinutes: item.durationMinutes ?? null,
          activitySummary: item.activitySummary ?? null,
          travelMethod: item.travelMethod ?? null,
          travelDurationMinutes: item.travelDurationMinutes ?? null,
          locked: item.locked ?? false,
          source,
          verification: verification.get(verificationKey(item)) ?? null,
          visitStatus: retained[index]?.visitStatus ?? null,
          rating: retained[index]?.rating ?? null,
          review: retained[index]?.review ?? null,
        })));
      }
    });

    if (ambiguousVisit) return { status: ItineraryUpdateStatus.Conflict, conflicts: ['AMBIGUOUS_VISIT_IDENTITY'], itinerary: await this.get(tripId) };
    if (changedDuringGeneration) return {
      status: ItineraryUpdateStatus.Conflict, conflicts: ['ITINERARY_CHANGED_DURING_GENERATION'], itinerary: await this.get(tripId),
    };
    if (activities !== undefined) trip.itineraryActivities = [...lockedActivities.filter((item) => item.date !== date), ...activities];
    return { status: ItineraryUpdateStatus.Updated, conflicts: [], itinerary: await this.read(trip) };
  }

  private async deleteRemovedVisits(manager: EntityManager, tripId: string, previous: ItineraryItemEntity[], retained: Array<ItineraryItemEntity | undefined>) {
    const kept = new Set(retained.flatMap((item) => item ? [item.id] : []));
    const removed = previous.filter((item) => !kept.has(item.id)).map((item) => item.id);
    if (removed.length) await manager.delete(ItineraryItemEntity, { tripId, id: In(removed) });
  }

  // Public inputs have no authority to set verification. Only unambiguous existing
  // visits with the same place/date/purpose retain it; copies and replacements do not.
  private async retainedVerification(tripId: string, input: ReplaceItineraryItemDto[]) {
    const previous = await this.items.find({ where: { tripId }, relations: { savedPlace: true } });
    const result = new Map<string, BoundVisitVerification | null>();
    const newIds = [...new Set(input.map((item) => item.savedPlaceId))].filter((id) => !previous.some((p) => p.savedPlaceId === id));
    const selectedPlaces = newIds.length ? await this.places.find({ where: { tripId, id: In(newIds) } }) : [];
    for (const item of input) {
      const same = (p: { savedPlaceId: string; date: string | null }) => p.savedPlaceId === item.savedPlaceId && p.date === item.date;
      const candidates = previous.filter(same);
      const prior = candidates.length === 1 && input.filter(same).length === 1 ? candidates[0] : undefined;
      const selectedPlace = selectedPlaces.find((p) => p.id === item.savedPlaceId);
      if (selectedPlace && !selectedPlace.isPrimaryLodging && selectedPlace.tag !== PlaceTag.Lodging) {
        result.set(verificationKey(item), bindVerification({ schemaVersion: 1, identityStatus: 'user_selected', purposeStatus: 'not_assessed',
          provenance: 'user_saved', reasonCodes: [], assessedAt: new Date().toISOString() }, selectedPlace, item.activitySummary));
        continue;
      }
      result.set(verificationKey(item), prior?.savedPlace && (prior.activitySummary ?? null) === (item.activitySummary ?? null)
        && readVerification(prior.verification, prior.savedPlace, item.activitySummary) ? prior.verification ?? null : null);
    }
    return result;
  }

  private async read(trip: TripEntity): Promise<ItineraryResponseDto> {
    const tripId = trip.id;
    const [items, places] = await Promise.all([
      this.items.find({ where: { tripId }, relations: { savedPlace: true }, order: { date: 'ASC', position: 'ASC' } }),
      this.places.find({ where: { tripId, isPrimaryLodging: false }, order: { createdAt: 'ASC' } }),
    ]);
    const placedIds = new Set(items.map((item) => item.savedPlaceId));
    const activities = (trip.itineraryActivities ?? []).map(serializeItineraryActivity);
    const responseItems = items.map(ItineraryResponseDtoItem);
    return {
      activities,
      items: addTripBoundaryPoints(responseItems, trip),
      unplaced: places
        .filter((place) => !place.isPrimaryLodging && !placedIds.has(place.id))
        .map((place) => ({ savedPlaceId: place.id, placeName: place.name })),
    };
  }

  private async findConflicts(trip: TripEntity, input: ReplaceItineraryItemDto[], activities: ItineraryActivity[] = []): Promise<string[]> {
    const conflicts: string[] = [];
    const slots = new Set<string>();
    for (const item of input) {
      if (item.date < trip.startDate || item.date > trip.endDate) conflicts.push(`DATE_OUT_OF_RANGE:${item.savedPlaceId}`);
      const slot = `${item.date}:${item.position}`;
      if (slots.has(slot)) conflicts.push(`DUPLICATE_SLOT:${slot}`);
      slots.add(slot);
    }
    for (const activity of activities) {
      if (activity.date < trip.startDate || activity.date > trip.endDate) conflicts.push(`DATE_OUT_OF_RANGE:${activity.id}`);
    }
    const ids = [...new Set([...input.map((item) => item.savedPlaceId), ...activities.flatMap((item) => item.savedPlaceId ? [item.savedPlaceId] : [])])];
    if (ids.length > 0) {
      const owned = await this.places.countBy({ id: In(ids), tripId: trip.id });
      if (owned !== ids.length) conflicts.push('PLACE_NOT_IN_TRIP');
    }
    return conflicts;
  }

  private async assertOwnedActiveTrip(tripId: string): Promise<TripEntity> {
    const trip = await this.trips.findOneBy({ id: tripId, ownerId: this.identity.getCurrentUserId(), active: true });
    if (!trip) throw new NotFoundException('Trip not found');
    return trip;
  }
}

function ItineraryResponseDtoItem(entity: ItineraryItemEntity) {
  return {
    id: entity.id,
    savedPlaceId: entity.savedPlaceId,
    placeName: entity.savedPlace.name,
    address: entity.savedPlace.address,
    latitude: entity.savedPlace.latitude,
    longitude: entity.savedPlace.longitude,
    date: entity.date,
    position: entity.position,
    scheduledTime: entity.scheduledTime?.slice(0, 5) ?? null,
    durationMinutes: entity.durationMinutes,
    activitySummary: entity.activitySummary,
    travelMethod: null,
    travelDurationMinutes: null,
    locked: entity.locked,
    source: entity.source,
    verification: readVerification(entity.verification, entity.savedPlace, entity.activitySummary),
    visitStatus: entity.visitStatus,
    rating: entity.rating,
    review: entity.review,
    boundaryType: null,
  };
}

export function addTripBoundaryPoints(
  items: ItineraryResponseDto['items'],
  trip: Pick<TripEntity, 'id' | 'startDate' | 'endDate' | 'startPoint' | 'endPoint'>,
): ItineraryResponseDto['items'] {
  const withoutVirtualBoundaries = items.filter((item) => !item.boundaryType);
  const byDate = new Map<string, ItineraryResponseDto['items']>();
  for (const item of withoutVirtualBoundaries) {
    if (!item.date) continue;
    const dateItems = byDate.get(item.date) ?? [];
    dateItems.push(item);
    byDate.set(item.date, dateItems);
  }
  const result = withoutVirtualBoundaries.filter((item) => !item.date);
  for (const date of [...byDate.keys(), trip.startDate, trip.endDate].filter((value, index, values) => values.indexOf(value) === index).sort()) {
    const dateItems = (byDate.get(date) ?? []).sort((left, right) => (left.position ?? 0) - (right.position ?? 0));
    const start = date === trip.startDate && trip.startPoint
      ? [boundaryItem(trip, ItineraryBoundaryType.StartPoint, date, trip.startPoint, 0)]
      : [];
    const shifted = dateItems.map((item, index) => ({ ...item, position: index + start.length }));
    const end = date === trip.endDate && trip.endPoint
      ? [boundaryItem(trip, ItineraryBoundaryType.EndPoint, date, trip.endPoint, shifted.length + start.length)]
      : [];
    result.push(...start, ...shifted, ...end);
  }
  return result;
}

function boundaryItem(
  trip: Pick<TripEntity, 'id'>,
  boundaryType: ItineraryBoundaryType,
  date: string,
  point: NonNullable<TripEntity['startPoint']>,
  position: number,
): ItineraryResponseDto['items'][number] {
  const isStart = boundaryType === ItineraryBoundaryType.StartPoint;
  return {
    id: `boundary:${boundaryType}:${trip.id}`,
    savedPlaceId: trip.id,
    placeName: point.name,
    address: point.address,
    latitude: point.latitude,
    longitude: point.longitude,
    date,
    position,
    scheduledTime: point.time,
    durationMinutes: null,
    activitySummary: isStart ? '여행 시작 지점' : '여행 종료 지점',
    travelMethod: null,
    travelDurationMinutes: null,
    locked: true,
    source: ItinerarySource.Manual,
    visitStatus: null,
    rating: null,
    review: null,
    boundaryType,
  };
}
