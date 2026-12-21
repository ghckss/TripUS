# TripUS AWS 배포 가이드

## 범위

현재 CDK 구성은 서울 리전(`ap-northeast-2`)을 기본으로 NestJS API와 데이터 계층을 배포한다.

```text
React Native
  -> Lambda Web Function endpoint
     -> NestJS API (Node.js 24, arm64)
        -> RDS Proxy -> Aurora PostgreSQL Serverless v2
        -> S3 원본/파생 사진
        -> Secrets Manager
```

`dev`는 mock AI·지도와 development 인증이 기본이다. 이 endpoint는 인터넷에 공개된 개발 사용자 접근을 막기 위해 `IamAuth`로 생성된다. 외부에 공개하는 환경에는 반드시 JWT 인증과 실제 공급자 키를 사용한다.

## 사전 조건

- Node.js 22.13 이상, pnpm 11.11
- AWS CLI v2와 배포 계정 자격 증명
- AWS CDK bootstrap 권한
- 로컬 `zip` 명령

배포 계정과 서울 리전을 확인한다.

```bash
aws sts get-caller-identity
aws configure get region
```

리전이 비어 있거나 다르면 현재 셸에 `AWS_REGION=ap-northeast-2`와 `CDK_DEFAULT_REGION=ap-northeast-2`를 설정한다. 장기 액세스 키를 저장소 `.env`에 넣지 않는다.

## 로컬 검증과 최초 bootstrap

```bash
pnpm install --frozen-lockfile
pnpm deploy:synth
pnpm deploy:bootstrap
```

`deploy:synth`는 API를 빌드하고 운영 의존성 및 Linux arm64 Sharp 바이너리를 zip으로 만든 뒤, CDK strict validation과 `cdk-nag` 검사를 수행한다.

## 개발 환경 배포

변경 사항과 IAM 확장을 먼저 확인한다.

```bash
pnpm deploy:diff --context stage=dev --context applicationDatabaseRotation=true
pnpm deploy:aws --context stage=dev --context applicationDatabaseRotation=true
```

루트 `pnpm` 스크립트에는 CDK 인자 앞에 별도 `--`를 넣지 않는다. `pnpm deploy:synth -- --context stage=prod`처럼 실행하면 `--` 뒤의 값이 CDK context가 아니라 위치 인자로 처리되어 기본 `dev` 스택을 대상으로 할 수 있다.

기본 dev endpoint 호출에는 AWS SigV4 서명이 필요하므로 일반 모바일 앱의 API 주소로 직접 사용할 수 없다. 실제 기기에서 AWS dev 환경을 사용하려면 `authMode=jwt`로 데이터 스택을 먼저 배포하고 운영 환경과 같은 방식으로 OIDC Client ID를 runtime secret에 넣은 뒤 API 스택을 배포한다.

배포 중 다음 작업이 자동으로 실행된다.

1. 상태 저장 스택을 먼저 생성한다.
2. API zip을 전용 버전 관리 S3 버킷에 업로드한다.
3. 배포 전용 Lambda가 TypeORM migration을 트랜잭션으로 적용한다.
4. migration 성공 후에만 새 Web Function revision과 endpoint를 활성화한다.

JWT 모드에서 출력된 `ApiEndpointDomain`에 `https://`를 붙여 모바일의 `EXPO_PUBLIC_API_URL`로 사용한다. `/v1/health`는 DB 연결까지 확인하고 `/v1/health/live`는 프로세스 생존 여부만 확인한다.

## 운영 환경 배포

운영은 데이터 스택과 API 스택을 나누어 배포한다. 먼저 비밀 저장소를 만든다.

```bash
pnpm --filter @tripus/infra package:api
pnpm --filter @tripus/infra exec cdk deploy TripUs-prod-Data --context stage=prod --context applicationDatabaseRotation=false --require-approval broadening
```

CloudFormation 출력의 `RuntimeSecretArn`을 AWS Secrets Manager 콘솔에서 열고 기존 JSON을 유지하면서 아래 값을 추가한다.

```json
{
  "OPENAI_API_KEY": "...",
  "GOOGLE_MAPS_API_KEY": "...",
  "GOOGLE_OIDC_CLIENT_IDS": "...",
  "APPLE_OIDC_CLIENT_IDS": "..."
}
```

키를 셸 명령 기록, CDK context, GitHub Actions 변수 또는 CloudFormation template에 넣지 않는다. 비밀값을 채운 다음 API 스택을 배포한다.

AI 모델명은 비밀값이 아니므로 CDK `openAiModel` context로 관리한다. 현재 `infra/cdk.json`과 기본값은 `gpt-6.1-terra`이며 API revision의 `OPENAI_MODEL` 환경변수에 적용된다. runtime secret에 이전 `OPENAI_MODEL` 값이 남아 있어도 명시적인 환경변수가 우선한다. 모델 변경은 새 API revision을 배포해야 적용된다. Generate·Review·Repair는 같은 모델을 사용하며 reasoning은 기존처럼 명시하지 않는다. 로컬 개발은 `apps/api/.env`의 `OPENAI_MODEL`을 동일하게 설정한다.

```bash
pnpm --filter @tripus/infra exec cdk deploy TripUs-prod-Api --context stage=prod --context applicationDatabaseRotation=false --require-approval broadening
```

migration이 `tripus_app` 계정을 만든 것을 확인한 후 애플리케이션 계정의 자동 회전을 활성화한다. 최초 Data 스택부터 이 옵션을 켜면 아직 DB 계정이 없어 rotation 검증이 실패할 수 있으므로 이 순서를 지킨다.

