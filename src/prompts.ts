/**
 * MCP prompts surfaced by Claude Code as `/mcp__afterglow__<name>`.
 * Arguments carry MCP completions (completable() ALWAYS wrapped LAST because
 * describe()/optional() clone the zod schema and drop completable metadata).
 */
import { z } from 'zod';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { completable } from '@modelcontextprotocol/sdk/server/completable.js';
import { listAgents, resolveRoot } from './storage.js';
import { AGENT_ACTIONS } from './tools/agent.js';
import { SHARE_ACTIONS } from './tools/share.js';

function askPrompt(text: string) {
  return { messages: [{ role: 'user' as const, content: { type: 'text' as const, text } }] };
}

function kv(pairs: Record<string, string | undefined>): string {
  return Object.entries(pairs)
    .filter(([, v]) => v !== undefined && v !== '')
    .map(([k, v]) => `${k}="${String(v).replace(/"/g, '″')}"`)
    .join(', ');
}

async function slugCompletions(prefix: string): Promise<string[]> {
  try {
    const { root } = resolveRoot();
    const agents = await listAgents(root);
    return agents.map((a) => a.slug).filter((s) => s.startsWith(prefix));
  } catch {
    return [];
  }
}

async function multiSlugCompletions(value: string): Promise<string[]> {
  const parts = value.split(',');
  const last = parts.pop() ?? '';
  const head = parts.map((p) => p.trim()).filter(Boolean);
  const candidates = await slugCompletions(last.trim());
  const fresh = candidates.filter((c) => !head.includes(c));
  return head.length === 0 ? fresh : fresh.map((c) => `${[...head, c].join(',')}`);
}

const fromList = (values: readonly string[]) => (value: string) =>
  values.filter((v) => v.startsWith(value));

const LEARN_KINDS = ['note', 'correction'] as const;

const slugArg = (desc: string) => completable(z.string().describe(desc), slugCompletions);
const optSlugArg = (desc: string) =>
  completable(z.string().optional().describe(desc), (v) => slugCompletions(v ?? ''));

export function registerPrompts(server: McpServer, toolset: 'core' | 'all' = 'all'): void {
  server.registerPrompt(
    'guide',
    {
      title: 'Afterglow: 빠른 시작',
      description: '현재 상태와 다음 단계 안내 (afterglow_guide)',
      argsSchema: { agent: optSlugArg('특정 에이전트 맞춤 안내 (선택)') },
    },
    async ({ agent }) =>
      askPrompt(`Afterglow \`afterglow_guide\` 도구를 호출해줘${agent ? `: ${kv({ agent })}` : '.'}`),
  );

  server.registerPrompt(
    'agent',
    {
      title: 'Afterglow: 에이전트 관리',
      description: '에이전트 목록/생성/조회/수정/삭제 (afterglow_agent)',
      argsSchema: {
        action: completable(z.string().describe('list | create | inspect | update | delete'), fromList(AGENT_ACTIONS)),
        slug: optSlugArg('대상 slug (list 외 필수)'),
        name: z.string().optional().describe('create/update 이름 (선택)'),
        role: z.string().optional().describe('create/update 직무 (선택)'),
        scope: z.string().optional().describe('create 저장 위치: auto | local | global (선택)'),
      },
    },
    async ({ action, slug, name, role, scope }) =>
      askPrompt(`Afterglow \`afterglow_agent\` 도구를 호출해줘: ${kv({ action, slug, name, role, scope })}`),
  );

  server.registerPrompt(
    'learn',
    {
      title: 'Afterglow: 지식/보정 추가',
      description: '문서·메모·URL·답변 보정 추가 (afterglow_learn)',
      argsSchema: {
        agent: slugArg('대상 slug'),
        text: z.string().optional().describe('붙여넣을 본문 (선택)'),
        path: z.string().optional().describe('파일/폴더 경로 (선택)'),
        url: z.string().optional().describe('가져올 URL (선택)'),
        title: z.string().optional().describe('제목 (선택)'),
        kind: completable(z.string().optional().describe('note | correction'), (v) => fromList(LEARN_KINDS)(v ?? '')),
      },
    },
    async ({ agent, text, path, url, title, kind }) =>
      askPrompt(`Afterglow \`afterglow_learn\` 도구를 호출해줘: ${kv({ agent, text, path, url, title, kind })}`),
  );

  server.registerPrompt(
    'ask',
    {
      title: 'Afterglow: 질문 (단독/합동)',
      description: '근거 기반으로 질문 — 콤마로 여러 slug 입력 시 합동 질문 (afterglow_ask)',
      argsSchema: {
        agent: completable(z.string().describe('에이전트 slug (합동: jiyoon,minsu)'), multiSlugCompletions),
        question: z.string().describe('질문 내용'),
      },
    },
    async ({ agent, question }) =>
      askPrompt(`Afterglow \`afterglow_ask\` 도구를 호출해줘: ${kv({ agent, question })}`),
  );

  if (toolset === 'all') {
    server.registerPrompt(
      'interview-sheet',
      {
        title: 'Afterglow: HTML 인터뷰 질문지 생성',
        description: '코드·문서 기반 단일 파일 HTML 질문지 생성 (afterglow_interview_sheet)',
        argsSchema: {
          agent: optSlugArg('대상 slug (새 에이전트도 가능)'),
          topic: z.string().describe('인터뷰 주제'),
          interviewee: z.string().optional().describe('답변자 이름 (선택)'),
          interviewer: z.string().optional().describe('인터뷰어 이름 (선택)'),
        },
      },
      async ({ agent, topic, interviewee, interviewer }) =>
        askPrompt(
          `현재 프로젝트 코드·문서를 바탕으로 질문을 정리한 뒤 Afterglow \`afterglow_interview_sheet\` 도구를 호출해줘: ${kv({ agent, topic, interviewee, interviewer })}`,
        ),
    );

    server.registerPrompt(
      'interview-import',
      {
        title: 'Afterglow: 인터뷰 답변 JSON 반영',
        description: 'HTML에서 내보낸 v1.0 답변 JSON을 원스텝 반영 (afterglow_interview_import)',
        argsSchema: {
          path: z.string().describe('답변 JSON 파일 경로'),
          agent: optSlugArg('slug 덮어쓰기 (선택)'),
        },
      },
      async ({ path, agent }) =>
        askPrompt(`Afterglow \`afterglow_interview_import\` 도구를 호출해줘: ${kv({ path, agent })}`),
    );

    server.registerPrompt(
      'share',
      {
        title: 'Afterglow: 에이전트 번들 공유',
        description: '에이전트 폴더 export / import (afterglow_share)',
        argsSchema: {
          action: completable(z.string().describe('export | import'), fromList(SHARE_ACTIONS)),
          path: z.string().optional().describe('출력/입력 폴더 경로'),
          agents: completable(z.string().optional().describe('export 대상 slug (콤마 구분)'), (v) =>
            multiSlugCompletions(v ?? ''),
          ),
        },
      },
      async ({ action, path, agents }) =>
        askPrompt(`Afterglow \`afterglow_share\` 도구를 호출해줘: ${kv({ action, path, agents })}`),
    );
  }
}
