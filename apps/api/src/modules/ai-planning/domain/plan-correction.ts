import { z } from 'zod';
import { createAiPlanSchema } from './ai-plan-schema';
import type { AiPlannerInput, AiPlannerOutput, AiPlannerVisit } from './ai-planner.port';
import type { PlanAssessment, PlanIssue, PlanValidationContext } from './plan-validation';
import { isFixedVisit } from './fixed-visit';

export function createCorrectionSchema(input: AiPlannerInput, ids: string[]) {
  const schema = createAiPlanSchema(input.places.map((p) => p.id), input.days.map((d) => d.date));
  return schema.extend({ days: z.array(schema.shape.days.element.extend({ visits: z.array(schema.shape.days.element.shape.visits.element.extend({
    sourceVisitId: z.enum(ids as [string, ...string[]]).nullable(),
    placeAction: z.enum(['preserve', 'replace', 'new']),
    requestEvidence: z.string().max(500).nullable(),
  })) })) });
}
export type CorrectionVisit = AiPlannerVisit & { sourceVisitId: string | null; placeAction: 'preserve' | 'replace' | 'new'; requestEvidence: string | null };

/** IDs exist only for the correction request; Generate and persisted visits keep their existing schema. */
export function interpretCorrection(raw: AiPlannerOutput, draft: AiPlannerOutput, assessment: PlanAssessment, input: AiPlannerInput) {
  const issues: PlanIssue[] = [], identities: NonNullable<PlanValidationContext['identities']> = [];
  const original = new Map(assessment.resolvedVisits.filter((r) => r.visitId).map((r) => [r.visitId!, {
    ...r, visit: draft.days.find((d) => d.date === r.date)!.visits[r.visitIndex]!,
  }]));
  const affected = (id: string) => {
    const r = original.get(id)!;
    return assessment.issues.some((i) => i.severity !== 'unknown' && i.date === r.date && (i.visitIndex === undefined || i.visitIndex === r.visitIndex));
  };
  const seen = new Set<string>();
  const days = raw.days.map((day) => ({ date: day.date, visits: day.visits.map((item, visitIndex) => {
    const { sourceVisitId, placeAction, requestEvidence, ...visit } = item as CorrectionVisit;
    const previous = sourceVisitId ? original.get(sourceVisitId) : undefined;
    const semantic = Boolean(requestEvidence?.trim() && input.additionalRequests?.includes(requestEvidence.trim()));
    const add = (issue: string) => issues.push({ issue, severity: 'error', date: day.date, visitIndex });
    if ((placeAction !== 'new' && !previous) || (placeAction === 'new' && sourceVisitId) || (sourceVisitId && seen.has(sourceVisitId))) add('INVALID_VISIT_IDENTITY');
    if (sourceVisitId) seen.add(sourceVisitId);
    if (previous) {
      const changed = day.date !== previous.date || visit.startTime !== previous.visit.startTime || visit.durationMinutes !== previous.visit.durationMinutes || visit.mealType !== previous.visit.mealType || placeAction === 'replace';
      // Only endpoints of a known infeasible leg may be replaced to reduce its travel burden.
      const routeAffected = assessment.issues.some((i) => i.issue === 'INSUFFICIENT_TRAVEL_TIME' && i.severity === 'error' && i.date === previous.date
        && (i.visitIndex === previous.visitIndex || i.visitIndex === previous.visitIndex + 1));
      // Replacing an adjacent POI changes the leg even when the failed old match had no route.
      // Only its neighbour's start time may move; the whole corrected plan is assessed again.
      const adjacentReplacement = placeAction === 'preserve' && day.date === previous.date
        && visit.durationMinutes === previous.visit.durationMinutes && visit.mealType === previous.visit.mealType
        && [day.visits[visitIndex - 1], day.visits[visitIndex + 1]].some((neighbour) => {
          const correction = neighbour as CorrectionVisit | undefined;
          const old = correction?.sourceVisitId ? original.get(correction.sourceVisitId) : undefined;
          return correction?.placeAction === 'replace' && old?.date === previous.date && Math.abs(old.visitIndex - previous.visitIndex) === 1;
        });
      if (changed && !affected(sourceVisitId!) && !routeAffected && !adjacentReplacement && !semantic) add('UNRELATED_VISIT_CHANGED');
      if (isFixedVisit(previous.visit, input) && (day.date !== previous.date || visit.startTime !== previous.visit.startTime || visit.durationMinutes !== previous.visit.durationMinutes || placeAction !== 'preserve')) add('FIXED_VISIT_CHANGED');
      if (placeAction === 'replace' && previous.visit.savedPlaceId && visit.savedPlaceId === previous.visit.savedPlaceId) add('INVALID_PLACE_REPLACEMENT');
      if (placeAction === 'preserve') {
        if (visit.savedPlaceId !== previous.visit.savedPlaceId) add('INVALID_VISIT_IDENTITY');
        // Spelling, region, description and schedule edits never change the physical POI.
        visit.placeName = previous.visit.placeName;
        visit.regionName = previous.visit.regionName;
        if (!affected(sourceVisitId!) && !semantic) visit.description = previous.visit.description;
        if (visit.mealType !== previous.visit.mealType && !affected(sourceVisitId!) && !semantic) add('VISIT_PURPOSE_CHANGED');
      } else if (!semantic && !routeAffected && !assessment.issues.some((i) => i.date === previous.date && i.visitIndex === previous.visitIndex && /PLACE_MATCH|DUPLICATE|OPENING_HOURS|MEAL_|VISIT_POINT/.test(i.issue))) add('UNJUSTIFIED_PLACE_REPLACEMENT');
    } else if (!semantic && !assessment.issues.some((i) => i.date === day.date && i.severity !== 'unknown')) add('UNRELATED_VISIT_CHANGED');
    identities.push({ date: day.date, visitIndex, sourceVisitId, action: placeAction });
    return visit;
  }) }));
  for (const [id, r] of original) if (!seen.has(id)) {
    const fixed = isFixedVisit(r.visit, input);
    if (fixed || !affected(id)) issues.push({ issue: fixed ? 'FIXED_VISIT_REMOVED' : 'UNRELATED_VISIT_REMOVED', severity: 'error', date: r.date, visitIndex: r.visitIndex });
  }
  return { plan: { days }, identities, issues };
}
