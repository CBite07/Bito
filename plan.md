# Jammin → Bito 프로젝트 리네임 수정 계획서

작성일: 2026-04-17

---

## 📋 분석 요약

전체 소스코드(`src/**/*.ts`) 및 설정 파일을 전수 조사한 결과,  
**`src/` 디렉토리 내 TypeScript 소스 코드에는 "Jammin" 참조가 전혀 없음** (이미 Bito로 전환 완료).  
수정이 필요한 파일은 **단 2개**, 선택적 정리는 3개.

---

## 🔴 필수 수정 (코드 오류 방지)

### 1. `package.json` — 2곳 수정

| 위치 | 현재 값 | 변경 값 | 이유 |
|------|---------|---------|------|
| Line 2 `"name"` | `"jammin"` | `"bito"` | NPM 패키지 식별자 |
| Line 23 `pm2:logs` 스크립트 | `pm2 logs jammin-bot` | `pm2 logs bito-bot` | `ecosystem.config.js`의 `name: 'Bito-bot'`과 불일치 → `pnpm run pm2:logs` 실행 시 오류 |

**ecosystem.config.js 현황**: 이미 `name: 'Bito-bot'` ✅ — 수정 불필요

---

## 🟡 선택적 정리 (기능 영향 없음, 일관성 확보)

### 2. `Jammin logo.png` → `Bito logo.png`

- 런타임 영향 없음. 코드에서 직접 참조하는 곳 없음.
- 이름만 일관성을 위해 변경 권장.

### 3. `.idea/Jammin.iml` → IDE 파일 재생성

- IntelliJ/WebStorm 자동 생성 파일. 삭제 후 IDE 재실행 시 자동 복구됨.
- 런타임 영향 없음.

### 4. GitHub 저장소 리네임

- GitHub Settings → General → Repository name: `Jammin` → `Bito`
- 이후 로컬 remote URL 업데이트:
  ```bash
  git remote set-url origin https://github.com/CBite07/Bito.git
  ```
- 런타임 영향 없음. 새 기여자 혼선 방지 목적.

---

## ✅ 이미 정상적으로 "Bito"로 되어 있는 곳

| 파일 | 내용 |
|------|------|
| `ecosystem.config.js` | `name: 'Bito-bot'` |
| `config.yaml` | `worksheetName: "Bito 과제 추적기"`, introduction에 "Bito" |
| `src/index.ts` | 클라이언트 클래스 `BitoClient` |
| `src/**/*.ts` 전체 | "Jammin" 참조 없음 |
| `src/db/schema.ts` | 테이블명 논리적 이름 사용 (`assignments`, `users` 등) |

---

## 📌 수정 작업 순서

| 순서 | 파일 | 내용 | 위험도 |
|------|------|------|--------|
| 1 | `package.json` Line 2 | `"jammin"` → `"bito"` | 낮음 |
| 2 | `package.json` Line 23 | `pm2 logs jammin-bot` → `pm2 logs bito-bot` | 낮음 |
| 3 | `Jammin logo.png` | 파일명 변경 (선택) | 없음 |
| 4 | `.idea/` | 폴더 삭제 후 IDE 재실행 (선택) | 없음 |
| 5 | GitHub | 저장소명 변경 + 로컬 remote URL 업데이트 (선택) | 낮음 |

---

## ⚠️ 리스크 평가

| 리스크 | 심각도 | 비고 |
|--------|--------|------|
| `pm2 logs jammin-bot` 불일치 | 중간 | `pnpm run pm2:logs` 실행 시 해당 앱 못 찾음. package.json 수정 필수 |
| NPM 패키지명 | 낮음 | npm registry에 배포 안 하면 내부 일관성 문제만 |
| GitHub URL 미변경 | 낮음 | 기능 무관. clone URL만 바뀜 |
| `.idea/` 미변경 | 없음 | 자동 재생성됨 |

**결론: 소스 코드 수준에서 이미 Bito로 전환 완료. `package.json` 2곳만 수정하면 리네임 완전히 마무리됨.**

---

---

# Bito 리팩토링 & 버그픽스 계획서 (5차 — 코드 미반영)

작성일: 2026-04-15  
서버 환경: Oracle Free Tier 24GB / 사용률 ~80% → 봇 목표 메모리 **200MB 이하**  
Node 버전: v20.20.2 (64-bit)  
확정 환경변수: `GOOGLE_SHEETS_ENABLED=true`

---

## 0) 이미 완료된 수정

