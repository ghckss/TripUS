# AI 여행 플래너 모델 비교 준비

준비일: 2026-12-02. 유료 OpenAI·Places·Routes 호출0회, 운영 DB 연결0회. 소스·프롬프트·실제 모델 설정을 바꾸지 않았다. 장소 동일성 회귀 수정은 505개 테스트 통과를 기준으로 완료했다. 모델 품질 비교는 아직 실행하지 않았다.

## 1. 고정 기준선

HEAD는 `c27f4a4d84b9d044d88ac11e907e734ca36d54a9`이며 현재 수정은 미커밋 상태이므로 HEAD만으로 현재 구현을 재현할 수 없다. `baseline.json`의 파일별 해시와 sourceSha256을 기준으로 쓴다.

- 소스 SHA256: `bdc988a1ea60349d72749e6c9c0684cc8684a151cdc5aac5c1123b4697c2e8eb`
- 대상: API src의 모든 TypeScript(테스트 포함), pnpm lockfile, API package·tsconfig. 경로순 `{file,sha256}` 배열을 JSON.stringify한 UTF-8의 SHA256이다. 문서·빌드 출력·.env·인증정보는 제외한다.
- 프롬프트 버전: `2026-12-02-stable-identity-v25`.
- Generate 실제 문자열 SHA256: `ff003678c0e6e37f08919f707c8d191e1afac74a65ffb1eda297e2b13641eb91`.
- Review 실제 요청 문자열 SHA256: `ad991e15b3babc5991828d45332fa102a94795aac7b9ef082b7e8e790af64693`. 추가 Review 문구만의 해시는 `b4e222add4e71c4a70487ae6708d0b6fb8408a1591abd29e486281ecf66018c4`이다. 최초 보고에서는 추가 문구 해시를 실제 전체 해시로 표기해 정정했다. 실제 요청은 Generate+빈 줄+Review 추가 문구이며 코드와 프롬프트 내용은 바뀌지 않았다. A군 실제 요청 문자열과 대조했다.
- `prompts.json`에 두 실제 문자열을 보관했다. 파일 해시와 문자열 해시는 다르다.
- `schemas.json`: zodTextFormat으로 만들어진 Generate JSON Schema 및 실제 최근 draft ID를 사용한 Repair 예시. Generate schema SHA256은 `30f9bae006a2ec24d7e7e33dd87498db71252b36a37c8800aed62166dfd59ec1`이다. Repair ID enum은 매번 그 draft에 따라 달라져야 하며 다른 실행의 enum을 재사용하지 않는다. schema builder 소스 해시가 공통 계약이다.
- 기존 API SDK: OpenAI JS `7.45.1`.
- 현재 `OPENAI_MODEL=gpt-5-mini`를 두 단계가 공유한다. reasoning 요청은 생략하며 최신 실제 응답은 medium이었다.
- 최대 OpenAI2회(Generate+조건부 Review/Repair1회), 전체600초 공유, 출력64,000토큰/호출, SDK재시도0. 모델의 문서상 최대 출력128,000과 현재 설정64,000을 구분한다.
- Generate 웹 검색 required, Review/Repair auto. 실제 검색 메타데이터만 전달하며 내부 추론을 수집하지 않는다.
- Places는 요청 내 검색 캐시와 다중 후보 동일성·적합성 검사, preserve ID 재검색 생략. Routes는 ID·이동방식·출발시각 캐시, 기본 대중교통·기존 사용자 전역 이동선호 해석. 과거 출발은 미래 동요일 대표 시각으로 변환한다.
- 시간 보정은 날짜별 시간 오류에 한정한 제한 탐색, ID·체류·목적·경계·예약·잠금 유지, 변경 구간 재검증과 신규/악화 오류 차단. unknown은 해결로 세지 않는다.
- 필수 오류가 남으면 저장 차단. 유효 초안만 fallback. 최종 mealType 미저장 정책과 시작·종료·숙소 정책 유지. 사용자 추가 요청은 의미 검토 대상이다.

## 2. 공식 모델 후보와 비용

공식 문서 확인일은 2026-12-02다. 계정별 접근 권한·쿼터는 별도이며 이번 준비에서 API로 조회하거나 호출하지 않았다.

