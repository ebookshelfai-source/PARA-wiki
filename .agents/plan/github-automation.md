# PARA-wiki GitHub 자동화 개선 계획

PR 단계에서 설치 가능한 CLI와 MCP, 탐색 가능한 공개 예제, README 링크를 검증한다. 릴리스 단계에서는 검증한 커밋과 실제 배포 파일이 일치하도록 한다.

## 구현 전 기준

- [릴리스 워크플로](../../.github/workflows/release.yml)는 `v*` 태그 푸시 또는 수동 실행 시 Node.js 24로 테스트하고 패키지를 GitHub Release에 올린다.
- 루트 `npm test`는 소스를 빌드하고 tarball을 임시 경로에 설치해 CLI, MCP, 검색, 큐레이션을 검사한다. 별도 PR 워크플로는 아직 없다.
- 영어·한국어 README는 공개 예제와 링크, 이미지, Codex 실습을 안내한다. 기존 문서 개선 범위는 [공개 README 계획](public-readme.md)과 [사용 안내 계획](readme-usage.md)에 있다.

## 1. PR에 패키지 검사 추가

- [x] `.github/workflows/ci.yml`을 추가한다. PR을 열거나 갱신할 때 GitHub 호스팅 Linux 러너에서 Node.js 24로 루트 `npm test`를 실행한다.
- [x] 패키지 빌드와 설치는 기존 테스트 진입점을 재사용한다. PR 워크플로의 저장소 권한은 `contents: read`로 설정한다.
- [ ] PR에서 검사 이름과 결과가 표시되는 것을 확인한 뒤, 기본 브랜치의 병합 필수 검사로 등록할지 결정한다.

## 2. 공개 예제와 문서 검사 추가

- [x] 소스에서 빌드한 CLI로 `wiki validate --project wiki/personal/knowledge --strict`를 실행한다.
- [x] 같은 번들에서 README의 `팀 위키 첫 적용` 쿼리를 실행하고 결과에 `project/team-wiki/overview.md`가 있는지 확인한다.
- [x] `README.md`와 `README.ko.md`의 인라인 Markdown 링크를 검사한다. 언어 전환, 저장소 내 상대 경로, ATX 제목 앵커, 이미지 파일을 확인한다.
- [x] 검사 입력에는 추적된 공개 예제와 테스트가 생성한 임시 위키를 사용한다.

## 3. 기여 양식 추가

- [x] 버그 보고와 문서 문제 양식을 `.github/ISSUE_TEMPLATE/`에 추가한다. 버그 보고에는 실행 환경과 재현 절차를, 문서 문제에는 문서 경로와 막힌 단계를 받는다.
- [x] `.github/PULL_REQUEST_TEMPLATE.md`에는 변경 이유, 사용자에게 보이는 변화, 실행한 검증을 적도록 한다. 재현 자료에는 공개 예제나 합성 메모를 사용하도록 안내한다.
- [ ] GitHub 화면에서 새 이슈의 양식 선택과 PR 본문 양식이 표시되는지 확인한다.

## 4. 배포할 tarball 확인

- [x] 기존 태그는 태그가 가리키는 커밋을, 새 태그의 수동 실행은 실행 시점의 커밋을 패키징한다. 태그 이름은 `v`와 패키지 버전을 합친 값이어야 한다. 새 태그는 검증한 커밋에 만들고 게시 직전에 원격 태그가 가리키는 커밋을 확인한다.
- [x] 배포할 tarball을 빈 임시 경로에 설치해 CLI 도움말과 검색, MCP 도구 발견과 검색을 확인한다. 검사기와 공개 예제는 워크플로의 커밋에서 별도로 가져와 이전 태그의 패키지에도 같은 검사를 적용한다.
- [x] 설치 검사를 통과한 tarball의 두 배포 파일명이 같은 바이트를 가리키는지 확인한 후 게시 작업으로 전달한다. 게시 작업에만 저장소 쓰기 권한을 부여한다.

## 완료 기준

- [ ] 테스트 PR에서 패키지, 공개 예제, README 검사가 통과한다. 임시 복사본에서 목차 링크나 이미지 경로를 깨뜨리면 해당 검사가 실패한다.
- [ ] 릴리스 게시 전 검증 단계에서 태그의 커밋과 설치 검사에 사용한 아티팩트를 확인할 수 있다. 검증을 마치기 위해 실제 릴리스를 발행할 필요는 없다.
- [x] 로컬에서 `npm test`, 공개 예제 엄격 검증과 검색, README 링크 검사, `actionlint`, `git diff --check`가 통과했다. 별도 임시 복사본에서 목차 링크, 이미지 경로, 한글 앵커를 깨뜨렸을 때 검사가 실패했다.
- [x] 현재 소스와 `v0.1.0`에서 각각 빌드해 설치한 tarball이 CLI와 MCP 검색을 통과했다. 임시 Git 저장소와 모의 GitHub CLI로 기존 태그, 새 태그, 이동된 태그의 게시 전 동작을 확인했다.

독립 QA는 수동 실행의 태그와 커밋 불일치 위험, 이전 태그에 새 검사 파일이 없는 문제를 확인하고 수정본을 다시 검토했다. GitHub에서의 PR 실행과 양식 표시는 확인이 남아 있다.

구성 참고는 [Paperclip PR 워크플로](https://github.com/paperclipai/paperclip/blob/master/.github/workflows/pr.yml)와 [릴리스 검증 워크플로](https://github.com/paperclipai/paperclip/blob/master/.github/workflows/release-verify.yml)에서 확인할 수 있다.
