import { itineraryFingerprint, plannerSourceFingerprint } from '../../itineraries/domain/itinerary-fingerprint';
import { bindVerification, verificationKey, type BoundVisitVerification } from '../../itineraries/domain/visit-verification';
import { visitVerification } from './visit-verification';
import { correctPlanTimes } from './plan-time-corrector';
import type { PlanValidationContext } from '../domain/plan-validation';
import { PlanAssessor } from './plan-assessor';
import type { PlanAssessment, ResolvedVisit } from '../domain/plan-validation';
import { ROUTES_PORT, type RoutesPort } from '../../routes/domain/routes.port';
import { validateAiPlan } from '../domain/ai-plan-schema';
import { ConfigService } from '@nestjs/config';
import { tracePlanner, withPlannerTrace } from '../debug/planner-trace';
import { debugPlan, observeTimeGaps } from '../debug/planner-comparison';
import { isGenericActivityName } from '../domain/ai-planner-place';
export { isGenericActivityName } from '../domain/ai-planner-place';
import { randomUUID } from 'node:crypto';

import { BadRequestException, Inject, Injectable, Logger, NotFoundException, Optional } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';

import { IDENTITY_PORT, type IdentityPort } from '../../identity/domain/identity.port';
import { ItinerariesService } from '../../itineraries/application/itineraries.service';
import { ItinerarySource } from '../../itineraries/domain/entities/itinerary-item.entity';
import { ItineraryUpdateStatus } from '../../itineraries/application/dto/itinerary.dto';
import { SavedPlaceEntity } from '../../places/domain/entities/saved-place.entity';
import { TripEntity, type TripAiPlanRequest } from '../../trips/domain/entities/trip.entity';
import {
  AI_PLANNER_PORT,
  AiPlannerError,
  type AiPlannerDay,
  type AiPlannerLodging,
  type AiPlannerInput,
  type AiPlannerOutput,
  type AiPlannerPort,
} from '../domain/ai-planner.port';
import {
  AiPlanExecutionStatus,
  type AiPlanExecutionStatusResponseDto,
  AiPlanGenerationStatus,
  GenerateAiPlanResponseDto,
  LatestAiPlanRequestResponseDto,
} from './dto/generate-ai-plan.dto';
import { AiPlanningRateLimiter } from './ai-planning-rate-limiter';
import { EntitlementsService } from '../../entitlements/application/entitlements.service';
import { PlacePreference, PlaceTag } from '../../places/domain/entities/saved-place.entity';
import {
  PLACE_SEARCH_PORT,
  type PlaceSearchCandidate,
  type PlaceSearchPort,
} from '../../places/domain/place-search.port';
import type { GenerateAiPlanDto } from './dto/generate-ai-plan.dto';
import { writeStructuredLog } from '../../../common/http/json-logger';

type PlannedPlacement = {
  verification?: BoundVisitVerification | null;
  savedPlaceId: string;
  date: string;
  position: number;
  locked?: boolean;
  scheduledTime?: string;
  durationMinutes?: number;
  activitySummary?: string;
  travelMethod?: string;
  travelDurationMinutes?: number;
};

@Injectable()
export class AiPlanningService {
  private readonly executionStatuses = new Map<string, AiPlanExecutionStatusResponseDto>();
  private readonly logger = new Logger(AiPlanningService.name);
  constructor(
    @InjectRepository(TripEntity) private readonly trips: Repository<TripEntity>,
    @InjectRepository(SavedPlaceEntity) private readonly places: Repository<SavedPlaceEntity>,
    @Inject(AI_PLANNER_PORT) private readonly planner: AiPlannerPort,
    @Inject(ItinerariesService) private readonly itineraries: ItinerariesService,
    @Inject(IDENTITY_PORT) private readonly identity: IdentityPort,
    @Inject(AiPlanningRateLimiter) private readonly rateLimiter: AiPlanningRateLimiter,
    @Inject(EntitlementsService) private readonly entitlements: EntitlementsService,
    @Inject(PLACE_SEARCH_PORT) private readonly placeSearch: PlaceSearchPort,
    @Optional() private readonly debugConfig: ConfigService = new ConfigService(),
    @Optional() @Inject(ROUTES_PORT) private readonly routing?: RoutesPort,
  ) {}

