# AI 일정 추적 구현 및 타이베이 재현 결과

## 범위와 보존한 설정

여행 경험 설계 프롬프트 v23, 모델·reasoning·토큰 제한, Generate required / Review auto 검색, 검토 상시 실행과 잔여시간 예외, 입력·출력 JSON, 매칭 첫 후보 선택, 시작·종료·숙소·잠긴 방문 정책은 변경하지 않았다. 원인 관찰을 위한 파일 수집·비교·로컬 재현 도구만 추가했다. 신규 DB 테이블·원격 저장소·추가 경로 계산·시간 보정·자동 재생성은 없다. UI와 서비스 제품 정책은 변경하지 않아 제품 변경 기록은 추가하지 않았다.

[실제 흐름·활성화·파일·보관·재현 명령](../../ai-planner-debugging.md)에 전체 사용법이 있다.

## 실행과 입력 등가성

- 기존 생성: `15bc47d2-6f7d-46a9-92b1-a534300d6dbe`, 한국 시간 2026-12-02 01:17~01:19. 이전에 복구한 OpenAI JSON과 앱 최종 캐시를 근거로 분석했다. 당시 매칭 검색 응답 원문은 남아 있지 않아 그 단계의 상세 실패 원인을 단정하지 않는다.
- 새 재현: `646570f4-e7bf-4a49-9fb9-5aebb7d02a7d`, 한국 시간 2026-12-02 01:44:11~01:46:34, 실제 OpenAI·Google Places 호출 1회 실행.
- 입력: 2026-11-03~07 타이베이 4박 5일, 빈 등록 장소, 기존 시작·종료 지점과 숙소, 자연·여유 및 예스지펀 요청을 그대로 사용했다. 새 OpenAI user JSON과 이전 저장 입력의 deep equality가 true이며 system 메시지도 동일했다.
- 모델: 두 단계 모두 `gpt-5-mini-2025-08-07`, 응답의 reasoning effort=medium. 기존 요청처럼 reasoning 파라미터를 명시하지 않았다. max_output_tokens=64,000, 전체 timeout=600,000ms, SDK maxRetries=0 유지.
- 실제 AiPlanningService와 ItinerariesService의 정렬·매칭·충돌 검사·병합·경계 직렬화를 실행했지만 Repository/트랜잭션 포트는 메모리로 대체했다. 실제 사용자 DB·기존 일정·사용량 카운터를 변경하지 않았다. PostgreSQL 저장·작업 선점·HTTP 인증을 포함한 종단간 테스트는 아니다.
- 로컬 비공개 trace는 API 작업 폴더의 `.data/ai-planner-debug/<generationId>`에 있다. 원문·개인 여행 데이터는 Git에 추가하지 않았다. 재현 로그 `/tmp/tripus-live-replay.log`의 기존 call_usage 이벤트를 사용했다.

| 단계 | 입력 | 출력(추론 포함) | 출력 중 추론 | 캐시 입력 | 총 토큰 | 검색 | 소요시간 |
|---|---:|---:|---:|---:|---:|---:|---:|
| Generate | 22,964 | 8,796 | 7,552 | 8,576 | 31,760 | 2 | 100.390초 |
| Review | 11,389 | 3,275 | 2,176 | 8,704 | 14,664 | 0 | 38.126초 |

표는 기존 call_usage로부터 작성한 분석 결과이며 추가 usage 로그를 발생시키지 않았다. 이번 1회 결과로 품질·비용 개선을 통계적으로 검증했다고 볼 수 없다.

## 수집 결과와 단계별 변화

72개의 순번 trace 파일이 생성됐고 크기 제한으로 생략된 이벤트는 없었다. Generate·Review·선택 결과·최종 반환을 확인했다. 두 단계 모두 서버 유효성 오류는 없었고 Review를 채택했다. 이 유효성 검사는 날짜·형식·겹침·경계 검사이지 관광·식사·실제 운영·이동 품질 검사가 아니다.

