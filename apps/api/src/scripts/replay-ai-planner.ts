import { GoogleRoutesAdapter } from '../modules/routes/infrastructure/google-routes.adapter';
/** Paid OpenAI/Places replay against the real services with isolated in-memory persistence. Never opens DATABASE_URL. */
import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { ConfigService } from '@nestjs/config';
import { AiPlanGenerationStatus } from '../modules/ai-planning/application/dto/generate-ai-plan.dto';
import { AiPlanningService } from '../modules/ai-planning/application/ai-planning.service';
import { OpenAiPlannerAdapter } from '../modules/ai-planning/infrastructure/openai-ai-planner.adapter';
import type { buildPlannerUserInput } from '../modules/ai-planning/infrastructure/ai-planner-prompts';
import { GooglePlaceSearchAdapter } from '../modules/places/infrastructure/google-place-search.adapter';
import { ItinerariesService } from '../modules/itineraries/application/itineraries.service';
import { ItineraryItemEntity } from '../modules/itineraries/domain/entities/itinerary-item.entity';
import { PlacePreference, PlaceTag, SavedPlaceEntity } from '../modules/places/domain/entities/saved-place.entity';
import { TripEntity, type TripBoundaryPoint } from '../modules/trips/domain/entities/trip.entity';
import { tracePlanner } from '../modules/ai-planning/debug/planner-trace';
import type { AiPlannerBoundaryPoint } from '../modules/ai-planning/domain/ai-planner.port';

