/** Compare like-script name evidence; translated name components are alternatives, not missing tokens. */
const normalize = (s: string) => s.normalize('NFKC').toLowerCase().replace(/[’']/g, '').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
const generic = /^(park|street|old|garden|forest|historic|trail|beach|area|recreation|national|restaurant)$/;
// Facility phrases are separate evidence, not interchangeable aliases. Only a trailing
// descriptor is separated; words inside a proper name (Tea House Museum) are retained.
const facility = /\b(tea house|teahouse|night market|food court|old street|historic trail|national park|ecological park|museum|gallery|park|trail|tunnel|restaurant|cafe|market|beach|garden)$/;
const facilityName = (name: string) => {
  const match = name.match(facility);
  return { kind: match?.[1]?.replace('teahouse', 'tea house') ?? null, core: match ? name.slice(0, match.index).trim() : name };
};
const scripts = [/[a-z]/i, /\p{Script=Han}/u, /\p{Script=Hangul}/u];
const branch = /\b(branch|entrance|exit|terminal|building|annex|gate|wing|north|south|east|west|main store)\b|본점|분점|지점|입구|정문|후문|東口|西口|南口|北口|本店|分店/i;
export function placeNameEvidence(requested: string, candidate: string, address: string | null = null) {
  const requestName = normalize(requested), candidateName = normalize(candidate), actualAddress = normalize(address ?? '');
  const qualifiers = [...requested.matchAll(/[（(]([^()（）]+)[）)]/g)].map((m) => m[1]!).filter((s) => branch.test(s));
  const qualifierConflict = qualifiers.some((q) => !normalize(`${candidate} ${address ?? ''}`).includes(normalize(q)));
  const comparisons = scripts.flatMap((script) => {
    const tokens = requestName.split(' ').filter((w) => w.length > 1 && script.test(w));
    if (!tokens.length || !script.test(candidateName)) return [];
    // A short embedded acronym (for example AI 추천 장소) is not a translated name.
    if (script === scripts[0] && /[\p{Script=Han}\p{Script=Hangul}]/u.test(requestName) && tokens.join('').length < 3) return [];
    const comparableRequest = tokens.join(' ');
    const comparableCandidate = candidateName.split(' ').filter((w) => script.test(w)).join(' ');
    const requestFacility = script === scripts[0] ? facilityName(comparableRequest) : { kind: null, core: comparableRequest };
    const candidateFacility = script === scripts[0] ? facilityName(comparableCandidate) : { kind: null, core: comparableCandidate };
    const facilityConflict = Boolean(requestFacility.kind && candidateFacility.kind && requestFacility.kind !== candidateFacility.kind);
    const distinctive = requestFacility.core.split(' ').filter((w) => w && !generic.test(w));
    const candidateWords = comparableCandidate.split(' ');
    const matchesWord = (text: string, word: string) => script === scripts[0] ? text.split(' ').includes(word) : text.includes(word);
    const matching = distinctive.filter((w) => script === scripts[0] ? candidateWords.includes(w) : candidateName.includes(w));
    const coverage = distinctive.length ? matching.length / distinctive.length : 0;
    // Hangul/Han spacing is presentation, not a change of POI or branch identity.
    const exact = comparableRequest === comparableCandidate || (script !== scripts[0]
      && comparableRequest.replace(/\s/g, '') === comparableCandidate.replace(/\s/g, ''));
    const addressMatch = distinctive.length > 0 && distinctive.every((w) => matchesWord(actualAddress, w));
    return [{ tokens, facility: requestFacility.kind, candidateFacility: candidateFacility.kind, facilityConflict, distinctive, numerator: matching.length, denominator: distinctive.length, coverage, exact, addressMatch,
      matches: !facilityConflict && (exact || (distinctive.length > 0 && coverage >= 0.6) || addressMatch) }];
  });
  const latinComparison = comparisons.find((c) => c.tokens.some((t) => /[a-z]/i.test(t)));
  const facilityConflict = comparisons.some((c) => c.facilityConflict);
  const accepted = !qualifierConflict && !facilityConflict && (requestName === candidateName || !latinComparison || comparisons.some((c) => c.matches));
  const confirmed = accepted && (requestName === candidateName || comparisons.some((c) => c.matches));
  const strength = !accepted ? 0 : requestName === candidateName || comparisons.some((c) => c.exact && c.matches) ? 3 : confirmed ? 2 : 1;
  return { accepted, strength, status: !accepted ? 'mismatch' : confirmed ? 'confirmed' : 'unknown', reason: facilityConflict ? 'facility_name_conflict' : qualifierConflict ? 'branch_qualifier_not_confirmed' : accepted ? confirmed ? 'comparable_name_evidence' : 'translation_unknown' : 'insufficient_distinctive_name_coverage',
    requestName, candidateName, sameScript: comparisons.length > 0, qualifiers, comparisons };
}