| 날짜 | Generate 방문 | Review 방문 | 최종 실제 방문 | Review 점심 | Review 저녁 |
|---|---:|---:|---:|---:|---:|
| 11/3 | 2 | 2 | 2 | 0 | 1 |
| 11/4 | 3 | 3 | 3 | 1 | 0 |
| 11/5 | 5 | 5 | 5 | 1 | 0 |
| 11/6 | 2 | 2 | 2 | 1 | 0 |
| 11/7 | 1 | 1 | 1 | 0 | 0 |

마지막 두 열은 AI가 지정한 mealType의 수이며 실제 식당 보장을 뜻하지 않는다. 예를 들어 곤돌라를 dinner, 해변을 lunch로 지정했다. 최종 저장에는 mealType 자체가 없다.

- Generate→Review: 장소 추가·삭제는 없었다. 11/5 Jiufen Old Street 체류 120→150분, A-Mei Tea House 시작 12:30→13:15·체류 90→75분을 변경했다. 나머지 날짜는 유지했다.
- 선택 결과→최종: 실제 방문 13개 전부 보존, 시작 시각·체류시간 변경 0건. Google 이름·ID 연결, 위치·태그 변경, position 재부여 및 mealType 저장 누락이 관찰됐다. 숙소 항목 8개와 가상 공항 경계 2개를 관광·식사 방문과 구분했다.
- 매칭: `Yangmingshan National Park`→`양밍 산`, `草山食堂 (Caoshan Canteen)`→`草山夜未眠景觀餐廳`, `A-Mei Tea House (阿妹茶樓)`→`아메이차루(포토존)` 등의 실제 대응을 수집했다. 검색 자체는 성공으로 분류되지만 의미적으로 올바른 대응이라는 검증은 없다.
- 경로: 호출 0회. 방문 간 시간 간격은 수집했지만 실제 이동시간·교통수단·이동 여유 부족 여부는 null이다. 새 도구도 이 단계를 추가하지 않았다.

## 검색 기록

기존 실행의 저장 응답에는 상세 검색 action이 없었고 Review searchContext도 빈 배열이었다. 새 실행의 실시간 응답에는 action·queries·sources가 제공되어 모두 trace에 저장됐다. 같은 모델이라도 이전 조회에서 없던 정보가 이번 응답에 있다고 가정해 과거 실행의 검색 근거를 보완하지 않았다.

새 Generate의 첫 검색 호출에 포함된 쿼리:

- Yehliu Geopark opening hours
- Maokong Gondola hours
- Yangmingshan National Park opening hours Xiaoyoukeng
- A-Mei Tea House Jiufen 阿妹茶樓 opening hours

두 번째 검색 호출:

- Yangmingshan restaurant '草山食堂' 'Yangmingshan restaurant' '草山'
- Beitou restaurants near Thermal Valley 'Beitou restaurant' '地熱谷 餐廳'

sources 원문에는 곤돌라·시정부·관광기관·찻집 공식 사이트와 다른 매체가 함께 포함됐다. sources는 어떤 사실이 검증됐다는 판정이 아니라 공급자가 반환한 URL 목록이다. 모든 URL을 사용자가 실제 방문할 날짜의 신뢰할 운영 근거로 간주하지 않는다. Review에는 기존 정책대로 action을 최대 6개·각 1,000자로 제한한 문자열 2개가 전달됐고 추가 검색은 없었다. 이 잘린 문자열이 유효 JSON이라는 보장은 없다. 정책 변경 없이 그대로 관찰했다.

## 문제별 최초 발생 단계