async function main() {
  const file = process.argv[2];
  if (!file) throw new Error('Usage: node --env-file=.env dist/scripts/replay-ai-planner.js <captured-user-input.json>');
  const brief = JSON.parse(readFileSync(file, 'utf8')) as ReturnType<typeof buildPlannerUserInput>;
  if (!brief.trip || !Array.isArray(brief.itineraryDates) || !brief.itineraryDates.length || !Array.isArray(brief.places)) throw new Error('Expected a captured buildPlannerUserInput payload');
  const config = new ConfigService({ ...process.env,
    OPENAI_TIMEOUT_MS: Number(process.env.OPENAI_TIMEOUT_MS ?? 600_000),
    OPENAI_MAX_RETRIES: Number(process.env.OPENAI_MAX_RETRIES ?? 0),
    OPENAI_MAX_OUTPUT_TOKENS: Number(process.env.OPENAI_MAX_OUTPUT_TOKENS ?? 64_000),
    DEPLOYMENT_STAGE: 'local', AI_PLANNER_DEBUG_ENABLED: true,
  });
  const point = (value: AiPlannerBoundaryPoint | null): TripBoundaryPoint | null => value
    ? { ...value, googlePlaceId: (value as AiPlannerBoundaryPoint & { googlePlaceId?: string | null }).googlePlaceId ?? null } : null;
  const trip = Object.assign(new TripEntity(), {
    id: randomUUID(), ownerId: 'local-debug-owner', ...brief.trip,
    regions: brief.trip.regions.map((region) => ({ ...region, googlePlaceId: null })),
    startPoint: point(brief.startPoint), endPoint: point(brief.endPoint),
    active: true, latestAiPlanRequest: null, itineraryActivities: [],
  });
  const savedPlaces: SavedPlaceEntity[] = brief.places.map((place) => Object.assign(new SavedPlaceEntity(), {
    ...place, tripId: trip.id, googlePlaceId: null, tag: place.tag as PlaceTag, preference: place.preference as PlacePreference, isPrimaryLodging: false,
  }));
  for (const [index, lodging] of brief.lodgings.entries()) savedPlaces.push(Object.assign(new SavedPlaceEntity(), {
    id: lodging.savedPlaceId, tripId: trip.id, name: lodging.name, address: lodging.address,
    latitude: lodging.latitude, longitude: lodging.longitude, googlePlaceId: null,
    tag: PlaceTag.Lodging, preference: PlacePreference.IfTimeAllows, note: null, isPrimaryLodging: index === 0,
  }));
  let items: ItineraryItemEntity[] = [];
  const placeRepository = {
    find: () => Promise.resolve(savedPlaces),
    findOneBy: ({ googlePlaceId }: { googlePlaceId: string }) => Promise.resolve(savedPlaces.find((place) => place.googlePlaceId === googlePlaceId) ?? null),
    create: (data: Partial<SavedPlaceEntity>) => Object.assign(new SavedPlaceEntity(), data),
    save: (data: SavedPlaceEntity | SavedPlaceEntity[]) => {
      const result = (Array.isArray(data) ? data : [data]).map((place) => {
        place.id ||= randomUUID();
        if (!savedPlaces.some((saved) => saved.id === place.id)) savedPlaces.push(place);
        return place;
      });
      return Promise.resolve(Array.isArray(data) ? result : result[0]);
    },
    remove: (removed: SavedPlaceEntity[]) => {
      for (const place of removed) { const index = savedPlaces.findIndex((saved) => saved.id === place.id); if (index >= 0) savedPlaces.splice(index, 1); }
      return Promise.resolve();
    },
  };
  // Only the persistence ports are substituted. Ownership/conflict checks and boundary serialization remain the real service methods.
  const tripRepository = { findOneBy: () => Promise.resolve(trip), save: () => Promise.resolve(trip) };
  const itemRepository = { find: () => Promise.resolve(items.map((item) => Object.assign(item, { savedPlace: savedPlaces.find((place) => place.id === item.savedPlaceId)! }))) };
  const manager = {
    update: () => Promise.resolve(),
    delete: () => { items = []; return Promise.resolve(); },
    create: (_entity: unknown, data: Partial<ItineraryItemEntity>) => Object.assign(new ItineraryItemEntity(), data, { id: randomUUID() }),
    save: (_entity: unknown, rows: ItineraryItemEntity[]) => { items = rows; return Promise.resolve(rows); },
  };
  // countBy receives TypeORM's In operator; read the concrete identifiers rather than approximating ownership by counts.
  const ownedPlaceRepository = { ...placeRepository, countBy: (query: { id: { value: string[] } }) => Promise.resolve(query.id.value.filter((id) => savedPlaces.some((place) => place.id === id)).length) };
  const identity = { getCurrentUserId: () => trip.ownerId };
  const itineraries = new ItinerariesService(itemRepository as never, ownedPlaceRepository as never, tripRepository as never,
    { transaction: (work: (transaction: typeof manager) => Promise<void>) => work(manager) } as never, identity);
  // Seed only recorded lodging boundaries; do not copy tourism from the user's saved itinerary.
  items = brief.dayLodgings.flatMap((day) => [day.startLodging, day.endLodging].flatMap((lodging, index) => lodging ? [Object.assign(new ItineraryItemEntity(), {
    id: randomUUID(), tripId: trip.id, savedPlaceId: lodging.savedPlaceId, date: day.date, position: index,
    scheduledTime: null, durationMinutes: null, locked: false,
  })] : []));
  const livePlanner = new OpenAiPlannerAdapter(config);
  const planner = { generate: (...args: Parameters<OpenAiPlannerAdapter['generate']>) => {
    tracePlanner('replay', { persistence: 'in_memory', liveProviders: ['OpenAI', 'Google Places', 'Google Routes'], noDatabaseConnection: true });
    return livePlanner.generate(...args);
  } };
  const service = new AiPlanningService(tripRepository as never, placeRepository as never, planner, itineraries,
    identity, { assertAllowed: () => undefined } as never,
    { assertCanGenerateAiPlan: () => Promise.resolve(), recordSuccessfulAiGeneration: () => Promise.resolve() } as never,
    new GooglePlaceSearchAdapter(config), config, new GoogleRoutesAdapter(config));
  const result = await service.generate(trip.id, brief.additionalRequests ? { additionalRequests: brief.additionalRequests } : {});
  console.log(JSON.stringify({ event: 'replay.completed', status: result.status, failureReason: result.failureReason }));
  if (result.status !== AiPlanGenerationStatus.Generated) process.exitCode = 1;
}
void main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.name : 'ReplayFailure');
  process.exitCode = 1;
});
