# AI 장소 매칭 이후 검증과 제한된 수정

> v24 구현·시험 시점의 기록이다. 이후 장소 식별 및 시간 보정 변경은 `stable-identity-2026-12-02.md`를 따른다.

## 처리 흐름

이전에는 OpenAI 어댑터 내부에서 Generate → Review를 끝낸 뒤 서비스가 장소를 검색하고 저장했다. 이제 서비스가 요청별 PlanAssessor를 만들어 어댑터의 assess 콜백으로 제공한다. 어댑터는 Generate의 기존 형식·날짜·시각 검증 후 실제 장소 매칭·운영시간·식사·경로 검증을 기다린다. error 또는 review가 있으면 Repair를 한 번 실행한다. 오류가 없고 추가 요청이 있으면 의미적 Review를 한 번 실행하고, 둘 다 없으면 추가 AI 호출을 생략한다. Repair/Review 출력도 기존 형식 검증과 같은 assess 콜백을 통과해야 한다.

유효한 초안만 fallback 가능하며 둘 다 필수 오류가 있으면 저장하지 않는다. 수정되지 않은 날짜는 추가 요청이 없는 객관 오류 수정에서 그대로 유지하도록 검사한다. 여러 날짜에 걸친 자연어 요청은 원문을 AI에 전달해 관련 날짜를 함께 수정할 수 있게 한다. 자연어 준수 여부를 서버가 확정적으로 보증하지는 않는다.

서비스는 선택된 결과를 저장 직전에 다시 검증한다. 동일한 days는 평가 캐시로 재사용하며 장소 매칭이 완료되기 전 새 추천 장소를 DB에 쓰지 않는다. materializeVisits는 검증한 후보만 사용하고 새 검색이나 임의 후보 교체를 수행하지 않는다. 순서 정렬 후에도 원 방문과 후보의 인덱스 연결을 유지한다.

## 오류와 확인 범위

PlanIssue는 issue, severity(error/review/unknown), date, visitIndex, evidence로 구성한다. 기존 AiPlannerError('invalid_output') 실패 규약을 유지한다.

| 코드 | 의미 |
|---|---|
| DUPLICATE_RESOLVED_PLACE | 같은 날짜의 새 추천이 같은 Google ID에 연결됨 |
| REVISIT_REQUIRES_REVIEW | 반복 저장 참조 또는 사용자 재방문 요청으로 의도 확인 필요 |
| PLACE_MATCH_FAILED | 검색 실패 또는 결과 없음 |
| PLACE_MATCH_MISMATCH | 행정구역 또는 명백하게 맞지 않는 시설 유형 |
| VISIT_POINT_REQUIRES_REVIEW | 넓은 국립공원의 세부 지점 확인 필요 |
| OUTSIDE_OPENING_HOURS | 정규 운영 구간 안에 방문 전체가 들어가지 않음 |
| OPENING_HOURS_UNKNOWN | 운영시간 정보 없음 또는 불완전한 구간 |
| MEAL_PURPOSE_MISMATCH | 부두·공원 등 비식사 유형에서 식사 설명 없이 식사로 분류 |
| MEAL_SUITABILITY_REQUIRES_REVIEW | 카페·찻집 등 실제 식사 적합성 확인 필요 |
| MISSING_MEAL | 온전한 중간 날짜 또는 명시 일일 범위에 식사 기회가 있으나 유효한 식사 분류 없음 |
| INSUFFICIENT_TRAVEL_TIME | 공급자 경로 추정이 방문 사이 공백보다 큼 |
| ROUTE_UNKNOWN | 장소 ID·시간대·경로 결과 부재 또는 공급자 오류 |
| UNRELATED_DAY_CHANGED | 객관 오류 수정 중 관계없는 정상 날짜 변경 |

공원·시장·해변·관광거리 자체를 일률적으로 제외하지 않는다. 행정구역 판정과 학교 등 명백한 유형 불일치는 결정적으로 검증하지만 다국어 장소명 의미 일치와 차·다과의 정식 식사 여부는 AI 의미 검토에 남는다. 부분 날짜에 식사를 강제하지 않는다. 명시 일일 범위와 온전한 중간 날짜만 객관 식사 누락의 근거로 쓴다. 세부 식사 시각의 적절성과 사용자 요청 전체 준수는 모델의 검토 대상이다.

