import type { PlanAssessment, PlanIssue } from './plan-validation';

/** An error losing its original POI/route evidence is not a repaired error. */
export function compareAssessments(before: PlanAssessment, after: PlanAssessment) {
  const execution = after.execution?.status ?? 'completed';
  if (execution !== 'completed' || (before.execution && before.execution.status !== 'completed')) return {
    comparisonStatus: execution !== 'completed' ? execution : 'unverified', newErrorsKnown: false,
    original: before.issues.filter((i) => i.severity === 'error').map((issue) => ({ issue, status: 'unverified', visitId: before.resolvedVisits.find((r) => r.date === issue.date && r.visitIndex === issue.visitIndex)?.visitId ?? null })),
    newErrors: [] as PlanIssue[],
  };
  const locate = (a: PlanAssessment, i: PlanIssue) => a.resolvedVisits.find((r) => r.date === i.date && r.visitIndex === i.visitIndex);
  const anchor = (a: PlanAssessment, i: PlanIssue) => {
    const r = locate(a, i);
    return `${i.date}:${r?.visitId ?? i.visitIndex ?? 'day'}:${i.issue}:${JSON.stringify(i.evidence?.mealType ?? '')}`;
  };
  const evidence = (a: PlanAssessment, i: PlanIssue) => JSON.stringify({
    place: locate(a, i)?.place?.googlePlaceId ?? null,
    origin: (i.evidence?.origin as { googlePlaceId?: string } | undefined)?.googlePlaceId ?? null,
    destination: (i.evidence?.destination as { googlePlaceId?: string } | undefined)?.googlePlaceId ?? null,
  });
  const original = before.issues.filter((i) => i.severity === 'error').map((issue) => {
    const r = locate(before, issue);
    const corresponding = after.resolvedVisits.find((x) => r?.visitId ? x.visitId === r.visitId : x.date === issue.date && x.visitIndex === issue.visitIndex);
    const next = after.issues.find((i) => i.severity === 'error' && anchor(after, i) === anchor(before, issue));
    const placeChanged = r && (!corresponding || r.place?.googlePlaceId !== corresponding.place?.googlePlaceId);
    const destinationId = (issue.evidence?.destination as { googlePlaceId?: string } | undefined)?.googlePlaceId;
    const leg = after.routeLegs?.find((l) => l.date === (corresponding?.date ?? issue.date) && (corresponding ? l.visitIndex === corresponding.visitIndex : l.destinationGooglePlaceId === destinationId));
    const originId = (issue.evidence?.origin as { googlePlaceId?: string } | undefined)?.googlePlaceId;
    const routeChanged = (next && evidence(before, issue) !== evidence(after, next)) || (issue.issue === 'INSUFFICIENT_TRAVEL_TIME' && leg && (leg.originGooglePlaceId !== originId || leg.destinationGooglePlaceId !== destinationId));
    const unknown = after.issues.some((i) => i.severity === 'unknown' && i.date === corresponding?.date && i.visitIndex === corresponding?.visitIndex
      && ((issue.issue === 'OUTSIDE_OPENING_HOURS' && i.issue === 'OPENING_HOURS_UNKNOWN') || (issue.issue === 'INSUFFICIENT_TRAVEL_TIME' && i.issue === 'ROUTE_UNKNOWN')));
    const status = placeChanged || routeChanged ? 'evidence_changed' : next ? 'persistent' : unknown ? 'unverified' : 'resolved';
    return { issue, status, visitId: r?.visitId ?? null };
  });
  const newErrors = after.issues.filter((i) => i.severity === 'error' && !before.issues.some((old) => old.severity === 'error' && anchor(before, old) === anchor(after, i) && evidence(before, old) === evidence(after, i)));
  return { comparisonStatus: 'completed', newErrorsKnown: true, original, newErrors };
}