  async getLatestRequest(tripId: string): Promise<LatestAiPlanRequestResponseDto> {
    const trip = await this.trips.findOneBy({
      id: tripId,
      ownerId: this.identity.getCurrentUserId(),
      active: true,
    });
    if (!trip) throw new NotFoundException('Trip not found');
    return { request: normalizeLatestAiPlanRequest(trip.latestAiPlanRequest) };
  }

  async getStatus(tripId: string): Promise<AiPlanExecutionStatusResponseDto> {
    const trip = await this.trips.findOneBy({
      id: tripId,
      ownerId: this.identity.getCurrentUserId(),
      active: true,
    });
    if (!trip) throw new NotFoundException('Trip not found');
    return this.executionStatuses.get(tripId) ?? {
      generationId: null,
      status: AiPlanExecutionStatus.Idle,
      failureReason: null,
    };
  }

  async generateDay(tripId: string, date: string): Promise<GenerateAiPlanResponseDto> {
    const trip = await this.trips.findOneBy({
      id: tripId,
      ownerId: this.identity.getCurrentUserId(),
      active: true,
    });
    if (!trip) throw new NotFoundException('Trip not found');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || date < trip.startDate || date > trip.endDate) {
      throw new BadRequestException('AI_PLAN_DATE_OUT_OF_RANGE');
    }
    return this.generate(tripId, normalizeLatestAiPlanRequest(trip.latestAiPlanRequest) ?? defaultAiPlanRequest(), date);
  }

  async generate(tripId: string, request: GenerateAiPlanDto, targetDate?: string, jobId?: string): Promise<GenerateAiPlanResponseDto> {
    const generationId = randomUUID();
    return withPlannerTrace(this.debugConfig, { generationId, tripId }, () => {
      tracePlanner('job.link', { jobId: jobId ?? null, generationId });
      return this.executeGenerate(tripId, request, generationId, targetDate);
    });
  }

  private async executeGenerate(tripId: string, request: GenerateAiPlanDto, generationId: string, targetDate?: string): Promise<GenerateAiPlanResponseDto> {
    const startedAt = performance.now();
    this.rateLimiter.assertAllowed(this.identity.getCurrentUserId());
    await this.entitlements.assertCanGenerateAiPlan();
    const trip = await this.trips.findOneBy({ id: tripId, ownerId: this.identity.getCurrentUserId(), active: true });
    if (!trip) throw new NotFoundException('Trip not found');
    if (!targetDate) {
      trip.latestAiPlanRequest = normalizeLatestAiPlanRequest(request);
      await this.trips.save(trip);
    }
    const loadedPlaces = await this.places.find({ where: { tripId }, order: { createdAt: 'ASC' } });
    const invalidAiPlaceholders = loadedPlaces.filter(isInvalidAiPlaceholderPlace);
    const places = loadedPlaces.filter((place) => !invalidAiPlaceholders.includes(place));
    const primaryLodging = places.find((place) => place.isPrimaryLodging);
    const current = await this.itineraries.get(tripId);
    const placesById = new Map(places.map((place) => [place.id, place]));
    const targetDatePlaceIds = new Set(current.items
      .filter((item) => !targetDate || item.date === targetDate)
      .map((item) => item.savedPlaceId));
    const travelerDuplicatePlaceIds = findTravelerDuplicatePlaceIds(current.items, placesById);
    const locked = current.items.filter((item) =>
      (item.locked || travelerDuplicatePlaceIds.has(item.savedPlaceId))
      && !item.boundaryType
      && item.date !== null
      && item.position !== null
      && (!targetDate || item.date === targetDate)
      && placesById.get(item.savedPlaceId)?.tag !== PlaceTag.Lodging,
    );
    const lockedIds = new Set(locked.map((item) => item.savedPlaceId));
    const planningPlaces = places.filter((place) =>
      place.tag !== PlaceTag.Lodging
      && !isAiRecommendedPlace(place)
      && (!targetDate || targetDatePlaceIds.has(place.id)),
    );
    if (planningPlaces.length > 100) throw new BadRequestException('AI planning supports at most 100 saved places');
    const days = buildPlannerDays(enumerateTripDates(trip.startDate, trip.endDate), current.items, places, primaryLodging)
      .filter((day) => !targetDate || day.date === targetDate);
    const sourcePlaceIds = [...new Set([...planningPlaces.map((p) => p.id), ...locked.map((p) => p.savedPlaceId),
      ...places.filter((p) => p.tag === PlaceTag.Lodging || p.isPrimaryLodging).map((p) => p.id)])];
    const precondition = {
      itinerary: itineraryFingerprint(current.items, targetDate),
      sources: plannerSourceFingerprint(trip, places, sourcePlaceIds, !targetDate, targetDate),
      placeIds: sourcePlaceIds, includeNewUserPlaces: !targetDate,
    };
    let createdRecommendationEntities: SavedPlaceEntity[] = [];
    let stage = 'preparing';
    const deadlineMs = Date.now() + this.debugConfig.get<number>('OPENAI_TIMEOUT_MS', 600_000);
    const signal = AbortSignal.timeout(Math.max(1, deadlineMs - Date.now()));
    this.executionStatuses.set(tripId, {
      generationId,
      status: AiPlanExecutionStatus.Running,
      failureReason: null,
    });
    try {
      writeStructuredLog('info', 'ai.generation.started', {
        generationId,
        tripId,
        dayCount: days.length,
        savedPlaceCount: planningPlaces.length,
        hasAdditionalRequests: Boolean(request.additionalRequests?.trim()),
      });
      if (invalidAiPlaceholders.length > 0) {
        await this.places.remove(invalidAiPlaceholders);
        writeStructuredLog('info', 'ai.generation.invalid_place_cleanup', {
          generationId,
          tripId,
          removedCount: invalidAiPlaceholders.length,
          removedPlaceIds: invalidAiPlaceholders.map((place) => place.id),
        });
      }
      const plannerInput: AiPlannerInput = {
        additionalRequests: request.additionalRequests?.trim() || null,
        trip: {
          title: trip.title, destination: trip.destination,
          regions: (trip.regions ?? []).map(({ name, address, latitude, longitude }) => ({ name, address, latitude, longitude })),
          timezone: trip.timezone, startDate: trip.startDate, endDate: trip.endDate,
          startPoint: trip.startPoint ?? null, endPoint: trip.endPoint ?? null,
          lodgings: places.filter((place) => place.tag === PlaceTag.Lodging || place.isPrimaryLodging).map((place) => ({
            savedPlaceId: place.id, name: place.name, address: place.address, latitude: place.latitude, longitude: place.longitude,
          })),
        },
        places: planningPlaces.map((place) => ({
          id: place.id, name: place.name, address: place.address, latitude: place.latitude, longitude: place.longitude,
          tag: place.tag, preference: place.preference, note: place.note,
        })),
        days,
      };
      stage = 'initial_generation';
      tracePlanner('server.input', { plannerInput, targetDate: targetDate ?? null, current, locked, removedPlaceholderIds: invalidAiPlaceholders.map((place) => place.id) });
      const assessor = new PlanAssessor(plannerInput, this.placeSearch, this.routing, new Map(places.map((place) => [place.id, {
        googlePlaceId: place.googlePlaceId ?? '', name: place.name, address: place.address,
        latitude: place.latitude, longitude: place.longitude, primaryType: null,
      }])));
      const assessments = new Map<string, PlanAssessment>();
      const assess = async (plan: AiPlannerOutput, context: PlanValidationContext) => {
        const key = JSON.stringify(plan.days);
        let result = assessments.get(key);
        if (!result) { result = await assessor.assess(plan, context); assessments.set(key, result); }
        return result;
      };
      const selected = await this.planner.generate(plannerInput, { generationId, tripId, assess, deadlineMs,
        correctTimes: (plan, assessment, context) => correctPlanTimes(plan, assessment, plannerInput, assess, context, locked.flatMap((p) => {
          if (!p.date || !p.scheduledTime) return [];
          const [hour, minute] = p.scheduledTime.split(':').map(Number);
          const start = hour! * 60 + minute!;
          return [{ date: p.date, start, end: start + Math.max(1, p.durationMinutes ?? 0) }];
        })),
      });
      const structuralIssues = validateAiPlan(selected, plannerInput);
      if (structuralIssues.length) throw new AiPlannerError('invalid_output', { issues: structuralIssues });
      const finalAssessment = await assess(selected, { signal, deadlineMs });
      const errors = finalAssessment.issues.filter((issue) => issue.severity === 'error');
      if (errors.length) throw new AiPlannerError('invalid_output', { issues: errors });
      signal.throwIfAborted();
      tracePlanner('server.before_processing', { days: selected.days });
      const output = normalizeVisitOrder(selected);
      const orderedResolved = output.days.flatMap((day) => day.visits.map((visit, visitIndex) => ({
        ...finalAssessment.resolvedVisits.find((resolved) => resolved.date === day.date && selected.days.find((d) => d.date === day.date)?.visits[resolved.visitIndex] === visit)!,
        date: day.date, visitIndex,
      })));
      tracePlanner('server.normalized', { days: output.days });
      tracePlanner('routes.observation', () => ({
        status: this.routing ? 'validated_before_save' : 'provider_unavailable', timeAdjustment: 'not_performed', gaps: observeTimeGaps(debugPlan(output)),
      }));
      writeStructuredLog('info', 'ai.generation.output_received', {
        generationId, tripId,
        receivedDayCount: output.days.length,
        receivedVisitCount: output.days.reduce((count, day) => count + day.visits.length, 0),
        visitsByDate: output.days.map((day) => ({ date: day.date, visitCount: day.visits.length })),
      });
      const validDates = new Set(days.map((day) => day.date));
      stage = 'materialization';
      const materialized = await this.materializeVisits(
        trip.id, trip.destination, output.days, places,
        new Set(planningPlaces.map((place) => place.id)), validDates, lockedIds,
        orderedResolved, finalAssessment.issues,
      );
      tracePlanner('server.materialized', materialized);
      createdRecommendationEntities = materialized.created;
      writeStructuredLog('info', 'ai.generation.visits_materialized', {
        generationId, tripId,
        mappedVisitCount: materialized.placements.length,
        createdPlaceCount: materialized.created.length,
        unresolved: materialized.unresolved,
      });
      signal.throwIfAborted();
      stage = 'saving';
      const placementsWithLodging = addLodgingEndpoints(
        mergeLockedPlacements(locked, materialized.placements),
        days,
      );
      tracePlanner('server.postprocessing', { before: materialized.placements, locked, after: placementsWithLodging, dayLodgings: days });
      const persistedPlacements = placementsWithLodging.map((placement) => ({
        savedPlaceId: placement.savedPlaceId,
        date: placement.date,
        position: placement.position,
        ...(placement.locked !== undefined ? { locked: placement.locked } : {}),
        ...(placement.scheduledTime !== undefined ? { scheduledTime: placement.scheduledTime } : {}),
        ...(placement.durationMinutes !== undefined ? { durationMinutes: placement.durationMinutes } : {}),
        ...(placement.activitySummary !== undefined ? { activitySummary: placement.activitySummary } : {}),
        ...(placement.travelMethod !== undefined ? { travelMethod: placement.travelMethod } : {}),
        ...(placement.travelDurationMinutes !== undefined ? { travelDurationMinutes: placement.travelDurationMinutes } : {}),
      }));
      const verification = new Map(placementsWithLodging.map((placement) => {
        const fixed = locked.find((item) => item.savedPlaceId === placement.savedPlaceId && item.date === placement.date
          && (item.activitySummary ?? null) === (placement.activitySummary ?? null));
        const place = places.find((p) => p.id === placement.savedPlaceId);
        const inherited = fixed?.verification && place && place.tag !== PlaceTag.Lodging
          ? bindVerification(fixed.verification, place, placement.activitySummary) : null;
        return [verificationKey(placement), placement.verification ?? inherited] as const;
      }));
      tracePlanner('server.save_input', { items: persistedPlacements, activities: [], targetDate: targetDate ?? null });
      const result = targetDate
        ? await this.itineraries.replaceDay(tripId, targetDate, persistedPlacements, ItinerarySource.Ai, [], verification, precondition)
        : await this.itineraries.replace(tripId, persistedPlacements, ItinerarySource.Ai, [], verification, precondition);
      const finalItinerary = result.itinerary;
      tracePlanner('server.final', { status: result.status, conflicts: result.conflicts, itinerary: finalItinerary });
      if (result.status === ItineraryUpdateStatus.Updated) {
        await this.applyMissingPlaceDescriptions(places, output.days);
        await this.entitlements.recordSuccessfulAiGeneration();
        createdRecommendationEntities = [];
      } else if (createdRecommendationEntities.length > 0) {
        await this.places.remove(createdRecommendationEntities);
        createdRecommendationEntities = [];
      }
      const lodgingIds = new Set(places.filter(isLodging).map((place) => place.id));
      const savedScopeItems = finalItinerary.items.filter((item) =>
        item.date !== null && validDates.has(item.date) && !item.boundaryType,
      );
      const savedVisits = savedScopeItems.filter((item) => !lodgingIds.has(item.savedPlaceId));
      writeStructuredLog('info', 'ai.generation.completed', {
        generationId,
        tripId,
        status: result.status,
        durationMs: Math.round(performance.now() - startedAt),
        receivedDayCount: output.days.length,
        receivedVisitCount: output.days.reduce((count, day) => count + day.visits.length, 0),
        savedVisitCount: savedVisits.length,
        lodgingConnectionCount: savedScopeItems.length - savedVisits.length,
        savedVisitsByDate: days.map((day) => ({
          date: day.date, visitCount: savedVisits.filter((item) => item.date === day.date).length,
        })),
      });
      this.executionStatuses.set(tripId, {
        generationId,
        status: result.status === ItineraryUpdateStatus.Updated
          ? AiPlanExecutionStatus.Generated
          : AiPlanExecutionStatus.Conflict,
        failureReason: null,
      });
      return {
        status: result.status === ItineraryUpdateStatus.Updated ? AiPlanGenerationStatus.Generated : AiPlanGenerationStatus.Conflict,
        conflicts: result.conflicts,
        itinerary: finalItinerary,
        failureReason: null,
      };
    } catch (error) {
      const reason = error instanceof AiPlannerError ? error.reason : signal.aborted ? 'timeout' : 'provider_failure';
      tracePlanner('server.failure', { stage, reason, details: error instanceof AiPlannerError ? error.details : null });
      // Write before cleanup so a cleanup failure cannot hide the original reason.
      writeStructuredLog('error', 'ai.generation.failed', {
        generationId, tripId, stage, reason,
        durationMs: Math.round(performance.now() - startedAt),
        ...(error instanceof AiPlannerError ? { details: { issue: error.details.issue, calls: error.details.calls, issueCount: Array.isArray(error.details.issues) ? error.details.issues.length : undefined } } : {
          errorName: error instanceof Error ? error.name : typeof error,
          errorMessage: error instanceof Error ? error.message.slice(0, 500) : undefined,
        }),
      });
      if (createdRecommendationEntities.length > 0) {
        try {
          await this.places.remove(createdRecommendationEntities);
        } catch {
          this.logger.error('AI recommendation cleanup failed');
        }
      }
      this.executionStatuses.set(tripId, {
        generationId,
        status: AiPlanExecutionStatus.Unavailable,
        failureReason: reason,
      });
      return {
        status: AiPlanGenerationStatus.Unavailable,
        conflicts: [],
        itinerary: await this.itineraries.get(tripId),
        failureReason: reason,
      };
    }
  }

  private async applyMissingPlaceDescriptions(
    existingPlaces: SavedPlaceEntity[],
    days: AiPlannerOutput['days'],
  ): Promise<void> {
    const descriptions = new Map(days.flatMap((day) => day.visits)
      .filter((visit) => visit.savedPlaceId !== null)
      .map((visit) => [visit.savedPlaceId!, visit.description.trim()]));
    const updates = existingPlaces.filter((place) => {
      if (place.note?.trim()) return false;
      const description = descriptions.get(place.id);
      if (!description) return false;
      place.note = description;
      return true;
    });
    if (updates.length === 0) return;
    try {
      await this.places.save(updates);
    } catch {
      this.logger.error('AI place description update failed');
    }
  }

  private async materializeVisits(
    tripId: string, destination: string, days: AiPlannerOutput['days'],
    existingPlaces: SavedPlaceEntity[], allowedPlaceIds: Set<string>,
    validDates: Set<string>, lockedIds: Set<string>,
    resolvedVisits: ResolvedVisit[],
    issues: PlanAssessment['issues'] = [],
  ): Promise<{ placements: PlannedPlacement[]; created: SavedPlaceEntity[]; unresolved: Array<{ placeName: string; reason: string }> }> {
    // Final structural and resolved-place validation has completed before any recommendation is written.
    const seenDates = new Set<string>();
    for (const day of days) {
      if (!validDates.has(day.date) || seenDates.has(day.date)) {
        throw new AiPlannerError('invalid_output', { issue: 'invalid_day_reference', date: day.date });
      }
      seenDates.add(day.date);
      for (const visit of day.visits) {
        if (visit.savedPlaceId !== null && !allowedPlaceIds.has(visit.savedPlaceId)) {
          throw new AiPlannerError('invalid_output', { issue: 'unknown_saved_place_id', savedPlaceId: visit.savedPlaceId });
        }
      }
    }
    const placements: PlannedPlacement[] = [];
    const created: SavedPlaceEntity[] = [];
    const unresolved: Array<{ placeName: string; reason: string }> = [];
    try {
      for (const day of days) {
        let materializedPosition = 0;
        for (const [visitIndex, visit] of day.visits.entries()) {
          const provenance = { date: day.date, visitIndex, sourceVisit: visit };
          if (visit.savedPlaceId && lockedIds.has(visit.savedPlaceId)) {
            tracePlanner('place.match', { ...provenance, outcome: 'locked_visit_preserved' });
            continue;
          }
          let entity = existingPlaces.find((place) => place.id === visit.savedPlaceId);
          let searchInput: { query: string; destination: string } | null = null;
          let selectedCandidate: PlaceSearchCandidate | undefined;
          let matchFailure: string | null = null;
          const reusedSavedPlace = Boolean(entity);
          if (!entity) {
            searchInput = { query: visit.placeName, destination: `${visit.regionName}, ${destination}` };
            const candidate = resolvedVisits.find((resolved) => resolved.date === day.date && resolved.visitIndex === visitIndex)?.place ?? undefined;
            selectedCandidate = candidate;
            matchFailure = candidate ? null : 'not_found';
            if (!candidate) throw new AiPlannerError('invalid_output', { issue: 'PLACE_MATCH_FAILED', date: day.date, visitIndex });
            entity = [...existingPlaces, ...created].find((place) => candidate?.googlePlaceId
              ? place.googlePlaceId === candidate.googlePlaceId
              : place.name.trim().toLocaleLowerCase() === visit.placeName.trim().toLocaleLowerCase());
            if (!entity) {
              const newPlace = this.places.create({
                tripId, googlePlaceId: candidate?.googlePlaceId ?? null,
                name: candidate?.name ?? visit.placeName, address: candidate?.address ?? null,
                latitude: candidate?.latitude ?? null, longitude: candidate?.longitude ?? null,
                tag: candidate ? recommendationTag(candidate) : PlaceTag.Other,
                preference: PlacePreference.IfTimeAllows,
                note: `AI 추천 · ${visit.description}`,
                isPrimaryLodging: false,
              });
              try {
                entity = await this.places.save(newPlace);
                created.push(entity);
              } catch (error) {
                if (!candidate?.googlePlaceId || !isUniqueViolation(error)) throw error;
                entity = await this.places.findOneBy({ tripId, googlePlaceId: candidate.googlePlaceId }) ?? undefined;
                if (!entity) throw error;
              }
            }
          }
          tracePlanner('place.match', () => ({
            ...provenance, searchInput, candidate: selectedCandidate ?? null, matchFailure,
            outcome: reusedSavedPlace ? 'saved_place_reference' : 'matched',
            selectedPlace: { id: entity.id, name: entity.name, googlePlaceId: entity.googlePlaceId, address: entity.address, latitude: entity.latitude, longitude: entity.longitude },
            placement: { date: day.date, position: materializedPosition, startTime: visit.startTime, durationMinutes: visit.durationMinutes },
          }));
          const snapshot = entity.tag === PlaceTag.Lodging ? null : visitVerification(resolvedVisits.find((r) => r.date === day.date && r.visitIndex === visitIndex), issues, new Date().toISOString());
          placements.push({
            verification: snapshot ? bindVerification(snapshot, entity, visit.description) : null,
            savedPlaceId: entity.id, date: day.date, position: materializedPosition++,
            scheduledTime: visit.startTime, durationMinutes: visit.durationMinutes,
            activitySummary: visit.description,
          });
        }
      }
      return { placements, created, unresolved };
    } catch (error) {
      // The caller has no access to a partial return value if materialization fails.
      if (created.length > 0) {
        try { await this.places.remove(created); } catch { this.logger.error('AI recommendation cleanup failed'); }
      }
      throw error;
    }
  }
}