운영시간은 목적지 현지 wall time과 현지 달력 요일로 비교한다. openNow는 쓰지 않는다. 분리 구간의 브레이크타임, 종료 초과, 개점 전, 해당 요일 정규 휴무, 주말을 넘는 야간 영업, 24시간 영업을 구분한다. 현재 Places 포트는 regularOpeningHours만 제공하며 방문일 특별 운영시간은 제공하지 않는다. 오류 근거에 basis=regular와 specialHours=not_available을 명시한다. 당일 예외 운영이 검증됐다고 표현하지 않는다. 검색에 포함된 시간 정보를 우선 사용하며 기존 저장 장소에만 일정 상세 조회를 요청한다.

## 경로 정책과 비용

기본 이동 방식은 기존 RoutesService와 같은 대중교통이며 자동 도보·차량 fallback은 비활성이다. 명확한 렌터카·자가용 또는 도보 위주 요청은 직접 해당 모드를 조회한다. 복합·날짜별·부정 표현 전체를 서버가 완전히 해석하지는 못하므로 의미 검토와 추가 보완이 필요하다. 국가 간 등 미지원 구간은 null/unknown으로 남기고 사용자 경계 입력을 바꾸지 않는다.

요청별 장소 검색, 장소 상세, 경로 Promise를 캐시한다. 검색은 최대 4개 동시 수행하며, 경로는 출발 ID·도착 ID·이동수단·출발시각을 키로 재사용한다. 같은 구간의 다음 방문 시각만 바뀌고 이전 방문 종료는 같으면 기존 경로를 재사용하고, 출발시각이나 장소가 바뀌면 다시 조회한다. 다른 요청과 사용자 사이에 상세 데이터 캐시를 공유하지 않는다. 숙소는 기존처럼 시각이 null이라 숙소 연결 구간의 이동 여유 비교는 수행하지 못한다.

기존 Google Routes 어댑터는 과거 대중교통 출발시각을 다음 같은 요일로 이동한다. route.api_request에 요청·유효 출발시각을 구분해 기록한다. 타이베이 재현은 여행일이 과거이므로 결과는 대표 요일의 공급자 추정이며 당시 실제 운행 증거가 아니다.

모델과 reasoning 요청 정책은 변경하지 않는다. Generate 검색 required, 수정/검토 auto와 전체 600초 예산을 공유한다. 실제 Places/Routes fetch에도 취소 signal을 전달한다. AI 호출은 Generate와 최대 한 번의 수정/검토로 제한한다. 수정 입력에서는 반복 운영시간·표시용 설명을 줄이되 장소 ID, 운영 구간, 이동시간 근거는 남긴다. 실패 호출을 포함한 usage는 기존 ai.planner.call_usage에서 pass별로 기록한다. 실제 비용은 로그에서 확인되지 않으면 추정하지 않는다.

## 프롬프트와 서버 효과 구분

Generate의 여행 경험 설계 본문은 유지했다. 버전은 2026-12-02-resolved-validation-v24로 올리고 Review/Repair 지시에만 구조화된 근거 해석, 정상 방문 유지, 여러 장소의 같은 날짜 요청 대조를 보완했다. 관광 개수·밀도·여행 테마 필드를 추가하지 않았다. 운영시간·중복 ID·이동 여유 검출은 서버 검증 효과이며, 한 날 코스 구성과 세부 장소 선정 개선은 AI 수정 결과로 별도 확인해야 한다.

## mealType 보존과 DB 영향

mealType은 AI 포트와 JSON 스키마에만 있고 PlannedPlacement, ReplaceItineraryItemDto, ItineraryItemEntity 및 ItineraryItemResponseDto에 없다. materializeVisits가 이름·시각·체류·설명만 저장 매핑해 유실된다. 이번에는 생성 중 검증을 위해 원본 분류를 유지하며 DB/API 스키마는 변경하지 않았다.

