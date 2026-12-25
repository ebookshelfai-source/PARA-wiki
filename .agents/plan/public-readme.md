# PARA-wiki 공개 README 개선 계획

처음 방문한 사람이 PARA-wiki의 용도를 이해하고, 공개 예제를 검색한 뒤 자신의 위키를 시작할 수 있게 한다. 영어 기본판은 `README.md`, 한국어판은 `README.ko.md`로 유지한다. 인제스트 실습의 상세 절차는 [기존 사용 안내 계획](readme-usage.md)을 참고한다.

## 1. README 상단과 소개 이미지

- [ ] 두 README의 제목 아래에 언어 전환과 빠른 시작, 사용 문서, 공개 예제 위키로 이동하는 링크를 배치한다.
- [ ] 프로젝트 소개 한 문장 다음에 두 언어판이 공유하는 이미지 한 장을 배치한다. 공개 예제로 inbox 수집, Codex 검토 및 승인, Markdown 정리, CLI 검색과 Obsidian 탐색의 흐름을 보여준다.
- [ ] 이미지에는 공개 예제나 합성 자료만 사용한다. 캡처에 계정명, 개인 경로, 실제 메모, 내부 주소, 인증 정보가 보이는지 확인하고 각 언어판에 해당 언어의 대체 텍스트를 넣는다.

## 2. 빠른 시작과 사용 문서

- [ ] 빠른 시작의 첫 실습은 Node.js 24 이상에서 릴리스 CLI를 설치하고, 소스 체크아웃 루트에서 `wiki search --project wiki/personal/knowledge --query "팀 위키 첫 적용"`을 실행하는 흐름으로 구성한다. 공개 예제 파일이 체크아웃에 있다는 점과 검색 결과의 `path`를 여는 방법을 명시한다.
- [ ] 첫 검색 다음에 새 위키 초기화, inbox 인제스트, Obsidian에서 기존 폴더를 볼트로 여는 절차로 연결한다. 인제스트의 미리보기와 승인 단계, Obsidian에서 열 `wiki/personal/knowledge/` 경로를 두 언어판에 맞춰 적는다.
- [ ] 사용 문서 링크는 CLI와 MCP 안내, 인제스트, Obsidian, 공개 예제 위키로 연결한다. 영어판에서 한국어 문서로 이동하는 링크에는 언어를 표시한다.

## 3. 라이선스와 웹사이트

- [ ] CLI 패키지에 선언된 MIT를 저장소 전체에 적용할지, 코드·문서·공개 예제에 같은 범위를 적용할지, 저작권자 표기는 무엇으로 할지 확인한다. 확정 후 루트 `LICENSE`를 추가하고 두 README와 GitHub에서 표시를 확인한다.
- [ ] 초기 단계의 웹 안내는 README의 공개 예제 위키 링크로 제공한다. 설치·문서·데모를 별도 페이지에서 안내할 필요가 생기면 GitHub Pages의 게시 범위와 URL을 정한 뒤 README와 저장소 About에 연결한다.

## 검증

- [ ] GitHub 렌더링에서 이미지 크기, 대체 텍스트, 두 언어 전환 링크, 섹션 앵커, 모바일 표시를 확인한다.
- [ ] 문서에 적힌 첫 검색을 실행해 `project/team-wiki/overview.md`가 검색 결과에 나오는지 확인한다. 인제스트 예제를 수정했다면 임시 위키에서 미리보기, 승인 후 반영, 검색, 원본 보존을 확인한다.
- [ ] Obsidian에서 공개 예제 볼트의 `index.md`와 연결 문서를 연다. 직접 확인할 환경이 없으면 검증 결과에 명시한다.
- [ ] `git diff --check`와 공개 변경분의 개인정보 검토를 마친다. 공개 예제 번들을 수정했다면 `wiki validate --project wiki/personal/knowledge --strict`도 실행한다.

구성 참고는 [Paperclip README](https://github.com/paperclipai/paperclip#readme)에서 확인할 수 있다.
