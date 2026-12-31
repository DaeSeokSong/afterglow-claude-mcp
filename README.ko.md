<div align="center">

# Afterglow

**퇴사·이동하는 팀원의 암묵지를 근거 기반 페르소나 에이전트로 남기는 Claude Code MCP 서버**

<p>
  <a href="./README.md"><img alt="English" src="https://img.shields.io/badge/lang-English-29261b?style=flat-square&labelColor=B5482C"></a>
  <img alt="한국어" src="https://img.shields.io/badge/lang-한국어-B5482C?style=flat-square&labelColor=29261b">
</p>

<p>
  <a href="https://www.npmjs.com/package/@daeseoksong/afterglow-mcp"><img alt="npm version" src="https://img.shields.io/npm/v/@daeseoksong/afterglow-mcp.svg?style=flat-square&color=B5482C&labelColor=29261b&label=mcp%20server"></a>
  <a href="./LICENSE"><img alt="license" src="https://img.shields.io/github/license/DaeSeokSong/afterglow-claude-mcp.svg?style=flat-square&color=1F4A48&labelColor=29261b"></a>
  <a href="https://github.com/DaeSeokSong/afterglow-claude-mcp/stargazers"><img alt="stars" src="https://img.shields.io/github/stars/DaeSeokSong/afterglow-claude-mcp?style=flat-square&color=B58A2C&labelColor=29261b"></a>
  <a href="https://github.com/DaeSeokSong/afterglow-claude-mcp/commits/main"><img alt="last commit" src="https://img.shields.io/github/last-commit/DaeSeokSong/afterglow-claude-mcp?style=flat-square&color=6B3F2E&labelColor=29261b"></a>
  <a href="https://github.com/DaeSeokSong/afterglow-claude-mcp/issues"><img alt="open issues" src="https://img.shields.io/github/issues/DaeSeokSong/afterglow-claude-mcp?style=flat-square&color=4A3B6B&labelColor=29261b"></a>
</p>

<p>
  <img alt="MCP SDK" src="https://img.shields.io/badge/MCP_SDK-1.29-4A3B6B?style=flat-square&labelColor=29261b">
  <img alt="TypeScript" src="https://img.shields.io/badge/TypeScript-strict-3178c6?style=flat-square&logo=typescript&labelColor=29261b">
  <img alt="Node" src="https://img.shields.io/badge/Node-%E2%89%A518-5A7A3D?style=flat-square&logo=node.js&labelColor=29261b">
</p>

</div>

---

Afterglow **v1.0.0**은 개인과 소규모 팀의 인수인계를 위해 복잡함을 걷어낸 경량 MCP 서버입니다. `init`, 강제 `draft → sign` 서명, ACL, 외부 GPU, 임베딩 API 없이 **7개의 단순한 도구**로 핵심 흐름에만 집중합니다.

1. 실제 코드·문서를 바탕으로 **단일 파일 HTML 인터뷰 질문지**를 만듭니다.
2. 동료에게 HTML 파일 1개만 전달합니다. 브라우저에서 작성(자동 저장) 후 **답변 완료 · JSON 저장**을 누르면 끝납니다.
3. 돌려받은 **JSON 1개를 한 번에 반영**합니다. 에이전트 자동 생성·업데이트, Q&A 마크다운 RAG 인덱싱, 말투 샘플 추출, 미답변/불확실 갭 요약이 동시에 끝납니다.
4. 언제든 질문하면 **근거 게이트**가 작동해, 자료에 없는 내용은 지어내지 않고 솔직하게 없다고 답합니다.

## ⏱ 30초 빠른 시작

```bash
# 1. Claude Code에 등록
claude mcp add afterglow npx -y @daeseoksong/afterglow-mcp

# 2. 버전 / 도움말 확인
npx -y @daeseoksong/afterglow-mcp --help
npx -y @daeseoksong/afterglow-mcp --version
```

Claude Code에서는 자연어로 말하거나 `/mcp__afterglow__*` 슬래시 명령(slug·action Tab 자동완성 지원)으로 바로 호출할 수 있습니다.

```text
# 방법 A: HTML 인터뷰 워크플로우 (추천)
1) afterglow_interview_sheet  → ./afterglow-interview-<agent>-<id>.html 생성
2) 동료가 오프라인 브라우저에서 작성 후 "답변 완료 · JSON 저장"
3) afterglow_interview_import → path: "~/Downloads/<agent>-<id>-answers.json"
4) afterglow_ask              → agent: "<agent>", question: "export 후에 뭘 검증해야 해?"

# 방법 B: 직접 생성 · 문서/보정 추가 · 질문
1) afterglow_agent → action: "create", slug: "jiyoon", name: "이지윤", role: "백엔드 엔지니어"
2) afterglow_learn → agent: "jiyoon", text: "..."   (또는 path: "~/Downloads/notes/", url: "https://...")
3) afterglow_ask   → agent: "jiyoon", question: "..."
```

