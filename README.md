# TripUS

> 장소를 모으는 순간부터 AI 일정, 여행 중 동선, 다녀온 기록까지 하나의 흐름으로 연결하는 여행 플래닝·기록 앱

[![CI](https://github.com/ghckss/TripUS/actions/workflows/ci.yml/badge.svg?branch=dev)](https://github.com/ghckss/TripUS/actions/workflows/ci.yml)
[![Mobile CI](https://github.com/ghckss/TripUS/actions/workflows/mobile-ci.yml/badge.svg?branch=dev)](https://github.com/ghckss/TripUS/actions/workflows/mobile-ci.yml)
![React Native](https://img.shields.io/badge/React_Native-Expo-000000?logo=expo)
![NestJS](https://img.shields.io/badge/API-NestJS-E0234E?logo=nestjs)
![AWS](https://img.shields.io/badge/Infra-AWS_CDK-FF9900?logo=amazonwebservices)

TripUS는 여행 준비 과정에서 흩어지는 장소, 일정과 여행 후 기록을 한곳에 모으기 위해 만든 모바일 서비스입니다. 사용자는 관심 장소를 먼저 저장하고, 자연어 요청으로 여행 전체 또는 특정 날짜의 일정을 만들 수 있습니다. 여행이 끝난 뒤에는 장소별 사진·별점·후기를 남기고 공유용 후기 카드로 정리할 수 있습니다.

이 저장소는 제품 기획, Expo 기반 iOS·Android 앱, NestJS API, PostgreSQL 데이터 모델, OpenAPI 계약과 AWS 배포 인프라를 함께 관리하는 pnpm 모노레포입니다.

## Product preview

<table>
  <tr>
    <td align="center"><img src="docs/portfolio/home.png" width="220" alt="TripUS 홈 화면" /><br /><strong>여행 홈</strong></td>
    <td align="center"><img src="docs/portfolio/trip-detail.png" width="220" alt="TripUS 여행 상세 화면" /><br /><strong>여행 상세</strong></td>
    <td align="center"><img src="docs/portfolio/place-library.png" width="220" alt="TripUS 장소 보관함 화면" /><br /><strong>장소 보관함</strong></td>
  </tr>
  <tr>
    <td align="center"><img src="docs/portfolio/itinerary.png" width="220" alt="TripUS 일정 편집 화면" /><br /><strong>일정·지도</strong></td>
    <td align="center"><img src="docs/portfolio/trip-record.png" width="220" alt="TripUS 여행 기록 화면" /><br /><strong>여행 기록</strong></td>
    <td align="center"><strong>iOS · Android</strong><br />하나의 제품 흐름과 디자인 시스템을 두 플랫폼에서 검증합니다.</td>
  </tr>
</table>

## 해결하려는 문제

여행 준비에는 지도 앱의 저장 목록, 메모, 검색 결과와 일정표가 따로 존재합니다. 장소를 모으는 것과 실제로 방문 가능한 하루를 만드는 일 사이에도 큰 간격이 있고, 여행이 끝나면 사진과 기억은 다시 흩어집니다.

TripUS는 이 과정을 다음 흐름으로 연결합니다.

```text
여행 생성 → 장소 수집 → AI 일정 구성 → 날짜별 편집·지도 확인 → 사진·별점 기록 → 후기 카드 공유
```

## 주요 기능

- **장소 보관함:** Google Places 검색, 대표 이미지와 설명, 유형별 필터, 복수 선택 관리
- **AI 일정 생성:** 사용자의 자연어 요청과 저장 장소를 바탕으로 전체 여행 또는 특정 날짜만 구성
- **일정 품질 보정:** 시각 역전, 중복 장소, 식사 누락과 위치 없는 행동형 항목을 검증하고 재구성
- **날짜별 일정 편집:** 시작·종료 지점과 숙소 연계, 드래그 앤 드롭 순서 변경, 숫자 핀 지도
- **여행 기록:** 장소별 방문 여부, 사진, 별점, 후기 관리와 완료 여행 다시보기
- **후기 카드:** 날짜별 일정과 대표 사진을 공유 가능한 이미지 묶음으로 생성
- **오프라인 재조회:** 조회한 여행·일정·장소·사용자 사진 메타데이터를 계정별 SQLite와 이미지 디스크 캐시에서 복원
- **소셜 인증·플랜:** Google·Apple 로그인, Free/Plus 권한과 AI 사용량 관리

## 기술적으로 집중한 부분

### 1. AI 결과를 바로 저장하지 않는 생성 파이프라인

모델의 첫 응답을 그대로 노출하지 않고 구조화 응답 검증, 장소 식별, 일정 규칙 검사와 필요한 부분의 보정을 거칩니다. 전체 일정 생성과 날짜별 업데이트는 동일한 도메인 규칙을 공유하면서도 사용자가 수정하지 않은 날짜를 보존합니다.

### 2. 모바일과 API 사이의 계약 자동화

NestJS DTO에서 OpenAPI 문서를 만들고 `@tripus/api-client` 타입을 생성합니다. CI에서는 계약 생성 후 diff를 검사해 서버 응답과 모바일 타입이 조용히 어긋나는 문제를 막습니다.

### 3. 오프라인을 고려한 다층 캐시

TanStack Query의 서버 상태, SQLite 읽기 캐시와 Expo Image 디스크 캐시의 책임을 분리했습니다. 사용자가 등록한 사진은 안정적인 사진 식별 키로 재사용하고, 저장 정책이 다른 외부 장소 이미지는 메모리 캐시로 제한합니다.

### 4. 실제 배포를 전제로 한 AWS 인프라

AWS CDK로 개발·운영 스택을 분리하고 Lambda Web Function, Aurora PostgreSQL Serverless v2, RDS Proxy, S3, Secrets Manager와 CloudWatch 모니터링을 구성했습니다. GitHub Actions는 OIDC로 AWS 권한을 받아 API 변경 경로에서만 배포를 실행합니다.

## Architecture

```mermaid
flowchart LR
  subgraph Mobile[Expo React Native]
    UI[Expo Router · Domain UI]
    Query[TanStack Query]
    Cache[SQLite · Image cache]
    UI --> Query --> Cache
  end

  subgraph Backend[NestJS API]
    REST[REST · OpenAPI]
    Domain[Trip · Place · Itinerary · Record]
    Adapters[OpenAI · Google Maps · Photo storage]
    REST --> Domain --> Adapters
  end

  subgraph AWS[AWS]
    Lambda[Lambda Web Function]
    DB[Aurora PostgreSQL · RDS Proxy]
    S3[S3]
    Secret[Secrets Manager]
  end

  Mobile -->|generated API client| REST
  REST --> Lambda
  Lambda --> DB
  Lambda --> S3
  Lambda --> Secret
```

## Tech stack

| 영역 | 기술 |
| --- | --- |
| Mobile | React Native, Expo, Expo Router, TypeScript, TanStack Query, SQLite, React Native Maps |
| API | NestJS, TypeORM, PostgreSQL, Swagger/OpenAPI, AWS SDK v3 |
| AI·외부 연동 | OpenAI structured output, Google Places·Maps, S3 photo storage |
| Infrastructure | AWS CDK, Lambda Web Function, Aurora Serverless v2, RDS Proxy, S3, Secrets Manager, CloudWatch |
| Quality | Jest, React Native Testing Library, Maestro, ESLint, TypeScript, GitHub Actions |

## Repository structure

```text
apps/
  mobile/        Expo React Native 앱
  api/           NestJS API
packages/
  api-client/    OpenAPI 생성 클라이언트
  contracts/     생성된 API 계약
infra/           AWS CDK 스택과 배포 도구
docs/            제품·기술·운영 문서
```

## Quality gates

```bash
pnpm contracts:generate
pnpm typecheck
pnpm lint
pnpm test
pnpm build
pnpm deploy:synth
```

- Pull Request와 주요 브랜치에서 전체 타입 검사·린트·테스트·빌드 수행
- 모바일 변경은 별도 CI에서 앱과 생성 클라이언트를 검증
- API·인프라 변경만 개발 AWS 배포 워크플로를 실행
- CDK synth와 보안 규칙 검사를 배포 전 수행

## Local development

### Requirements

- Node.js 22.13+
- pnpm 11.11+
- Docker
- iOS: Xcode / Android: Android Studio

### API

```bash
pnpm install
cp .env.example .env
cp apps/api/.env.example apps/api/.env
pnpm db:up
pnpm --filter @tripus/api migration:run
pnpm --filter @tripus/api dev
```

### Mobile

다른 터미널에서 Development Build용 Metro를 실행합니다.

```bash
cp apps/mobile/.env.example apps/mobile/.env
pnpm --filter @tripus/mobile start
```

네이티브 Development Build가 없다면 환경 변수를 설정한 뒤 플랫폼 빌드를 생성합니다.

```bash
pnpm --filter @tripus/mobile ios
pnpm --filter @tripus/mobile android
```

기본 설정에서는 AI·지도·사진 저장소에 로컬 어댑터를 사용합니다. OpenAI, Google Maps, S3와 소셜 로그인 설정은 [환경 변수 가이드](docs/environment.md)를 참고하세요. 실제 키와 자격 증명은 커밋하지 않습니다.

## Documentation

- [제품 기획](docs/product-plan.md)
- [기술 아키텍처](docs/technical-architecture.md)
- [디자인 시스템](docs/design/field-notes.md)
- [오프라인 캐시](docs/mobile-query-cache.md)
- [테스트 전략](docs/testing.md)
- [AWS 배포](docs/aws-deployment.md)
- [모바일 배포](docs/mobile-deployment.md)
- [UI·제품 변경 기록](docs/product-change-log.md)

## Project status

스토어 출시를 목표로 개발 중인 개인 프로젝트입니다. 핵심 여행 생성·편집·기록 흐름과 개발 AWS 배포 환경을 구현했으며, 상용 인앱 결제와 스토어 심사를 위한 운영 정책을 준비하고 있습니다.
