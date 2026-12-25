# wiki 명령 사용법

Node.js 24 이상에서 OKF v0.2 Markdown 위키를 검색하고 검토합니다. 소스가 있다면 이 패키지 디렉터리에서 `npm ci`와 `npm run build`를 실행한 뒤 `node dist/cli.js --help`로 명령을 확인하세요.

`npm pack`으로 만든 tarball이 있다면 `npm install --global "/절대/경로/패키지.tgz"`로 설치하고 `wiki --help`를 실행하세요. 현재 프로젝트에만 설치했다면 그 디렉터리에서 `./node_modules/.bin/wiki`와 `./node_modules/.bin/wiki-mcp`로 호출할 수 있습니다.

`--project`는 일반적으로 OKF 번들 경로입니다. `init`, `status`, `backup`, `sync`에서는 번들이 들어 있는 호스트 경로를 사용합니다. 기존 번들에 `check-compatibility`를 실행하면 큐레이션 계약의 버전을 확인할 수 있습니다. MCP 서버는 stdio로 연결되며 `KNOWLEDGE_ROOT`에 설정한 번들의 읽기 전용 `wiki_search`를 제공합니다.

## 가져올 메모 검토하기

### 실습용 위키 준비

이 예제는 macOS와 Linux의 셸, Node.js 24 이상과 Git을 사용합니다. 아래 명령을 실행하면 새 임시 위키와 실습용 메모가 만들어집니다.

설치한 `wiki` 명령으로 새 실습 위키를 만듭니다. 소스에서 빌드했다면 패키지 디렉터리에서 `wiki_cli="$PWD/dist/cli.js"; wiki() { node "$wiki_cli" "$@"; }`를 먼저 실행하세요. 현재 프로젝트에만 설치했다면 설치 디렉터리에서 `wiki_bin="$PWD/node_modules/.bin/wiki"; wiki() { "$wiki_bin" "$@"; }`를 실행하세요.

```sh
wiki_demo="$(mktemp -d)"
wiki_host="$wiki_demo/workspace"
wiki_bundle="$wiki_host/wiki/personal/knowledge"
mkdir -p "$wiki_host/wiki/personal/inbox"
git init --bare "$wiki_demo/knowledge.git"
wiki_remote="$(node -p 'require("node:url").pathToFileURL(process.argv[1]).href' "$wiki_demo/knowledge.git")"
wiki init --project "$wiki_host" --remote "$wiki_remote" --sync-policy local --okf-starter

(
  set -C
  cat > "$wiki_host/wiki/personal/inbox/sample.md" <<'EOF'
# 회의록 작성 팁

회의가 끝나면 결정 사항과 다음 할 일의 담당자를 기록한다.
EOF
)
```

### 계획 작성

계획과 미리보기는 위키 호스트의 `.wiki/ingest/` 아래에 보관합니다. 이후 명령은 경로 변수를 설정한 같은 셸에서 실행하세요.

```sh
mkdir -p "$wiki_host/.wiki/ingest"
wiki_run="$(mktemp -d "$wiki_host/.wiki/ingest/review.XXXXXX")"

wiki ingest inventory --project "$wiki_bundle"
wiki ingest draft --project "$wiki_bundle" --source inbox/sample.md --output "$wiki_run/plan.json"

wiki ingest read --project "$wiki_bundle" --path inbox/sample.md > "$wiki_run/source.json"
wiki ingest read --project "$wiki_bundle" --path resource/reference/index.md > "$wiki_run/target-index.json"
wiki ingest read --project "$wiki_bundle" --path index.md > "$wiki_run/root-index.json"
cat "$wiki_run/source.json" "$wiki_run/root-index.json" "$wiki_run/target-index.json"
```

`draft`의 항목은 `pending` 상태입니다. 아래 예제는 위 샘플 한 건의 원문과 목차에 근거해 `promote` 판단을 기록합니다. 실제 메모는 검토한 내용에 따라 반영(`promote`)하거나 이유를 써서 보류(`defer`)하세요. 계획의 공통 형식은 소스 체크아웃의 `.agents/skills/knowledge-curator/references/llm-ingest.md`에 있습니다.

