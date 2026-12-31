<div align="center">

# Afterglow

**Turn a departing teammate's tacit knowledge into a grounded persona agent inside Claude Code.**

<p>
  <img alt="English" src="https://img.shields.io/badge/lang-English-B5482C?style=flat-square&labelColor=29261b">
  <a href="./README.ko.md"><img alt="한국어" src="https://img.shields.io/badge/lang-한국어-29261b?style=flat-square&labelColor=B5482C"></a>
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

Afterglow **v1.0.0** is a lean, zero-ceremony MCP server for personal and small-team handovers. No `init`, no mandatory `draft → sign` gate, no ACLs, no external GPUs, and no embedding APIs — just **7 flat tools** built around the workflow that actually works:

1. Generate a **standalone HTML interview sheet** from your real code and docs.
2. Send that single HTML file to your teammate; they answer in the browser (auto-saved) and click **답변 완료 · JSON 저장**.
3. Import that **1 JSON file in 1 step** — Afterglow creates/updates the agent, indexes the Q&As as clean Markdown for BM25 RAG, extracts natural tone samples, and flags gaps for follow-up.
4. Ask questions anytime with a strict **anti-hallucination grounding gate**: if the answer isn't in the provided materials, the agent must say so.

## ⏱ 30-second tour

```bash
# 1. Add Afterglow to Claude Code
claude mcp add afterglow npx -y @daeseoksong/afterglow-mcp

# 2. Or check your options / version
npx -y @daeseoksong/afterglow-mcp --help
npx -y @daeseoksong/afterglow-mcp --version
```

In Claude Code, drive everything with natural language or `/mcp__afterglow__*` slash commands (Tab-completion supported for slugs and actions):

```text
# Option A: HTML interview workflow (recommended)
1) afterglow_interview_sheet  → generates ./afterglow-interview-<agent>-<id>.html
2) Teammate opens HTML offline, answers, clicks "답변 완료 · JSON 저장"
3) afterglow_interview_import → path: "~/Downloads/<agent>-<id>-answers.json"
4) afterglow_ask              → agent: "<agent>", question: "How did you verify exports?"

# Option B: Direct notes / docs / corrections
1) afterglow_agent → action: "create", slug: "jiyoon", name: "Jiyoon Lee", role: "Backend Engineer"
2) afterglow_learn → agent: "jiyoon", text: "..."   (or path: "~/Downloads/notes/", url: "https://...")
3) afterglow_ask   → agent: "jiyoon", question: "..."
```

## 🔧 Tools (7 flat tools)

Pass `--toolsets core` (or env `AFTERGLOW_TOOLSETS=core`) to expose only the 4 core tools (`guide`, `agent`, `learn`, `ask`).

| Tool | Purpose | Key arguments |
| --- | --- | --- |
| `afterglow_guide` | Show active storage root, agents, and next steps | `agent?` |
| `afterglow_agent` | Manage agents (`list`, `create`, `inspect`, `update`, `delete`) | `action`, `slug?`, `name?`, `role?`, `tenure?`, `bio?`, `tone?`, `expertise?`, `scope?` (`auto`\|`local`\|`global`), `confirm?` |
| `afterglow_learn` | Add knowledge or a highest-priority correction | `agent`, `text?`, `path?`, `url?`, `title?`, `kind?` (`note`\|`correction`) |
| `afterglow_interview_sheet` | Generate a self-contained offline HTML questionnaire | `agent`, `topic`, `questions[]` (`title`, `body`, `context?`), `interviewee?`, `role?`, `interviewer?`, `outputPath?` |
| `afterglow_interview_import` | One-step import of an Afterglow v1.0 answer JSON + gap summary | `path?` \| `json?`, `agent?`, `overwrite?` |
| `afterglow_ask` | Grounded Q&A — single agent or joint session (2–6 agents) | `agent?` (or `agents[]`), `question`, `topK?` |
| `afterglow_share` | Export/import SHA-256 verified agent bundles (or bare folders) | `action` (`export`\|`import`), `agents?` \| `all?`, `path?`, `exportedBy?`, `overwrite?` |

> **Corrections take priority:** Call `afterglow_learn` with `kind: "correction"` to override an outdated answer. Corrections are always surfaced under `[근거 B]` ahead of retrieved chunks.

> **Joint Q&A:** Pass `agents: ["minsu", "jihyun"]` (or `agent: "minsu,jihyun"`) to `afterglow_ask`. Each agent searches only its own knowledge, carries its own grounding verdict, and never mixes sources across personas.

## 📁 Storage layout

Afterglow resolves the storage root automatically in this order:

1. `AFTERGLOW_ROOT` environment variable (if set)
2. Nearest parent directory containing `.afterglow/` (great for committing team agents in Git; ignores `~/.afterglow/`)
3. Global fallback: `~/.claude/afterglow/`

