# AI 여행 플래너 Unknown 매칭·검증 추적 안정화 결과

2026-12-02. 추가 OpenAI/Places/Routes 호출 0회, 운영 DB 연결·저장 0회. 기존 실제 API 기록을 공급자 응답으로 재생했다. 새 실행 generationId를 발급한 실제 생성 테스트가 아니다.

## 1. 핵심 결과

모델·reasoning·프롬프트·AI 최대 호출·Generate/Repair 계약·시간표 보정 알고리즘·식사 시간 범위·Repair 변경 제한·경계·DB 구조는 변경하지 않았다. 이번 단계에 커밋·push는 하지 않았다. 앞선 작업의 변경도 워킹 트리에 함께 남아 있다.

Sol generationId 0fbc1e47-6060-47de-80bf-f9d1a1b0e4da의 전체 23개 실제 검색 후보 풀을 사용했다.

| 요청 | 이전 선택 | 현재 고정 기록 재평가 | 판단 |
| --- | --- | --- | --- |
| 첸수이완 해변, 신베이시 싼즈구 | South Bay Beach, 홍콩 | 매칭 실패 | 주소 말미 홍콩이라는 명시적 국가 근거로 차단. 대만 해변의 실제 운영·경로 오류가 해결됐다는 뜻은 아님 |
| 진즈훙자오러우위안 본점, 루이팡구 | 진펑루러우판, 타이베이 | 매칭 실패 | 같은 문자로 비교되는 다른 식당 이름, 동일성 보조 근거 없음. 실제 요청 식당 후보가 없음 |
| 쑹주위안 양명산점 식사 | Yangmingshan Zhongshan Hall | 매칭 실패 | 전체 6개 후보에 식당의 긍정 근거 없음. 식당/공원/시설 미확인을 정상 동일성으로 승격하지 않음 |
| 단수이 어인부두 | 단수이 라오지에 | 위런마터우 전망대, ChIJqUTyg626QjQRlk_ed2u4Ens | 실제 전체 일정의 사용 ID·거리 가점을 포함한 잠정 선택. 관광 목적에 맞는 부두 관련 시설이나 동일성 Unknown 유지. 사용 ID 집합 없는 단독 선택과 결과가 다를 수 있음 |

네 사례 외 Hobe Fort도 선택되지 않았다. 실제 기록에 primaryType이 없고 시설 목적의 긍정 근거가 부족하기 때문이다. 정상 후보 오거부 위험이며 실제 공급자 확인이 필요하다. 이 후보를 잘못된 장소라고 결론 내리지 않았다. 다른 후보가 정답이라는 라벨도 만들지 않았다.

## 2. 후보 선택 조건과 지리 정보

기존 exact/strong/translation unknown/conflict 명칭 강도 및 순위는 유지한다. 명칭 충돌·명백한 시설 불일치·명시적 국가 충돌은 거부한다. Unknown은 긍정적인 시설 목적 근거가 있어야 잠정 선택하고 PLACE_IDENTITY_UNKNOWN(unknown)과 PLACE_IDENTITY_REQUIRES_REVIEW(review)를 남긴다. 위치·거리·검색 순위로 동일성을 확정하지 않는다. 같은 문자로 비교 가능한 다른 식당은 이름 포함 또는 공유 한자 보조 근거 없이 연결하지 않는다. 공유 한자는 확정 동일성이 아니라 잠정 선택의 보조 근거다.

국가 판별은 countryCode/공급자 country 주소 구성요소 우선, 없으면 주소 말미의 명시적 국가 이름만 사용한다. ICU 지역명의 장·단축 표기를 사용하며 관광지별 별칭 DB는 도입하지 않았다. 한글/한자/영문 주소 차이나 도시명만으로 국가를 추측하지 않는다. 같은 문자로 명시된 행정구 충돌 검사는 유지한다. 구조화된 행정구의 다국어 대응까지 확인한 것은 아니다.

사용자 저장 ID는 검색 동일성 확정과 다른 출처로 처리한다. 국제 시작·종료 경계는 후보 선택 대상이 아니며 기존 값을 유지한다. 명시적 해외 방문 요청의 국가를 허용 범위에 반영한다. 복잡한 자연어 국제 이동의 완전한 해석을 보장하지 않는다.

