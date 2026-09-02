# Bito 과제 공지/Notion 기능 제거 기록

작성일: 2026-05-21

## 결정

- 과제 공지 기능은 제품 코드에서 완전히 제거한다.
- 제거 범위는 `/과제알리미`, 과제 동기화 버튼, 과제 알림 스케줄러, Notion API 연동, 과제 DB 스키마, 관련 설정/검증이다.
- 역할 선택, 초대 링크, 친구장, 생일 알림, 학식 알림, Discord 커맨드 자동 등록 구조는 유지한다.

## 백업

- 구현 전 브랜치: `codex/remove-assignment-notices`
- 백업 위치: `/private/tmp/bito-assignment-backup-20260521201105`
- 백업 내용:
  - `git-status.txt`
  - `git-diff.patch`
  - `relevant-files.tgz`

## 구현 요약

- 런타임 시작 경로에서 Assignment/Notion scheduler와 시작 동기화를 제거했다.
- interaction pipeline에서 `assignment_sync` 버튼 처리를 제거했다.
- `src/commands/assignment.ts`, `src/features/assignmentScheduler.ts`, `src/features/assignmentNotionSync*`, `src/domains/assignment`, `src/integrations/notion`을 제거했다.
- `config.yaml`과 `AppConfig`에서 `assignment` 설정을 제거했다.
- `doctor`와 `preflight`에서 Notion/Assignment 전용 검증을 제거했다.
- `@notionhq/client`, `zod` 의존성을 제거했다.
- Drizzle schema에서 `Assignment`, `AssignmentMessage`, `AssignmentAlert` 정의를 제거했다.
- `drizzle/0003_remove_assignment_feature.sql`에서 Assignment 계열 테이블과 `notion_sync_state`를 drop한다.

## 운영 적용 메모

- 운영 DB에 migration을 적용하기 전 `Assignment`, `AssignmentMessage`, `AssignmentAlert`, `notion_sync_state`를 별도 백업한다.
- 배포 후 `pnpm run commands:deploy`를 실행해 Discord 원격 slash command 목록에서 `/과제알리미`를 제거한다.
- 운영 `.env`에서 `NOTION_*` 값을 삭제해도 된다.

## 출석 시스템 추가 기록

- `/출석 내정보`, `/출석 순위` 명령어를 추가했다.
- 모든 음성방 체류 시간을 출석으로 인정하되 하루 최대 1시간, 누적 최대 1000시간까지만 저장한다.
- `config.yaml`의 `attendance.tiers`에서 등급별 roleId를 설정할 수 있다.
- 등급 상승 시 최고 등급 역할 하나만 유지하도록 이전 등급 역할을 제거하고 새 역할을 부여한다.
- 새 migration: `drizzle/0004_attendance.sql`