Pass `scope: "local"` to `afterglow_agent(action: "create")` to initialize `.afterglow/` in the current project.

```text
<root>/agents/<slug>/
├─ agent.json             # metadata + natural-language tone + extracted toneSamples
├─ persona.md             # clean, human-editable persona prompt (no numeric sliders)
├─ knowledge/             # BM25 RAG index (.md, .txt, .json, .jsonl, .csv; ≤4 MB/file)
│  ├─ interviews/         # Q&A-chunked Markdown generated by afterglow_interview_import
│  ├─ corrections/        # highest-priority [보정] records
│  └─ notes/              # files, notes, and URLs added via afterglow_learn
├─ interviews/            # original Afterglow v1.0 answer JSON files
└─ history.jsonl          # lightweight append-only activity log
```

No `registry.json` to drift out of sync — `afterglow_agent(action: "list")` reads live from `agents/*/agent.json`.

## 🛑 How grounding works

`afterglow_ask` never calls an external LLM. It returns a structured context bundle so your Claude session composes the final answer:

- **Strict grounding contract** stated at both the top and bottom of the bundle: cite `[소개]`, `[보정]`, or `[1]/[2]…` for every factual sentence.
- **Korean + technical tokenizer**: strips Korean verb/question endings (`검증해야` → `검증`, `판단해` → `판단`), case particles (`병원에서` → `병원`), conversational framing words, and supports Korean compound prefix matching (`병원` ↔ `병원별`).
- **Q&A-aware chunking**: imported interview entries (`### Q1. …`) stay intact as complete question-and-answer units.
- **Backend-independent coverage gate**: labels every query as `근거 없음` (0%), `근거 매우 부족` (<34%), `부분 근거` (<67%), or `근거 충분` (≥67%), listing any missing terms.
- **Injection defense**: questions, corrections, and RAG chunks are sanitized (defanging markdown header forgery, setext underlines, and triple-backtick/tilde fence escapes) and fenced explicitly as data.

## 💻 Install in other MCP clients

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

Add to `.cursor/mcp.json`:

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

- **Windsurf**: Add the same `mcpServers.afterglow` JSON block in `~/.codeium/windsurf/mcp_config.json`.
- **Codex (`~/.codex/config.toml`)**:
  ```toml
  [mcp_servers.afterglow]
  command = "npx"
  args = ["-y", "@daeseoksong/afterglow-mcp"]
  ```
- **Gemini CLI (`~/.gemini/settings.json`)**: Add the same `mcpServers.afterglow` JSON block.

</details>

## 🔒 Security notes

- `afterglow_learn`, `afterglow_interview_import`, and `afterglow_share` accept general paths outside `cwd` (such as `~/Downloads/`), while blocking sensitive directories (`~/.ssh`, `~/.aws`, `~/.gnupg`, `~/.kube`, `~/.docker`, `~/.config/gh`, `/etc`, `/proc`, `/sys`, `/root`) and secret files (`.env*` except examples/templates, `*.pem`, `*.key`, `id_rsa*`, `id_ed25519*`, `credentials.json`, `secrets.*`), including symlink targets.
- `afterglow_share` verifies SHA-256 folder hashes against `manifest.json`, strips symlinks, and emits advisory warnings when imported text contains prompt-injection patterns.

## 🧪 Development

```bash
npm install
npm run typecheck    # tsc --noEmit
npm test             # vitest unit & integration suite
npm run build        # compile to dist/
npm run test:stdio   # real MCP stdio handshake + workflow + completions + toolsets
npm run test:all     # runs all four checks above
```

## 🔄 What changed in v1.0.0

- Restructured the repository into a single root MCP server package (the pre-v1.0 React proposal mockup and legacy notebooks were removed; available in git history).
- Replaced 8 grouped routers / 55+ actions with **7 flat tools** (`guide`, `agent`, `learn`, `interview_sheet`, `interview_import`, `ask`, `share`).
- Removed heavyweight PoC ceremony (`init`, mandatory `draft → sign`, dual interview signatures, `handoff-*`, `caller` ACL, hash-chained audit logs, Ed25519 keys, `.versions/`, `gc`, PII/encryption flags, Whisper/dense embeddings).
- Fixed interview ID mismatch bugs (e.g., `DICOM→NRRD` titles), moved interview Q&As out of `bio` into `knowledge/interviews/` for real BM25 indexing, upgraded Korean suffix/compound matching, cleaned up `persona.md`, and updated all repo links to `DaeSeokSong/afterglow-claude-mcp`.

## 📜 License

[Apache-2.0](./LICENSE) · **[GitHub](https://github.com/DaeSeokSong/afterglow-claude-mcp) · [npm](https://www.npmjs.com/package/@daeseoksong/afterglow-mcp) · [Issues](https://github.com/DaeSeokSong/afterglow-claude-mcp/issues)**