기존 Places Text Search는 languageCode=ko를 유지한다. 같은 요청의 field mask에 types/addressComponents를 추가하고 표시명 언어를 보존한다. 별도 번역·LLM·Places 재조회는 추가하지 않는다. 동일 ID의 다른 언어 표시명은 현재 응답에 없으므로 만들지 않았다. 요청 횟수는 늘리지 않지만 실제 청구/SKU 영향은 이번 테스트에서 확인하지 않았다. 새 필드 실응답은 모의 응답으로만 검증했고, 과거 기록에 주소 구성요소를 채워 넣지 않았다.

## 3. Preserve 및 실행 상태

한 생성 요청의 내부 ID 맵에 실제 장소·identityEvidence·compatibilityEvidence·AI 검색/사용자 저장 출처를 보존한다. Preserve는 새 검색 없이 이를 복사한다. 시간·설명 변경으로 기존 Unknown이 없어지지 않는다. 실제 교체 시 이전 Google ID와 새 근거를 별도로 기록한다.

고정 Generate 전체 재평가에서 Mini Unknown 8→Preserve 8, Sol 13→Preserve 13으로 유지된다. Sol의 과거 17과 현재 13 차이는 거부 후보 등의 평가 대상 변경이며 동일성 확인 4건으로 세지 않는다. Mini 원래 Repair 이력을 복원한 독립 평가에서는 Unknown 9건이다. 과거 Repair 1건으로 감소했던 추적과 다르다.

평가 결과에 completed/not_executed/failed/interrupted 실행 상태를 추가했다. correction.gate와 각 단계 assessment_status를 분리한다. Repair 게이트 실패 시 후속 물리 검증은 not_executed/correction_gate_failed다. compareAssessments는 이 경우 원래 오류를 unverified로 유지하고 newErrorsKnown=false를 기록한다. completed이면서 같은 물리 근거에서 오류가 없어진 경우만 resolved로 계산한다. 선택 ID/경로 근거 변경은 evidence_changed다.

운영시간 오류에는 실제 Google ID·원요청명·선택명·동일성 상태를, 경로 오류에는 실제 양끝 장소와 각각의 동일성 상태를 추가했다. 미확인 후보의 시간·운영정보를 원래 추천 장소의 확인된 오류로 단정하지 않는다.

## 4. 전체 기록 재평가

| 항목 | Mini | Sol |
| --- | --- | --- |
| 전체 고정 후보 풀(Generate 및 실제 신규 Repair 검색 포함) | 20 | 23 |
| 이전 선택 대비 변경 풀 | 0 | 5 |
| 선택된 풀 | 18 | 19 |
| 선택됐지만 동일성 Unknown인 풀 | 9 | 13 |
| 최초 Generate의 필수 오류 | 11 | 9 |
| 최초 Generate ROUTE_UNKNOWN | 3 | 8 |
| 변경된 이전 ID와 연결된 무효 경로 기록 | 0 | 21 |

21은 중복 재평가·다른 출발시각을 포함한 기존 경로 기록 수이며 고유 구간 수나 해결 오류 수가 아니다. 바뀐 장소 ID나 기록에 없는 출발시각에는 예전 경로를 재사용하지 않고 Unknown으로 남겼다. 특히 타이베이 진펑루러우판까지 101분이라는 기록은 원래 지우펀 식당의 이동 오류 증거가 아니다. 중산당 운영시간도 요청 식당의 운영시간이 아니다. 이 근거가 없어졌다고 해결로 합산하지 않았다.

이전 v24 단일 후보 10건, d6 전체 후보 및 최신19d58 전체 후보 회귀도 통과했다. Caoling, Maokong, Ruifang 및 교통시설 회귀를 유지했다. 기존 테스트의 선택 안정성은 관측 결과이며 정답 라벨 없는 모든 선택이 정상임을 뜻하지 않는다. 한자 부분 공통이나 번역 Unknown으로 남는 다른 장소의 오수락 가능성은 여전히 있다.

실제 과거 Repair는 새 초안에 적용하지 않았다. 원래 Repair 요청의 draft·검증 오류·원래 ID·실제 선택 장소 이력을 복원해 독립 평가했다. Mini 원본 Repair 게이트는 통과하고 물리 오류 6건이 남는다(기존 오류 persistent5/resolved6, 신규 이동 오류1). 동일성 미확인 문제까지 해결됐다는 뜻은 아니다. Sol 원본 Repair는 기존처럼 UNRELATED_VISIT_CHANGED7 + UNJUSTIFIED_PLACE_REPLACEMENT2로 차단된다. 이후 장소 재매칭·물리 검증을 실행하거나 만들어 내지 않았다. 원래 두 물리 오류의 상태는 모두 unverified다.