| 실제 API ID | 입력 / 캐시 입력 / 출력(USD,100만토큰) | reasoning effort | Responses / Structured Outputs / 웹 검색 | 출력 상한 |
|---|---|---|---|---|
| gpt-5-mini (snapshot gpt-5-mini-2025-08-07) | 0.25 / 0.025 / 2 | GPT-5 안내: minimal,low,medium,high. 이번 기준은 생략→실제medium | 모두 지원 |128,000|
| gpt-6.1-terra |1 /0.05 /5|none,low,medium(기본),high,xhigh,max|모두 지원|128,000|
| gpt-6.2-sol |2 /0.10 /10|low,medium,high,xhigh,max; none 거부|모두 지원|128,000|
| gpt-6.2-astra |8 /0.40 /40|low,medium,high,xhigh,max; none 거부|모두 지원|128,000|

단가는 Standard 짧은 컨텍스트 기준이다. Sol/Astra의 cache write30분 단가는 각각2.5/10달러,12시간5/20달러다. 입력이272K를 넘는 요청은 요율이 달라진다. 이번 관측 입력은 호출별 약17K로 그 구간 밖이다. Fast·Ultrafast·Batch·지역 처리 프리미엄을 이 표에 섞지 않았다.

중요한 수명 제약: [공식 종료 공지](https://developers.openai.com/api/docs/deprecations)에 따르면 GPT-5 mini 및 snapshot은 **2026-12-11 종료 예정**이다. 현재 실제 호출 성공과 Deprecated 상태는 모순이 아니다. 해당 날짜 이후 A군이 불가능하면 B와 직접 A/B 비교를 주장하지 않고, 현재 코드에서의 옛 모델 결과를 참고 기록으로만 남긴다. 임의로 다른 모델을 A군에 대입하지 않는다.

추천 첫 B군은 **gpt-6.2-sol**이다. 공식 문서의 지능·비용 균형 용도와 현재 필요한 복합 요청 해석·구체적 장소/식사 선정 평가를 고려한 선택이다. 여행 품질이 더 높다는 실측 주장은 아니다. Astra는 최고 품질 후보지만 4배 단가여서 첫 최소 비교에서는 제외한다. Terra는 mini의 공식 권장 대체 후보이며 비용·속도 후속 비교 후보로 둔다. 첫 비교는 A/B 두 구성만 사용한다.

공식 근거:
- [GPT-5 mini 모델·가격·지원](https://developers.openai.com/api/docs/models/gpt-5-mini)
- [GPT-5 reasoning 안내](https://developers.openai.com/api/docs/guides/latest-model?model=gpt-5)
- [GPT-6.1 Terra 모델](https://developers.openai.com/api/docs/models/gpt-6.1-terra)
- [GPT-6.2 Sol 모델](https://developers.openai.com/api/docs/models/gpt-6.2-sol)
- [GPT-6.2 Astra 모델](https://developers.openai.com/api/docs/models/gpt-6.2-astra)
- [현재 모델별 reasoning 표](https://developers.openai.com/api/docs/models)
- [reasoning effort는 모델별 지원·기본값이 다름](https://developers.openai.com/api/docs/guides/reasoning#reasoning-effort)
- [공식 가격·웹 검색 비용](https://developers.openai.com/api/docs/pricing)

## 3. Adapter 호환성과 최소 변경 필요 여부

현재 adapter는 문자열 모델 ID를 `responses.stream`에 전달하고 zodTextFormat의 strict JSON Schema, web_search, 스트리밍 이벤트를 사용한다. Sol/Terra/Astra의 공식 지원과 현재 SDK 타입을 대조했을 때 요청 구조를 바꿔야 하는 차이는 발견하지 못했다. 실제 서버 호출 호환성·계정 권한은 아직 검증하지 않았다.

모델 변경은 테스트 프로세스의 `OPENAI_MODEL`만 바꾸면 두 단계 모두 변경된다. .env나 서비스 기본값을 편집할 필요가 없다. Generate와 Repair 모델은 현재 별도 지정할 수 없다. 첫 비교에서 혼합 모델을 쓰지 않으므로 분리 구현도 필요 없다.

현재 reasoning effort 환경변수는 없고 요청에서 생략한다. 따라서 **환경변수만으로 명시적 medium을 강제할 수는 없다**. 같은 생략 정책으로 비교하면 모델+기본 동작 비교이며, 각 실제 응답의 effort를 기록해야 한다. 서로 다르면 reasoning이 통제된 비교로 표시하면 안 된다. 정확한 medium 통제가 필요하면 추후 별도 승인 범위에서 environment.ts와 adapter에 선택적 OPENAI_REASONING_EFFORT를 추가하고 생략 기본값·검증·trace·테스트를 유지하는 최소 변경을 제안한다. 이번에 구현하지 않았다. 그 경우 기준선 해시를 다시 고정한 뒤 A/B 양쪽에 동일 적용한다.

첫 준비 계획은 현재 생략 정책을 유지하고 실응답 effort를 기록하는 것이다. 모델의 medium이 같은 추론 토큰량·비용·품질을 뜻하지 않는다. 지원하지 않는 none 등은 사용하지 않는다.

## 4. 입력 5개

`inputs/taipei-original.json`은 기존 실제 사용자 입력과 동일한 JSON을 그대로 복사했고 baseline.json에 해시를 기록했다. 날짜는2026-11-03~07로 과거이며 국제 출발 경계도 원래 값으로 유지한다. 입력을 최신 날짜로 바꾼다면 별도 실험이 되어 첫 비교에 섞지 않는다.

나머지는 **합성 입력**이며 실제 예약·위치·운영시간·검색 결과가 아니다. 좌표·Google ID를 지어내지 않고 null로 뒀다. 모델 입력 준비용이며 전체 서비스 경로 검증 전에 실제 사용자 장소/경계·숙소 ID 등 공급자 정보를 확인해야 한다.

- seoul-short: 2027-04-06, 서울역14~18시, 서울숲·혼잡 회피. 실제 가용 시간에 식사가 포함되는지 평가.
- paris-long-airport: 2027-04-06~15, CDG14시 시작/16시 종료, 박물관·산책·베르사유. 장기 중복·경계·근교 이동 평가.
- nature-suburbs: 2027-04-06~08, 타이베이09~19시, 자연·산책·해변, 도심 쇼핑 회피. 구체적 지점과 여유 평가.
- fixed-user-place: 2027-04-06, 국립중앙박물관14시 고정 방문이라는 모의 요청과 savedPlaceId. 특정 시각을 하루 전체 활동 범위로 잘못 해석하는지 평가. 실제 예약을 뜻하지 않는다.

타이베이 이외의 실제 API 호출은 하지 않는다. 서울·파리는 숙소를 입력하지 않은 사례이며 임의 호텔을 생성하면 안 된다. 숙소 처리는 실제 타이베이 입력에서 평가한다.

## 5. 평가 기준과 결과 표

모델명은 평가 시 가려서 같은 기준으로 읽는다. 방문 수 증감이나 필수 오류0만으로 품질을 평가하지 않는다. 1회씩 비교는 탐색적 사례2개이며 평균 성공률·모델 우열을 확정하지 않는다.

| 영역 | 기록 항목 |
|---|---|
| 사용자 요청 | 예류·스펀·지우펀의 개별 장소와 같은 날짜 충족, 회피 조건, 자연·여유 스타일, 경계·숙소 보존 |
| 장소 | 구체적 방문 지점, 정확/부분/unknown 동일성, 매칭 실패·오수락, 중복, 왕복 |
| 식사 | 실제 식당 고유명칭, 점심·저녁 누락, 찻집·관광에 mealType만 부여, 메뉴·운영 확인 한계 |
| 실행 가능성 | 최초 error/review/unknown, 운영시간 basis와 특별 운영 미확인, 경로 여유/추정/출발시각, 서버 보정 전후, Repair resolved/persistent/evidence_changed/new, 최종 채택·저장 |
| 성능 | 단계·전체 시간, 입력/캐시/출력/출력 중 추론, API·검색·Places·Routes 실제 호출, 캐시 재사용, 공식 단가 추정·실청구 구분 |

결과 행 템플릿은 `evaluation-template.json`에 있다. 측정 전 값은 null이며 실패 후보와 실제 저장 데이터를 별도 기록한다. unknown 감소가 근거 삭제 때문인지 실제 확인 때문인지 구분한다. 후처리 이전 원본·검증·ID·경로·최종 저장을 generationId로 연결한다.

## 6. 예상 비용

수식(캐시 쓰기0 가정): `(입력-캐시읽기)*입력단가/1e6 + 캐시읽기*캐시단가/1e6 + 출력*출력단가/1e6 + 웹검색횟수*0.01달러`. 추론은 출력에 포함된다. 검색 콘텐츠 입력은 usage 입력에 포함된 경우 다시 더하지 않는다. 새 모델의 cache write가 발생하면 실제 usage와 별도 단가로 정산해야 한다.

직전 실제 실행의 입력34,081·출력12,454·캐시0·웹검색1회를 모든 모델에 기계적으로 대입한 **토큰량 고정 가정**:

| 모델 | 추정 OpenAI 비용(USD) |
|---|---:|
| GPT-5 mini |0.04342825|
| GPT-6.1 Terra |0.106351|
| GPT-6.2 Sol |0.202702|
| GPT-6.2 Astra |0.780808|

첫 A+B 합계는 약0.24613달러다. 입력20~60K,출력8~24K,웹검색1~4회,캐시 읽기/쓰기0이라는 시나리오 범위에서는 A0.031~0.103달러,Sol0.13~0.40달러,합계0.161~0.503달러다. Terra0.07~0.22,Astra0.49~1.48달러는 후속 후보 참고다.

이는 청구액이나 지출 상한이 아니다. 실제 출력/추론/검색 수는 달라질 수 있고, 현재64K×최대2회 출력 한도는 이 시나리오보다 크다. 새로운 캐시 쓰기·요율 계층·검색 비용으로 범위를 초과할 수 있다. Google Places/Routes의 SKU·프로젝트별 무료량·계약 단가를 이번에 확인하지 않아 Google비용·세금·환율을 합산하지 않았다. Google API 호출 수는 반드시 별도 기록한다.

## 7. 실제 실행 계획 (아직 미실행)

1. 계획과 예상 비용 확인 후에만 실행한다. 종료일 이전 A군 가용성·계정 접근·쿼터를 확인한다. 별도 준비용 생성 호출은 추가하지 않고 첫 실행의 실패도 결과로 남긴다.
2. baseline 파일별 해시, 프롬프트 실제 문자열·입력 해시를 재확인하고 바뀌면 중단·새 기준선을 만든다. API build는 필요 시 동일 소스로만 한다.
3. A군 gpt-5-mini와 B군 gpt-6.2-sol을 같은 타이베이 입력으로 각각 전체1회, 메모리 저장소/새 generationId/동일debug정책으로 순차 실행한다. 프로세스 환경변수로 모델만 변경한다. 실제 effort·모델ID를 응답에서 기록한다.
4. 같은 프롬프트·스키마 builder·시간표/매칭/저장 정책을 사용한다. 출력 계약의 draft별 ID값 차이는 정상이다. 공급자 검색 결과·교통 추정과 캐시가 시간에 따라 달라질 수 있어 완전 결정적 실험이 아님을 남긴다. 각 실행의 실제 Google응답을 보관해 재평가할 수 있게 한다.
5. 성공/실패와 관계없이 추가 재생성·프롬프트 수정을 하지 않고 A/B 결과를 보고한다. 모델별 최대2회라 전체 최대4회 OpenAI지만 검색·Google 호출 수는 정해진 상한이 아니다.
6. 예스지펀·실제 식당·최초 오류·Repair 훼손·소요시간을 우선 비교하고, 최종 일정이 유효한 경우에만 날짜별 저장 시간표를 작성한다. 실패 후보를 저장 일정으로 표시하지 않는다.
7. 통계적 비교가 필요하면 이후 다양한 입력·반복·실행순서 교차를 별도 예산으로 설계한다. 이번 최소 계획에 포함하지 않는다.

v23/v24/d6/19d58 기록은 서로 다른 서버 코드이므로 참고 추이일 뿐 현재 소스의 직접 A군 기준선이 아니다. 아직 현재505개 코드에서 새 전체 생성 성공이나 모델 간 품질 차이는 확인되지 않았다.
