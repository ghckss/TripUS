# TripUS 문서

TripUS의 현재 제품 기준, 기술 구조와 운영 방법을 관리한다.

- [서비스 기획서](./product-plan.md)
- [Field Notes 디자인 시스템](./design/field-notes.md)
- [UI·제품 기획 변경 기록](./product-change-log.md)
- [기술 아키텍처](./technical-architecture.md)
- [모바일 공유 캐시](./mobile-query-cache.md)
- [AWS 배포 가이드](./aws-deployment.md)
- [모바일 배포 가이드](./mobile-deployment.md)
- [환경 변수 설정](./environment.md)
- [AI 일정 생성 디버깅](./ai-planner-debugging.md)
- [테스트 가이드](./testing.md)
- [과거 작업·검증 자료](./internal/README.md)

루트 문서는 현재 서비스 이해와 실행에 필요한 자료만 노출하고, 완료된 구현 계획·디자인 프롬프트·QA 기록은 `internal`에 분리한다. UI 또는 제품 기획이 바뀌면 변경 코드와 함께 변경 기록을 갱신한다. Google Maps Platform, OpenAI, Apple·Google 로그인과 객체 저장소의 실제 지원 범위, 요금 및 정책은 배포 시점의 공식 문서를 기준으로 다시 검증한다.
