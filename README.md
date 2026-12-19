# PARA-wiki

메모와 첨부를 모아 두고, 검토한 내용을 Markdown 위키로 정리하는 도구입니다.

## 설치하기

Node.js 24 이상, npm, 위키 초기화용 Git이 필요합니다.

### 1. `wiki` CLI 설치 (GitHub Release 에셋)

최신 릴리스의 `.tgz` 에셋으로 `wiki`와 `wiki-mcp` 명령을 전역 설치할 수 있습니다.

```sh
npm install --global https://github.com/ebookshelfai-source/PARA-wiki/releases/latest/download/llm-kms-wiki.tgz
wiki --help
```

특정 프로젝트 폴더에만 설치하려면 `--prefix`로 별도 경로(예: `.wiki/tools/wiki-cli`)를 지정하거나, 저장소를 클론한 뒤 `packages/wiki`에서 `npm ci && npm run build`로 직접 빌드하세요.

### 2. `knowledge-curator` 스킬 설치

대상 프로젝트 루트에서 아래 명령으로 스킬을 설치할 수 있습니다.

```sh
npx skills add ebookshelfai-source/PARA-wiki
```

직접 복사하려면 이 저장소를 클론한 뒤 `.agents/skills/knowledge-curator/` 폴더 전체를 대상 프로젝트의 `.agents/skills/knowledge-curator/`에 두세요.

## 빠른 시작

스킬과 CLI가 준비된 프로젝트(또는 이 저장소)에서 Codex를 열고 아래처럼 요청하세요. 스킬은 `PATH`나 로컬 경로에서 `wiki` 명령을 먼저 찾고, 없으면 공식 릴리스 에셋 또는 로컬 소스에서 준비합니다.

> `$knowledge-curator`로 `<위키를 둘 절대 경로>`에 새 로컬 위키를 만들 계획을 보여줘.

초기화 결과를 확인하고 적용을 요청하면 `docs/inbox/`에는 검토할 자료를, `docs/knowledge/`에는 정리한 문서를 둘 수 있습니다. 위키 목차는 `docs/knowledge/index.md`입니다.

## 메모 정리하기

`docs/inbox/`에 메모를 넣고 아래처럼 요청하세요. 위키가 다른 폴더에 있다면 그 경로도 알려 주세요.

> `$knowledge-curator`로 inbox의 메모를 검토하고, 어떤 문서로 정리할지 미리보기로 보여줘.

미리보기를 확인한 뒤 반영을 요청하세요. 반영한 메모의 원본은 `docs/inbox/_processed/`에 보관됩니다. 검색, 링크 점검, 백업, 원격 동기화도 요청할 수 있습니다. 초기화·반영·백업·동기화는 스킬이 미리보기를 보여주고 확인을 받은 뒤 진행합니다. [스킬 안내](.agents/skills/knowledge-curator/SKILL.md)

## 에이전트를 통해 다른 프로젝트에 적용하기

저장소를 로컬에 클론해 둔 상태라면, 대상 프로젝트에서 Codex를 열고 이 README의 경로와 함께 아래처럼 요청할 수도 있습니다.

> 이 README를 읽고 현재 프로젝트에 PARA-wiki의 `knowledge-curator` 스킬을 배치해 줘. CLI를 준비한 뒤, 위키가 있으면 호환성을 확인하고 없으면 로컬 초기화 미리보기를 보여줘.

에이전트는 다음 순서로 진행합니다.

1. 이 README가 있는 **PARA-wiki 소스**에서 `.agents/skills/knowledge-curator/` 폴더 전체를 복사해, **대상 프로젝트 루트**의 `.agents/skills/knowledge-curator/`에 둡니다. 이미 해당 위치에 스킬이 있으면 먼저 확인하고 덮어쓰지 않습니다.
2. 대상 프로젝트에 있는 스킬의 `SKILL.md`를 읽고 CLI를 준비합니다. 기존 `wiki`를 우선 사용하고, 없으면 로컬 소스·`.tgz` 또는 공식 GitHub Release 에셋에서 설치합니다. [CLI 준비 절차](.agents/skills/knowledge-curator/references/cli-setup.md)
3. 대상 프로젝트의 `docs/knowledge/`가 있으면 호환성을 확인합니다. 새 위키가 필요하면 `docs/knowledge/`와 `docs/inbox/`를 어디에 만들지 미리 보여주고, 사용자 확인 후 초기화합니다.

명령을 직접 실행하거나 MCP 검색을 연결하려면 [wiki 명령 사용법](packages/wiki/README.md)을 참고하세요.