export function normalizeVisitOrder(output: AiPlannerOutput): AiPlannerOutput {
  return {
    ...output,
    days: output.days.map((day) => ({
      ...day,
      visits: [...day.visits].sort((left, right) => left.startTime.localeCompare(right.startTime)),
    })),
  };
}

function isUniqueViolation(error: unknown): boolean {
  return typeof error === 'object'
    && error !== null
    && 'driverError' in error
    && typeof error.driverError === 'object'
    && error.driverError !== null
    && 'code' in error.driverError
    && error.driverError.code === '23505';
}


export function findTravelerDuplicatePlaceIds(
  items: Array<{ savedPlaceId: string }>,
  placesById: Map<string, Pick<SavedPlaceEntity, 'note'>>,
): Set<string> {
  const placementCounts = items.reduce((counts, item) => {
    counts.set(item.savedPlaceId, (counts.get(item.savedPlaceId) ?? 0) + 1);
    return counts;
  }, new Map<string, number>());
  return new Set(
    [...placementCounts]
      .filter(([placeId, count]) => count > 1 && !isAiRecommendedPlace(placesById.get(placeId) ?? { note: null }))
      .map(([placeId]) => placeId),
  );
}

function recommendationTag(candidate: PlaceSearchCandidate): PlaceTag {
  const type = candidate.primaryType ?? '';
  if (type.includes('restaurant') || type.includes('food')) return PlaceTag.Food;
  if (type.includes('cafe') || type.includes('coffee')) return PlaceTag.Cafe;
  if (type.includes('store') || type.includes('shopping') || type === 'market') return PlaceTag.Shopping;
  if (type.includes('station') || type === 'airport') return PlaceTag.Transport;
  if (
    type.includes('tourist')
    || type.includes('museum')
    || type.includes('park')
    || type.includes('temple')
    || type.includes('shrine')
    || type.includes('landmark')
    || type.includes('gallery')
    || type.includes('cultural')
  ) return PlaceTag.Attraction;
  return PlaceTag.Other;
}

