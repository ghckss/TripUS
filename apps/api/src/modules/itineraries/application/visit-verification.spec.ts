import contracts from '../../../../../../packages/contracts/openapi.json';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { describe, expect, it, vi } from 'vitest';
import type { DataSource, Repository } from 'typeorm';
import fixture from '../../ai-planning/domain/fixtures/visit-verification-b.json';
import { visitVerification } from '../../ai-planning/application/visit-verification';
import type { PlanAssessment } from '../../ai-planning/domain/plan-validation';
import { bindVerification, readVerification, verificationKey, type VisitVerification } from '../domain/visit-verification';
import { ItineraryItemEntity, ItinerarySource } from '../domain/entities/itinerary-item.entity';
import { ItineraryItemResponseDto, ReplaceItineraryItemDto } from './dto/itinerary.dto';
import { ItinerariesService } from './itineraries.service';
import type { SavedPlaceEntity } from '../../places/domain/entities/saved-place.entity';
import type { TripEntity } from '../../trips/domain/entities/trip.entity';
import { AddVisitVerification1794787200000 } from '../../../database/migrations/1794787200000-add-visit-verification';

const now = '2026-12-02T12:00:00.000Z';
const assessment = fixture.assessment as unknown as PlanAssessment;
const place = fixture.places[0]!;
const snapshot: VisitVerification = { schemaVersion: 1, identityStatus: 'unconfirmed', purposeStatus: 'compatible', provenance: 'ai_search', reasonCodes: ['PLACE_IDENTITY_UNKNOWN'], assessedAt: now };
function setup() {
  let stored: ItineraryItemEntity[] = [];
  const places = fixture.places as unknown as SavedPlaceEntity[];
  const items = { find: vi.fn(() => Promise.resolve(structuredClone(stored).map((i) => ({ ...i, savedPlace: places.find((p) => p.id === i.savedPlaceId)! })))) };
  const trip = { id: 'trip', startDate: '2026-11-03', endDate: '2026-11-07', active: true, startPoint: null, endPoint: null };
  const manager = { find: items.find, query: vi.fn().mockResolvedValue([]), update: vi.fn(), delete: vi.fn((_entity: unknown, scope: { id: { value: string[] } }) => { stored = stored.filter((i) => !scope.id.value.includes(i.id)); return Promise.resolve(); }),
    create: vi.fn((_entity: unknown, value: ItineraryItemEntity) => ({ ...value, id: value.id ?? `item-${value.savedPlaceId}` })), save: vi.fn((_entity: unknown, value: ItineraryItemEntity[]) => { stored = [...stored.filter((old) => !value.some((next) => next.id === old.id)), ...structuredClone(value)]; return Promise.resolve(value); }) };
  const repos = { find: vi.fn().mockResolvedValue(places), countBy: vi.fn((q: { id: { value: string[] } }) => Promise.resolve(q.id.value.length)) };
  const dataSource = { transaction: async (fn: (m: typeof manager) => Promise<void>) => { const before = structuredClone(stored); try { await fn(manager); } catch (error) { stored = before; throw error; } } };
  const create = () => new ItinerariesService(items as unknown as Repository<ItineraryItemEntity>, repos as unknown as Repository<SavedPlaceEntity>, { findOneBy: vi.fn().mockResolvedValue(trip) } as unknown as Repository<TripEntity>, dataSource as unknown as DataSource, { getCurrentUserId: () => 'user' });
  return { create, items, stored: () => stored, places, manager };
}
const placements = () => fixture.days.flatMap((d) => d.visits.map((v, i) => ({ savedPlaceId: fixture.places[fixture.days.flatMap((day) => day.visits).indexOf(v)]!.id, date: d.date, position: i, scheduledTime: v.startTime, durationMinutes: v.durationMinutes, activitySummary: v.description })));

