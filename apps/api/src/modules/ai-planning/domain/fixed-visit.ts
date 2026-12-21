import type { AiPlannerInput, AiPlannerVisit } from './ai-planner.port';

/** Model-written reservation advice is not evidence that the user has a booking. */
export function isFixedVisit(visit: AiPlannerVisit, input: AiPlannerInput): boolean {
  const note = input.places.find((place) => place.id === visit.savedPlaceId)?.note ?? '';
  const confirmation = /확정\s*예약|예약\s*(?:완료|확정|했|된|됨)|confirmed\s+(?:reservation|booking)|\bbooked\b|\bfixed\s+time\b|(?:시간|방문|일정)\s*(?:은|을|이)?\s*고정/i;
  if (confirmation.test(`${visit.description}\n${note}`)) return true;
  // Saved user notes may use shorthand such as "12:00 예약"; generic AI descriptions may not.
  return note.split(/[\n.!?。]/).some((part) => /예약|고정|확정|reservation|booked|fixed time/i.test(part)
    && !/필요|필수|권장|가능|미정|미확정|미완료|취소|안\s*했|않|없|not\s+(?:booked|confirmed)|required|recommended|check|needed/i.test(part));
}
