# PPTX 및 이미지 변환·큐레이션 지원 계획

목표는 `wiki convert`가 `.pptx`와 이미지 파일을 지원하고, `knowledge-curator`가 이를 읽어 요약 마크다운 작성 및 `resource/assets/` 원본 편입까지 일관되게 처리할 수 있게 하는 것이다.

1. **`.pptx` 슬라이드 텍스트 추출 추가** ([convert.ts](file:///Users/gabriel/Prj/development/workspaces/llmwiki-workspace/PARA-wiki/packages/wiki/src/convert.ts))
   - 기존 `.docx`/`.xlsx`와 동일하게 `unzip`과 내장 XML 파서(`elements`, `xmlText`, `entities`, `<!DOCTYPE`/`<!ENTITY` 거부)를 재사용한다.
   - `ppt/slides/slide*.xml`을 슬라이드 번호 순으로 정렬해 `Slide N` 섹션(`locator: { slide: N }`)으로 추출하고, 대응하는 발표자 노트(`ppt/notesSlides/notesSlide*.xml`)가 있으면 해당 슬라이드 섹션에 함께 포함한다.
   - `--page-index` 옵션 실행 시 슬라이드 섹션 기준으로도 구간 색인이 생성되도록 확인한다.

2. **이미지 파일 지원 추가** ([convert.ts](file:///Users/gabriel/Prj/development/workspaces/llmwiki-workspace/PARA-wiki/packages/wiki/src/convert.ts))
   - 지원 확장자(`.png`, `.jpg`, `.jpeg`, `.webp`, `.gif`, 64 MiB 이하)를 추가한다.
   - 로컬에 `tesseract`가 있으면 OCR 텍스트를 추출(`converter_id: "doc-convert/0.2:tesseract"`)하고, 추출 텍스트가 부족하거나(예: 100자 미만) `tesseract`가 없는 경우에도 에러 대신 `ok: true`, `converter_id: "doc-convert/0.2:image"`, `needs_ocr_or_vision: true`와 파일 메타데이터(`source_digest`, 확장자, 바이트 크기)를 반환한다.
   - 이를 통해 OCR 도구가 없는 환경에서도 에이전트가 비전(Vision)으로 이미지를 직접 읽고 요약 마크다운을 작성할 수 있게 한다.

3. **스킬 지침 및 CLI 문서 업데이트**
   - [SKILL.md](file:///Users/gabriel/Prj/development/workspaces/llmwiki-workspace/PARA-wiki/.agents/skills/knowledge-curator/SKILL.md): `wiki convert` 안내에 `.pptx` 및 이미지 처리 흐름을 추가한다. 로컬 에이전트 비전으로 인박스 이미지를 읽고 `resource/assets/`에 편입(`![설명](../assets/...)`)하는 절차를 명시하되, 외부 OCR/비전 API 호출이 필요한 경우에만 사전 확인을 받도록 구분한다.
   - [packages/wiki/README.md](file:///Users/gabriel/Prj/development/workspaces/llmwiki-workspace/PARA-wiki/packages/wiki/README.md): 선택 기능의 지원 도구/형식 설명에 `.pptx`(`unzip`)와 이미지(`tesseract` 선택)를 추가한다.

4. **테스트 추가 및 전체 검증**
   - [tests/curator.test.mjs](file:///Users/gabriel/Prj/development/workspaces/llmwiki-workspace/PARA-wiki/tests/curator.test.mjs)(또는 `packages/wiki/test/`)에 최소 `.pptx` 아카이브와 이미지 픽스처를 이용한 변환 테스트를 추가한다.
     - `.pptx` 슬라이드 순서 정렬, 발표자 노트 포함 여부, XML `<!DOCTYPE` 거부 검증
     - 이미지 변환의 `ok: true`, `needs_ocr_or_vision: true`, `source_digest` 반환 검증
   - `npm test` 실행으로 전체 단위·통합 테스트 통과를 확인한다.
