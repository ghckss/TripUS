import { createHash } from 'node:crypto';

/** Identity/purpose evidence only. This never certifies hours, routes or safety. */
export interface VisitVerification {
  schemaVersion: 1;
  identityStatus: 'confirmed' | 'unconfirmed' | 'user_selected' | 'not_assessed';
  purposeStatus: 'compatible' | 'unknown' | 'not_assessed';
  provenance: 'ai_search' | 'user_saved';
  reasonCodes: string[];
  assessedAt: string;
}
export interface BoundVisitVerification extends VisitVerification {
  subjectHash: string;
  purposeHash: string;
}
export interface VerificationSubject {
  id: string;
  googlePlaceId?: string | null;
  name: string;
  address?: string | null;
  latitude?: number | null;
  longitude?: number | null;
  tag?: string;
  isPrimaryLodging?: boolean;
}
const hash = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const subjectHash = (p: VerificationSubject) => hash([p.id, p.googlePlaceId ?? null, p.name, p.address ?? null, p.latitude ?? null, p.longitude ?? null, p.tag ?? null, p.isPrimaryLodging ?? false]);
export const verificationKey = (item: { savedPlaceId: string; date: string | null; position: number | null }) => JSON.stringify([item.savedPlaceId, item.date, item.position]);
export const VERIFICATION_REASONS = ['PLACE_IDENTITY_UNKNOWN', 'PLACE_IDENTITY_REQUIRES_REVIEW', 'PLACE_COMPATIBILITY_UNKNOWN', 'MEAL_SUITABILITY_REQUIRES_REVIEW'] as const;
export function bindVerification(value: VisitVerification, place: VerificationSubject, purpose: string | null | undefined): BoundVisitVerification {
  return { ...value, subjectHash: subjectHash(place), purposeHash: hash(purpose ?? null) };
}
/** Whitelist public fields and invalidate stale snapshots after a place or purpose edit. */
export function readVerification(value: BoundVisitVerification | null | undefined, place: VerificationSubject, purpose: string | null | undefined): VisitVerification | null {
  if (!value || value.schemaVersion !== 1 || (place.isPrimaryLodging || place.tag === 'lodging') || value.subjectHash !== subjectHash(place) || value.purposeHash !== hash(purpose ?? null)) return null;
  if (!['confirmed', 'unconfirmed', 'user_selected', 'not_assessed'].includes(value.identityStatus)
    || !['compatible', 'unknown', 'not_assessed'].includes(value.purposeStatus)
    || !['ai_search', 'user_saved'].includes(value.provenance) || !Array.isArray(value.reasonCodes)
    || !Number.isFinite(Date.parse(value.assessedAt))) return null;
  return { schemaVersion: 1, identityStatus: value.identityStatus, purposeStatus: value.purposeStatus, provenance: value.provenance,
    reasonCodes: value.reasonCodes.filter((code) => (VERIFICATION_REASONS as readonly string[]).includes(code)), assessedAt: value.assessedAt };
}