## 🔧 도구 7개 한눈에 보기

`--toolsets core`(또는 환경변수 `AFTERGLOW_TOOLSETS=core`)를 지정하면 핵심 4개 도구(`guide`, `agent`, `learn`, `ask`)만 노출합니다.

| 도구 | 역할 | 주요 인자 |
| --- | --- | --- |
| `afterglow_guide` | 현재 저장소 위치, 등록된 에이전트, 다음 단계 안내 | `agent?` |
| `afterglow_agent` | 에이전트 관리 (`list`, `create`, `inspect`, `update`, `delete`) | `action`, `slug?`, `name?`, `role?`, `tenure?`, `bio?`, `tone?`, `expertise?`, `scope?` (`auto`\|`local`\|`global`), `confirm?` |
| `afterglow_learn` | 일반 지식 또는 최우선 답변 보정 추가 | `agent`, `text?`, `path?`, `url?`, `title?`, `kind?` (`note`\|`correction`) |
| `afterglow_interview_sheet` | 외부 의존성 없는 단일 파일 HTML 질문지 생성 | `agent`, `topic`, `questions[]` (`title`, `body`, `context?`), `interviewee?`, `role?`, `interviewer?`, `outputPath?` |
| `afterglow_interview_import` | Afterglow v1.0 답변 JSON 원스텝 반영 + 갭 요약 | `path?` \| `json?`, `agent?`, `overwrite?` |
| `afterglow_ask` | 단독 또는 합동(2~6명) 근거 기반 질문 | `agent?` (또는 `agents[]`), `question`, `topK?` |
| `afterglow_share` | SHA-256 무결성 검증 번들(또는 단일 폴더) 내보내기·가져오기 | `action` (`export`\|`import`), `agents?` \| `all?`, `path?`, `exportedBy?`, `overwrite?` |

> **답변 보정(Correction):** `afterglow_learn`을 `kind: "correction"`으로 호출하면 기존 내용보다 우선되는 `[보정]` 기록으로 저장되어 다음 `afterglow_ask`에서 가장 먼저 반영됩니다.

> **합동 질문:** `afterglow_ask`에 `agents: ["minsu", "jihyun"]` 또는 `agent: "minsu,jihyun"`을 넘기면 각자 자기 자료만 검색·인용하며 근거가 없는 참가자는 섞지 않고 솔직하게 표시합니다.

## 📁 저장 구조

저장 경로는 다음 순서로 자동 결정됩니다.

1. 환경변수 `AFTERGLOW_ROOT`
2. 현재 작업 폴더에서 위로 올라가며 찾은 `.afterglow/` (팀 Git 공유에 적합, `~/.afterglow/`는 제외)
3. 전역 기본값: `~/.claude/afterglow/`

현재 프로젝트에 새로 만들고 싶다면 `afterglow_agent(action: "create", ..., scope: "local")`을 사용하세요.

```text
<root>/agents/<slug>/
├─ agent.json             # 메타데이터 + 자연어 말투 + 실제 답변 말투 샘플
├─ persona.md             # 사람이 직접 열어 수정할 수 있는 깔끔한 프롬프트
├─ knowledge/             # BM25 RAG 검색 대상 (.md, .txt, .json, .jsonl, .csv; 파일당 ≤4MB)
│  ├─ interviews/         # interview_import가 생성한 Q&A 단위 마크다운
│  ├─ corrections/        # 최우선 [보정] 기록
│  └─ notes/              # afterglow_learn으로 추가한 파일·메모·URL
├─ interviews/            # 원본 v1.0 인터뷰 JSON
└─ history.jsonl          # 가벼운 활동 기록
```

별도 `registry.json`을 두지 않고 `agents/*/agent.json`에서 실시간으로 목록을 읽습니다.

## 🛑 근거 기반 답변(Grounding) 동작 방식

`afterglow_ask`는 외부 LLM을 호출하지 않고, 현재 Claude 세션이 답변을 작성하도록 컨텍스트 묶음을 돌려줍니다.

