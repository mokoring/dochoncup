# 도촌컵 — Netlify 배포용

기존 Flask/SQLite 초안을 Netlify Functions + Netlify Database(Postgres) 구조로 옮긴 버전입니다.

## 포함 기능
- 최초 관리자 생성, 회원가입 및 관리자 승인, 로그인/로그아웃
- 관리자 유저 등록/삭제 (닉네임, 티어, 점수, 주라인, 부라인 1·2)
- 경기 등록 (블루/레드 각 5명, 승리팀, 날짜, 메모, 라인/챔피언)
- 경기 목록/상세, 플레이어별 전적 검색
- 반응형 다크 UI

## 배포 전 꼭 알아둘 점
- 이 프로젝트는 Netlify에 올릴 수 있도록 변환한 소스입니다. 아직 사용자의 Netlify 계정에 배포된 사이트는 아닙니다.
- 첫 배포 전 Netlify 계정에서 Database를 활성화해야 합니다. 이 프로젝트는 `@netlify/database`의 `NETLIFY_DB_URL` 연결을 사용합니다.
- Free 플랜은 월 300 credits 하드 한도입니다. 한도에 도달하면 프로젝트가 일시 중지될 수 있습니다. Netlify 대시보드에서 자동 충전/유료 전환 설정이 켜져 있지 않은지 확인하세요.
- Netlify Database는 사용량에 따라 compute/bandwidth 크레딧을 씁니다. 무료라고 무제한은 아닙니다.
- 현재는 최초 관리자 생성 시 입력한 비밀번호로 계정이 만들어집니다. 배포 후 주소를 공개하기 전에 최초 관리자부터 설정하세요.
- CSRF 토큰, 로그인 시도 제한, 이메일 인증, 계정 복구, 감사 로그, 백업 자동화는 아직 운영 전 보강이 필요합니다. 친구들끼리 소규모로 테스트하는 시작 버전입니다.

## Netlify 배포 절차 (컴퓨터 필요)
1. ZIP을 GitHub 저장소에 업로드합니다.
2. Netlify에서 Add new project → Import an existing project → GitHub 저장소를 선택합니다.
3. Build command는 비워두고 Publish directory는 `public`로 지정합니다. Functions directory는 `netlify/functions`입니다.
4. Netlify 대시보드의 Data & Storage → Database에서 데이터베이스를 생성합니다. `@netlify/database`가 포함되어 있어도 대시보드에서 생성 상태를 확인하세요.
5. 배포가 완료되면 사이트 주소로 접속해 최초 관리자 설정을 진행합니다.

## 로컬 확인
Node.js 20 이상 권장. `npm install`, `npx netlify dev` 실행. Netlify Database 로컬 에뮬레이터를 사용하려면 Netlify CLI 최신 버전과 계정 연결이 필요합니다.