```bash
pnpm --filter @tripus/infra exec cdk deploy TripUs-prod-Data --context stage=prod --context applicationDatabaseRotation=true --require-approval broadening
```

운영 endpoint를 앱에 넣기 전 로그인, 장소 검색, AI 일정, 사진 업로드와 migration 로그를 확인한다. 현재 사용자 지정 도메인, CloudFront와 WAF는 후속 운영 보강 범위다.

공개 JWT endpoint는 배포 직후 smoke test를 실행한다.

```bash
pnpm deploy:smoke https://<ApiEndpointDomain>
```

## GitHub Actions 배포

`Deploy AWS API` 워크플로는 `dev` 브랜치 push 시 개발 환경을 자동 배포하고, 운영 환경은 수동 실행만 허용한다. GitHub의 `dev`, `prod` Environment 각각에 `AWS_DEPLOY_ROLE_ARN` 변수를 등록한다. 이 역할은 GitHub OIDC 공급자를 신뢰하고 해당 저장소와 Environment에서 발급된 토큰만 수락해야 한다. 장기 AWS access key는 GitHub secret에 저장하지 않는다.

운영 배포는 `tripusprod` qualifier의 전용 CDK bootstrap 자산과 역할을 사용한다. `TripUsGitHubActionsProdDeployRole`은 `cdk-tripusprod-*` 역할만 맡을 수 있으며, 기본 `hnb659fds` bootstrap을 사용하는 dev 배포 경로와 분리한다. GitHub `prod` Environment는 `dev` 브랜치에서 시작한 수동 실행만 허용한다.

최초 운영 배포는 아래 stage·phase 조합으로 `diff`를 먼저 실행해 변경 사항을 검토한 뒤 같은 조합의 `deploy`를 순서대로 한 번씩 실행한다.

1. `stage=prod`, `phase=prod-data-initial`
2. 출력된 runtime secret에 운영 공급자 값을 입력한다.
3. `stage=prod`, `phase=prod-api-initial`
4. migration이 `tripus_app` 계정을 만든 것을 확인한다.
5. `stage=prod`, `phase=prod-db-rotation`

이후 이미 초기화된 `prod` 환경의 일반 변경은 `phase=steady`, `operation=diff`로 변경 사항을 검토한 다음 같은 stage에서 `operation=deploy`를 사용한다. `steady`는 애플리케이션 DB 회전이 이미 활성화된 환경만 대상으로 한다.

`dev` 브랜치에 push하면 `Deploy AWS API` workflow가 자동으로 품질 검사, API 패키징과 CDK 검증을 수행한 뒤 `stage=dev`, `phase=steady`로 전체 dev 스택을 배포한다. 실행 중인 배포는 취소하지 않고 최신 대기 작업이 이어서 진행된다. 자동 배포가 실패하면 GitHub Actions 로그에서 `quality` 또는 `deploy` job을 확인하며, 운영 배포는 계속 수동 실행한다.

최초 CDK bootstrap과 GitHub OIDC 역할 생성은 AWS 관리자 권한으로 별도 수행한다. 별도의 운영 승인 계정이 준비되면 `prod` Environment에 required reviewer와 관리자 우회 금지를 추가한다. 그전까지는 `dev` 브랜치 제한과 수동 실행을 유지하고, 배포 전 `diff` 실행 결과와 IAM 변경을 검토한다. 워크플로 배포는 `cdk synth --strict`, 인프라 테스트, `cdk-nag`를 먼저 통과해야 시작된다.

배포 후 CloudFormation 출력의 `OperationsDashboardName`에서 API 5xx, endpoint throttling, migration 오류 알람 상태와 최근 오류 로그를 한 화면에서 확인한다. `AlertTopicArn`에는 환경별 이메일, Chatbot 또는 incident 관리 구독을 별도로 연결한다.

API 런타임은 Aurora 관리자 계정을 읽지 않는다. migration Lambda만 관리자 secret을 사용하며, API는 `tripus_app` 전용 secret과 CRUD 권한만 사용한다. 관리자 비밀번호는 처음부터 자동 회전하고 앱 비밀번호는 위의 초기 계정 생성 이후 자동 회전을 활성화한다.

## 비용과 삭제 보호

실제 요청이 없어도 Aurora 최소 용량, RDS Proxy, Secrets Manager와 인터페이스 endpoint에는 비용이 발생한다. 실제 OpenAI·Google·JWT 모드를 사용하면 NAT Gateway도 생성되어 시간당 및 처리량 비용이 추가된다. 배포 전 AWS Budgets 알림을 설정한다.

Aurora와 S3 버킷은 보존 정책을 사용하고 DB 삭제 보호를 켠다. 따라서 `cdk destroy`만으로 상태 데이터가 삭제되지 않는다. 환경 폐기는 백업과 보존 여부를 먼저 결정한 별도 변경으로 수행한다.

## 장애 확인 순서

1. CloudFormation의 실패 이벤트를 확인한다.
2. `MigrationFunction` 로그에서 TypeORM migration 결과를 확인한다.
3. Web Function application/system 로그에서 부팅 오류를 확인한다.
4. runtime secret에 선택한 공급자의 필수 키가 모두 있는지 확인한다.
5. RDS Proxy와 Aurora 상태, VPC 보안 그룹을 확인한다.
6. `ApiServerErrorAlarm`, `ApiThrottleAlarm`, `MigrationErrorAlarm` 상태를 확인한다. 세 알람은 `AlertTopicArn`으로 출력되는 암호화 SNS topic에 연결된다. 이메일·Chatbot·Incident Manager 같은 실제 구독 대상은 환경별 운영 연락처에 맞춰 연결한다.

비밀값은 로그나 이슈 본문에 복사하지 않는다.