export function addLodgingEndpoints(
  placements: PlannedPlacement[],
  days: AiPlannerDay[],
): PlannedPlacement[] {
  return days.flatMap((day) => {
    const dayPlacements = placements
      .filter((item) => item.date === day.date)
      .sort((left, right) => left.position - right.position);
    const start = day.startLodging
      ? [{ savedPlaceId: day.startLodging.savedPlaceId, date: day.date, position: 0, locked: false }]
      : [];
    const offset = start.length;
    const visits = dayPlacements.map((item, index) => ({ ...item, position: index + offset }));
    const end = day.endLodging
      ? [{ savedPlaceId: day.endLodging.savedPlaceId, date: day.date, position: visits.length + offset, locked: false }]
      : [];
    return [...start, ...visits, ...end];
  });
}

export function buildPlannerDays(
  dates: string[],
  itineraryItems: Array<{ savedPlaceId: string; date: string | null; position: number | null }>,
  places: Array<Pick<SavedPlaceEntity, 'id' | 'name' | 'address' | 'latitude' | 'longitude' | 'tag' | 'isPrimaryLodging'>>,
  primaryLodging?: Pick<SavedPlaceEntity, 'id' | 'name' | 'address' | 'latitude' | 'longitude' | 'tag' | 'isPrimaryLodging'>,
): AiPlannerDay[] {
  const placesById = new Map(places.map((place) => [place.id, place]));
  return dates.map((date, index) => {
    const items = itineraryItems
      .filter((item) => item.date === date && item.position !== null)
      .sort((left, right) => left.position! - right.position!);
    const first = placesById.get(items[0]?.savedPlaceId ?? '');
    const last = placesById.get(items.at(-1)?.savedPlaceId ?? '');
    return {
      date,
      isFirstDay: index === 0,
      isLastDay: index === dates.length - 1,
      startLodging: index === 0 ? null : toLodging(isLodging(first) ? first : primaryLodging),
      endLodging: index === dates.length - 1 ? null : toLodging(isLodging(last) ? last : primaryLodging),
    };
  });
}

