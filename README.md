# Bito

대림대학교 Discord 서버 전용 비서 봇입니다. Node.js 24 LTS, pnpm 11.23.0, PostgreSQL, PM2를 사용합니다. 운영 프로세스는 TypeScript를 직접 실행하지 않고 `dist/`의 JavaScript만 실행합니다.

## Ubuntu 최초 설치

1. Node.js 24.x와 pnpm 11.23.0을 설치하고 `node --version`, `pnpm --version`으로 확인합니다. 계획 초안의 pnpm 11.5.3은 현재 실행 패키지가 배포되어 있지 않아 사용하지 않습니다.
2. `postgresql-client`를 설치합니다. 같은 Ubuntu에 PostgreSQL도 둘 경우 `postgresql` server 패키지와 Bito 전용 DB·사용자를 준비합니다.
3. 저장소를 clone한 뒤 `cp .env.example .env`와 `cp config.example.yaml config.yaml`로 설정을 만듭니다. `.env`와 `config.yaml`은 `.gitignore`에 포함되어 Git에 추적되지 않으며, `.env`는 600 권한으로 제한합니다.
4. `.env`의 `TOKEN`, `CLIENT_ID`, `HOME_GUILD_ID`, `DATABASE_URL`을 채우고 `config.yaml`의 초대 링크·채널·역할을 실제 값으로 바꿉니다. 기존 DB의 `timestamp without time zone` 값이 UTC로 저장됐음을 확인한 뒤 `LEGACY_TIMESTAMP_TIME_ZONE=UTC`를 유지합니다. 확인되지 않으면 마이그레이션이 변환을 거부합니다.
5. Discord Developer Portal에서 `Server Members Intent`를 활성화합니다. `/역할일괄부여`의 전체 멤버 조회에 필요합니다.
6. `pnpm ops:setup`을 실행하고, PM2가 출력한 `sudo ... pm2 startup ...` 명령을 한 번 실행합니다.
7. `pnpm ops:deploy`로 첫 배포를 완료합니다.

`config.yaml`의 채널과 역할은 모두 `HOME_GUILD_ID` 서버 안에 있어야 하며, 봇 역할은 부여할 역할보다 위에 있어야 합니다.
브랜드 이름(기본값 `바이토`, `BOT_NAME=대웅이` 등으로 즉시 전환)과 비공식 커뮤니티 봇 안내 푸터, 기능 플래그·Kill Switch(`KILL_SWITCH_*`, `FEATURE_*`)는 `config.yaml` 또는 `.env`로 코드 수정 없이 제어할 수 있습니다.

## 평소 운영 명령

```text
pnpm ops:start       # 시작
pnpm ops:stop        # 안전 종료
pnpm ops:restart     # 코드 변경 없는 단순 재시작
pnpm ops:status      # PM2 상태
pnpm ops:logs        # 최근 로그와 실시간 로그
pnpm ops:doctor      # 환경·DB·외부 연결 진단
pnpm ops:deploy      # 설치/검증/백업/마이그레이션/명령 동기화/재시작
```

단순 재시작은 마이그레이션이나 Discord 명령 등록을 실행하지 않습니다. 코드나 DB 구조가 바뀌면 반드시 `ops:deploy`를 사용합니다.

PM2 프로세스 목록을 부팅 시 복원하려면 배포 후 `pnpm exec pm2 save`가 성공했는지 확인합니다.
`ops:setup`은 PM2 로그를 10MB마다 회전하고 최근 7개를 압축 보관하며, Ubuntu UTC 기준 18:30(한국 03:30)에 백업 cron을 등록합니다.

## PostgreSQL 백업과 복원

백업은 `backups/postgres/`에 custom dump와 SHA-256 파일로 저장됩니다. `ops:setup`은 KST 03:30 일일 백업 cron을 설치하고, `ops:deploy`는 변경 전 배포 백업을 추가로 만듭니다.

```text
pnpm db:backup
pnpm db:backup:verify
pnpm db:backup:verify -- backups/postgres/bito-daily-....dump
pnpm db:restore -- backups/postgres/bito-daily-....dump
pnpm db:migrate
pnpm ops:restart
```

