# Unknown 안정화 완료 확인 및 기준 버전

2026-12-02. 이번 마지막 확인에서는 제품 코드·프롬프트·모델·매칭·Repair·저장 정책을 수정하지 않았다. 실제 OpenAI/Places/Routes 호출 및 운영 DB 연결은 0회다. 구현 완료와 실제 서비스 품질 확보를 구분한다.

## 1. Unknown의 채택·저장·fallback

| 조건 | AI 후속 단계 | 채택·저장 조건 | fallback |
| --- | --- | --- | --- |
| error 없이 identity unknown만 존재 | 추가 요청 없으면 생략, 있으면 의미적 Review | error가 없으면 가능 | Review 실행 후 실패해도 가능 |
| identity requires review 존재 | Repair 실행 대상 | Repair 후 review가 남아도 error 없으면 가능 | 초안에 error가 없으면 가능 |
| Repair가 ID를 보존하고 Unknown 유지 | 새 검색 없이 기존 근거 보존 | error 없으면 가능 | 초안에 error가 없으면 가능 |
| Repair 게이트 실패, 초안에 unknown/review만 존재 | Repair 물리 검증 미실행 | 초안을 채택할 수 있음 | 가능. 미실행 비교는 unverified |
| 잠정 장소의 운영시간·경로 검증 정상 | identity review로 Repair 가능 | 물리 정상은 동일성 증명이 아니지만 기존 정책상 error 없으면 가능 | 동일 |
| 사용자 직접 저장 ID | 새 이름 조회 생략, 기존 사용자 출처 | 다른 필수 오류 없으면 가능 | 동일 |

OpenAI adapter는 draftIssues/reviewIssues에 severity=error만 합산하며 최종 service도 finalAssessment.issues 중 error만 저장 차단한다. review가 있다고 최종 저장을 반드시 막는 계약은 없다. 남은 시간이 짧고 초안 필수 오류가 없으면 후속 Review/Repair보다 초안을 채택하는 기존 분기도 유지한다. actualMeals 오류 등 별도 필수 오류가 있으면 이 표의 허용 조건에 해당하지 않는다.

임시 모의 검증 4개(unknown only/identity review/보존 Unknown/게이트 실패 fallback)를 실제 adapter mock에 실행했다. unknown only는 AI1·평가1, 나머지는 AI2이며 정상 Repair 평가는2, 게이트 실패는평가1 후 초안 채택을 확인했다. 해당 파일은 제거해 고정 523개 테스트 기준은 유지했다. 임시 실행에서는 기존 adapter 테스트를 포함한45개가 통과했다. 실제 DB 저장을 했다는 뜻은 아니다. 서비스 저장 허용 여부는 기존 통과 테스트와 최종 error 필터 코드로 확인했다.

Unknown 근거는 요청 중 내부 맵·assessment와 디버그 활성화 시 로컬 추적 파일에 남는다. DB에 identityEvidence/검토 이력을 새로 저장하지 않는다. 사용자 응답은 status/conflicts/itinerary/failureReason이며 identity unknown이나 별도의 경고를 노출하지 않는다. 따라서 잠정 장소를 사용자가 확정 장소와 구분할 수 없는 위험은 남는다. 이를 이번에 등급 상향하거나 정책 변경하지 않았다.

## 2. Hobe Fort와 어인부두

공식 박물관은 滬尾礮臺와 Hobe Fort를 같은 시설로 병기한다. 신베이시 관광 공식 페이지의 주소 No.34, Ln.6, Sec.1, Zhongzheng Rd.는 기록 후보 Hobe Fort(ChIJU92su06lQjQRXPCBsEmvUZM)의 주소와 일치한다. 공개 명칭·주소에 근거하면 요청한 포대의 정상 후보로 판단할 수 있다. Google ID 자체가 공식 인증됐다는 뜻은 아니다. 현재 코드가 이를 거부하는 것은 정상 후보 오거부 사례로 기록한다. 공개 정보로 라벨을 보강했으며 제품 규칙에 특정 장소를 추가하지 않았다.

기록의 primaryType은 null이고 types는 없다. 당시 field mask에 primaryType은 있었지만 types는 없었다. 공급자가 왜 primaryType을 생략했는지는 저장된 자료로 알 수 없다. 신규 types 필드가 더 많은 시설 근거를 줄 가능성은 있지만 이 ID의 실응답은 호출하지 않아 알 수 없다. 공식 관광 페이지와 운영 주체의 정규 운영시간 설명도 다르므로 실제 방문일 특별 운영시간까지 검증됐다고 하지 않는다.

