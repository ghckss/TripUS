# 오프라인 모델 비교·품질 회귀 도구

이 도구는 운영 설정을 바꾸지 않는다. 기존 `../transport.cjs`의 승인된 프롬프트 로더·해시를 재사용한다. 기존 523개용 실행기와 manifest는 수정하지 않는다. 제품 538개 테스트와 도구 22개 테스트는 별도로 집계한다.

```sh
pnpm --filter @tripus/api build
node --test tools/ai-planner-prompt-ab/evaluation/evaluation.test.cjs
node tools/ai-planner-prompt-ab/evaluation/run.cjs --suite --out=/tmp/tripus-offline-evaluation
node tools/ai-planner-prompt-ab/evaluation/run.cjs --mode=mock --fixture=reserved
node tools/ai-planner-prompt-ab/evaluation/run.cjs --mode=recorded --fixture=taipei
```

`--live`는 승인 표시가 있어도 거부한다. 이 실행기에는 유료 호출 경로가 없다. 각 작업은 별도 프로세스이며 API 키, `.env`, NODE_OPTIONS를 상속하지 않는다. fetch/HTTP/HTTPS/소켓/UDP와 TypeORM 연결을 차단한 다음 SDK를 불러온다. SDK `Responses.stream`을 고정 응답으로 대체하며 제품 adapter의 요청과 분기를 실행한다. 합성 assessor는 물리 검증이 아니다. 실제 제품의 fallback/미실행 정책을 바꾸지 않는다.

## 기준

원래 538개 기준 `864035e8972361142e96b2570c86ceb833b0f8fb3d0134404c69206421940ca7`는 보존한다. 전체 lint 재실행에서 기존 `tag !== 'lodging'`의 unsafe enum 비교를 확인해 `PlaceTag.Lodging`로만 바꿨다. 동일 문자열이므로 실행 동작은 같다. 새 실험 baseline은 `baseline.json`이며 제품 테스트 수는 그대로 538개다. 과거 manifest를 덮어쓰지 않았다. 도구 변경은 별도의 실행 artifact manifest로 해시를 고정한다.

## 모드와 증거

Mock는 5개 유형(원본 타이베이, 제한 당일, 파리 장기, 자연/일일 범위, 예약/등록 장소)을 SDK 경계까지 실행한다. 타이베이 원본 brief는 날짜를 유지한다. 나머지는 합성 입력이다. 파리 14일은 기존 adapter의 파리 7일 사례를 확장한 합성이며 과거 실제 사용자 여행이 아니다. 예약 조건 평가 규칙은 도구 fixture에만 있으며 운영 정책에 들어가지 않는다.

Recorded는 과거 원본 JSON을 현재 구조 검증 함수로 평가한다. 실제 요청/응답 쌍은 요청 전체의 정규화된 JSON이 일치할 때만 소비한다. 현재 adapter의 Generate 요청 1개는 실제 기록과 일치하지만, 현재 assessor context로 구성한 Repair 입력은 기록과 달라 fixture miss로 중단한다. 이를 전체 재생 성공이나 새로운 모델 결과로 보고하지 않는다.

Places/Routes 원본 HTTP 응답 본문이 보존되지 않았으므로 전체 HTTP 파이프라인 재생은 `not_executed`다. 후보 재선정은 기록된 후보와 현재 selector를 사용하는 독립 검사다. 원래 selected-ID 누적 상태를 복원한 E2E가 아니다. 경로 비교는 기록된 검증 근거를 제시하며 새 경로 검증을 주장하지 않는다. strict lookup는 장소 검색어/경로의 ID·수단·출발시각이 바뀌면 fixture miss를 반환하고 실제 API로 fallback하지 않는다.