describe('persisted visit verification, recorded selected Repair', () => {
  it('round-trips 20 visits including all 13 unknown identities through a new service and both DTO paths', async () => {
    const memory = setup(), input = placements();
    const trusted = new Map(input.map((v, i) => {
      const resolved = assessment.resolvedVisits[i]!;
      return [verificationKey(v), bindVerification(visitVerification(resolved, assessment.issues, now)!, fixture.places[i]!, v.activitySummary)] as const;
    }));
    const result = await memory.create().replace('trip', input, ItinerarySource.Ai, [], trusted);
    expect(result.status).toBe('updated');
    const reloaded = await memory.create().get('trip');
    expect(reloaded.items).toHaveLength(20);
    expect(reloaded.items.filter((i) => i.verification?.identityStatus === 'unconfirmed')).toHaveLength(13);
    expect(reloaded.items.map((i) => i.verification)).toEqual(result.itinerary.items.map((i) => i.verification));
    for (const entity of memory.stored()) {
      const hydrated = { ...entity, savedPlace: memory.places.find((p) => p.id === entity.savedPlaceId)! };
      expect(ItineraryItemResponseDto.fromEntity(hydrated).verification).toEqual(reloaded.items.find((i) => i.savedPlaceId === entity.savedPlaceId)!.verification);
      expect(JSON.stringify(ItineraryItemResponseDto.fromEntity(hydrated))).not.toContain('subjectHash');
    }
    // No raw provider response or user requests are in stored verification.
    expect(Object.keys(memory.stored()[0]!.verification!)).toEqual(expect.arrayContaining(['schemaVersion', 'identityStatus', 'purposeStatus', 'provenance', 'reasonCodes', 'assessedAt']));
    expect(JSON.stringify(memory.stored()[0]!.verification)).not.toContain('addressComponents');
  });
  it('ignores client-forged snapshots while retaining same-place time/order edits; invalidates purpose and date copies', async () => {
    const m = setup(), v = placements()[0]!, bound = bindVerification(snapshot, place, v.activitySummary);
    await m.create().replace('trip', [v], ItinerarySource.Ai, [], new Map([[verificationKey(v), bound]]));
    const edited = { ...v, position: 1, scheduledTime: '18:00', verification: { ...bound, identityStatus: 'confirmed' } };
    const same = await m.create().replace('trip', [edited]);
    expect(same.itinerary.items[0]!.verification?.identityStatus).toBe('unconfirmed');
    const changed = await m.create().replace('trip', [{ ...edited, activitySummary: 'different purpose' }]);
    expect(changed.itinerary.items[0]!.verification).toBeNull();
    const forged = await m.create().replace('trip', [{ ...edited, date: '2026-11-04' }]);
    expect(forged.itinerary.items[0]!.verification).toBeNull();
  });
  it('does not transfer an old snapshot to a replaced place, duplicate visit or regenerated day', async () => {
    const m = setup(), v = placements()[0]!, bound = bindVerification(snapshot, place, v.activitySummary);
    await m.create().replace('trip', [v], ItinerarySource.Ai, [], new Map([[verificationKey(v), bound]]));
    const other = { ...v, savedPlaceId: fixture.places[1]!.id };
    expect((await m.create().replace('trip', [other])).itinerary.items[0]!.verification).toMatchObject({ identityStatus: 'user_selected', provenance: 'user_saved', purposeStatus: 'not_assessed' });
    await m.create().replace('trip', [v], ItinerarySource.Ai, [], new Map([[verificationKey(v), bound]]));
    expect((await m.create().replace('trip', [v, { ...v, position: 1 }])).conflicts).toEqual(['AMBIGUOUS_VISIT_IDENTITY']);
    expect((await m.create().get('trip')).items[0]!.verification).toEqual(snapshot);
    await m.create().replaceDay('trip', v.date, [v], ItinerarySource.Ai, [], new Map());
    expect((await m.create().get('trip')).items[0]!.verification).toBeNull();
  });
  it('uses only the supplied chosen assessment and represents user-saved provenance without certifying it', () => {
    const original = assessment.resolvedVisits[0]!;
    const user = visitVerification({ ...original, provenance: 'user_saved' }, [], now)!;
    expect(user.identityStatus).toBe('user_selected');
    const draft = visitVerification({ ...original, identityEvidence: undefined }, [], now)!;
    expect(draft.identityStatus).toBe('unconfirmed');
    expect(readVerification(bindVerification(draft, place, 'draft'), place, 'draft')?.identityStatus).toBe('unconfirmed');
  });
  it('invalidates on mutable saved-place changes, unknown schemas and lodgings; never returns bindings or unlisted reasons', () => {
    const bound = bindVerification({ ...snapshot, reasonCodes: ['PLACE_IDENTITY_UNKNOWN', 'raw private text'] }, place, 'walk');
    expect(readVerification(bound, place, 'walk')?.reasonCodes).toEqual(['PLACE_IDENTITY_UNKNOWN']);
    expect(readVerification(bound, { ...place, googlePlaceId: 'other' }, 'walk')).toBeNull();
    expect(readVerification(bound, { ...place, name: 'changed' }, 'walk')).toBeNull();
    expect(readVerification(bound, { ...place, tag: 'lodging' }, 'walk')).toBeNull();
    expect(readVerification({ ...bound, schemaVersion: 2 } as never, place, 'walk')).toBeNull();
    expect(readVerification(null, place, 'walk')).toBeNull();
  });
  it('hides the snapshot while a saved place changes and reuses the original assessment after exact restoration', async () => {
    const m = setup(), v = placements()[0]!, bound = bindVerification(snapshot, m.places[0]!, v.activitySummary);
    await m.create().replace('trip', [v], ItinerarySource.Ai, [], new Map([[verificationKey(v), bound]]));
    const original = structuredClone(m.places[0]!);
    Object.assign(m.places[0]!, { name: 'Different place B', googlePlaceId: 'different-id' });
    expect((await m.create().get('trip')).items[0]!.verification).toBeNull();
    expect(m.stored()[0]!.verification).toEqual(bound);
    Object.assign(m.places[0]!, original);
    const restored = (await m.create().get('trip')).items[0]!.verification;
    expect(restored).toEqual(snapshot);
    expect(restored?.assessedAt).toBe(now);
  });
  it.each(['replace', 'replaceDay'] as const)('preserves all old snapshots when %s fails after a partial insert inside the transaction', async (operation) => {
    const m = setup(), input = placements().slice(0, 2);
    const trusted = new Map(input.map((v, i) => [verificationKey(v), bindVerification(snapshot, m.places[i]!, v.activitySummary)]));
    await m.create().replace('trip', input, ItinerarySource.Ai, [], trusted);
    const before = structuredClone(m.stored());
    m.manager.save.mockImplementationOnce((_entity, values) => {
      m.stored().push(structuredClone(values[0]!));
      throw new Error('simulated storage failure after first insert');
    });
    const changed = input.map((v) => ({ ...v, scheduledTime: '18:00' }));
    const replacement = new Map(changed.map((v, i) => [verificationKey(v), bindVerification({ ...snapshot, assessedAt: '2026-12-03T12:00:00.000Z' }, m.places[i]!, v.activitySummary)]));
    const service = m.create();
    const attempt = operation === 'replace'
      ? service.replace('trip', changed, ItinerarySource.Ai, [], replacement)
      : service.replaceDay('trip', input[0]!.date, changed, ItinerarySource.Ai, [], replacement);
    await expect(attempt).rejects.toThrow('simulated storage failure');
    expect(m.stored()).toEqual(before);
    expect((await m.create().get('trip')).items.map((i) => i.verification?.assessedAt)).toEqual([now, now]);
  });
  it('public update schema rejects injected verification and response schema exposes only the public snapshot', async () => {
    const dto = plainToInstance(ReplaceItineraryItemDto, { savedPlaceId: '20000000-0000-4000-8000-000000000001', date: '2026-11-03', position: 0, verification: snapshot });
    const errors = await validate(dto, { whitelist: true, forbidNonWhitelisted: true });
    expect(errors.some((e) => e.property === 'verification')).toBe(true);
    expect(contracts.components.schemas.ReplaceItineraryItemDto.properties).not.toHaveProperty('verification');
    expect(contracts.components.schemas.ItineraryItemResponseDto.properties).toHaveProperty('verification');
    expect(contracts.components.schemas.VisitVerificationDto.properties).not.toHaveProperty('subjectHash');
    expect(contracts.components.schemas.VisitVerificationDto.properties).not.toHaveProperty('purposeHash');
  });
  it('migration adds only a nullable column without data backfill and can be reverted', async () => {
    const query = vi.fn<(sql: string) => Promise<void>>().mockResolvedValue(undefined), migration = new AddVisitVerification1794787200000();
    await migration.up({ query } as never); await migration.down({ query } as never);
    expect(query.mock.calls.map((c) => c[0])).toEqual(['ALTER TABLE "itinerary_items" ADD "verification" jsonb', 'ALTER TABLE "itinerary_items" DROP COLUMN "verification"']);
  });
});