| 확인 대상 | 기존 실행의 원문·최종 데이터 | 새 실제 재현 | 원인 단계와 확실성 |
|---|---|---|---|
| 양명산·MaoKong의 모호함 | Generate부터 국가공원·지역 전체를 visit으로 출력. Review가 구체화하지 않음 | Generate의 Yangmingshan National Park가 Review에서도 유지되고 매칭 시 광역 지점 `양밍 산`으로 연결됨. Maokong은 곤돌라 하나로 출력하지만 설명은 찻집·마을 경험을 묶음 | 넓은 방문 정의는 Generate부터 존재. 장소 매칭이 대표 좌표 하나로 구체화하는 단계도 관찰됨. 해당 좌표가 실제 관람 출발점인지 보장되지 않음 |
| 베이터우온천박물관 늦은 방문 | Generate 16:15/45분 → Review 18:50/30분, 최종도 18:50 | 박물관이 없어 이번에는 재현되지 않음 | 시간 변경의 최초 단계는 기존 Review로 확정. 당시 날짜의 특별 운영 공지까지 이번에 전수 검증한 것은 아님 |
| 구체적 식당 부족 | Generate가 지역·시장·자연 명소에 mealType을 부여하고 실제 식당이 드묾. Review도 유지 | Generate에서 곤돌라=dinner, 해변=lunch, 식당은 草山食堂·찻집만 선정. Review 유지 | 식사 장소 선택 문제는 Generate. 매칭에서 草山食堂이 다른 상호로 연결되는 별도 문제도 발생. 동일 업장 여부는 확인되지 않음 |
| 점심·저녁 누락 | 기존 첫날 竹子湖 lunch가 Review에서 17:15/null로 바뀌어 점심 분류가 사라짐. 다른 날짜의 AI 식사 분류는 남지만 저장에서는 모두 mealType이 사라짐 | 11/4·5·6 dinner=0, 마지막 날 lunch=0이 Generate부터 존재하고 Review가 유지 | 방문 누락과 분류 손실은 다른 문제. 새 실행의 부족은 Generate→Review 유지, 저장에서 mealType이 사라지는 것은 서버 물질화·저장 표현의 한계 |
| 단수이 라오지에 중복 | Generate에서 11/6 12:15와 18:00에 같은 이름으로 2회 출력, Review·저장도 유지 | 단수이 방문이 없어 재현되지 않음 | 기존 Generate 최초. 같은 Google ID 재사용은 이미 두 번 존재하던 방문의 이름을 새로 중복시킨 원인이 아님 |
| 관두 이후 단수이 왕복 | Generate부터 단수이→관두→단수이 순서. Review·저장 유지 | 해당 권역이 없어 재현되지 않음 | 기존 Generate의 동선, Review에서 미수정. 서버가 이 순서를 새로 만든 것은 아님 |
| 이동시간 부족 | 짧은 간격은 원문에서 관찰되나 당시 구간 실제 경로 기록은 없음 | 실제 생성 경로 API 호출이 없어서 부족 여부는 미확인 | 계획 단계의 이동 여유와 저장 전 경로 검증 부재를 구분해야 함. 실제 부족을 이번 작업에서 확정하지 않음 |
| 도착일 과밀 | Generate 첫 방문 09:00→Review 15:00으로 이동하면서 방문 5개를 15:00~21:00에 유지. 체류 합 315분/활동 구간 360분, 방문 사이 45분만 남음 | 첫날 2개로 이번에는 같은 과밀 양상이 재현되지 않음 | 기존 Review에서 시간 압축 발생. 서버는 시작·체류를 바꾸지 않음. 실제 이동과 피로 부담은 별도 평가 필요 |