| ✅ | 파일 | 내용 |
|----|------|------|
| ✅ | `pm2Entry.ts` | `pnpm run test` 부팅 실행 제거 |
| ✅ | `ecosystem.config.js` | `NODE_OPTIONS` env 추가 |
| ✅ | `interactionPipeline.ts` | `isAssignmentModal` exact match 버그 수정 |

---

## 1) 🔴 P0 — 슬래시 커맨드 Discord 미등록

### 원인
`REGISTER_COMMANDS_ON_BOOT` 환경변수 미설정 → 봇 실행 시 커맨드 등록 로직 스킵

### 수정
**즉시 실행 (1회)**:
```bash
DISCORD_COMMAND_SCOPE=guild pnpm run commands:deploy
```

**이후 자동 등록 (ecosystem.config.js env에 추가)**:
```js
REGISTER_COMMANDS_ON_BOOT: 'true',
DISCORD_COMMAND_SCOPE: 'guild',
```
`registerCommandsIfChanged`가 해시 비교 후 변경 시에만 재등록하므로 부팅 오버헤드 없음.

---

## 2) 🔴 P0 — "동기화" 버튼 핸들러 없음 → 상호작용 실패

### 원인
Discord 과제 메시지에 "🔄 동기화" 버튼이 존재하지만 `interactionPipeline.ts`에 핸들러 없음

### 수정 계획

#### `updateAssignmentMessage` — 첫 번째 메시지에 버튼 추가
```typescript
import { ButtonBuilder, ButtonStyle, ActionRowBuilder } from "discord.js";

// channel.send() 시 첫 번째 청크에만 components 추가
const components = i === 0
    ? [new ActionRowBuilder<ButtonBuilder>().addComponents(
          new ButtonBuilder()
              .setCustomId("assignment_sync")
              .setLabel("동기화")
              .setEmoji("🔄")
              .setStyle(ButtonStyle.Secondary)
      )]
    : [];

await channel.send({ content, embeds: chunkedEmbeds[i], components });
// 기존 메시지 edit 시에도 components 포함
```

#### `handleAssignmentSync` 함수 구현
동기화 버튼 클릭 시:
1. `await interaction.deferUpdate()` — 버튼 로딩 즉시 해제 (3초 타임아웃 방지)
2. `guildId` 추출
3. `updateAssignmentMessage(client, guildId, false)` — Discord 메시지 최신화
4. DB의 활성 과제 전부를 `enqueueAssignmentSheetSync(UPSERT)`로 재동기화 큐 추가

`deferUpdate()` 사용 이유: 버튼 로딩 스피너만 제거, 별도 응답 메시지 없음 (깔끔)

#### `interactionPipeline.ts` — 버튼 핸들러 등록
```typescript
if (interaction.customId === "assignment_sync") {
    await executeInteractionSafely(interaction, "assignment_sync", async () => {
        await handleAssignmentSync(interaction);
    });
    return true;
}
```

---

## 3) 🔴 P0 — 모달/커맨드 상호작용 실패 (deferReply 누락)

### 원인
DB 쿼리 + Discord API 호출 이후에 첫 응답 → Oracle 서버 레이턴시 누적 → 3초 초과

### 수정 계획

**`handleAssignmentModalSubmit` 최상단**:
```typescript
// early return 처리 먼저
if (!isRegisterModal && !isEditModal) {
    await interaction.deferUpdate().catch(() => undefined);
    return;
}
// 즉시 defer — DB 작업 전에 Discord에 응답 확인 전송
await interaction.deferReply({ flags: MessageFlags.Ephemeral });
```

**`assignmentCommand.execute` 의 `제거` 분기 진입 즉시**:
```typescript
} else if (action === "제거") {
    await interaction.deferReply({ flags: MessageFlags.Ephemeral }); // ← 추가
    // 이후 deleteAssignmentById, syncAssignmentSequence, cleanupAssignmentAlerts...
```

**`수정` 분기**: `findAssignmentById` 전에 defer 불가 (showModal이 첫 응답)  
→ `findAssignmentById` 는 단순 SELECT라 빠름. 문제없을 가능성 높음.  
→ 만약 실패 시: 조회 전에 defer + editReply로 리팩토링

---

## 4) 🟢 신규 기능 — Google Sheets 확정 체크박스 → 봇 자동 등록