```sh
node - "$wiki_run" <<'JS'
const { readFileSync, writeFileSync } = require('node:fs');
const { join } = require('node:path');
const run = process.argv[2];
const read = name => JSON.parse(readFileSync(join(run, name), 'utf8'));
const plan = read('plan.json');
const source = 'inbox/sample.md';
const quote = '회의가 끝나면 결정 사항과 다음 할 일의 담당자를 기록한다.';

plan.read_set[source] = read('source.json').digest;
plan.read_set['index.md'] = read('root-index.json').digest;
plan.read_set['resource/reference/index.md'] = read('target-index.json').digest;
Object.assign(plan.items[0], {
  decision: 'promote',
  target: 'resource/reference/meeting-notes.md',
  metadata: {
    title: '회의록 작성 팁',
    description: '회의 후 기록할 항목',
    type: 'concept',
    status: 'draft',
    tags: ['type/reference', 'topic/meetings', 'status/draft'],
  },
  body: '# 회의록 작성 팁\n\n' + quote + '\n',
  assessment: {
    purpose: 'resource',
    rationale: '여러 회의에서 참고할 수 있는 작성 팁이다.',
    alternative: 'project는 특정 프로젝트의 진행 기록에 사용한다.',
    relations_review: '실습 위키에서 별도로 연결할 회의 관련 문서를 찾지 못했다.',
  },
  evidence: [{ path: source, quote }],
  review: { verdict: 'ready', reason: '원문의 조언을 그대로 옮기고 참고자료 목차에 배치한다.' },
});
writeFileSync(join(run, 'plan.json'), JSON.stringify(plan, null, 2) + '\n');
JS

wiki ingest dry-run --project "$wiki_bundle" --plan "$wiki_run/plan.json" --output "$wiki_run/preview.json"
wiki ingest render --project "$wiki_bundle" --preview "$wiki_run/preview.json" --output "$wiki_run/review.md"
cat "$wiki_run/review.md"
```

미리보기에서 문서와 목차 변경, 첨부와 원본 보존 경로를 확인합니다. `apply_ready`가 `true`이고 검토 결과에 동의한 경우 아래 명령을 실행하세요. 원문이나 대상 상태가 바뀌면 다시 읽고 계획과 digest를 갱신한 뒤, 새 미리보기를 검토하고 그 경로와 `approval_id`를 사용합니다.

```sh
approval_id="$(node -p 'JSON.parse(require("node:fs").readFileSync(process.argv[1], "utf8")).approval_id' "$wiki_run/preview.json")"
wiki ingest apply --project "$wiki_bundle" --plan "$wiki_run/plan.json" \
  --preview "$wiki_run/preview.json" --approved-preview "$approval_id" \
  --receipt "$wiki_run/receipt.json"
wiki validate --project "$wiki_bundle" --strict
wiki search --project "$wiki_bundle" --query "회의록 작성 팁"
```

검색 결과에 `resource/reference/meeting-notes.md`가 표시됩니다. `receipt.json`의 `promoted` 항목에서 원본 보관 경로를 확인할 수 있습니다. CLI가 표시하는 `inbox/_processed/…`는 호스트의 `wiki/personal/inbox/_processed/…`에 해당합니다.

## 내 위키 사용하기

새 셸에서 이미 만든 위키를 열려면 CLI와 위키 호스트의 실제 절대 경로를 넣으세요. `wiki_host`는 `wiki/`가 들어 있는 폴더입니다.

```sh
wiki_cli="/체크아웃의/절대/경로/packages/wiki/dist/cli.js"
wiki_host="/위키의/절대/경로/workspace"
wiki_bundle="$wiki_host/wiki/personal/knowledge"
wiki() { node "$wiki_cli" "$@"; }
wiki status --project "$wiki_host"
```

전역 설치한 CLI는 새 셸에서도 `wiki`를 바로 실행할 수 있습니다. 로컬 설치를 사용한다면 설치 디렉터리의 `node_modules/.bin/wiki` 절대 경로로 호출하세요.

- `wiki/personal/knowledge/`는 검토한 Markdown을 보관하는 독립 Git 저장소입니다. 스타터는 네 PARA 폴더의 목차를 루트 `index.md`에 연결합니다. 종료된 프로젝트나 비활성 자료를 따로 보관할 필요가 없다면 `archive/`와 그 목차 링크는 생략할 수 있습니다.
- `wiki/personal/inbox/`는 검토할 메모와 첨부를 담습니다. inbox에서 반영한 원본은 `wiki/personal/inbox/_processed/`에 보존됩니다.
- `init`, `status`, `backup`, `sync`의 `--project`에는 호스트 폴더를 지정합니다. 검색, 검증, 인제스트에는 `wiki/personal/knowledge/` 경로를 지정합니다. 번들 명령은 `KNOWLEDGE_ROOT` 또는 현재 디렉터리 기준 `wiki/personal/knowledge`도 사용합니다.
- `wiki backup`은 지식 저장소의 변경 사항을 Git 커밋으로 저장합니다. 호스트의 `wiki/personal/inbox/`(처리된 원본 포함)와 `.wiki/`는 별도로 백업하세요.
- 빠른 시작의 `local` 정책은 커밋을 로컬에 보관합니다. GitHub와 동기화할 위키를 만들 때는 지식 전용 비공개 원격을 지정하고, 초기화할 때 `--sync-policy manual`(직접 `wiki sync` 실행) 또는 `--sync-policy auto`(백업 커밋 후 자동 동기화)를 선택하세요. 로그인한 GitHub CLI(`gh`)에서 원격의 비공개 여부를 확인할 수 있어야 하며, Git에도 해당 원격의 쓰기 권한이 필요합니다. `wiki status --project "$wiki_host"`의 `remote_visibility.is_private`가 `true`여야 동기화가 진행됩니다. 실제 푸시 주소도 확인된 원격 주소와 일치해야 합니다.

