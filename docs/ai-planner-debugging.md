# AI 일정 생성 추적과 로컬 재현

## 활성화와 보관

`apps/api/.env`에서 다음 값을 설정한다. 기본값은 비활성화이며 프롬프트·모델·reasoning·검색/검토 정책·매칭 알고리즘·저장 결과를 바꾸지 않는다.

```dotenv
AI_PLANNER_DEBUG_ENABLED=true
AI_PLANNER_DEBUG_DIRECTORY=.data/ai-planner-debug
AI_PLANNER_DEBUG_RETENTION_HOURS=24
```

`DEPLOYMENT_STAGE`가 local/dev/test일 때만 허용한다. prod에서는 환경 검증이 활성화를 거절하고, 검증을 우회한 직접 생성자 호출도 원문 수집을 하지 않는다. 경로는 API 프로세스의 작업 디렉터리 기준이다. 실제 `.env`와 `.data`는 Git에서 제외한다.

새 DB 테이블이나 원문 CloudWatch 로그는 추가하지 않았다. AsyncLocalStorage로 동시 요청을 분리하고 generationId별 디렉터리에 순번 JSON을 저장한다. 비활성화 시 파일·추가 로그·비교 연산·원문 버퍼를 만들지 않는다. 활성화 시 일반 로그에는 `ai.planner.debug`의 generationId/tripId/파일 위치만 추가한다. 파일 쓰기·용량·권한 오류는 추적만 중단하며 서비스의 성공·실패·fallback을 바꾸지 않는다.

디렉터리는 0700, 파일은 0600이며 HTTP로 공개하는 조회 API는 없다. 파일에 접근하는 OS 계정과 해당 기기 관리자만 읽을 수 있다. 헤더·키·전체 provider response·숨겨진 추론을 수집하지 않고 키/인증 필드와 알려진 인증 문자열을 마스킹한다. 사용자 입력에 임의 형식으로 적힌 모든 개인정보까지 익명화하는 도구는 아니다. 개발·테스트에서도 실제 원문 수집을 켠 동안에만 사용한다.

보관 기간 기본값은 24시간, 최대 168시간이다. 새 수집 시작 시 만료된 generation 디렉터리를 삭제하고 기존 총량이 64MiB를 넘으면 오래된 실행부터 정리한다. 한 실행은 8MiB, 한 이벤트는 512KiB로 제한하며 원문 일부를 정상 데이터인 것처럼 자르는 대신 누락 표식을 남긴다. 파싱 실패용 스트림 텍스트 버퍼는 256K 문자까지만 모으며 잘림 여부를 기록한다. 실행 중 생성된 새 데이터만큼 루트 총량이 일시적으로 늘 수 있다.

API가 멈춰 있거나 새 생성이 없는 동안 자동 삭제 타이머는 없다. 테스트 후 다음 명령으로 만료 자료를 정리하거나 generation 디렉터리를 직접 삭제한다. Lambda dev에서 활성화하려면 쓰기 가능한 `/tmp/tripus-ai-planner-debug` 등을 디렉터리로 명시해야 한다. Lambda의 로컬 파일은 영속 저장소가 아니므로 dev에서 켜더라도 인스턴스 종료 후 자료가 없어질 수 있다. 이번 구현은 로컬 재현을 우선하며 원격 수집·S3 업로드를 새로 만들지 않는다.

```bash
pnpm --filter @tripus/api build
pnpm --filter @tripus/api ai:debug:report .data/ai-planner-debug --prune
```

## 실제 실행 흐름

| 순서 | 실행 위치 | 책임 및 변환 |
|---|---|---|
| 1 | AiPlanningJobsService.start/execute | 요청을 기존 작업 테이블에 저장하고 작업을 선점한다. jobId는 기존 구조상 계획 서비스의 내부 generationId와 다르며 `job.link`에서 연결한다. |
| 2 | AiPlanningService.executeGenerate | 권한·여행·기존 장소/일정 조회, 잘못된 기존 AI 행동 장소 정리, 잠긴 방문 선정, 대상 날짜·숙소 및 AiPlannerInput 구성 |
| 3 | buildPlannerUserInput / OpenAiPlannerAdapter.executeGenerate | 실제 OpenAI 입력 구성, 기존 스키마와 Generate required 검색 정책으로 호출 |
| 4 | SDK finalResponse / validateAiPlan | SDK 파싱·스키마 검사 후 날짜·빈 방문·겹침·경계를 검증한다. 날짜별 실제 이동시간·영업시간·식사 충족 여부는 서버에서 검사하지 않는다. |
| 5 | 같은 adapter의 Review | 초안·오류·기존 제한된 검색 메타데이터로 검토한다. 검색 auto, 공통 타임아웃·기존 잔여시간 생략 및 유효한 초안 fallback 정책 유지 |
| 6 | normalizeVisitOrder | 채택된 결과의 날짜별 visits를 시작 시각순으로 정렬한다. 시각·체류시간은 변경하지 않는다. |
| 7 | materializeVisits / GooglePlaceSearchAdapter.search | 저장 ID를 연결하거나 새 이름+지역+목적지로 검색한다. 기존대로 첫 후보를 사용하고 중복 Google ID 엔티티는 재사용한다. 업장 이름·주소·좌표·태그가 이 단계에서 달라질 수 있다. 검색 실패의 일반 행동은 제외하고 실제 장소 이름은 좌표 미상으로 보존한다. |
| 8 | mergeLockedPlacements / addLodgingEndpoints | 잠긴 방문 병합과 숙소 출발·복귀 항목 추가, position 재부여 |
| 9 | ItinerariesService.replace/replaceDay | 기존 날짜/슬롯/소유권 검사 후 트랜잭션으로 장소 방문과 활동 목록을 저장한다. 시각·체류는 전달된 값을 유지한다. 현재 저장 모델에는 mealType이 없다. |
| 10 | ItinerariesService.read / addTripBoundaryPoints | 저장 데이터에 시작·종료 경계 항목을 가상으로 붙여 반환한다. 공항 경계는 DB 방문 행으로 삽입되지 않는다. |