박물관 시간에 대한 외부 대조: [타이베이시 공식 운영시간표](https://www-ws.gov.taipei/001/Upload/308/relfile/10162/9434690/e8f013b6-d261-4843-ada7-aa0e810182bc.pdf)는 일반 실내 운영을 화~일 10:00~18:00로 기재한다. 기존 Review의 18:50은 이 일반 시간표와 충돌한다. 다만 자료 연도·특별 공지와 실제 방문일을 구분한다. [문화국 공지](https://english.culture.gov.taipei/News_Content.aspx?n=1720A1EC75EF55C2&s=0E55C6697FECDF84&sms=9A458AE5B5A5330A)의 전관 보수 휴관 시작일은 2026-11-09이므로 11/3 방문을 그 휴관 기간 때문에 불가능하다고 판단하지 않았다.

추가 발견: 새 매칭에서 선택한 `草山夜未眠景觀餐廳`은 반환된 regularOpeningHours상 수요일 17:00 개장인데 저장된 점심은 13:30이다. **현재 반환된 일반 영업시간 기준 충돌**이며 11/4 당시의 특별 운영까지 확인한 판정은 아니다. 새 생성의 모호한 식당 이름과 첫 후보 매칭, 매칭 후 운영시간 미검사가 연결되는 사례다. 알고리즘은 이번에 수정하지 않았다.

## 권장 후속 수정과 영향 파일

| 원인 | 권장 사항 | 검토할 파일·함수 |
|---|---|---|
| 광역 장소·식사 오분류 | 방문 가능한 개별 시설인지와 실제 식사 장소인지 구분하는 기준 설계. 프롬프트만 추가하지 말고 mealType·장소 유형 검증의 책임을 결정 | ai-planner-prompts.ts / AI_PLANNER_SYSTEM_PROMPT, openai-ai-planner.adapter.ts / validateAiPlan |
| 검토 후 운영·식사 오류 유지 또는 새 오류 | Review 전후 검증 범위에 실제 운영시간·식사시간을 추가할지 설계하고 정상 방문 보존/보정 결과를 평가 | adapter executeGenerate/runPass, validateAiPlan |
| 첫 검색 결과의 상호·위치 차이 | 이름/지역/장소 유형의 일치도와 후보 불확실성, 후보 선택 실패 시 동작을 설계. 새 장소 매칭 이후 운영시간을 다시 검사할지 결정 | ai-planning.service.ts / materializeVisits, google-place-search.adapter.ts / search/textSearch |
| 실제 이동 검증 없음 | 경로 조회 후 어느 단계에서 검사·재계획할지 비용·지연·경계 의미를 포함해 별도 설계. 이동시간을 임의로 시각에 더하는 단순 보정은 금지 | RoutesService.transit, GoogleRoutesAdapter.transit/representativeDepartureTime, AiPlanningService.executeGenerate |
| mealType 손실 | 저장·반환·클라이언트 계약까지 보존할 필요가 있는지 먼저 결정. 현재 진단 provenance는 저장 필드 대체물이 아님 | materializeVisits, PlannedPlacement, itinerary-item.entity.ts, ItineraryResponseDto, ItinerariesService.replace/replaceDay/read |
| 검색 메타데이터 누락·잘림 | 실제 action 유무와 버전별 반환 차이 측정 후 구조화된 제한/근거 전달 방식 검토 | OpenAiPlannerAdapter.runPass의 searchContext 수집·Review 입력 구성 |
| 영속 작업 ID와 내부 생성 ID 분리 | 이번에는 `job.link`로 연결만 추가. ID 통일은 로그 조회·상태 API·재실행 호환성을 함께 검토 | AiPlanningJobsService.execute, AiPlanningService.generate |

위 항목은 원인별 권장안이며 이번에 구현하지 않았다. 관찰 1회나 방문 수 감소만으로 어느 모델·프롬프트가 더 좋다고 판정하지 않는다.

## 검증

API 전체 테스트에서 30개 파일 219개 테스트가 통과했다. 추가 검증에는 기본 비활성화·prod 차단·동시 요청 분리·파일 권한·민감 필드 마스킹·보관/크기 제한·파일 실패 시 결과 보존·SDK 파싱 실패 원문·숨겨진 추론 제외·토큰 중복 미기록·매칭/최종 결과 수집·중복 방문의 비교·저장 mealType 미확인 처리가 포함된다. 전체 모노레포 테스트 384개(API 219·인프라 4·모바일 161), 전체 타입 검사·린트와 API 빌드가 통과했다. 실제 API 재현은 위 1회이며 운영 DB 종단간 검증은 수행하지 않았다.
