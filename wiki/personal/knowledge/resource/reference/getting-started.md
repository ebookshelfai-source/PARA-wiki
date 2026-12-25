---
title: 처음 사용하는 법
type: concept
description: 프로젝트의 역할과 공개 예시 검색, 새 위키의 첫 반영 과정을 안내한다.
tags:
  - type/guide
  - topic/knowledge-mgmt
---

# 처음 사용하는 법

PARA-wiki는 메모와 첨부를 수집하고, 검토한 내용을 검색 가능한 Markdown 위키에 남기는 프로젝트다. knowledge-curator는 문서 배치와 목차 변경을 미리 보여준다. `wiki` CLI는 검색, 구조 검증, 반영을 돕고 `wiki-mcp`는 검토된 Markdown 검색을 에이전트에 제공한다.

## 이 저장소에서 검색하기

Node.js 24 이상과 npm이 필요하다. 저장소 루트에서 CLI를 빌드한 뒤 예시를 검색할 수 있다.

```sh
npm --prefix packages/wiki ci
npm --prefix packages/wiki run build
node packages/wiki/dist/cli.js search --project wiki/personal/knowledge --query "팀 위키 첫 적용"
node packages/wiki/dist/cli.js validate --project wiki/personal/knowledge --strict
```

검색 결과의 `path`는 `wiki/personal/knowledge/` 기준이다. 처음 보는 번들은 [예시 목차](../../index.md)에서 탐색할 수 있다.

## 내 위키에서 메모 반영하기

1. 별도 작업 폴더에서 knowledge-curator에 새 로컬 위키 초기화 미리보기를 요청한다. 적용하면 호스트의 `wiki/personal/knowledge/`에 목차가 생긴다.
2. `wiki/personal/inbox/`에 메모와 연결된 원본을 넣고, 정리할 주제와 범위를 알려준다.
3. 미리보기에서 배치 파일, 목차 링크, 첨부와 원본 보존 경로를 확인한다. 승인하면 큐레이터가 적용하고 결과를 검증한다.
4. 완료 기준이 있는 업무는 [팀 위키 첫 적용](../../project/team-wiki/overview.md)처럼 Project에, 반복 업무는 [위키 운영](../../area/wiki-maintenance.md)처럼 Area에 둔다. 사용법은 Resource에서 다시 찾고, 끝난 일은 [검색 확인 기록](../../archive/search-walkthrough.md)처럼 Archive에 남긴다.
