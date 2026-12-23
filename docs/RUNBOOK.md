# 운영 장애 대응 런북 (RUNBOOK)

> 적용 대상: 대림대학교 비공식 커뮤니티 Discord 봇 (Node.js 24 LTS · PostgreSQL · PM2)  
> 최우선 원칙(P0): **대림대학교 공식 서버 보호** — 이상 징후 감지 시 원인 분석보다 **Kill Switch 즉시 발동**을 우선합니다.

---

## 1. 핵심 P0 보호 파라미터 기준표

| 영역 | 항목 | 현재 설정값 | 근거 / 위치 |
|---|---|---|---|
| HTTP 클라이언트 | 동시성(Concurrency) | `1` (엄격 직렬 큐) | [`SafeHttpClient`](../src/infra/http/safe-client.ts) |
| HTTP 클라이언트 | 요청 간 최소 간격 | 기본 `1,000ms` (학식 `1,500ms`) | [`SafeHttpClient`](../src/infra/http/safe-client.ts), [`todayMeal.ts`](../src/commands/todayMeal.ts) |
| HTTP 클라이언트 | 요청 타임아웃 | `6,000ms` (상한 `8,000ms` 강제) | [`SafeHttpClient`](../src/infra/http/safe-client.ts) |
| HTTP 클라이언트 | 최대 재시도 + 백오프 | `2회`, 지수 백오프(`400ms` 기준) + 지터 `30%` (404/4xx 비재시도) | [`SafeHttpClient`](../src/infra/http/safe-client.ts) |
| 서킷 브레이커 | 차단 임계치 / 쿨다운 | 연속 실패 `3회` 시 `OPEN`, `60,000ms` 후 `HALF_OPEN` 단일 프로브 | [`SafeHttpClient`](../src/infra/http/safe-client.ts) |
| 조건부 요청 | 헤더 지원 | `If-None-Match` (`ETag`) / `If-Modified-Since` (`304` 처리) | [`SafeHttpClient`](../src/infra/http/safe-client.ts) |
| 식별 헤더 | `User-Agent` | ASCII 강제 (`<AsciiToken>/2.0 (+<contact>)`) | [`buildSafeUserAgent`](../src/config/brand.ts) |
| 중앙 캐시 | Fresh TTL / Stale TTL | `6시간` / `36시간` (`CacheSnapshot` DB `48시간` 백업) | [`todayMeal.ts`](../src/commands/todayMeal.ts), [`TodayMealService`](../src/features/todayMeal.ts) |
| 스케줄러 | 학식 수집 주기 / 지터 | `Asia/Seoul` 하루 `1~2회` (`07:00`, `10:30`) + 최대 `120초` 지터 | [`config.example.yaml`](../config.example.yaml), [`AppScheduler`](../src/infra/scheduler/index.ts) |
| Kill Switch | 즉시 차단 플래그 | `KILL_SWITCH_ALL_EXTERNAL=true` 또는 `KILL_SWITCH_<FEATURE>=true` | [`features.ts`](../src/config/features.ts) |

---

## 2. 장애 유형별 대응 절차

### A. 학교 사이트 개편 / HTML 구조 변경 감지
- **증상**: 관리자 경보 채널에 `🚨 학식('오늘의 메뉴') HTML 구조 변경 감지` 메시지 수신, `/오늘의메뉴`는 직전 정상 캐시(Stale) 유지.
- **즉시 조치**:
  1. `.env`에 `KILL_SWITCH_MEAL=true` 설정 후 `pnpm ops:restart` 실행(외부 수집 즉시 중단, 기존 정상 캐시는 덮어쓰지 않음).
  2. `/상태`에서 `meal: 🛑` 확인.
- **복구 조치**:
  1. 학교 페이지의 새 HTML 샘플을 로컬 픽스처로 저장하고 `robots.txt`·약관 변경 여부를 재확인.
  2. [`HtmlTodayMealParser`](../src/integrations/daelim/mealParser.ts) 셀렉터와 [`todayMeal.test.ts`](../src/tests/todayMeal.test.ts) 픽스처를 업데이트 후 `pnpm run ci:check` 통과 확인.
  3. `KILL_SWITCH_MEAL=false` 해제 후 `pnpm ops:deploy`.

### B. 학교 서버 차단 의심 (HTTP 403 / 429 / 연속 타임아웃 / 서킷 브레이커 OPEN)
- **증상**: 로그에 `서킷 브레이커 OPEN 차단 시작` 또는 `status=403`/`status=429` 기록.
- **즉시 조치 (5분 내)**:
  1. `.env`에 `KILL_SWITCH_ALL_EXTERNAL=true` 추가 후 `pnpm ops:restart`.
  2. **절대 수동 재시도·부하 테스트·우회 프록시 시도 금지.**
  3. 로그(`pnpm ops:logs`)에서 최근 24시간 외부 요청 빈도·`User-Agent`·응답 코드를 확인.