복원은 대상 DB 이름과 백업 파일 시각을 보여준 뒤 DB 이름을 다시 입력해야 진행됩니다. 비대화식 복원은 `CONFIRM_RESTORE=<DB이름>`을 지정합니다. 현재 DB 객체를 교체하므로 Bito를 먼저 중지하고 실행합니다. 일일 백업 14개와 배포 백업 10개를 보관합니다.

이 폴더 안의 백업은 같은 인스턴스 디스크에 있습니다. Oracle 인스턴스를 교체하기 전에 `Bito/backups/postgres`를 포함한 프로젝트 폴더를 반드시 다른 PC나 저장소로 복사해야 합니다.

## 배포 실패와 롤백

1. `pnpm ops:stop`으로 봇을 중지합니다.
2. 기존 Git 릴리스 태그로 코드를 되돌립니다.
3. 데이터 변경이 원인일 때만 배포 직전 `bito-deploy-*.dump`를 복원합니다.
4. `pnpm ops:deploy`를 다시 실행합니다.

종료 코드 78은 잘못된 환경 변수·설정처럼 자동 재시도로 해결되지 않는 오류라 PM2가 멈춥니다. DB나 Discord의 일시 장애는 종료 코드 1로 끝나며 PM2가 지수 백오프로 재시도합니다.

## Discord UX 정책

- 생일: KST 08:00, 생일 당사자만 멘션.
- 친구수첩: 입력한 생일·전화번호·SNS는 서버 구성원에게 공개되며 본인만 수정·삭제할 수 있습니다.
- 출석: 모든 음성방 체류를 인정하되 하루 1시간, 누적 1000시간 제한을 적용합니다.
- 알림 역할 패널(`/알림역할`): 학식·과제·공지(및 조건부 통학버스) 역할을 사용자가 직접 켜고 끌 수 있으며, 역할 보유 및 opt-out 미설정 대상에게만 DM/알림을 발송합니다.
- 학식(`/오늘의메뉴`): '오늘의 메뉴'만 캐시/DB에서 조회하며, 수집은 `Asia/Seoul` 기준 단일 스케줄러가 하루 1~2회 + 지터로만 수행합니다.
- 개인 과제(`/과제`): 공통/전공 과목과 개인 교양 과목을 분리 저장하며, 수동 입력/모달/DM으로만 등록합니다(학사포털/LMS 로그인 크롤링 미구현). D-1·H-1 기본 알림, 커스텀 시점, 스누즈, 방해 금지 시간대, 재시작 중복 방지 키를 지원합니다.
- 능동형 DM 및 개인정보 관리(`/내정보`, `/데이터삭제`): 쿨다운·최대 유도 횟수·스누즈·다시 안 보기·전체 opt-out·Discord `50007` 자동 차단 및 사용자 직접 조회·수정·삭제를 제공합니다.
- 통학 버스(`/통학버스`): 기본값 `features.bus = false` (보류). 상세 검토는 [`docs/bus-options.md`](docs/bus-options.md) 참고.
- 리브랜딩 및 비공식 표기: 임베드 푸터에 비공식 학생 커뮤니티 봇 안내 문구가 기본 표시되며, `바이토` → `대웅이` 전환 절차는 [`docs/rebranding.md`](docs/rebranding.md)를 참고하세요.

관리자는 `/상태`에서 DB, Discord, 메모리, 생일 스케줄러, 출석 세션, 기능 플래그 상태, 최근 로컬 백업을 확인할 수 있습니다.

## 릴리스 전 확인

```text
pnpm install --frozen-lockfile
pnpm run ci:check
pnpm audit --prod
pnpm run ops:doctor
```

테스트 길드에서 `/출석`, `/초대링크`, `/청소`, `/잠금`, `/역할일괄부여`, `/역할선택창`, `/알림역할`, `/오늘의메뉴`, `/과제`, `/내정보`, `/데이터삭제`, `/상태`와 친구수첩·DM 인터랙션·음성방 입퇴장을 확인합니다. 실제 운영 DB의 마이그레이션·백업·복원 검증은 반드시 배포 전 dump를 만든 뒤 별도 임시 DB에서 먼저 수행합니다.