이번 오프라인 결과는 최종 서비스 저장 성공 결과가 아니다. 실제 새 일정 저장은 없으며 유효 일정 생성 성공률·평균 품질·비용 절감을 주장하지 않는다.

## 5. 식사 검증

실제 Mini의 Shilin Night Market/market + dinner + 식문화 체험, 문화아게이/snack_bar + lunch를 재현했다. 두 경우 기존 필수 끼니 충족을 확정하지 않고 MEAL_SUITABILITY_REQUIRES_REVIEW를 유지한다. 식문화라는 표현만으로 식사를 증명하지 않으며 snack_bar가 충분한 주식 식사를 제공한다는 근거도 기록에 없다. 따라서 식사 충족 정책을 넓히지 않았다. snack_bar는 시설 목적상 음식 시설임을 구분하되 충분한 끼니라는 판정과 분리한다.

모의 명확한 시장 음식/저녁 식사 표현은 인정하고 단순 문화/풍경 관광은 인정하지 않는 회귀를 추가했다. A-Mei 찻집 및 어인부두 일몰 식사 분류는 기존 AI 생성 문제로 남는다. 水灣 BALI와 碧潭점 동일성도 미확인이다.

## 6. 수정 파일·함수

- place-geography.ts: countryCode, placeCountry, requestedCountries, countryConflict
- place-candidate-selection.ts: candidateEligibility, selectPlaceCandidate
- place-compatibility.ts: effectivePlaceType, placeCompatibility
- plan-assessor.ts: assess의 근거 보존·후보/경로 추적
- plan-validation.ts: ResolvedVisit/PlanAssessment, validateResolvedPlan
- assessment-comparison.ts: compareAssessments
- openai-ai-planner.adapter.ts: assess wrapper, correction gate 및 평가 실행 상태
- place-search.port.ts, google-place-search.adapter.ts: 선택적 공급자 언어·주소·유형 메타데이터
- 관련 단위/회귀 테스트와 taipei-model-unknown.json, 제품 기준·변경 기록

테스트 전용 서비스 저장 fixture는 장소 이름 충돌을 가짜 정상 매칭으로 만들지 않도록 요청명과 검색 반환명을 일치시켰다. DB 실패 cleanup 검증 목적은 유지했다. 서버 서비스 저장 동작은 수정하지 않았다.

## 7. 검증과 남은 최소 작업

전체 자동 테스트 523개(API358/infra4/mobile161) 통과. 기존 505개 테스트 유지, 이번18개 추가. 전체 typecheck/lint, API build, git diff --check 통과. 실제 유료 API 0회. API 청구 비용과 실제 새 공급자 응답은 확인하지 않았다.

추가 모델 비교 전에 Hobe Fort의 실제 시설 유형·동일성 및 어인부두 전망대 선택 적합성을 확인하고 정답 라벨을 보강할 필요가 있다. 단순한 시설 유형 일치나 한자 공유가 다른 식당·다른 관광지를 수락하는 한계도 남는다. 추가 언어 표시명/정확 후보 확보는 공급자 호출과 비용 검토가 필요하다. 식사 제공 여부·특별 운영시간도 추가 근거가 필요하다. 이번 단계에서는 새 유료 API 호출이나 정책 완화로 이 빈칸을 채우지 않았다.

## 부록

실제 전체 후보 fixture: apps/api/src/modules/ai-planning/domain/fixtures/taipei-model-unknown.json.
상세 재평가: docs/internal/ai-planner/model-comparison-2026-12-02/unknown-replay.json.
원본 A/B: 같은 디렉터리의 result-a.json/result-b.json. 원본은 변경하지 않았다.

상세 오프라인 재평가 재현: 저장소 루트에서 `pnpm --filter @tripus/api build` 후 `node docs/internal/ai-planner/model-comparison-2026-12-02/replay-unknown.cjs`. 이 도구는 네트워크 클라이언트·DB를 생성하지 않고 기록만 공급하며, 독립 Repair 평가용 원래 ID 복원은 로컬 도구에 한정한다.