export function enumerateTripDates(startDate: string, endDate: string): string[] {
  const dates: string[] = [];
  const current = new Date(`${startDate}T00:00:00.000Z`);
  const end = new Date(`${endDate}T00:00:00.000Z`);
  while (current <= end) {
    dates.push(current.toISOString().slice(0, 10));
    current.setUTCDate(current.getUTCDate() + 1);
  }
  return dates;
}

export function isAiRecommendedPlace(place: Pick<SavedPlaceEntity, 'note'>): boolean {
  return place.note?.startsWith('AI 추천 ·') ?? false;
}


export function isInvalidAiPlaceholderPlace(place: Pick<SavedPlaceEntity, 'note' | 'name' | 'latitude' | 'longitude'>): boolean {
  return isAiRecommendedPlace(place)
    && place.latitude === null
    && place.longitude === null
    && isGenericActivityName(place.name);
}

function normalizeLatestAiPlanRequest(input: TripAiPlanRequest | null): GenerateAiPlanDto | null {
  if (!input) return null;
  const additionalRequests = input.additionalRequests?.trim();
  return additionalRequests ? { additionalRequests } : null;
}

function defaultAiPlanRequest(): GenerateAiPlanDto {
  return {};
}

function isLodging(
  place: Pick<SavedPlaceEntity, 'tag' | 'isPrimaryLodging'> | undefined,
): boolean {
  return Boolean(place && (place.tag === PlaceTag.Lodging || place.isPrimaryLodging));
}

