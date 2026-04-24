# Bito 코드 심층 분석 및 개선 로드맵 (2026-04-23)

작성 목적
- 현재 소스 기준으로 데드코드, 미사용 패키지/모듈(Tree Shaking), 보안/안정성, 유연성/확장성 이슈를 정밀 분석한다.
- 분석 결과를 바탕으로 코드 수정 전 실행 순서가 명확한 로드맵을 정의한다.
- 본 문서는 계획 문서이며, 코드 변경은 승인 후 수행한다.

분석 범위
- 대상 디렉토리: src 전체, config.yaml, package.json
- 중점: 과제 알리미(Notion 전환 경로), 런타임 설정/검증 경로

---

## 완료 이력

### Phase 3 Step 3-1 (2026-04-23 완료)
- repository.ts CRUD 레거시 함수 5개 삭제 (searchAssignmentsForAutocomplete, createAssignment, findAssignmentById, updateAssignmentById, deleteAssignmentById)
- repository.ts Outbox 레거시 함수 7개 + 관련 타입 삭제 (enqueueOutbox, notifySheetSync, fetchAndLockPendingBatch, markOutboxDone, markOutboxRetry, markOutboxDead, countDeadOutbox)
- db/schema.ts의 assignmentSheetOutbox pgTable 정의 제거
- utils/db.ts의 부팅 시 outbox 테이블 CREATE/INDEX/PROCESSING 복구 쿼리 3블록 제거
- 검증: tsc --noEmit 에러 없음, rg 잔존 심볼 0건

---

## 신규 진단 (2026-04-23)

### 🔴 CRITICAL: NOTION_API_KEY vs NOTION_TOKEN 불일치

현황
- 사용자 `.env`: `NOTION_API_KEY=...`
- `src/integrations/notion/client.ts` (line 7): `process.env.NOTION_TOKEN?.trim()`
- `src/features/assignmentNotionSync.ts` (line 45) 경고 메시지도 `NOTION_TOKEN`으로 안내

영향
- `NOTION_TOKEN`은 항상 `undefined` → `getNotionClient()`가 `null` 반환
- `syncOnce()` 내부 `notion === null` 조건으로 조용히 return → Notion 동기화가 **완전히 비활성** 상태
- config.yaml에 `notion.enabled: true`여도 실제로 동기화가 한 번도 실행되지 않음
- doctor.ts에 Notion 관련 env 검증이 없어 부팅 시 탐지 불가

해결 방향 (둘 중 하나 선택 필요)

옵션 A — 코드를 `.env` 기준에 맞춤 (권장)
- `client.ts` `resolveNotionToken()` → `NOTION_API_KEY` 우선, `NOTION_TOKEN` alias fallback
- `assignmentNotionSync.ts` line 45 경고 메시지 수정

옵션 B — `.env`를 코드 기준에 맞춤
- `.env`에서 `NOTION_API_KEY` → `NOTION_TOKEN`으로 키 이름 변경

추천: 옵션 A. `NOTION_API_KEY`가 Notion 공식 문서 및 @notionhq/client 관례와 일치하며 더 직관적임.

---

### 🟠 HIGH: config.yaml / AppConfig 타입에 sheets 섹션 잔존

현황
- `config.yaml` 하단에 `sheets:` 섹션이 남아 있음 (enabled: false 포함 9개 필드)
- `src/utils/config.ts`의 `AppConfig` 타입에도 `assignment.sheets?` 항목 잔존

영향
- Sheets 코드는 완전히 제거됐지만 설정 파일/타입만 남아 신규 기여자 혼란 유발
- 실질적 런타임 영향 없음 (사용처가 0이므로)

해결 방향
- `config.yaml`에서 `assignment.sheets:` 블록 전체 제거
- `AppConfig` 타입에서 `assignment.sheets?` 블록 제거

---

### 🟠 HIGH: doctor.ts에 Notion 필수 env 검증 없음

현황
- `src/doctor.ts`의 `validateRequiredEnv()`는 `TOKEN`, `CLIENT_ID`, `HOME_GUILD_ID`, `DATABASE_URL` 4개만 검증
- `NOTION_API_KEY`, `NOTION_DATABASE_ID`는 검증 대상 없음
- Notion 관련 env 누락 시 부팅 후 최대 60초 뒤 poll tick에서야 warn 로그 출력 (조용한 실패)

영향
- `notion.enabled: true` 상태에서 NOTION_API_KEY 미설정 시 운영자가 장애를 인지하기까지 최대 60초 지연
- 기존 plan.md S3 Phase(fail-fast 강화)와 직결되는 이슈

해결 방향
- doctor.ts에 Notion env 조건부 검증 블록 추가
  - `config.yaml`의 `assignment.notion.enabled`가 true인 경우에만 검증
  - `NOTION_API_KEY` 누락 시 FAIL, `NOTION_DATABASE_ID` 누락 시 FAIL
- `assignmentNotionSync.ts`의 `console.warn` 문구도 동일 키 이름으로 통일

---

### 🟡 MEDIUM: pollInterval 설정 이중화 (env vs config.yaml)

현황
- `src/integrations/notion/client.ts` `getNotionPollIntervalSec()`: `process.env.NOTION_POLL_INTERVAL_SEC` 읽음
- `src/features/assignmentNotionSync.ts` `startAssignmentNotionSyncScheduler()`: config.yaml `pollIntervalSec` 우선, 없으면 `getNotionPollIntervalSec()` fallback

영향
- `.env`에서 `NOTION_POLL_INTERVAL_SEC`를 설정해도 config.yaml 값이 우선되어 반영 안 됨
- 운영자가 어떤 값이 실제로 적용됐는지 코드를 읽기 전까지 알 수 없음