### 스프레드시트 현재 구조 (확인됨)
| 컬럼 | 헤더 | 타입 | 예시 |
|------|------|------|------|
| A | 과목 | 드롭다운 | 컴퓨터 그래픽 |
| B | 상세 설명 | 텍스트 | Adobe .AI 파일 업로드 |
| C | 준비물 | 텍스트 | 외장하드 |
| D | 마감일 | 날짜 | 2026. 4. 20 23:59 |
| E | 확정 | 체크박스 | ☑ TRUE / □ FALSE |

### 추가할 컬럼
| 컬럼 | 헤더 | 타입 | 역할 |
|------|------|------|------|
| F | 봇 ID | 숫자 | 봇이 처리 완료 후 DB assignment ID 기록. 비어있으면 미처리 |

**F 컬럼 역할이 핵심**: 비어있고 E=TRUE → 처리 대상 / F에 숫자 있음 → 이미 처리됨 → 스킵

### 설계 방향: 봇 폴링 방식 (권장)

**왜 Webhook(Apps Script → HTTP) 방식이 아닌가**:
| 항목 | 봇 폴링 | Apps Script Webhook |
|------|---------|---------------------|
| 서버 HTTP 포트 개방 | 불필요 | 필요 (Oracle 방화벽 설정) |
| Apps Script 설치 | 불필요 | 필요 |
| 기존 인프라 재사용 | ✅ (node-cron) | ❌ |
| 실시간성 | 최대 5분 지연 | 즉시 |
| 안정성 | 높음 | 중간 (네트워크 의존) |

→ **폴링 방식** 채택. 5분 이내 자동 처리. 서버 설정 변경 없음.

### 처리 흐름

```
[Sheets 폴링 스케줄러 — 매 5분]
    ↓
readConfirmedPendingRows()
  → E열 = TRUE이고 F열이 비어있는 행 전부 조회
    ↓
행마다:
  1. 데이터 검증
     - 과목(A) 비어있음 → 스킵 + F열에 "오류: 과목 없음" 기록
     - 마감일(D) 파싱 실패 → 스킵 + F열에 "오류: 날짜 형식" 기록
     - 마감일이 이미 지남 → 스킵 + F열에 "오류: 지난 날짜" 기록
  2. createAssignment() — DB에 과제 생성
  3. updateAssignmentMessage() — Discord 메시지 갱신
  4. Sheets F열에 assignment ID 기록 (처리 완료 마킹)
  5. enqueueAssignmentSheetSync(UPSERT) — 아웃박스에도 동기화
```

### 마감일 파싱: 기존 `parseKoreanDate` 호환 확인

Sheets 날짜 형식: `"2026. 4. 20 23:59"`  
`parseKoreanDate` 동작: `nums = ["2026", "4", "20", "23", "59"]` → year=2026, month=4, day=20, hour=23, minute=59  
→ **기존 함수 그대로 재사용 가능** ✅

### 새로 추가할 파일/함수

#### `src/features/sheetsInputScheduler.ts` (신규)
```typescript
export function startSheetsInputScheduler(client: Client): void
// 매 5분 cron — Sheets 폴링 + 확정 행 처리
```

#### `src/integrations/googleSheets/assignmentSheet.ts` (기존 파일 확장)
```typescript
// 신규 추가
export async function readConfirmedPendingRows(): Promise<SheetInputRow[]>
// E=TRUE, F=비어있는 행을 rowNumber와 함께 반환

export async function markRowProcessed(rowNumber: number, assignmentId: number): Promise<void>
// F열에 assignmentId 기록

export async function markRowError(rowNumber: number, errorMessage: string): Promise<void>
// F열에 오류 메시지 기록 (예: "오류: 지난 날짜")
```

#### `src/index.ts` (기존 파일 수정)
```typescript
// clientReady 핸들러 내 startSheetsInputScheduler(client) 추가
// assignmentSchemaReady && isGoogleSheetsSyncEnabled() 조건 하에 시작
```

### 중복 등록 방지 전략

1. **F열 처리 완료 마킹** — 가장 확실한 방법. F에 ID가 있으면 절대 재처리 안 함
2. **폴링 중 락(lock)** — 기존 `assignmentScheduler.ts`와 동일하게 `isRunning` 플래그 사용
3. **동일 과목+마감일 중복 체크** — DB에서 같은 guildId + title + deadline 조합 존재 시 스킵

### 에러 처리