- **복구 조치**:
  1. `robots.txt` 및 수집 주기(하루 1~2회 이하, `minIntervalMs >= 1500ms`)를 재점검하고 필요 시 수집 주기를 하루 1회로 축소.
  2. 원인 해소 및 차단 해제 확인 전까지 `KILL_SWITCH_MEAL=true` 유지(픽스처/휴무 안내 모드 운영).

### C. Kill Switch 긴급 발동 및 해제 절차
- **전체 외부 어댑터 즉시 차단**:
  ```sh
  # .env 수정
  KILL_SWITCH_ALL_EXTERNAL=true
  pnpm ops:restart
  ```
- **특정 기능만 차단**:
  ```sh
  # 선택: KILL_SWITCH_MEAL | KILL_SWITCH_ASSIGNMENTS | KILL_SWITCH_BUS | KILL_SWITCH_PROACTIVE_DM | KILL_SWITCH_ROLE_PANEL
  KILL_SWITCH_PROACTIVE_DM=true
  pnpm ops:restart
  ```
- **검증**: 디스코드 `/상태`에서 해당 항목이 `🛑` 표시인지, 사용자 명령 시 안내 문구가 반환되는지 확인.

### D. Discord API 장애 / DM 대량 실패 (`50007` 등) / 레이트 리밋
- **증상**: Gateway ping 급증, `429` 경고, 또는 과제/능동형 DM 발송 오류 증가.
- **조치**:
  1. [Discord Status](https://discordstatus.com) 확인.
  2. 개별 사용자 `50007`(DM 차단)은 자동 기록(`dmBlockedAt`)되어 재시도가 중단되므로 정상 동작입니다.
  3. 광범위 DM 오류 시 `KILL_SWITCH_PROACTIVE_DM=true`(필요 시 `KILL_SWITCH_ASSIGNMENTS=true`)로 임시 중단 후 `pnpm ops:restart`.
  4. 일시적 연결 끊김은 종료 코드 `1`로 PM2 지수 백오프 자동 재시작. 종료 코드 `78`은 설정 오류이므로 `pnpm ops:doctor` 실행.

### E. Discord 봇 토큰 / DB 비밀번호 유출 의심 시 로테이션
1. **즉시 무효화**:
   - Discord Developer Portal → Bot → **Reset Token** 실행.
   - PostgreSQL 비밀번호 유출 시 `ALTER USER <bot_user> WITH PASSWORD '<new_strong_pw>';` 실행.
2. **시크릿 교체**:
   - 서버 `.env` (`chmod 600 .env`)의 `TOKEN` 또는 `DATABASE_URL` 갱신.
3. **재기동 및 확인**:
   - `pnpm ops:doctor` → `pnpm ops:restart` → `/상태`에서 Discord/PostgreSQL 정상 확인.
4. **사후 점검**:
   - Git 이력·로그 파일(`logs/`)에 시크릿 노출 여부 점검(평소 [`logger.ts`](../src/infra/logger.ts)가 토큰·DB URL을 `[REDACTED]`로 마스킹).

---

## 3. DB 마이그레이션 및 실패 시 롤백 절차

1. **사전 백업 (필수)**:
   ```sh
   pnpm db:backup:deploy
   pnpm db:backup:verify
   ```
2. **봇 중지 후 마이그레이션 실행**:
   ```sh
   pnpm ops:stop
   pnpm db:migrate
   pnpm ops:doctor
   ```
3. **실패 시 롤백**:
   - **스키마만 되돌리기 (데이터 보존, 최신 마이그레이션 1건 취소)**:
     ```sh
     pnpm db:migrate:down
     ```
   - **배포 직전 시점으로 전체 DB 복원**:
     ```sh
     ls -lt backups/postgres/bito-deploy-*.dump | head -n 3
     pnpm db:restore -- backups/postgres/<배포직전_파일>.dump
     git checkout <이전_릴리스_태그>
     pnpm ops:deploy
     ```
   - 참고: [`scripts/ops-deploy.sh`](../scripts/ops-deploy.sh)는 `ci:check` → `db:backup:deploy` → `pm2 stop` → `db:migrate` → `ops:doctor` → `commands:deploy` → `pm2 startOrRestart` 순서를 자동으로 강제합니다.