해결 방향 (선택 필요)
- 옵션 A — config.yaml 단일 소스 정책: `getNotionPollIntervalSec()` 제거, env fallback 제거
- 옵션 B — env 단일 소스 정책: config.yaml의 `pollIntervalSec` 항목 제거
- 어느 쪽이든 실제 적용된 interval 값을 startup 로그에 출력

---

### 🟡 MEDIUM: 미문서화 env 변수들 (doctor/preflight 미검증)

현황 — 코드에서 읽지만 어디서도 검증하지 않는 env 변수 목록:

| 변수명 | 위치 | 설명 | 기본값 |
|---|---|---|---|
| `NOTION_API_VERSION` | client.ts:12 | Notion API 버전 ("2025-09-03" 또는 "2026-03-11") | "2025-09-03" |
| `NOTION_MAX_RETRIES` | client.ts:31 | Notion 재시도 횟수 | 4 |
| `NOTION_INITIAL_RETRY_DELAY_MS` | client.ts:32 | 초기 재시도 딜레이 (ms) | 500 |
| `NOTION_MAX_RETRY_DELAY_MS` | client.ts:33 | 최대 재시도 딜레이 (ms) | 60000 |
| `NOTION_POLL_INTERVAL_SEC` | client.ts:48 | 폴링 간격 (초) | 60 |
| `NOTION_DATA_SOURCE_ID` | discovery.ts:4 | 수동 지정 시 discovery 스킵 | 없음 |
| `UNHANDLED_REJECTION_WARN_THRESHOLD` | index.ts:39 | 비정상 rejection 임계치 | 10 |
| `REGISTER_COMMANDS_ON_BOOT` | index.ts:300 | 부팅 시 커맨드 자동 등록 여부 | false |
| `DISCORD_COMMAND_SCOPE` | index.ts:312 | 커맨드 등록 범위 (guild/global) | 없음 |
| `RUN_TESTS_ON_BOOT` | pm2Entry.ts:23 | 부팅 시 preflight 실행 여부 | false |

영향
- `.env.example` 파일 없이 새 운영자가 설정 가능한 항목을 파악 불가
- 오타로 인한 무효 설정도 기본값으로 조용히 동작

해결 방향
- `.env.example` 파일 생성 (전체 env 변수 목록, 필수/선택 구분, 기본값 주석)

---

### 🟡 MEDIUM: preflight.ts에 Notion 모듈 smoke check 없음

현황
- `src/tests/preflight.ts`는 schema, repository, interactionPipeline import만 확인
- `src/integrations/notion/client.ts`, `discovery.ts`, `repository.ts`, `schemaValidation.ts` 미포함

영향
- Notion 관련 파일에 구문 오류/import 오류가 생겨도 preflight 통과

해결 방향
- preflight에 `../integrations/notion/client`, `../integrations/notion/repository`, `../domains/assignment/notionMapper` import 추가

---

## 실행 계획 (승인 대기)

### Step N-1: NOTION_API_KEY 키 이름 통일 [CRITICAL — 즉시]

옵션 A (권장) 실행 시:
1. `src/integrations/notion/client.ts` `resolveNotionToken()` → `NOTION_API_KEY` 우선 읽고, `NOTION_TOKEN` alias fallback으로 변경
2. `src/features/assignmentNotionSync.ts` line 45 경고 메시지 `NOTION_TOKEN` → `NOTION_API_KEY` 수정
3. tsc --noEmit 검증

완료 기준: Notion 동기화 실행 시 로그에 "[NotionSync] 완료:" 메시지 출력

---

### Step N-2: config.yaml / AppConfig 타입 sheets 잔존 제거 [HIGH]

1. `config.yaml`에서 `assignment.sheets:` 블록 전체 제거
2. `src/utils/config.ts` AppConfig에서 `assignment.sheets?` 타입 블록 제거
3. tsc --noEmit 검증

완료 기준: config.yaml과 AppConfig에 sheets 관련 항목 0건

---

### Step N-3: doctor.ts Notion 필수 env 검증 추가 [HIGH]

1. `src/doctor.ts`에 Notion env 조건부 검증 추가 (notion.enabled === true 시)
   - `NOTION_API_KEY` 누락 → FAIL
   - `NOTION_DATABASE_ID` 누락 → FAIL
2. `assignmentNotionSync.ts` 경고 문구 doctor 키 이름과 통일

완료 기준: NOTION_API_KEY 미설정 상태에서 `pnpm doctor` 실행 시 FAIL 항목 출력

---

### Step N-4: pollInterval 단일화 [MEDIUM]

결정 필요 — 옵션 A(config.yaml 단일) vs 옵션 B(env 단일) 중 선택 후 진행

완료 기준: pollInterval 설정이 한 곳에서만 제어됨

---

### Step N-5: .env.example 생성 [MEDIUM]

전체 env 변수를 필수/선택/고급으로 분류한 .env.example 생성

완료 기준: 새 운영자가 .env.example만 보고 설정 가능

---

### Step N-6: preflight.ts Notion 모듈 추가 [MEDIUM]

완료 기준: Notion 관련 파일 import 오류가 preflight 단계에서 감지됨

---

## 기존 로드맵 (미완료)

### Short-term

Phase S3. 설정/검증 fail-fast 강화 (→ Step N-3으로 구체화됨)

### Mid-term

Phase M1. Assignment 모듈 분할
Phase M3. DB 레이어 일관화

### Long-term

Phase L1. 멀티 길드 확장 준비
Phase L2. 운영 관측성 강화