영구 보존이 필요하면 itinerary_items에 nullable meal_type과 허용 값 CHECK를 추가하는 마이그레이션이 필요하다. 기존 행은 unknown인 null로 두어야 하며 장소 유형이나 설명으로 과거 끼니를 임의 역산하면 안 된다. 서비스의 전체/날짜별 replace, 응답 매핑, 수동 편집·잠금 병합, OpenAPI와 packages/api-client 재생성, 모바일 캐시·타입·편집 저장 시 값 보존, 기존 일정 호환을 함께 수정해야 한다. 같은 장소가 날짜별로 다른 식사 목적일 수 있으므로 saved_places가 아니라 방문 행에 두는 것이 적절하다.

## 남은 한계

특별 운영 달력과 예약·입장 마감은 공급자 데이터로 아직 검증하지 않는다. 운영시간이 없으면 실패시키지 않는다. 장소별 의미, 광역 방문 세부 지점, 일정 강도, 복합 자연어 이동수단 및 같은 날 코스 준수는 결정적인 서버 규칙으로 완전히 보증하지 않는다. 잠금 일정과 최종 숙소 연결 후의 전체 경로는 기존 저장 충돌 검사에 의존하며, 시각이 없는 숙소 구간은 이번 경로 비교에서 제외된다. 한 번의 Repair로 해결되지 않은 필수 오류는 기존 일정 보존과 실패가 정상 동작이다. 실패율·성공률·비용·품질 효과는 여러 입력으로 추가 측정해야 한다.

## 실제 API 비교 결과

기준 실행은 generationId `9581a3d3-f17b-467f-8a55-91560abc9882`, 첫 구조 변경 시험은 `3ee68fec-709a-40d2-b98b-2d682b3d3f2a`, 입력 압축을 적용한 두 번째 시험은 `499256a6-6af4-4aa0-8e0e-2b233a612445`다. 세 실행 모두 동일한 타이베이 2026-11-03~11-07 입력이며 실제 응답 모델은 gpt-5-mini-2025-08-07, 응답 reasoning effort는 medium이다. 요청에서는 reasoning을 명시하지 않았다. 기준과 두 번째 실행의 Generate 시스템 본문과 사용자 입력 문자열이 일치함을 확인했다. 버전과 Repair 지시·제공 근거만 변경됐으므로 Generate 선택 차이는 모델 변동이며 서버 개선 효과로 단정하지 않는다.

| 항목 | 기준 Generate와 Review | 첫 Generate와 Repair | 입력 압축 후 Generate와 Repair |
|---|---:|---:|---:|
| Generate 입력 토큰 | 12,188 | 15,011 | 21,340 |
| Generate 출력 토큰 | 4,848 | 8,003 | 8,398 |
| Generate 추론 토큰 | 3,200 | 6,464 | 6,592 |
| Generate 소요시간 | 53.154초 | 99.453초 | 109.526초 |
| 수정 입력 토큰 | 28,294 | 24,448 | 38,282 |
| 수정 출력 토큰 | 7,150 | 4,920 | 9,118 |
| 수정 추론 토큰 | 5,440 | 3,392 | 6,464 |
| 수정 소요시간 | 81.033초 | 61.696초 | 124.514초 |
| 전체 입력과 출력 토큰 | 52,480 | 52,382 | 77,138 |
| 전체 실행 시간 | 약139.785초 | 약168.332초 | 약241.279초 |
| AI API 호출 | 2 | 2 | 2 |
| Generate 웹 검색 | 1 | 1 | 2 |
| 수정 웹 검색 | 3 | 0 | 4 |
| Places 검색 HTTP 호출 | 18 | 19 | 27 |
| Routes HTTP 호출 | 0 | 25 | 29 |
| 초안과 수정 방문 수 | 19→18 | 18→18 | 22→25 |
| 최종 저장 | 성공했지만 미검출 문제 존재 | 필수 오류로 차단 | 필수 오류로 차단 |

추론 토큰은 출력에 포함되므로 총합에 다시 더하지 않는다. 가격·실제 청구액은 cost=null이어서 비교하지 않았다. 이번 두 개선 시험의 실제 API 토큰은 합계 129,520개다. 정상 저장될 때까지 반복 호출하지 않았다. 두 번째 시험은 기준보다 토큰 약47%, 시간 약73%가 증가했다. 입력 압축만으로 API 비용 감소가 입증된 것이 아니며 검색 결과와 수정 범위·모델 출력 차이가 섞여 있다. 저장 성공률과 경제성이 개선됐다고 표현할 수 없다.

