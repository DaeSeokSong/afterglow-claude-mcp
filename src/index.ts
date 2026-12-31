#!/usr/bin/env node
/**
 * Afterglow MCP server v1.0.0 — lean stdio entrypoint.
 *
 * 7 flat tools (or 4 with --toolsets core / AFTERGLOW_TOOLSETS=core):
 *   Core:     afterglow_guide · afterglow_agent · afterglow_learn · afterglow_ask
 *   Extended: afterglow_interview_sheet · afterglow_interview_import · afterglow_share
 */
import { realpathSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { SERVER_VERSION } from './bundle.js';
import { registerPrompts } from './prompts.js';
import { agentShape, runAgent } from './tools/agent.js';
import { askShape, runAsk } from './tools/ask.js';
import { guideShape, runGuide } from './tools/guide.js';
import {
  interviewImportShape,
  interviewSheetShape,
  runInterviewImport,
  runInterviewSheet,
} from './tools/interview.js';
import { learnShape, runLearn } from './tools/learn.js';
import { runShare, shareShape } from './tools/share.js';
import { errorReply, type ToolReply } from './tools/types.js';

export type Toolset = 'core' | 'all';

export function resolveToolset(
  argv: readonly string[] = process.argv.slice(2),
  env: NodeJS.ProcessEnv = process.env,
): Toolset {
  let raw = env.AFTERGLOW_TOOLSETS ?? '';
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--toolsets' && argv[i + 1]) raw = argv[i + 1];
    else if (a.startsWith('--toolsets=')) raw = a.slice('--toolsets='.length);
  }
  return raw.trim().toLowerCase() === 'core' ? 'core' : 'all';
}

function wrap<TArgs>(handler: (args: TArgs) => Promise<ToolReply>) {
  return async (args: unknown): Promise<ToolReply> => {
    try {
      return await handler(args as TArgs);
    } catch (err) {
      return errorReply(err instanceof Error ? err.message : String(err));
    }
  };
}

export function buildServer(toolset: Toolset = resolveToolset()): McpServer {
  const server = new McpServer(
    {
      name: 'afterglow-mcp',
      version: SERVER_VERSION,
    },
    {
      instructions:
        'Afterglow v1.0 turns departing teammates into grounded persona+RAG agents stored in the nearest .afterglow/ (for Git sharing) or ~/.claude/afterglow/. ' +
        'No init/sign ceremony: agents are usable immediately after creation. ' +
        'Best workflow: afterglow_interview_sheet (generate standalone HTML questionnaire from code/docs) → teammate exports 1 JSON → afterglow_interview_import (1-step import + RAG indexing + gap summary) → afterglow_ask (grounded Q&A, single or multi-agent). ' +
        'Also: afterglow_agent (list/create/inspect/update/delete), afterglow_learn (notes, files, URLs, corrections), afterglow_share (SHA-256 verified folder export/import), afterglow_guide (orientation).',
    },
  );

  /* ---- core (always registered) ---- */

  server.registerTool(
    'afterglow_guide',
    {
      title: 'Afterglow — 빠른 시작 안내',
      description:
        'Show the active storage root (.afterglow/ or ~/.claude/afterglow/), registered agents, and next-step commands. (현재 상태 및 다음 단계 안내)',
      inputSchema: guideShape,
      annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
    },
    wrap(runGuide),
  );

  server.registerTool(
    'afterglow_agent',
    {
      title: 'Afterglow — 에이전트 관리',
      description:
        'Manage agents: action = list | create | inspect | update | delete (requires confirm=true). Agents are ready immediately with no init or sign step. (에이전트 목록·생성·조회·수정·삭제)',
      inputSchema: agentShape,
      annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: false },
    },
    wrap(runAgent),
  );

  server.registerTool(
    'afterglow_learn',
    {
      title: 'Afterglow — 지식·보정 추가',
      description:
        'Add knowledge to an agent via text, path (allows ~/Downloads, blocks secrets), or url. Set kind="correction" to record a highest-priority correction. (문서·메모·URL·답변 보정 추가)',
      inputSchema: learnShape,
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: true },
    },
    wrap(runLearn),
  );

  server.registerTool(
    'afterglow_ask',
    {
      title: 'Afterglow — 질문 (단독/합동)',
      description:
        'Query one agent or 2–6 agents jointly (via agents array or comma-separated agent string). Returns persona + BM25 RAG chunks + grounding verdict so Claude only answers with cited facts. (근거 기반 단독·합동 질문)',
      inputSchema: askShape,
      annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
    },
    wrap(runAsk),
  );

  /* ---- extended (hidden in core mode) ---- */

  if (toolset === 'all') {
    server.registerTool(
      'afterglow_interview_sheet',
      {
        title: 'Afterglow — HTML 인터뷰 질문지 생성',
        description:
          'Generate a self-contained offline HTML interview questionnaire (auto-save, N/A & declined pills, extra notes, 1-file JSON export). (단일 파일 HTML 질문지 생성)',
        inputSchema: interviewSheetShape,
        annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
      },
      wrap(runInterviewSheet),
    );

    server.registerTool(
      'afterglow_interview_import',
      {
        title: 'Afterglow — 인터뷰 답변 JSON 반영',
        description:
          'One-step import of an Afterglow v1.0 interview JSON: auto-creates/updates agent, writes Q&A Markdown to knowledge/interviews/ for immediate RAG search, extracts tone samples, and reports gaps. (답변 JSON 원스텝 반영 + 갭 요약)',
        inputSchema: interviewImportShape,
        annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
      },
      wrap(runInterviewImport),
    );

    server.registerTool(
      'afterglow_share',
      {
        title: 'Afterglow — 에이전트 번들 공유',
        description:
          'Export or import portable agent folder bundles with SHA-256 integrity checks, symlink stripping, and prompt-injection warnings. action = export | import. (에이전트 폴더 내보내기·가져오기)',
        inputSchema: shareShape,
        annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
      },
      wrap(runShare),
    );
  }

  registerPrompts(server, toolset);
  return server;
}

const HELP = `afterglow-mcp ${SERVER_VERSION} — Afterglow MCP server (stdio)

Turn departing teammates' tacit knowledge into grounded persona agents in Claude Code.

Usage:
  afterglow-mcp                 start the MCP server on stdio
  afterglow-mcp --version       print version and exit
  afterglow-mcp --help          print this help

Options:
  --toolsets <core|all>         core = guide/agent/learn/ask only (default: all)
                                (or env AFTERGLOW_TOOLSETS=core)

Install (Claude Code):
  claude mcp add afterglow npx -y @daeseoksong/afterglow-mcp

Docs & other clients:
  https://github.com/DaeSeokSong/afterglow-claude-mcp#readme
`;

async function main(): Promise<void> {
  const argv = process.argv.slice(2);
  if (argv.includes('--version') || argv.includes('-v')) {
    process.stdout.write(`${SERVER_VERSION}\n`);
    return;
  }
  if (argv.includes('--help') || argv.includes('-h')) {
    process.stdout.write(HELP);
    return;
  }
  const server = buildServer(resolveToolset(argv));
  const transport = new StdioServerTransport();
  await server.connect(transport);
}

function isInvokedAsScript(): boolean {
  const entry = process.argv[1];
  if (!entry) return false;
  try {
    return import.meta.url === pathToFileURL(realpathSync(entry)).href;
  } catch {
    return import.meta.url === pathToFileURL(entry).href;
  }
}

if (isInvokedAsScript()) {
  main().catch((err) => {
    process.stderr.write(`[afterglow-mcp] fatal: ${err instanceof Error ? err.stack : String(err)}\n`);
    process.exit(1);
  });
}
