export type RequestedDailyTimeWindow = { startTime: string; endTime: string };

function meridiemHour(value: number, meridiem?: string): number {
  if (meridiem === '오후' && value < 12) return value + 12;
  if (meridiem === '오전' && value === 12) return 0;
  return value;
}

/** Extract only an unambiguous trip-wide activity range, such as `매일 14~18시 관광`. */
export function requestedDailyTimeWindow(additionalRequests: string | null): RequestedDailyTimeWindow | undefined {
  if (!additionalRequests) return undefined;
  // Only promote an unambiguous trip-wide activity window. Other time requests stay in free text.
  if (!/(매일|모든\s*(?:날짜|날|여행일)|여행\s*(?:기간\s*)?(?:내내|전체))/.test(additionalRequests)
    || /(?:\d+\s*일차|\d+월|\d+일|첫날|마지막\s*날|둘째\s*날|내일|오늘|[월화수목금토일]요일|점심|저녁|아침|식사|방문|예약|피하|피해|제외|금지|빼고|말고|불가|하지\s*마|하지\s*않|아닌|아니|말아|이외|외에는|외의)/.test(additionalRequests)
    || !/(여행|관광|활동|일정)/.test(additionalRequests)) return undefined;
  const match = additionalRequests.match(/(오전|오후)?\s*(\d{1,2})(?::([0-5]\d))?\s*시?\s*(?:~|〜|–|—|-|부터)\s*(오전|오후)?\s*(\d{1,2})(?::([0-5]\d))?\s*시(?:까지)?/);
  if (!match || /(?:~|〜|–|—|-|부터)/.test(additionalRequests.slice((match.index ?? 0) + match[0].length))) return undefined;
  const prefix = additionalRequests.slice(0, match.index).replace(/(?:매일|모든\s*(?:날짜|날|여행일)|여행\s*(?:기간\s*)?(?:내내|전체)|여행|관광|활동|일정|시간|가능|은|는|을|를|에|만|[:：,\s])/g, '');
  const suffix = additionalRequests.slice((match.index ?? 0) + match[0].length)
    .replace(/(?:사이에만|사이|동안|이내|까지|부터|여행|관광|활동|일정|가능|시간|구성|하고\s*싶어요|원해요|합니다|하세요|해주세요|해\s*주세요|해요|으로|은|는|을|를|에|만|[.!。,\s])/g, '');
  if (prefix.length > 0 || suffix.length > 0) return undefined;
  const startHour = meridiemHour(Number(match[2]), match[1]);
  const endHour = meridiemHour(Number(match[5]), match[4] ?? match[1]);
  const startMinute = Number(match[3] ?? 0);
  const endMinute = Number(match[6] ?? 0);
  if (startHour > 23 || endHour > 23) return undefined;
  const start = startHour * 60 + startMinute;
  const end = endHour * 60 + endMinute;
  if (start >= end) return undefined;
  const hhmm = (minutes: number) => `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;
  return { startTime: hhmm(start), endTime: hhmm(end) };
}
