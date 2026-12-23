# 리브랜딩 가이드 (`바이토` → `대웅이` 등)

본 봇은 코드·임베드·DM 문구·도움말 어디에도 봇 이름이나 컬러, 비공식 안내 문구를 하드코딩하지 않고 [`src/config/brand.ts`](../src/config/brand.ts) 단일 설정 모듈에서만 참조합니다.

## 1. 설정값만으로 즉시 전환하는 방법

`config.yaml`의 `brand` 섹션 또는 환경 변수만 변경한 뒤 봇을 재시작하면 모든 임베드·DM·알림·HTTP `User-Agent`가 일괄 전환됩니다. (환경 변수가 `config.yaml`보다 우선합니다.)

### 방법 A: `config.yaml` 수정 (권장)
```yaml
brand:
  name: "대웅이"
  communityName: "대림대학교 학생 커뮤니티"
  isUnofficial: true
  unofficialDisclaimer: "비공식 학생 커뮤니티 봇 · 대림대학교 공식 계정이 아닙니다."
  showDisclaimerFooter: true
  contact: "https://github.com/CBite07/Bito"
  colors:
    primary: "#005BAC"   # 대림대 계열 메인 컬러로 교체 예시
    success: "#2ecc71"
    warning: "#e67e22"
    danger: "#e74c3c"
    accent: "#ffc0cb"
    neutral: "#95a5a6"
```

### 방법 B: 환경 변수 덮어쓰기 (`.env`)
| 환경 변수 | 기본값 | 설명 |
|---|---|---|
| `BOT_NAME` (또는 `BRAND_NAME`) | `바이토` | 봇 표시 이름 (임베드 제목, DM 인사, HTTP `User-Agent`에 반영) |
| `BRAND_COMMUNITY_NAME` | `대림대학교 학생 커뮤니티` | 커뮤니티 표시명 |
| `BRAND_IS_UNOFFICIAL` | `true` | 비공식 커뮤니티 봇 여부 |
| `BRAND_UNOFFICIAL_DISCLAIMER` | `비공식 학생 커뮤니티 봇 · 대림대학교 공식 계정이 아닙니다.` | 푸터/안내 문구 |
| `BRAND_SHOW_DISCLAIMER_FOOTER` | `true` | 임베드 푸터에 비공식 안내 자동 삽입 여부 |
| `BOT_CONTACT` | `https://github.com/CBite07/Bito` | HTTP `User-Agent` 연락처/저장소 URL |
| `BRAND_COLOR_PRIMARY` / `SUCCESS` / `WARNING` / `DANGER` / `ACCENT` / `NEUTRAL` | `#237eff` 등 | 6자리 `#RRGGBB` 임베드 팔레트 |

## 2. 교체 체크리스트

1. **봇 이름 및 비공식 안내 문구**: 위 `brand.name`, `brand.unofficialDisclaimer` 설정 변경.
   - 학교 공식 계정으로 오인되지 않도록 `isUnofficial: true`, `showDisclaimerFooter: true` 유지를 권장합니다.
2. **Discord 앱 프로필·아이콘(아바타)·배너**:
   - [Discord Developer Portal](https://discord.com/developers/applications) → 대상 Application → **General Information** / **Bot**에서 앱 이름, 아이콘(아바타), About Me(비공식 커뮤니티 봇 명시) 교체.
   - `config.yaml`의 `bannerUrl`(선택)을 새 배너 이미지 URL로 교체.
3. **임베드 컬러 팔레트**:
   - `brand.colors.*` 변경으로 `/상태`, `/오늘의메뉴`, `/알림역할`, `/과제`, `/내정보`, `/통학버스`, 능동형 DM 임베드 컬러가 일괄 반영됩니다.
   - `config.yaml`의 `embeds.roleAssignment.color`, `embeds.invite.color`를 개별 오버라이드한 경우 함께 교체합니다.
4. **알림 패널 재갱신**:
   - 설정 변경 후 서버에서 `/알림역할 패널생성`을 1회 실행하면 기존 패널 메시지가 새 브랜드 이름·컬러·푸터로 즉시 갱신됩니다.
