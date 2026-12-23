# 운영 배포 체크리스트 (RELEASE_CHECKLIST)

## 1. 배포 전 확인 (Pre-Deploy)

- [ ] **코드·테스트 게이트 통과**:
  ```sh
  pnpm install --frozen-lockfile
  pnpm run ci:check
  pnpm audit --prod
  ```
- [ ] **시크릿 및 설정 파일 보호**:
  - `.env` 권한 `600` 확인 (`stat -c '%a' .env`), Git 추적 제외 확인 (`git status`).
  - `config.yaml`에 실제 운영 채널 ID·역할 ID·브랜드 설정(`brand.name`, `brand.isUnofficial: true`, `brand.showDisclaimerFooter: true`) 확인.
  - 통학 버스 기본 보류 확인: `features.bus.enabled: false`.
- [ ] **Discord Developer Portal Intent 확인**:
  - 활성: `Server Members Intent` (`/역할일괄부여` 및 역할 보유 필터용).
  - 비활성 유지: `Message Content Intent` (DM 응답은 비특권 `DirectMessages` + `Partials.Channel`로 처리).
- [ ] **사전 DB 백업 및 검증**:
  ```sh
  pnpm db:backup:deploy
  pnpm db:backup:verify
  ```
- [ ] **배포 실행**:
  ```sh
  pnpm ops:deploy
  ```

---

## 2. 배포 직후 10분 스모크 체크 (Post-Deploy 10-Min Smoke)

### 0~2분: 프로세스 · DB · 명령 등록 확인
- [ ] `pnpm ops:status`에서 프로세스 `online`, 재시작 횟수 `0` 유지 확인.
- [ ] `pnpm ops:logs --lines 50`에서 에러 없음·`준비 완료` 로그 확인, 토큰/DB URL 미노출 확인.
- [ ] 디스코드에서 `/상태` 실행:
  - Discord 준비 `✅`, PostgreSQL `✅`, 기능 플래그(`meal`, `assignments`, `bus: ⏸️`, `proactive_dm`, `role_panel`) 정상 표기.
  - 임베드 푸터에 비공식 커뮤니티 봇 안내 문구 표기 확인.
- [ ] `/` 입력 시 기본 12개 명령 노출 및 `/통학버스` **미노출**(`features.bus = false`) 확인.

### 2~5분: 핵심 Phase 2 기능 확인
- [ ] **알림 역할 패널**: `/알림역할 설정` → `/알림역할 패널생성` → 일반 계정으로 버튼 토글(부여/해제) 확인.
- [ ] **오늘의 메뉴**: `FEATURE_MEAL=true`인 경우 `/오늘의메뉴` 호출 시 캐시 응답(또는 미수집 안내) 반환 및 로그에 직접 외부 HTTP 요청이 발생하지 않음 확인.
- [ ] **개인 과제 & 교양**: `/과제 교양 추가` → `/과제 모달등록` → `/과제 목록` → `/과제 완료` → `/과제 삭제` 정상 동작 확인.
- [ ] **개인정보 조회·삭제**: `/내정보 조회` 정상 표시 → 테스트 계정에서 `/데이터삭제 범위:프로필·생일` 확인 버튼 클릭 후 삭제 및 친구수첩 갱신 확인.

### 5~8분: 기존 기능 회귀 확인
- [ ] `/출석 내정보`, `/출석 순위`, `/초대링크`, `/역할선택창` 정상 응답 확인.
- [ ] 친구수첩 패널 선택 메뉴·검색 모달 정상 동작 확인.

### 8~10분: Kill Switch & 재시작 복구 점검
- [ ] 필요 시 테스트 길드에서 `KILL_SWITCH_MEAL=true` 설정 후 `/오늘의메뉴`가 긴급 점검 안내를 반환하는지 확인 후 원복.
- [ ] PM2 메모리/로그 이상 없음 재확인(`pnpm ops:status`), 백업 파일 존재 확인(`ls -lh backups/postgres/`).
