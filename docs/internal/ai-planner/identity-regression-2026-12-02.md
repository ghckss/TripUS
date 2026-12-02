# 장소 동일성 회귀 수정과 실제 기록 평가

## 근거와 범위

실제 생성 `19d58e77-4764-4c8b-bb44-b86d14bff60c`는 291.713초, 46,535토큰, 최초 필수6 → 서버 보정5 → Repair3으로 저장에 실패했다. 칭티엔강 09:00→08:15 보정은 체류210분·ID를 보존하고 여유30→75분, 재조회 경로70→74분으로 이동 오류1개를 해결했다. 이 결과를 확인한 뒤 장소 동일성 회귀에 한정해 수정했다. 이번 수정 이후 실제 OpenAI/Places/Routes 호출은 0회이다. 프롬프트·모델·reasoning·호출 상한·스케줄러·경계·식사 정책은 변경하지 않았다.

## 동일성 근거와 순위

이름 말미의 `tea house`, `night market`, `museum`, `park`, `trail` 같은 시설 표현은 고유 식별어와 별도 근거로 취급한다. 이름 전체에서 무조건 단어를 삭제하지 않는다. 예를 들어 `Tea House Museum`의 내부 `Tea House`는 핵심 명칭으로 남고, 시설 종류·본점/분점·방향 구분도 유지한다. 기존 문자별 비교와 0.6 기준을 유지한다. Latin 고유 식별어는 토큰 단위로 비교해 Alpha/Alphabet 같은 부분 문자열 일치도 방지한다.

이름 전체 또는 비교 가능한 언어별 정확 명칭은 strength3, 충분한 부분 명칭 근거2, 번역 비교 불가1, 명백한 모순0이다. 적합성·지점·시설 충돌을 먼저 제외하고 동일성 강도, 기존 순위 점수 순으로 비교한다. 식사시설 가점5가 강한 정확 명칭 근거를 뒤집지 않는다. 목적 compatible은 이름 동일성의 증거가 아니다.

| 실제 요청 | 수정 전 | 수정 후 |
|---|---|---|
| Maokong Tea House | Mountain Tea House의 tea/house 2/3=.667, restaurant 가점5로 정확 후보보다 우선 | 말미 tea house 분리, 고유어 maokong은 Mountain 후보에서0/1. 정확 Maokong 후보3을 선택 |
| Ruifang Night Market | Ruifeng Night Market의 night/market 2/3=.667로 가오슝 선택 | ruifang 0/1로 거부. Ruifang Food Court/Old Street도 시설 구분이 달라 강제 선택하지 않고 null |
| Caoling Historic Trail | 이전 병기명 개선에서 영어 caoling 1/1=1.0 | 동일하게 정상 hiking_area 유지 |

Maokong 정확 후보 ID는 `ChIJA9P30zkBaDQR6BRIueOOjTA`, 다른 Mountain 후보는 `ChIJp5x9U9UBaDQRrOc_7VNZB48`다. 차·다과 시설이 정확히 매칭됐다고 실제 점심 충족으로 세지 않는다. 기존 식사 검증이 찻집 적합성을 review로 남기고 미확인 점심 누락을 검출한다.

가오슝 Ruifeng ID `ChIJG12iPwcFbjQR8vPAeEnvkX8` 거부로 191분 경로 오류 근거가 없어져도 정상 루이팡 저녁이 확보된 것은 아니다. 매칭 실패와 저녁 누락으로 남는다. 정확 Ruifang Night Market의 실재성을 이 기록만으로 확정하지 않는다.

## 최종 검증·보존 ID

새 추천에 다른 명칭이 직접 주입돼도 `PLACE_MATCH_MISMATCH/name_identity_conflict`로 거부한다. 비교 불가능한 번역은 `PLACE_IDENTITY_UNKNOWN`이며 정상 동일성 확정이 아니다. 사용자 지정 savedPlaceId와 `identityAction=preserve`는 이름 재검증을 생략하고 신규 검색하지 않는다. 기존 유형·운영시간·식사 등 검증은 유지한다.

## 정거장 유형

공통 검사에 tram_stop, light_rail_station, subway_station, bus_station, transit_stop, transit_depot 등을 포함했다. 관광지 이름에 연결된 정거장은 후보 및 최종 검증에서 거부한다. 명시적인 기차역·곤돌라·케이블카·트램 방문은 허용한다. bridge·fishing_pier를 일률적인 정거장으로 취급하지 않는다. 해당 정거장은 정상 점심으로도 세지 않는다.