**경로 API 호출 및 이동시간을 반영한 시각·체류 보정은 생성·저장 흐름에 없다.** 별도 RoutesService.transit API는 존재하지만 생성 서비스가 이를 부르지 않는다. 추적 기능도 호출을 추가하지 않는다. 시간 간격만 계산하여 실제 이동시간과 이동 여유 부족 여부는 null로 남긴다.

## 파일 확인과 비교

일반 로그의 `ai.planner.debug.directory`에서 해당 실행 폴더를 찾는다. 각 JSON은 `stage`, `timestamp`, `data`를 갖는다.

| 단계 파일 | 수집 항목 |
|---|---|
| context / job.link | generationId, tripId, 외부 jobId, 보관 설정 |
| server.input | 계획 입력, 기존 일정, 잠긴 방문과 정리한 장소 ID |
| generate.request / review.request | 실제 system/user 메시지, 버전, 요청 모델, reasoning의 명시 여부, 토큰 제한, tool choice. Review 초안·오류·전달 검색 메타데이터 포함 |
| generate.response / review.response | 출력 텍스트 원문, SDK 파싱 결과, 응답 ID, 실제 모델·reasoning effort, 상태, 검색 항목, 소요시간, usage 로그 참조 |
| generate.failure / review.failure | SDK 파싱 또는 공급자 실패 시 확보된 원문 일부·잘림 여부·오류 분류·usage 참조 |
| generate.validation / review.validation | 실제 검증 오류와 초안 오류. 없는 영업·식사·경로 검증을 추가한 것으로 해석하지 않는다. |
| review.selection | 채택 단계, fallback/실패/잔여시간 생략 사유 |
| place.search_input / place.api_request / place.api_status | AI 원래 이름·지역, 검색 포트 인자, Google에 실제 전송한 textQuery·언어·pageSize 등 body, 확인 가능한 HTTP 상태. API Key 헤더는 제외 |
| place.match | 원본 visit, 선택한 첫 후보와 운영시간 등 반환 정보, 실제 연결한 이름·ID·주소·좌표, 실패/일반 행동 제외/잠긴 방문 보존 사유 |
| routes.observation | 검증 공급자 연결 상태와 정렬된 일정 공백. 실제 경로는 validation.route에서 확인 |
| server.before_processing / server.normalized | 선택 결과의 정렬 전후 원문 |
| server.materialized / server.postprocessing / server.save_input | 매핑 방문, 신규 장소, 미해결 항목, 잠긴 방문 병합·숙소 추가 전후, 저장 요청 |
| server.final / server.failure | 최종 반환 일정·충돌 상태 또는 실패 단계. 충돌 시 반환된 기존 일정을 신규 저장 성공으로 해석하지 않는다. |

원문 JSON만 별도 복사하려면 해당 실행의 `*-generate.response.json`, `*-review.response.json`에서 `data.rawOutputText`를 추출한다. 민감 패턴은 마스킹될 수 있다.

```bash
jq -r '.data.rawOutputText' .data/ai-planner-debug/<generationId>/*-generate.response.json > /tmp/generate.json
jq -r '.data.rawOutputText' .data/ai-planner-debug/<generationId>/*-review.response.json > /tmp/review.json
```

실제 모델·캐시/입력/출력/추론 토큰·검색 횟수는 기존 `ai.planner.call_usage`가 유일한 상세 usage 로그다. 새 원문 파일에는 `usageRef`만 남겨 같은 usage를 중복 기록하지 않는다. CloudWatch나 로컬 stdout에서 같은 generationId/responseId의 기존 이벤트를 찾는다. SDK가 usage를 반환하지 않은 경우 기존 usageKnown=false 정책도 유지한다.

```bash
pnpm --filter @tripus/api ai:debug:report .data/ai-planner-debug/<generationId>
```