이름과 이메일을 위키 Git 저장소에만 설정하고 첫 백업을 만들려면 아래 값을 바꿔 실행하세요.

```sh
git -C "$wiki_bundle" config --local user.name "Your Name"
git -C "$wiki_bundle" config --local user.email "YOUR_COMMIT_EMAIL"
wiki backup --project "$wiki_host" --message "Update knowledge"
wiki status --project "$wiki_host"
```

로컬 실습 위키는 백업 후 상태의 `message`가 `clean`으로 표시됩니다.


## 에이전트에서 검색하기

MCP 클라이언트의 stdio 서버 설정에 다음 항목을 추가합니다. `command`에는 `command -v node`로 확인한 절대 경로, `args`에는 빌드한 서버의 절대 경로, `KNOWLEDGE_ROOT`에는 위키 번들의 절대 경로를 넣으세요.

```json
{
  "mcpServers": {
    "wiki": {
      "command": "/absolute/path/to/node",
      "args": ["/absolute/path/to/PARA-wiki/packages/wiki/dist/mcp.js"],
      "env": { "KNOWLEDGE_ROOT": "/absolute/path/to/workspace/wiki/personal/knowledge" }
    }
  }
}
```

`wiki_search`에 `{"query":"Getting Started"}`를 전달하면 검토용 발췌와 근거 위치를 받습니다. 개인 위키를 연결할 때는 발췌를 받을 클라이언트와 모델을 확인하세요.

## 선택 기능

- 검색은 Node.js의 SQLite FTS5로 실행됩니다. 기본은 메모리 색인이며, `--cache-path`로 번들과 inbox 밖에 재사용할 로컬 색인을 지정할 수 있습니다.
- `sources`와 `review`는 호스트의 `.wiki/knowledge/`에 소스 레지스트리와 검토 상태를 씁니다. 기존 레지스트리와 큐를 사용하려면 각각 `--registry`, `--review-file`로 경로를 지정합니다.
- `benchmark --cases <file.json>`에는 `[{"id":"demo","query":"Getting Started","expected":["resource/reference/getting-started.md"]}]`처럼 테스트할 검색과 기대 문서 경로를 전달합니다. 기본 경로 `.wiki/knowledge/benchmarks/`에 결과와 지식 원문 스냅샷을 저장합니다.
- 문서 변환은 형식에 맞는 로컬 도구를 사용합니다. PDF 텍스트는 `pdftotext`, PDF 목차는 `mutool`, DOCX·XLSX·PPTX는 `unzip`, 구형 Office 문서와 RTF는 macOS의 `textutil`을 사용합니다. 이미지(`.png`, `.jpg`, `.jpeg`, `.webp`, `.gif`)는 로컬 `tesseract`가 있으면 OCR 텍스트를 추출하고, 없으면 메타데이터와 `needs_ocr_or_vision: true`를 반환합니다.

## MarkItDown으로 첨부 읽기

[Microsoft GitHub 설치 절차](https://github.com/ebookshelfai-source/PARA-wiki/blob/main/.agents/skills/markitdown/SKILL.md#install-from-microsoft-github)에 따라 설치한 가상 환경의 Python을 지정합니다.

```sh
wiki convert --path "$attachment" --markitdown-python "$markitdown_python"
```

PDF, DOCX, PPTX, XLSX, XLS, CSV, HTML, EPUB 및 Outlook MSG를 문서 단위 Markdown으로 반환합니다. 응답의 `source_path`, `source_digest`, `converter_id`로 원본을 확인할 수 있습니다. 페이지가 필요한 PDF는 기본 변환기의 `--page-index`와 `sections[].locator.page`를 사용하세요. MarkItDown 모드에서는 페이지 색인 옵션을 함께 사용할 수 없습니다.

MarkItDown은 에이전트가 검색 결과의 첨부 원본을 열 때 선택하는 변환 도구입니다. `wiki_search`는 검토된 Markdown을 검색합니다.

## 여러 지식 DB 운영하기

기존 호스트 경로 옵션과 함께 `wiki init --db team-notes`를 사용하면 지식 체크아웃을 `wiki/team-notes/knowledge/`에 만든다. 실습 초기화 명령의 `--project`와 `--remote`를 그대로 지정한다. 수집할 자료는 별도로 만든 형제 폴더 `wiki/team-notes/inbox/`에 둔다. DB마다 이름과 전용 원격을 선택할 수 있다.

- `init`, `status`, `backup`, `sync`에는 호스트 경로와 같은 `--db team-notes` 값을 넘긴다.
- 검색과 검증에는 `--project wiki/team-notes/knowledge` 또는 해당 경로를 담은 `KNOWLEDGE_ROOT`를 사용한다.
- 프로젝트 폴더의 `index.md`에는 목차 링크를 두고, 목표와 `project/*`, `type/*`, `status/*` 태그는 `overview.md`에 둔다. 주제별 자료는 함께 배치하고 다른 폴더의 문서는 상대 링크로 연결한다.
