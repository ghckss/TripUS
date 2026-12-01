export function isGenericActivityName(name: string): boolean {
  const normalized = name.trim().replace(/\s+/g, ' ');
  const endsWithActivity = /(?:픽업|수령|구매|구입|식사|아침|점심|저녁|산책|휴식|준비|자유\s*시간|체크인|체크아웃|짐\s*(?:보관|수령)|이동|환승|탑승|하차|둘러보기|구경)(?:\s*[·.!?…]*)$/u.test(normalized);
  const genericSubjectWithAction = /(?:편의점|도시락|기념품|간식|야식|주변|자유\s*시간|짐|호텔).*(?:픽업|수령|구매|구입|식사|산책|휴식|준비|체크인|체크아웃|보관|이동|둘러보기|구경)/u.test(normalized);
  return endsWithActivity || genericSubjectWithAction;
}