A군 게이트 실패 후 물리 검증은 `not_executed`로 유지한다. B군은 과거 선택된 assessment로 현재 snapshot factory 및 ItinerariesService를 실행해 메모리 저장·새 서비스 재조회를 확인한다: AI20, snapshot20, 동일성Unknown13, 목적Unknown2, 안내대상 합집합15. 원래 저장된 30개(숙소8·경계2 포함)와 이 20개 검증 fixture를 구분한다. 검증 snapshot 재생은 AI 생성 전체 재실행이 아니다.

## 평가·모델·비용

평가 상태는 pass/fail/unknown/not_applicable/not_executed다. 구조·날짜·경계·활동 범위·겹침은 제품 검증 함수를 재사용한다. 필수/제외/동일 날짜/고정 시각은 fixture 요구사항으로 평가한다. 자연·여유·다양성, 실제 식사 적합성, 특별 운영시간, 정확한 출입구는 자동 성공 처리하지 않는다. 독립 감사 라벨은 같은 역사적 B generation에만 적용한다. 다른 출력의 장소 정답으로 전용하지 않는다.

모의 모델: gpt-6.2-sol과 gpt-6.1-terra. reasoning 생략과 명시는 다르며 Sol none과 SDK 범위 밖/모델별 미지원 조합을 거부한다. 설치 SDK의 광범위 union만으로 모델 지원을 단정하지 않았다. 공식 모델 페이지 확인일 2026-12-02:

- https://developers.openai.com/api/docs/models/gpt-6.2-sol
- https://developers.openai.com/api/docs/models/gpt-6.1-terra

계정 접근·할당량·실제 품질·응답시간은 미실행이다. 운영 모델 선정이나 기본 설정 변경 없음.

과거 A/B의 단계별 시간·사용량과 오프라인 실행 시간을 분리한다. 입력에서 cache read/write를 빼고 각각 단가를 적용한다. reasoning은 output에 포함되므로 더하지 않는다. 기존 Sol 추정 A $0.7479315 / B $0.454056 재현. 실제 청구액·Google 비용·별도 검색 유입 토큰은 미확인이다. Terra 계산은 같은 사용량 가정 시나리오이며 cache-write 단가 가정도 미확인으로 표시한다. 실제 Terra 비용이나 성공률을 예측한 결과가 아니다. 12시간 cache/장문/다른 service tier 요율은 이번 계산기 범위 밖이다.

공통 보고서의 개별 상세 결과는 results.json에 있다. 종합 점수, 평균 성공률, 서비스 전체 품질 개선 주장은 하지 않는다. 실제 비교 전 예산·계정 모델 가용성·요율·정확한 provider 응답 기록·Repair 대응 계약을 다시 확인해야 한다.

동시 편집 보호 구현 이후 현재 제품548개 기준을 검사하려면 `TRIPUS_EVAL_BASELINE=docs/internal/ai-planner/local-integration-2026-12-02/baseline.json`을 명시한다. 기본값의 a919 기준은 해당 과거 소스에서만 통과하며, 현재 소스에 맞게 덮어쓰거나 검증을 건너뛰지 않는다. 별도 baseline을 선택해도 모든 파일 해시를 그대로 검증한다.


## 실제 사용자 실패 회귀 (2026-12-03)

향후 운영 모델/프롬프트 비교에는 `recorded-fixtures/taipei-v23-split-course.json`도 필수로 평가한다. 기존 `--suite`의 mock fixture와 다르며 새 SDK 요청에 과거 Review를 주입하지 않는다. 최초 요청의 동일 날짜 실패와 생성 이후의 3일차·08:00 피드백을 분리한다. 사용자 미지정 대체 시각은 null이며 자연·여유 평가는 unknown이다. 식별자·숙소 위치를 제거한 원본 일정은 fixture에, 상세 한계는 `docs/internal/ai-planner/yehliu-regression-2026-12-03/report.txt`에 있다.

현재 계약 정렬 baseline을 선택해 기존22개 및 추가6개를 함께 실행한다:

```sh
TRIPUS_EVAL_BASELINE=docs/internal/ai-planner/ci-contract-sync-2026-12-02/baseline.json node --test tools/ai-planner-prompt-ab/evaluation/*.test.cjs
node tools/ai-planner-prompt-ab/evaluation/recorded-user-regression.cjs
```

