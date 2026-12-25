# PARA-wiki

[English](README.md) · **한국어** · [빠른 시작](#빠른-시작) · [사용 문서](#사용-문서) · [공개 예제 위키](wiki/personal/knowledge/index.md)

PARA-wiki는 로컬 Markdown 문서를 프로젝트·영역·자료·보관으로 정리하는 위키입니다. Codex에 프로젝트에 관해 질문하면 위키에서 답을 찾고 근거 문서 링크를 보여줍니다. Obsidian에서는 같은 문서를 목차와 태그로 찾아 직접 편집할 수 있습니다.

![PARA의 네 분류를 나타내는 폴더와 서로 연결된 Markdown 문서](assets/para-wiki-cover.webp)

설치 전에 GitHub에서 공개 예제를 열어 보세요. [팀 위키 첫 적용의 프로젝트 개요](wiki/personal/knowledge/project/team-wiki/overview.md)에서 할 일과 관련 문서를 어떻게 모아 두는지 볼 수 있습니다.

## 빠른 시작

이 저장소를 클론해 Codex에서 여세요. Codex가 위키 도구를 준비할 수 있도록 Git, Node.js 24 이상, npm이 필요합니다. 내 위키는 체크아웃 밖의 새 폴더에 만들고, Codex에 그 폴더의 절대 경로를 알려 주세요.

> `$knowledge-curator`로 `<위키를 둘 절대 경로>`에 새 PARA-wiki를 만드는 미리보기를 보여줘. CLI를 준비하고 동기화 정책은 `local`로 설정해 줘. 내가 승인해서 위키를 만들면, 새 메모를 넣을 곳과 Obsidian에서 열 폴더를 알려줘.

Codex가 제안한 경로를 확인하고 초기화를 승인하세요. 다음 단계에도 같은 위키 폴더를 사용합니다.

## 메모와 첨부 반영하기

위키의 `wiki/personal/inbox/`에 Markdown 메모를 하나 넣으세요. 예를 들어 `sample.md`에 “회의가 끝나면 결정 사항과 다음 할 일의 담당자를 기록한다.”라고 적습니다. PDF 같은 첨부는 메모 옆에 두고 상대 경로 링크로 연결할 수 있습니다.

> `$knowledge-curator`로 `<위키를 둔 절대 경로>`의 inbox에 있는 `sample.md`를 검토해 줘. 정리할 문서 내용과 위치, 바뀔 목차, 원본 보관 경로를 미리 보여줘.

미리보기를 확인한 뒤 반영을 승인하세요. 정리한 문서는 `wiki/personal/knowledge/`에 저장되고 원본은 `wiki/personal/inbox/_processed/`에 보존됩니다. 같은 대화에서 질문해 반영 결과를 확인할 수 있습니다.

> 내 위키를 보면 회의가 끝난 뒤 무엇을 기록해야 해? 근거 문서도 링크해 줘.

터미널에서 같은 실습을 진행하려면 [CLI 가이드](packages/wiki/README.md#가져올-메모-검토하기)를 참고하세요.

## 동작 방식

![AI 검토와 사용자 승인, OKF Markdown의 index.md와 프로젝트 태그, Obsidian에서의 프로젝트 문서 편집](assets/para-wiki-workflow.webp)

**새 자료를 검토해 반영합니다.** Codex가 inbox의 메모와 첨부를 읽고 문서 내용, 저장 위치, 목차 변경을 제안합니다. 사용자가 미리보기를 승인하면 위키에 반영하고 원본은 `inbox/_processed/`에 보존합니다.

**AI 없이도 목차와 태그로 찾을 수 있습니다.** Open Knowledge Format(OKF) 0.2에 따라 각 폴더의 `index.md`에 문서와 하위 폴더 링크를 둡니다. 최상위 목차에서 링크를 따라가거나, Obsidian에서 `tag:#project/team-wiki`처럼 검색해 관련 문서를 모아 보세요. [공개 위키 목차](wiki/personal/knowledge/index.md) · [Obsidian 태그 도움말](https://obsidian.md/help/Editing%2Band%2Bformatting/Tags)

**프로젝트별로 내 문서를 관리합니다.** `wiki/personal/knowledge/`를 Obsidian 볼트로 열면 `project/` 아래에서 프로젝트별 계획, 회의록, 참고자료를 관리할 수 있습니다. 각 프로젝트 폴더의 `index.md`로 관련 문서에 바로 이동하고, `overview.md`에서 할 일과 진행 상황을 갱신하세요. [팀 위키 프로젝트 예제](wiki/personal/knowledge/project/team-wiki/overview.md)

## 정보 찾기

### Codex에 질문하기

`knowledge-curator`가 설치된 프로젝트를 Codex에서 열고 평소처럼 위키에 관해 질문하세요. Codex가 스킬을 사용해 관련 문서를 검색하고 읽은 뒤, 근거 문서 링크와 함께 답합니다. 위키가 별도 폴더에 있으면 질문에 경로를 덧붙이세요. [다른 프로젝트에 스킬 설정하기](#에이전트를-통해-다른-프로젝트에-적용하기)

> ‘팀 위키 첫 적용’ 프로젝트에서 아직 남은 할 일이 뭐야? 위키에서 확인하고 프로젝트 문서도 링크해 줘.

### CLI로 검색하기

CLI를 설치한 상태에서 체크아웃 루트에서 아래 명령을 실행하면 공개 예제 위키를 검색할 수 있습니다. [CLI 설치 방법](#1-wiki-cli-설치-github-release-에셋)

```sh
wiki search --project wiki/personal/knowledge --query "팀 위키 첫 적용"
```

검색 결과에서 `project/team-wiki/overview.md`를 확인하세요. 결과의 `path`는 `wiki/personal/knowledge/` 기준입니다.

## 사용 문서

- [공개 예제 위키의 설치와 첫 검색](wiki/personal/knowledge/resource/reference/getting-started.md)
- [CLI로 메모 검토 및 반영](packages/wiki/README.md#가져올-메모-검토하기)
- [CLI로 백업 및 동기화](packages/wiki/README.md#내-위키-사용하기)
- [에이전트에 MCP 검색 연결](packages/wiki/README.md#에이전트에서-검색하기)
- [Obsidian에서 위키 열기](#obsidian에서-위키-열기)

## 설치하기

Node.js 24 이상, npm, 위키 초기화용 Git이 필요합니다.

### 1. `wiki` CLI 설치 (GitHub Release 에셋)

최신 릴리스의 `.tgz` 에셋으로 `wiki`와 `wiki-mcp` 명령을 전역 설치할 수 있습니다.

```sh
npm install --global https://github.com/ebookshelfai-source/PARA-wiki/releases/latest/download/llm-kms-wiki.tgz
wiki --help
```

특정 프로젝트 폴더에만 설치하려면 `--prefix`로 별도 경로(예: `.wiki/tools/wiki-cli`)를 지정하거나, 저장소를 클론한 뒤 `packages/wiki`에서 `npm ci && npm run build`로 직접 빌드하세요.

### 2. `knowledge-curator`와 `markitdown` 스킬 설치

대상 프로젝트 루트에서 아래 명령으로 스킬을 설치할 수 있습니다.

```sh
npx skills add ebookshelfai-source/PARA-wiki
```

직접 복사하려면 이 저장소를 클론한 뒤 `.agents/skills/` 아래의 `knowledge-curator/`와 `markitdown/` 폴더를 모두 대상 프로젝트의 `.agents/skills/`에 두세요.

첨부의 본문을 Markdown으로 읽을 때는 MarkItDown을 프로젝트 전용 환경에 설치할 수 있습니다. 설치 절차는 [Microsoft GitHub에서 설치하기](.agents/skills/markitdown/SKILL.md#install-from-microsoft-github)를 따르세요. `wiki --help`에 `--markitdown-python`이 없으면 이 저장소의 소스로 CLI를 빌드하세요.

## Obsidian에서 위키 열기

1. Obsidian의 **Manage Vaults**에서 **Open folder as vault**를 선택합니다.
2. Codex에 알려 준 위키 폴더 안의 `wiki/personal/knowledge/`를 선택합니다. 공개 예제를 볼트로 열려면 소스 체크아웃 안의 같은 경로를 선택하세요. 이름을 지정한 DB는 해당 `wiki/<db>/knowledge/` 폴더를 선택합니다.
3. 파일 목록에서 `index.md`를 열어 목차를 탐색하거나 Obsidian 검색으로 문서를 찾습니다.

Obsidian과 `wiki search`는 같은 로컬 Markdown 파일을 읽습니다. 형제 폴더인 inbox는 이 볼트 밖에 있습니다. 문서 링크는 Obsidian과 GitHub에서 모두 열 수 있도록 상대 경로 Markdown 형식을 사용하세요. [Obsidian 공식 볼트 설정 안내](https://obsidian.md/help/manage-vaults)

## 에이전트를 통해 다른 프로젝트에 적용하기

저장소를 로컬에 클론해 둔 상태라면, 대상 프로젝트에서 Codex를 열고 이 README의 경로와 함께 아래처럼 요청할 수도 있습니다.

> 이 README를 읽고 현재 프로젝트에 PARA-wiki의 `knowledge-curator` 스킬을 배치해 줘. CLI를 준비한 뒤, 위키가 있으면 호환성을 확인하고 없으면 로컬 초기화 미리보기를 보여줘.

에이전트는 다음 순서로 진행합니다.

1. 이 README가 있는 **PARA-wiki 소스**의 `.agents/skills/`에서 `knowledge-curator/`와 `markitdown/`을 대상 프로젝트의 `.agents/skills/`에 복사합니다. 기존 스킬이 있으면 그 내용을 먼저 확인합니다.
2. 대상 프로젝트에 있는 스킬의 `SKILL.md`를 읽고 CLI를 준비합니다. 기존 `wiki`를 우선 사용하고, 없으면 로컬 소스·`.tgz` 또는 공식 GitHub Release 에셋에서 설치합니다. [CLI 준비 절차](.agents/skills/knowledge-curator/references/cli-setup.md)
3. 대상 프로젝트의 `wiki/personal/knowledge/`가 있으면 호환성을 확인합니다. 새 위키가 필요하면 `wiki/personal/knowledge/`와 `wiki/personal/inbox/`를 어디에 만들지 미리 보여주고, 사용자 확인 후 초기화합니다.

명령을 직접 실행하거나 MCP 검색을 연결하려면 [wiki 명령 사용법](packages/wiki/README.md)을 참고하세요.

호스트에서 여러 지식 DB를 운영하려면 [여러 지식 DB 운영하기](packages/wiki/README.md#여러-지식-db-운영하기)를 참고하세요.
