import { VERIFICATION_REASONS, type VisitVerification } from '../../itineraries/domain/visit-verification';
import type { PlanIssue, ResolvedVisit } from '../domain/plan-validation';

export function visitVerification(resolved: ResolvedVisit | undefined, issues: PlanIssue[], assessedAt: string): VisitVerification | null {
  if (!resolved?.place) return null;
  const relevant = issues.filter((i) => i.date === resolved.date && i.visitIndex === resolved.visitIndex);
  const userSelected = resolved.provenance === 'user_saved';
  const reasonCodes = [...new Set(relevant.map((i) => i.issue).filter((code) => (VERIFICATION_REASONS as readonly string[]).includes(code)))];
  return { schemaVersion: 1,
    identityStatus: userSelected ? 'user_selected' : resolved.identityEvidence?.status === 'confirmed' ? 'confirmed' : 'unconfirmed',
    purposeStatus: resolved.compatibilityEvidence?.status === 'compatible' && !reasonCodes.includes('MEAL_SUITABILITY_REQUIRES_REVIEW') ? 'compatible' : 'unknown',
    provenance: userSelected ? 'user_saved' : 'ai_search', reasonCodes, assessedAt };
}
