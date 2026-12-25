---
name: para-wiki-public-pr
description: Prepare a structure-only contribution from a private PARA-wiki host or a public fork for ebookshelfai-source/PARA-wiki. Review exact paths, commit history and PR text before publication.
---

# PARA-wiki 공개 PR

1. 사용자 요청에서 공개할 구조와 동작을 확인한다. 공개 upstream은 `https://github.com/ebookshelfai-source/PARA-wiki.git`이다. Git 원격의 실제 대상 URL과 기본 브랜치를 조회하고 공개 upstream에서 base를 fetch한다. 기본 브랜치 이름을 추정하지 않는다.
2. private에서 시작하면 별도의 공개 clone에서 공개 base로부터 새 브랜치를 만들고 필요한 변경만 재작성한다. private의 remote, 커밋, 패치 전체, 개인 DB, 운영 문서와 첨부를 가져오지 않는다. 공개 fork에서 시작하면 fork가 해당 upstream을 대상으로 하는지 확인하고 공개 base 기준으로 후보를 검토한다. 오래되거나 병합된 브랜치는 현재 공개 base에 승인된 변경만 다시 작성한다.
3. 공개 checkout의 AGENTS.md, README, 관련 구현과 테스트를 읽는다. 공개 예제는 `wiki/personal/knowledge/`와 형제 `wiki/personal/inbox/` 구조를 따른다. private의 `wiki/<db>/` 배치를 지원하는 변경은 CLI와 문서에 일반화하고 예시는 합성 데이터로 만든다. private 접근 권한이 있는 사용자는 private clone에 자신의 정보를 추가하고, 공개 사용자에게는 별도 로컬 호스트를 만드는 방법을 안내한다.
4. 공개 기준선부터 각 커밋에 들어갈 정확한 파일 경로를 선정한다. 전체 diff, 추가·수정된 파일 내용, 이름·URL·식별자·설정·링크, 커밋 메시지와 공개 작성자 이름을 사람이 읽을 수 있는 형태로 검토한다. 이름, 회사명, 맥락으로 식별되는 내용, 인코딩된 데이터 등은 정규식만으로 판별할 수 없다. 출처나 공개 가능 여부를 확인할 수 없는 내용은 빼고, 필요한 경우 합성 예시로 다시 작성한다. GitHub의 공개 noreply 주소를 author와 committer에 사용한다.
5. 공개 저장소에서 `git diff --check BASE_SHA HEAD_SHA`와 관련 테스트를 실행한다. 프로젝트 테스트 명령은 `npm test`다. 공개 OKF 예제를 바꾸면 검증 가능한 `wiki` CLI로 `wiki validate --project wiki/personal/knowledge --strict`도 실행한다. PR 제목과 본문을 한 파일에 기록한다. 본문에는 변경 필요성, 공개 구현과 사용 방법, 검증 결과를 포함한다. 테스트 제약은 결과에 명시한다.
6. 아래 검사는 공개 checkout에서 실행한다. `BASE_SHA`와 `HEAD_SHA`는 각각 확인한 공개 base와 최종 후보의 전체 커밋 SHA다. 검사기는 현재 후보와 독립적으로 검토한 스킬 사본을 사용한다. 마지막 인자에는 검토한 경로만 파일별로 명시한다.

   ```bash
   node /path/to/check-public-pr.mjs BASE_SHA HEAD_SHA /path/to/pr-draft.md path/to/file
   ```

   공개 checkout에서 직접 작성하거나 기존 공개 예제를 이동하는 경우에만 초안 파일 뒤에 `--public-example`을 추가한다. 이 옵션으로 승인한 예제 파일도 개별 경로와 내용을 확인한다.

   검사기는 각 커밋의 변경 파일과 메시지, 메타데이터, PR 초안에서 알려진 패턴을 점검한다. 검사 실패 시 출력에 표시된 위치와 유형을 확인한다. 공개 후보의 이전 커밋에 민감한 내용이 있으면 공개 base에서 후보 브랜치를 다시 구성한다. 변경 후 코드 검사와 내용 검토를 반복한다.
7. 공개 전송을 명시적으로 요청받으면 공개 base와 전송 대상 fork 또는 upstream의 권한과 URL을 다시 확인한다. 검증한 정확한 HEAD만 새 브랜치로 push하고 PR 생성 전에 원격 브랜치의 SHA가 검사한 HEAD와 일치하는지 확인한다. GitHub PR 도구 또는 `gh pr create --repo ebookshelfai-source/PARA-wiki --base <upstream-default> --head <owner>:<branch> --title <reviewed-title> --body-file <reviewed-body>`를 사용한다. 제목과 본문은 검사한 초안에서 그대로 사용한다. 전송 요청 없이 실행한 경우 검증 결과와 PR 초안을 사용자에게 제공한다.