생성된 `report.json`은 Generate→Review와 선택 결과→최종 결과를 비교한다. 날짜별 방문/비식사 관광/아침·점심·저녁 수, 날짜 누락·중복, 추가·삭제·이름/ID/시각/체류/mealType/position/설명 변화, 검증 오류와 채택 결과를 확인한다. 동일 장소의 반복 방문은 날짜와 이름별 등장 횟수로 나눠 대응한다. 이름 변경을 같은 방문으로 확정할 근거가 없는 경우 추가/삭제로 표시하며, 장소 매칭 기록이 있는 경우 원래 AI 이름으로 대응한다. 방문 감소를 품질 저하로 판정하는 점수는 없다.

최종 저장에 mealType이 없으므로 실제 저장 기준 식사·관광 수는 null로 표시한다. `correlatedMealCounts`는 매칭 provenance가 완전할 때만 채택된 AI 분류로 연결한 수를 별도로 제공한다. 저장된 mealType이라고 오해해서는 안 된다. `sightseeingCount` 역시 mealType=null인 비식사 방문 수이며 실제 관광 가치 판단이 아니다. final은 items 기반 표현이어서 빈 날짜 객체를 별도로 보존하지 않는다는 차이도 고려한다.

## 실제 API 재현

재현 입력은 `buildPlannerUserInput`의 JSON이다. 활성화한 기존 Generate 요청 파일에서 user 메시지 content를 JSON으로 저장하거나, 허용된 기존 OpenAI 저장 입력에서 추출한다. 입력 파일도 Git에 올리지 않는다.

```bash
pnpm --filter @tripus/api build
# apps/api/.env의 기존 OpenAI·Google Maps 키와 모델/토큰/타임아웃 설정 사용
# OpenAI와 Places 비용이 발생한다. stdout 로그도 비공개 파일로 만든다.
umask 077
pnpm --filter @tripus/api ai:debug:replay /absolute/path/captured-user-input.json > /tmp/tripus-replay.log 2>&1
```

이 도구는 OpenAI·Google Places와 실제 AiPlanningService/ItinerariesService를 사용한다. 소유권/슬롯 검사·직렬화는 실제 서비스 메서드이며 DB Repository와 트랜잭션 포트만 메모리 구현으로 대체한다. DATABASE_URL로 연결하지 않고 실제 사용자 일정·사용량/결제 기록을 바꾸지 않는다. API HTTP 요청·영속 작업 선점·PostgreSQL 트랜잭션 자체를 종단간 검증하는 테스트는 아니다. 현재 재현 도구는 빈 등록 장소의 전체 여행 입력과 단일 기본 숙소 사례를 우선 지원하며, 여러 숙소/잠긴 기존 방문/부분 재생성은 실제 API를 켠 개발 환경에서 trace를 수집해 확인한다. 실입력의 등가성은 generate.request의 user JSON을 원본과 비교한다.

[2026-12-02 재현 결과와 원인 분석](./internal/ai-planner/debug-reproduction-2026-12-02.md)


## 장소 검증과 Repair 추적

2026-12-02-resolved-validation-v24부터 `resolved.validation`에 severity(error/review/unknown), 날짜, 방문 인덱스, 매칭 근거를 기록한다. `validation.place_search`와 `place.api_request`는 실제 검색을, `validation.route`는 실제 공급자 경로와 일정 공백을, `route.api_request`는 요청 및 유효 출발시각을 기록한다. 과거 출발시각은 기존 Google Routes 어댑터가 다음 같은 요일로 옮길 수 있으므로 실제 여행일의 역사적 운행 결과로 해석하지 않는다.

문제가 있으면 `repair.request/response/validation`을 기록한다. 추가 요청의 의미 검토만 필요한 경우 `review.*`를 사용한다. 한 번만 수정하고 남은 error는 저장을 막는다. 오류가 없는 초안만 fallback 가능하다. usage는 기존 `ai.planner.call_usage`의 pass=generate/review/repair로 읽으며 중복 usage 이벤트는 추가하지 않는다.

`report.json`의 `routeValidation`과 `resolvedValidation`을 확인한다. 구버전 호환 `gaps`는 정적 공백 관찰이므로 실제 경로 확인 여부를 나타내는 자료로 사용하지 않는다. 검색과 경로 캐시는 한 generationId의 메모리에만 존재하고 디버그를 꺼도 작동한다. debug 원문은 기존 개발환경 제한·보관·크기 제한을 유지한다.

## 장소 식별과 시간 보정 추적

수정 응답에만 sourceVisitId/placeAction/requestEvidence가 추가된다. Generate와 최종 사용자·저장 JSON은 유지한다. `validation.place_candidates`는 기존 응답의 후보와 선택 결과를, `resolved.validation`은 visitId·이전/현재 Google ID·identityAction을 기록한다. `server.time_correction`은 최대 2회 시간 후보·채택 여부·재검증 오류, `correction.identities`는 AI 수정의 식별·범위 판정, `correction.assessment_comparison`은 resolved/persistent/evidence_changed/unverified와 신규 오류를 기록한다. 보고서 CLI의 timeCorrections/identityChanges/assessmentComparisons에서 볼 수 있다. evidence_changed를 해결 건수에 합치지 않는다. 기존 call_usage 집계와 원문 보호·보관·크기 정책은 유지한다.