`AI Planner Offline Regression` Actions도 동일28개를 실행한다. 네트워크 공급자 호출·배포·DB가 없는 독립 평가이며 제품 필수 검증 규칙은 변경하지 않는다. 실제 실패 기록의 sameDay=fail이 올바르게 탐지되는 것이 테스트 성공 조건이다. 합성 재배치 테스트는 의미 조건 평가만 확인하고 운영·이동·식사 정합성 성공을 의미하지 않는다.


## v26 요청 정합성 수정 기준 (2026-12-04)

현재 v26 소스를 검증할 때는 `TRIPUS_EVAL_BASELINE=docs/internal/ai-planner/request-cohesion-2026-12-04/baseline.json`을 사용한다. 이전 baseline은 당시 소스의 증거로 보존하며 덮어쓰지 않는다. CI는 API build·전체 typecheck/lint·제품 테스트550개·오프라인28개를 실행한다. 기존 A/B 모의 비교는 고정된 과거 A/B 프롬프트를 사용하므로 v26의 실제 모델 지시 준수 검증으로 해석하지 않는다. recorded 실패는 계속 fail로 평가되어야 하며 프롬프트 수정으로 역사적 실패를 성공으로 바꾸지 않는다. v26 실제 생성 품질과 운영 반영은 별도 확인 대상이다.


2026-12-07 기록 보존 수정 소스는 `TRIPUS_EVAL_BASELINE=docs/internal/ai-planner/record-retention-2026-12-07/baseline.json`으로 검증한다. 이전 v26 기준은 보존한다. 메모리 저장 포트도 실제 upsert·ID제한삭제와 맞췄으며 기존 B snapshot20/안내대상15 결과는 유지된다. 실제 PostgreSQL 기록/사진FK 검증은 별도 통합24개이며 `TRIPUS_INTEGRATION_OUTPUT=/tmp/<새 경로> node tools/ai-planner-local-integration/run.cjs`로 이전 증거를 보존하며 실행할 수 있다.

2026-12-21 Terra 모델 배포 설정은 `TRIPUS_EVAL_BASELINE=docs/internal/ai-planner/terra-model-2026-12-21/baseline.json`으로 검증한다. API 소스 해시는 기존 도시 목록 수정 기준과 같으며, 제품 변경 기록과 CDK 모델 설정·배포 가이드·로컬 예제 설정을 추가로 고정한다. 제품 테스트561개·오프라인28개를 유지한다. 이 오프라인 검사는 실제 Terra 생성 품질이나 배포 성공을 증명하지 않으며 과거 A/B 모델·프롬프트·실패 기록은 변경하지 않는다.


2026-12-21 제주 오류 수정·최단 소요시간 비교 소스는 `TRIPUS_EVAL_BASELINE=docs/internal/ai-planner/optimal-routing-2026-12-21/baseline.json`으로 검증한다. 제품 테스트574개(API404·모바일166·infra4)와 오프라인28개를 구분한다. 이전 Terra 배포 baseline과 역사적 A/B 기록은 보존한다. 실제 한국 Google 도보·차량 경로 부재 및 새 제주 실호출의 결과·한계는 같은 디렉터리의 report.md에 기록한다. 오프라인 성공은 실제 일정 저장 성공이나 Google 제공 범위를 증명하지 않는다.


2026-12-21 Repair 후 시간표 재보정과 visitor_center 산행 운영시간 근거 구분 소스는 `TRIPUS_EVAL_BASELINE=docs/internal/ai-planner/post-repair-time-2026-12-21/baseline.json`으로 검증한다. 제품580개(API410·모바일166·infra4)·오프라인28개를 구분하며 이전 최단 경로 비교 기준과 실제 실패 기록은 보존한다. 운영시간 미확인 전환을 검증 성공으로 계산하지 않는다.