| 상황 | 처리 방식 |
|------|----------|
| A열(과목) 비어있음 | F열에 "오류: 과목 없음" 기록, 스킵 |
| D열(마감일) 파싱 불가 | F열에 "오류: 날짜 형식 확인" 기록, 스킵 |
| 마감일이 이미 지남 | F열에 "오류: 이미 지난 날짜" 기록, 스킵 |
| DB 저장 실패 | F열에 "오류: 서버 오류" 기록, 로그 출력 |
| E를 다시 해제(FALSE로) | F에 ID 남아있으면 무시. F도 비어있으면 처리 안 함 |
| 이미 처리된 행 수정 | 봇은 F가 있으면 재처리 안 함 (직접 Discord 커맨드로 수정 사용) |

### Sheets에 추가해야 할 작업 (사용자 직접)
- F열 헤더를 **"봇 ID"** 로 설정
- F열은 편집 가능 상태 유지 (봇이 쓸 수 있도록)
- 기존 data row의 F열은 비워두기

---

## 5) 🟠 P1 — 메모리 최적화 및 ecosystem 안정화

### `scripts/start-bot.sh` 신규 생성
```bash
#!/bin/sh
export NODE_OPTIONS="--max-old-space-size=180"
exec ./node_modules/.bin/tsx src/pm2Entry.ts "$@"
```

### `ecosystem.config.js` 최종본
```javascript
module.exports = {
    apps: [{
        name: 'Bito-bot',
        script: 'scripts/start-bot.sh',
        interpreter: 'bash',
        instances: 1,
        exec_mode: 'fork',
        autorestart: true,
        max_memory_restart: '220M',
        stop_exit_codes: [78],
        watch: false,
        time: true,
        env: {
            NODE_ENV: 'production',
            REGISTER_COMMANDS_ON_BOOT: 'true',
            DISCORD_COMMAND_SCOPE: 'guild',
        }
    }]
};
```

### `src/index.ts` 메모리 모니터링 추가
- clientReady 시 시작 메모리 로그
- 1시간마다 RSS/heap 현황 로그

---

## 6) 🟠 P1 — Google Sheets 진단 로그 강화

`startAssignmentSheetSyncWorker()` 시작 시:
- 어떤 환경변수/설정이 누락됐는지 항목별로 명시
- Sheets 컨텍스트 null이면 이유를 알 수 있게

---

## 7) 최종 작업 순서

| 순서 | 우선순위 | 작업 | 대상 파일 |
|------|---------|------|----------|
| 1 | 🔴 P0 | 슬래시 커맨드 deploy (환경 설정) | `.env` + `ecosystem.config.js` |
| 2 | 🔴 P0 | `deferReply` 추가 — 모달 핸들러 | `assignment.ts` |
| 3 | 🔴 P0 | `deferReply` 추가 — 제거 액션 | `assignment.ts` |
| 4 | 🔴 P0 | early return 미응답 방지 | `assignment.ts` |
| 5 | 🔴 P0 | 동기화 버튼 추가 + `handleAssignmentSync` | `assignment.ts` |
| 6 | 🔴 P0 | `assignment_sync` 핸들러 등록 | `interactionPipeline.ts` |
| 7 | 🟢 신규 | `readConfirmedPendingRows` + `markRowProcessed` + `markRowError` | `assignmentSheet.ts` |
| 8 | 🟢 신규 | `startSheetsInputScheduler` (5분 폴링) | `sheetsInputScheduler.ts` (신규) |
| 9 | 🟢 신규 | `index.ts`에 스케줄러 등록 | `index.ts` |
| 10 | 🟠 P1 | `scripts/start-bot.sh` 생성 | 신규 |
| 11 | 🟠 P1 | `ecosystem.config.js` 최종 수정 | `ecosystem.config.js` |
| 12 | 🟠 P1 | 메모리 모니터링 로그 | `index.ts` |
| 13 | 🟠 P1 | Sheets 진단 로그 강화 | `assignmentSheetSync.ts` |

---

## 8) Sheets F열 사용자 설정 가이드 (코드 작성 후 안내 예정)

코드 완성 후 사용자가 직접 해야 하는 Sheets 작업:
1. E열 오른쪽에 F열 헤더를 **"봇 ID"** 로 추가
2. F열은 텍스트 형식으로 설정 (숫자 + 오류 메시지 모두 들어갈 수 있게)
3. 과제 등록 방법:
   - A~D열 채우기 (과목, 설명, 준비물, 마감일)
   - **E열 체크박스 체크** → 5분 이내 봇이 자동 처리
   - F열에 숫자(봇 ID)가 채워지면 처리 완료
   - F열에 "오류: ..."가 채워지면 해당 내용 확인 후 수정 → E 재체크