공식 어인부두는 Guanhai Rd.199의 항구·목재 데크·연인교·일몰 경험을 설명한다. 기록의 fishing_pier와 observation_deck 모두 같은 도로명199 주소다. 이전 라오지에는 Zhongzheng/Chongjian/Qingshui 일대이며 전망대까지 기록 좌표상 직선 약3.56km다. 이는 실제 이동시간 계산이 아니다.

현재 전망대는 25.1820546/121.4117403, 원래 fishing_pier는25.1835039/121.4114078이다. 목적상 관련 지점이지만 전망대만 방문하는 것을 목재 데크·연인교를 포함한85분 부두 경험과 동일하게 단정할 근거는 없다. Google ID별 실제 접근점은 unknown이다.

선택 영향도 확인했다. 해당 날짜 앞선 선택에는 부두 세 후보의 Google ID가 사용되지 않아 중복 ID 감점은 이번 선택에 영향을 주지 않았다. 세 후보는 모두 명칭Unknown/동일 강도/목적 적합이다. 도시 anchor를 제거하면 공급자 첫 후보 위런마토우가 선택되고, 현재 도시 anchor를 적용하면 거리 가점으로 전망대가 선택된다. 이전 보고의 '사용ID·거리까지 적용'은 전체 선택 함수의 입력 설명이며 실제 원인은 이 사례에서 거리 가점이다. 이를 동일성 확인으로 계산하지 않는다.

