---
title: 첨부에서 답변 근거 찾기
type: concept
description: Markdown 검색 결과에서 연결된 파일을 열어 원문 근거를 확인한다.
tags:
  - type/guide
  - topic/knowledge-mgmt
---

# 첨부에서 답변 근거 찾기

1. `wiki search --project wiki/personal/knowledge --query "질문"`을 실행해 관련 Markdown 문서를 연다.
2. 첨부 본문이 필요하면 링크가 적힌 Markdown의 폴더를 기준으로 원본을 찾는다.
3. 설치된 MarkItDown으로 본문이나 표를 읽으려면 `wiki convert --path "$attachment" --markitdown-python "$markitdown_python"`을 실행한다. PDF 페이지나 슬라이드 위치가 필요하면 기본 변환기의 `--page-index`와 섹션 위치 정보를 확인한다. 스캔본과 차트는 원본 페이지를 열어 확인한다.
4. 답변에 원본 문서명과 확인한 페이지나 슬라이드를 적는다. 원문에 접근할 수 없다면 확인 가능한 범위를 밝힌다.

관련 자료는 [처음 사용하는 법](getting-started.md)에서 이어 볼 수 있다.