### 첫 시험

초안은 이동시간 부족 7건을 검출했다. Repair 후에는 이동시간 부족 3건과 새 정규 운영시간 충돌 1건이 남았다. 예류가 07:30으로 이동해 정규 개점 전 방문이 됐고, 예류→지우펀은 공백90분 대비 경로132분, 지우펀→찻집은 공백0분 대비7분, 마오콩 구간은 공백15분 대비17분이었다. 초안도 유효하지 않아 fallback하지 않고 저장을 차단했다. 신규 오류를 만들어 낸 Repair를 정상 처리하지 않는 동작을 실제 API로 확인했다.

### 입력 압축 후 시험

초안은 식사 누락2, 동일 ID 중복1, 이동시간 부족5로 필수 오류8건이었다. 11월4일과6일 저녁이 없었고, 11월6일 단수이 관광과 별도 점심 항목이 같은 실제 장소 ID로 연결됐다. Repair 후 필수 오류는 이동시간 부족2건으로 줄었지만 남은 오류 때문에 저장하지 않았다.

| 남은 구간 | 이전 종료 | 다음 시작 | 공백 | 경로 추정 | 부족 |
|---|---|---|---:|---:|---:|
| 11월4일 칭티엔강→샤오유컹 방문자센터 | 10:30 | 10:45 | 15분 | 40분 | 25분 |
| 11월5일 예류→스펀폭포 | 09:30 | 11:30 | 120분 | 148분 | 28분 |

기본 대중교통을 사용했다. 과거 날짜를 기존 어댑터가 대표 요일로 옮긴 결과이므로 여행 당시 실제 운행시간의 증거는 아니다. 운영시간·중복·식사 오류는 재검사에서 검출되지 않았지만, 운영시간4건과 국가 간 경로1건은 여전히 확인 불가였다.

예류·스펀·지우펀은 이 시험에서 11월5일로 묶였다. 이미 Generate부터 같은 날짜였으므로 Repair 또는 서버의 자연어 검증 개선 성과로 귀속하지 않는다. 식사 누락은 Villa32와 명수연·락 등의 저녁 방문 추가로 해소됐고, 단수이 점심 중복은 실제 업장 淡水老牌阿給로 변경됐다. 일반명 식당과 산책 항목은 Famous Chef Organic Restaurant, Zhuzihu Black Forest 등으로 바뀌었다. 아메이 찻집은 저녁 분류에서 제외되고 별도 식당 張記傳統魚丸가 추가됐다. 식사 분류와 실질의 개선은 관찰되지만 메뉴·특별 영업·식사 제공까지 확정하지 않았다.

재검사된 방문 참조는22+25=47개였으며 검색 HTTP27회를 사용했다. 구간 관찰41건에 경로 HTTP29회를 사용해 동일 요청의 재사용이 실제 작동했다. 별도 Review API는 없고 Generate와 Repair 각1회였다. 전체 실패로 최종 신규 저장 일정은 없고 기존 메모리 일정·운영 사용자 데이터는 보존했다. raw JSON, 매칭 결과, 구간 근거와 사용량은 해당 generationId의 기존 디버그 디렉터리와 실행 로그에 남겼다.

## 검증 결과와 후속 작업

- API 단위 테스트247개, 인프라4개, 모바일161개로 총412개 통과했다. 전체 워크스페이스 타입 검사·린트도 통과했다. 최종 API 빌드를 확인했다.
- 추가 회귀는 동일 ID 충돌, 의도적 재방문, 개점 전·종료 초과·브레이크타임·정규 휴무·야간·24시간, 식사 목적·짧은 범위, 미확인 시간·경로, 경로 부족과 요청 내 재사용, 미지원 국제 경계, 취소, 수정 후 신규 오류, 정상 날짜 변경 거부, 유효 초안 fallback, usage 메타데이터 포함 저장을 다룬다.
- 실제 테스트는 메모리 저장소로 실행해 운영 DB를 변경하지 않았다. 실행 후 도메인 함수 이동과 저장 장소 인덱스 정리 등 마무리 변경은 회귀 테스트로 검증했고 추가 유료 재생성을 하지 않았다.
- 우선 후속 과제는 경로 오류 날짜의 시간표 수정 성공률 향상이다. 다음 실험에서는 정상 날짜와 장소를 더 엄격하게 보존하고 수정 대상 구간의 필요 이동시간을 간결하게 전달하는 전략을 비교할 수 있다. 무조건 재시도 횟수를 늘리거나 모델을 변경하지 않는다.
- 특별 운영시간, 자연어 조건의 구조적 의미 검증, 세부 관광 지점 및 다국어 장소 일치, 시각 없는 숙소 구간, 잠금 병합 이후 전체 제약은 추가 확인이 필요하다. mealType 영구 보존은 위 DB/API 범위를 포함한 별도 변경으로 다룬다.