공식 근거: 신베이시립 담수고적박물관 滬尾礮臺 안내(https://www.tshs.ntpc.gov.tw/xmdoc/cont?sid=0K268553677506787280&xsmsid=0K268371586810113165), 신베이시 관광 Hobe Fort(https://newtaipei.travel/en/attractions/detail/111533), Fisherman's Wharf(https://newtaipei.travel/en/attractions/detail/111429). 확인일2026-12-02. 운영시간 검증 자료와 명칭·주소 라벨을 구분한다.

## 3. Places 필드 지원 및 요금

변경 전 mask:
places.id,places.displayName,places.formattedAddress,places.primaryType,places.location,places.regularOpeningHours,places.utcOffsetMinutes

변경 후 mask: 위 항목 + places.types,places.addressComponents. languageCode=ko 유지. displayName은 공식 LocalizedText{text,languageCode}이며 언어는 기존 displayName 응답의 하위 필드다. addressComponents/types/displayName은 모두 Text Search Pro 필드다. regularOpeningHours가 이미 Enterprise를 요구하므로 변경 전후 Text Search Enterprise(E967-44BC-B44D)다. 공식 최고 요청필드 SKU 규칙상 이 두 필드 추가만으로 상위 SKU가 되지 않는다.

2026-12-02 확인한 Global 표준 종량제는 월 무료1000회, 첫 유료 구간 100000회까지 USD35/1000회(0.035/회), 이후 구간28/21/10.50/2.63달러/1000회다. 같은 구간·같은 요청 수라는 가정에서 이번 field mask 변경의 표준 단가 차이는0이다. 실제 계정의 계약·지역·무료량·할인·청구는 확인하지 않았다. 실제 비용 절감 또는 실제 지불액0을 주장하지 않는다. 신규 필드 실제 제공 여부도 모의 테스트만 확인했다.

공식 근거: Place Data Fields(https://developers.google.com/maps/documentation/places/web-service/data-fields), SKU details(https://developers.google.com/maps/billing-and-pricing/sku-details/places), Global pricing(https://developers.google.com/maps/billing-and-pricing/pricing), Place/LocalizedText reference(https://developers.google.com/maps/documentation/places/web-service/reference/rest/v1/places). 가격은 확인 시점 기준이다.

## 4. 제한된 장소 라벨

| 사례 | 라벨과 근거 | 남은 한계 |
| --- | --- | --- |
| Caoling | 기록의 정확 영문명 Caoling Historic Trail·hiking_area를 정상 명칭 후보로 확인 | 기록에 없는 실제 경로는 미확인 |
| Maokong Tea House | 정확 영문명 후보 선택, Mountain Tea House는 명백히 다른 이름 | 실시간 영업/지점 확인 아님 |
| Ruifang | Ruifeng Night Market은 다른 이름, 정상 후보 부족 | 요청 야시장의 실제 적절 장소 미확보 |
| 첸수이완 | 홍콩 South Bay Beach는 국가가 다른 장소, 정상 후보 부족 | 대만 실제 후보 미확보 |
| 진즈훙자오러우위안 | 진펑루러우판은 다른 명칭/다른 지역 식당, 후보 부족 | 요청 식당 실제 API 후보 미확보 |
| 쑹주위안 | 중산당은 식당 동일성·시설 근거 부족, 정상 후보 부족 | 검색 풀 전부 실물 정답 조사한 것은 아님 |
| 어인부두 | 라오지에는 다른 방문 지점, 전망대는 관련 시설/동일 경험 미확인 | 전망대 ID 실제 접근·데크 동선 미확인 |
| Hobe Fort | 공식 병기명·주소 일치로 정상 동일 장소 라벨 보강 | primaryType 누락 원인/새 types 실응답 미확인; 코드 오거부 유지 |
| Jinguashi | 지우펀 금광 박물관 ChIJdwEakD1FXTQRuM7SeyS4Tp8 선택은 동일성 근거 부족 | 요청 金瓜石黃金博物館과 동일한 시설이라고 확인하지 않음 |

정확 명칭 일치는 기록의 명칭 근거 수준이며 모든 시설의 독립 현장 확인을 뜻하지 않는다. 이9사례 외 전체 후보를 정답으로 라벨링하지 않았다.

## 5. 고정 기준

소스 SHA256: 47f32b02c17be11eab546b751e4393ae489d1004ed42aa19bb842da70839dbaf
범위185파일: API src TypeScript(테스트 포함)+lockfile/API package/tsconfig. JSON fixture는 별도 해시 목록으로 보존한다. 이전505개 A/B 기준 bdc988a1ea60349d72749e6c9c0684cc8684a151cdc5aac5c1123b4697c2e8eb와 구분한다. 현재 기준의 실제 A/B 생성은 하지 않았다.

Generate 전체 프롬프트 SHA256: ff003678c0e6e37f08919f707c8d191e1afac74a65ffb1eda297e2b13641eb91
Repair 실제 전체 시스템 프롬프트 SHA256: ad991e15b3babc5991828d45332fa102a94795aac7b9ef082b7e8e790af64693
프롬프트 버전: 2026-12-02-stable-identity-v25. Repair supplement 단독 해시와 구분한다.

현재 로컬 명시 설정: gpt-5-mini/600000ms/재시도0/output64000. reasoning 요청 필드 생략(이전 실제 응답medium). 단계별 모델 분리 없음, OpenAI 최대2호출, Generate 검색required/Review·Repair auto. 출력 구조 및 per-draft ID enum builder 유지. 기존 예시 스키마의 ID enum을 새 생성에 재사용하지 않는다.

baseline.json에 전체 파일·fixture·builder 해시, 설정·field mask·Unknown/Preserve/검증실행/최종저장 정책·dirty 워킹 트리와 HEAD를 기록했다. HEAD c27f4a4d84b9d044d88ac11e907e734ca36d54a9, branch dev. 소스 archive는 로컬 .data/model-comparison-baselines/<소스해시>/source.tar.gz에 보존하며 .env는 포함하지 않았다. 커밋/push하지 않았다.

## 6. 종료 판단과 제한

안정화 구현과 추적 결함 수정은 완료했다. 추가 무조건 수정해야 할 런타임 버그를 이번 확인에서 새로 확정하지 않았다. Hobe Fort 정상 후보 오거부와 Unknown을 사용자 경고 없이 저장 가능한 기존 정책은 알려진 위험으로 남긴다. 신규 근거·시설 명칭을 하드코딩하거나 저장 등급을 바꾸지 않았다.

다음 실제 생성은 별도 가설과 비용 범위 아래 수행해야 한다. 지금 기준에는 실제 신규 field 응답, 새 장소 ID 경로, 특별 운영시간 및 Unknown 노출·저장 정책의 한계가 있다. 단일 타이베이 결과로 평균 품질을 판단할 수 없다. 이번 마지막 확인을 끝으로 장소 매칭·추적 안정화 작업을 종료하고 모델/프롬프트 비교는 별도 작업으로 남긴다.
