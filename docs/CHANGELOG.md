# 변경 이력 (CHANGELOG)

## Phase 3 — 전체 재검증 및 배포 봉합 (2026-12-23)

### 보안 · P0 안정성 수정
- **[High / P0]** 한글 `brand.name`("바이토", "대웅이") 사용 시 HTTP `User-Agent` 헤더에서 Node `Headers` ByteString 예외가 발생하던 결함 수정 ([`buildSafeUserAgent`](../src/config/brand.ts), [`SafeHttpClient`](../src/infra/http/safe-client.ts) ASCII 강제).
- **[High / Security]** 선택적 자연어 파서(`NaturalLanguageAssignmentParser`)에 입력 길이 상한(`200자`), 프롬프트 인젝션 패턴 차단, 출력 토큰 예산(`maxOutputTokens <= 256`), 사용자별 레이트 리밋(`10분 5회`) 적용 ([`parser.ts`](../src/features/proactiveDm/parser.ts), [`engine.ts`](../src/features/proactiveDm/engine.ts)).
- **[Medium / P0]** Kill Switch(`KILL_SWITCH_MEAL` / `KILL_SWITCH_ALL_EXTERNAL`) 발동 시 `TodayMealService` 스케줄러가 지터 대기·오류 경보·외부 요청 없이 즉시 스킵하도록 수정하고, `/오늘의메뉴`에 Kill Switch 전용 안내 분기 추가.
- **[Medium / Privacy]** `/데이터삭제` 및 `/내정보 생일수정` 시 공개 친구수첩 패널을 즉시 갱신하고, 범위별 삭제(`profile`/`assignments`) 시 `ProactiveDmState`의 대기 초안까지 함께 정리. 로거 민감 키 마스킹에 `birthday`, `pendingPayload` 추가.
- **[Low / Ops]** 봇 재시작 직후 미발송 과제 알림을 즉시 복구하도록 초기 `assignment-reminders` catch-up 트리거 추가, `commandRegistry`의 잔여 `console.log` 폴백을 구조화 로거로 교체.

### 운영 문서 봉합
- [`docs/RUNBOOK.md`](./RUNBOOK.md): P0 파라미터 기준표, 장애 유형별 대응(사이트 개편, 차단 의심, Kill Switch, Discord API 장애, 토큰 로테이션), DB 마이그레이션·롤백 절차.
- [`docs/RELEASE_CHECKLIST.md`](./RELEASE_CHECKLIST.md): 배포 전 체크리스트 및 배포 직후 10분 스모크 체크.
- [`docs/CHANGELOG.md`](./CHANGELOG.md): Phase 1~3 변경 내역 및 보류 항목 정리.

---

## Phase 2 — 신규 기능 구현 (`f770f6e`)

- **알림 수신 역할 패널 (`role_panel`)**: 길드별 DB/설정 역할 매핑(`/알림역할`), 계층·403·중복 클릭 방어, 역할 보유 + opt-out 미해당 대상 필터.
- **학식 '오늘의 메뉴' 전용 (`meal`)**: `Asia/Seoul` 하루 1~2회 + 지터 단일 스케줄러 수집, 명령어 캐시/DB 전용 조회(`/오늘의메뉴`), HTML 구조 변경 감지 시 기존 정상 캐시 보존 및 관리자 경보.
- **개인별 과제 알림 (`assignments`)**: 공통/전공 과목(학과·학년 필터, 선택 구독)과 개인 교양 과목(CRUD) 분리, 수동·모달·DM 입력(`/과제`), D-1/H-1/커스텀 시점·스누즈·완료·KST 방해 금지 시간대·재시작 중복 발송 방지(`AssignmentReminderDelivery`).
- **능동형 DM UX & 개인정보 관리 (`proactive_dm`)**: DB 상태 머신 기반 생일·과제 체크인, 쿨다운·최대 유도 횟수·스누즈·다시 안 보기·opt-out·Discord `50007` 자동 차단, 결정적 파서 우선 + zod 검증 + 확인 버튼, `/내정보`·`/데이터삭제`.
- **통학 버스 조건부 구현 (`bus`)**: 기본 `features.bus = false`, 라이브 스크래핑 미구현, 조건부 `/통학버스` 및 [`docs/bus-options.md`](./bus-options.md) 옵션 비교 메모.
- **리브랜딩 대응**: 코드·임베드·DM 전역 `config/brand` 단일 참조 및 [`docs/rebranding.md`](./rebranding.md) 작성.

---

## Phase 1 — 유지보수 · 보안 강화 · Phase 2 기반 구축 (`d879356`)

- Node.js 24 LTS 업그레이드, ESLint 도입, `pnpm audit --prod` 취약점 0건 달성.
- 데드코드 제거(`cafeteriaRetirement`, `plan.md`, 레거시 환경 변수 별칭), `config.yaml` Git 추적 해제 및 `.gitignore` 보호.
- 권한 2차 검증(fail-closed), 역할 계층 검증, 인터랙션 레이트 리밋, 백업 스크립트 경로 주입 방어.
- Phase 2 공통 기반 모듈 구축: `config/brand`, `config/features`, `infra/http/safe-client`, `infra/cache`, `infra/storage`, `infra/scheduler`, `infra/logger`, `integrations/daelim/`.

---

## 보류 / 수동 확인 항목

| 항목 | 현재 상태 | 전환 / 해소 조건 |
|---|---|---|
| **통학 버스 실시간 알림 (`bus`)** | `features.bus = false` 보류 | 대림대 공식/공공 API 확보 또는 정적 시간표 제한 오픈 결정 ([`docs/bus-options.md`](./bus-options.md)) |
| **학식 '오늘의 메뉴' 라이브 연동** | 픽스처/캐시 전용 (`endpointUrl` 미설정) | 2026.09 식당 리뉴얼 이후 실제 일별 메뉴 공개 URL 또는 저장된 HTML/JSON 샘플 확보 시 [`HtmlTodayMealParser`](../src/integrations/daelim/mealParser.ts) 연동 |
| **"대웅이" 마스코트 리브랜딩** | 기본값 `"바이토"` 유지 (설정값으로 즉시 전환 가능) | 대림대학교 공식 마스코트 명칭·이미지 사용 가능 여부(저작권/상표권) 사전 확인 후 `config.yaml` / `.env` 반영 ([`docs/rebranding.md`](./rebranding.md)) |
| **운영 서버 배포·실 E2E** | 로컬 픽스처·단위 테스트 100% 통과 | 실제 운영 PostgreSQL 백업/마이그레이션 및 Discord 테스트 길드 10분 스모크 체크 수행 |