- **강제 인용 규칙:** `[소개]`, `[보정]`, `[1]/[2]…` 출처를 문장마다 인용하고, 자료에 없는 사실·수치·절차는 만들지 못하도록 상단과 하단에 명시합니다.
- **한국어 토크나이저 개선:** 동사·질문 어미(`검증해야` → `검증`, `판단해` → `판단`), 조사(`병원에서` → `병원`), 질문 보조어를 정리하고 복합어 접두 매칭(`병원` ↔ `병원별`)을 지원합니다.
- **Q&A 단위 청킹:** 인터뷰 마크다운의 `### Q1. …` 블록이 중간에 잘리지 않고 질문+답변 쌍 그대로 검색됩니다.
- **충족도 판정:** `근거 없음`(0%) · `근거 매우 부족`(<34%) · `부분 근거`(<67%) · `근거 충분`(≥67%)으로 분류하고 누락 핵심어를 알려줍니다.
- **인젝션 방어:** 질문·보정·검색 청크의 마크다운 헤더 위조, 구분선, 백틱/틸드 코드블록 탈출을 무력화하고 데이터 블록으로 격리합니다.

## 💻 다른 MCP 클라이언트 설치

<details>
<summary><b>Claude Desktop</b></summary>

```json
{
  "mcpServers": {
    "afterglow": {
      "command": "npx",
      "args": ["-y", "@daeseoksong/afterglow-mcp"]
    }
  }
}
```

</details>

<details>
<summary><b>Cursor</b></summary>

`.cursor/mcp.json`에 추가:

```json
{
  "mcpServers": {
    "afterglow": {
      "command": "npx",
      "args": ["-y", "@daeseoksong/afterglow-mcp"]
    }
  }
}
```

</details>

<details>
<summary><b>VS Code</b></summary>

```bash
code --add-mcp '{"name":"afterglow","command":"npx","args":["-y","@daeseoksong/afterglow-mcp"]}'
```

</details>

<details>
<summary><b>Windsurf / Codex / Gemini CLI</b></summary>

- **Windsurf**: `~/.codeium/windsurf/mcp_config.json`에 동일한 `mcpServers.afterglow` 블록 추가
- **Codex (`~/.codex/config.toml`)**:
  ```toml
  [mcp_servers.afterglow]
  command = "npx"
  args = ["-y", "@daeseoksong/afterglow-mcp"]
  ```
- **Gemini CLI (`~/.gemini/settings.json`)**: 동일한 `mcpServers.afterglow` 블록 추가

</details>

## 🔒 보안 기준

- `afterglow_learn`, `afterglow_interview_import`, `afterglow_share`는 `~/Downloads/` 같은 일반 외부 경로를 허용하지만, 민감 경로(`~/.ssh`, `~/.aws`, `~/.gnupg`, `~/.kube`, `~/.docker`, `~/.config/gh`, `/etc`, `/proc`, `/sys`, `/root`)와 비밀 파일(`.env*`, `*.pem`, `*.key`, `id_rsa*`, `id_ed25519*`, `credentials.json`, `secrets.*`) 및 이를 가리키는 심볼릭 링크는 차단합니다.
- `afterglow_share`는 `manifest.json`의 SHA-256 해시를 검증해 변조된 번들을 거부하고, 심볼릭 링크를 제외하며, 프롬프트 인젝션 의심 패턴이 있으면 경고를 띄웁니다.

## 🧪 개발 명령

```bash
npm install
npm run typecheck    # tsc --noEmit
npm test             # vitest 단위/통합 테스트
npm run build        # dist/ 빌드
npm run test:stdio   # 실제 MCP stdio 통신·자동완성·toolsets 검증
npm run test:all     # 위 4단계 전체 실행
```

## 🔄 v1.0.0 주요 변경 사항

- 레포를 루트 단일 MCP 서버 패키지로 재편했습니다(이전 React 목업·구 노트북은 git 히스토리에 보존).
- 8개 묶음 도구(55+ 액션)를 **7개 단순 도구**로 재설계했습니다.
- 과한 PoC 절차(`init`, 강제 `draft → sign`, 이중 서명, `handoff-*`, `caller` ACL, 감사 로그, Ed25519 키, `.versions/`, `gc`, PII/암호화 플래그, Whisper/dense 임베딩)를 제거했습니다.
- `DICOM→NRRD` 같은 제목에서 세션 ID 검증이 깨지던 버그를 고치고, 인터뷰 Q&A를 `bio`가 아닌 `knowledge/interviews/`에 저장해 실제 RAG 검색이 되게 개선했습니다.
- 한국어 어미/복합어 매칭, `persona.md` 정리, 모든 저장소 링크의 `DaeSeokSong/afterglow-claude-mcp` 교정을 마쳤습니다.

## 📜 라이선스

[Apache-2.0](./LICENSE) · **[GitHub](https://github.com/DaeSeokSong/afterglow-claude-mcp) · [npm](https://www.npmjs.com/package/@daeseoksong/afterglow-mcp) · [Issues](https://github.com/DaeSeokSong/afterglow-claude-mcp/issues)**