## 수정 파일과 주요 함수

| 파일 | 주요 변경 |
|---|---|
| apps/api/src/modules/ai-planning/domain/ai-plan-schema.ts | 기존 createAiPlanSchema와 validateAiPlan 이동·재사용, usage 메타데이터와 AI 출력 구분 |
| apps/api/src/modules/ai-planning/domain/requested-daily-time-window.ts | 기존 일일 활동 범위 추출을 도메인 공통 함수로 이동 |
| apps/api/src/modules/ai-planning/domain/plan-validation.ts | PlanIssue·PlanAssessment, openingHoursIssue, validateResolvedPlan |
| apps/api/src/modules/ai-planning/application/plan-assessor.ts | PlanAssessor.assess, 요청별 캐시·매칭·경로 비교, localDeparture, requestedTravelMode |
| apps/api/src/modules/ai-planning/domain/ai-planner.port.ts | AiPlannerContext.assess·deadlineMs 내부 실행 계약 |
| apps/api/src/modules/ai-planning/application/ai-planning.service.ts | executeGenerate의 사전·최종 검증, materializeVisits의 검증 후보 재사용과 실패 보존 |
| apps/api/src/modules/ai-planning/infrastructure/openai-ai-planner.adapter.ts | executeGenerate의 제한된 Repair/Review, runPass별 사용량, compactValidationContext |
| apps/api/src/modules/ai-planning/infrastructure/ai-planner-prompts.ts | Generate 본문 유지, v24 버전과 Repair 근거 해석 지시 |
| apps/api/src/modules/ai-planning/ai-planning.module.ts | 기존 RoutesModule 포트 연결 |
| apps/api/src/modules/places/domain/place-search.port.ts | 선택적 취소 signal 내부 옵션 |
| apps/api/src/modules/places/infrastructure/google-place-search.adapter.ts | 기존 검색·상세 API에 전체 예산 취소 연결 |
| apps/api/src/modules/routes/domain/routes.port.ts | 선택적 명시 이동수단·signal 내부 옵션 |
| apps/api/src/modules/routes/infrastructure/google-routes.adapter.ts | 직접 이동수단 조회와 취소·유효 출발시각 추적 |
| apps/api/src/modules/ai-planning/debug/planner-report.ts | Repair 응답·resolvedValidation·routeValidation 조회 |
| apps/api/src/scripts/replay-ai-planner.ts | 기존 메모리 재현에 실제 Routes 공급자 연결 |
| apps/api/src/modules/ai-planning/domain/plan-validation.spec.ts | 정규 영업·중복·유형·식사 검증 회귀 |
| apps/api/src/modules/ai-planning/application/plan-assessor.spec.ts | 실제 경로 비교·캐시·취소·국제 경계·시간대 회귀 |
| apps/api/src/modules/ai-planning/application/ai-planning.service.spec.ts | 새 실패 처리, 검증 후보 저장, usage 포함 성공 저장 회귀 |
| apps/api/src/modules/ai-planning/infrastructure/openai-ai-planner.adapter.spec.ts | Repair 신규 오류·fallback·조건부 실행·정상 날짜 보존 회귀 |
| docs/product-plan.md와 docs/product-change-log.md | 변경된 생성·검증·실패 정책과 사용자 영향 기록 |
| docs/ai-planner-debugging.md와 docs/internal/README.md | 새 추적 단계와 보고서 안내 |

기존 디버그 기능의 미커밋 변경은 보존했으며 새 DB 테이블이나 마이그레이션, 모바일 UI 변경은 추가하지 않았다.