유형 목록 근거: Google Places 공식 Place Types 문서, Transportation 표(2026-12-02 확인): https://developers.google.com/maps/documentation/places/web-service/place-types

## Jinguashi 의심 사례

요청은 `金瓜石黃金博物園區 (Jinguashi Gold Ecological Park)`다. 전체 후보에는 황금박물관(25.1061358/121.8596365), 진과스 황금관, Jinguashi Geopark, 관광안내소와 지우펀 금광 박물관(25.1076062/121.8425741), 사립 박물관 등이 함께 있다. 원래 선택은 지우펀 금광 박물관이다.

한국어 후보명과 한자·영어 요청의 동일성을 현재 문자열 자료만으로 입증할 수 없다. 같은 Ruifang 주소와 좌표 근접성은 동일 장소의 증명이 아니다. 해당 비교는 unknown(strength1)으로 유지하며 특정 박물관을 정답으로 하드코딩하지 않았다. 기존 거리 점수로 선택되는 사실은 확인했지만 올바른 매칭이라고 단정하지 않는다. 공식 별칭·실제 방문 구역 확인이 필요하다.

## 전체 기록 감사

- d6 실제 전체 후보19건: 현재19건 선택, 그중 이름 비교 unknown14건. 실제 기록 대비 변경은 이전에 정리한 Shifen Park 및 Generate/Repair Caoling2건뿐이며 이번 수정으로 그 밖의 선택은 변하지 않았다. 모든 선택이 독립적으로 정답 판정된 것은 아니다.
- 최신 전체 후보17건:15건 선택, 이름 unknown10건(선택된15건 기준). 명확한 Maokong 오매칭을 정확 후보로 수정, 가오슝 후보 거부, tram_stop을 제외해 어인부두의 다른 동일명 후보 선택. 정확 명칭 우선순위로 Maokong Gondola도 이전 역 후보 대신 정확 동일명 후보로 바뀐다. 새 후보의 실제 체험 지점과 연결 경로는 추가 확인 대상이다. 그 밖의 기존 선택은 유지된다.
- v24 단일후보10건: 알려진 사용 가능3건 유지, 잘못된 유형·터널·다른 장소7건 차단. 전체 검색 풀이 보존되지 않아 대체 정상 후보 선택률은 계산할 수 없다.
- 정답 라벨이 없는 모든 후보를 정상으로 가정해 정확도·오수락률을 산출하지 않았다. 선택 수와 unknown 수는 정확도가 아니다.

최신 전체 일정의 동일 ID+동일 출발시각 기록만으로 재평가하면 Generate 필수6→보정5다. 어인부두·곤돌라·찻집 ID 변경으로 경로5건이 unknown이며 추가 점심 누락이 드러난다. 기존 Repair는 원래 ID 이력을 public saved-reference 경로로 주입한 독립 평가이며 명시 preserve ID를 새로운 선택 결과로 바꾸지 않았다. Repair 필수5: 보존된 tram_stop 유형 불일치1, 루이팡 매칭 실패1, 점심·저녁 누락2, 비탄 이동 부족1. 잘못된 후보 거부·근거 소실을 일정 전체 해결로 계산하지 않는다. 원래 Repair가 새 Generate에 대응해 생성된 결과라고 주장하지 않는다.

## 테스트와 남은 일

실제 전체 후보 fixture와 단위 테스트에 정확 명칭 우선, 일반 시설명 단독/유사 고유어/시설 종류 충돌, 다른 구·분점, 직접 최종 검증, saved/preserve ID, 정거장 차단과 정상 교통 체험, 기존 전체 기록 감사를 포함했다. 최종 테스트 수와 실행 결과는 아래에 기록한다.

추가 공급자 조회가 필요한 항목은 변경된 어인부두·곤돌라·찻집 연결 경로와 구체적인 실제 방문 지점, Jinguashi의 신뢰 가능한 명칭 근거, 실제 식사 제공 여부다. 이번에는 조회하지 않는다. 예스지펀 요청 누락과 전체 생성 품질·평균 응답시간은 이 좁은 수정으로 해결됐다고 판단하지 않는다.

최종 검증 결과: API340 + 인프라4 + 모바일161 = **505개 통과**. 전체 typecheck·lint, API build, `git diff --check` 통과. 이전473개에32개를 추가했다. 유료 API 추가 호출 없이 실제 후보17+19건과 v24 단일후보10건을 감사했다. 최종 고정 재평가 trace는 `0fc20f3f-b654-41bc-83a3-454ae69fc068`이다. 고정 재평가의 요청 횟수는 실제 API 호출 수가 아니라 fixture 조회/캐시 사용이다.
