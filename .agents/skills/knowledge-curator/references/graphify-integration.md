# 위키 연결성 검토

`wiki connectivity`는 Markdown 링크에서 로컬 그래프를 만들고, 문서 연결 수와 누락된 색인 연결을 검토합니다. 결과는 실행 디렉터리의 JSON에 저장됩니다.

```sh
wiki connectivity --project wiki/personal/knowledge \
  --graph-output /path/to/run/graph.json \
  --output /path/to/run/connectivity.json
```

이미 보유한 Graphify 0.9.65의 node-link 내보내기도 사용할 수 있습니다. 이때 그래프의 생성 시점과 문서 범위를 확인한 뒤, 최신 위키 인스펙트 결과와 함께 입력합니다.

```sh
wiki inspect --project wiki/personal/knowledge > /path/to/run/inspect.json
wiki connectivity --project wiki/personal/knowledge \
  --graph /path/to/run/existing-graph.json --graphify-version 0.9.65 \
  --inspect /path/to/run/inspect.json --output /path/to/run/imported-connectivity.json
```

출력은 커버리지, 고립 문서, 연결 수가 적은 문서, 색인 연결 누락, 검토할 외부 그래프 관계를 담습니다. 로컬 그래프의 입력은 명시적인 Markdown 링크입니다. 외부 그래프에서 위치 근거가 없거나 신뢰도가 낮은 관계는 참고 목록에 표시됩니다.

제안을 반영하기 전에 문서의 근거와 가장 가까운 `index.md`를 읽고 배치 또는 링크 변경을 검토합니다. 이동은 `wiki reorganize`의 별도 계획으로 진행하고, 적용 후 `wiki validate --strict`로 확인합니다.