function toLodging(
  place: Pick<SavedPlaceEntity, 'id' | 'name' | 'address' | 'latitude' | 'longitude'> | undefined,
): AiPlannerLodging | null {
  if (!place) return null;
  return {
    savedPlaceId: place.id,
    name: place.name,
    address: place.address,
    latitude: place.latitude,
    longitude: place.longitude,
  };
}

function mergeLockedPlacements(
  locked: Array<{ savedPlaceId: string; date: string | null; position: number | null; scheduledTime?: string | null; durationMinutes?: number | null; activitySummary?: string | null; travelMethod?: string | null; travelDurationMinutes?: number | null }>,
  generated: PlannedPlacement[],
): PlannedPlacement[] {
  const dates = new Set([...locked.map((item) => item.date!), ...generated.map((item) => item.date)]);
  return [...dates].flatMap((date) => {
    const fixed = locked.filter((item) => item.date === date).sort((a, b) => a.position! - b.position!);
    const movable = generated.filter((item) => item.date === date).sort((a, b) => a.position - b.position);
    let movableIndex = 0;
    const result: PlannedPlacement[] = [];
    const size = fixed.length + movable.length;
    const maxPosition = Math.max(size - 1, ...fixed.map((item) => item.position!));
    for (let position = 0; position <= maxPosition; position += 1) {
      const fixedItem = fixed.find((item) => item.position === position);
      if (fixedItem) result.push({ savedPlaceId: fixedItem.savedPlaceId, date, position, locked: true,
        scheduledTime: fixedItem.scheduledTime ?? undefined, durationMinutes: fixedItem.durationMinutes ?? undefined,
        activitySummary: fixedItem.activitySummary ?? undefined, travelMethod: fixedItem.travelMethod ?? undefined,
        travelDurationMinutes: fixedItem.travelDurationMinutes ?? undefined });
      else {
        const item = movable[movableIndex++];
        if (item) result.push({ ...item, position, locked: false });
      }
    }
    // Preserved traveler visits keep their date, time and content, but their old
    // position must not make the newly generated timetable run backwards.
    // Unknown times remain after timed visits in their existing relative order.
    return result
      .map((item, index) => ({ item, index }))
      .sort((left, right) => {
        const leftTime = left.item.scheduledTime;
        const rightTime = right.item.scheduledTime;
        if (leftTime && rightTime) return leftTime.localeCompare(rightTime) || left.index - right.index;
        if (leftTime) return -1;
        if (rightTime) return 1;
        return left.index - right.index;
      })
      .map(({ item }, position) => ({ ...item, position }));
  });
}
