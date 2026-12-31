import { z } from 'zod';
import {
  countFilesInDir,
  interviewsRawDir,
  knowledgeDir,
  listAgents,
  resolveRoot,
} from '../storage.js';
import { sanitisePromptLine } from '../sanitize.js';
import { formatRootLabel, okReply, safe, type ToolReply } from './types.js';

export const guideShape = {
  agent: z.string().min(1).max(32).optional().describe('특정 에이전트에 맞춘 다음 단계를 보고 싶을 때 slug.'),
} as const;

export interface GuideArgs {
  agent?: string;
}

export async function runGuide(args: GuideArgs): Promise<ToolReply> {
  return safe(async () => {
    const { root, source } = resolveRoot();
    const agents = await listAgents(root);

    const lines: string[] = [];
    lines.push('# Afterglow v1.0 — 빠른 시작');
    lines.push('');
    lines.push('퇴사·이동하는 팀원의 암묵지를 HTML 질문지와 문서로 모아, 근거 기반으로 질문하는 경량 에이전트 MCP입니다.');
    lines.push(`- 저장 위치: ${formatRootLabel(source, root)}`);
    lines.push('');

    if (agents.length === 0) {
      lines.push('## 등록된 에이전트가 아직 없어요');
      lines.push('아래 3가지 흐름 중 하나를 바로 시작해 보세요:');
      lines.push('');
      lines.push('1. **인터뷰 질문지 → 답변 원스텝 반영 (추천)**');
      lines.push('   - `afterglow_interview_sheet` — 코드/문서를 바탕으로 단일 HTML 질문지 생성');
      lines.push('   - 동료가 HTML에서 작성 후 저장한 JSON 1개를 `afterglow_interview_import` 로 반영 (에이전트 자동 생성 + 즉시 검색 가능)');
      lines.push('2. **에이전트 직접 만들기 → 지식 추가 → 질문**');
      lines.push('   - `afterglow_agent` (`action: "create"`, `slug`, `name`, `role`) — `scope: "local"` 을 주면 현재 프로젝트 `.afterglow/` 에 저장 (Git 공유 가능)');
      lines.push('   - `afterglow_learn` (`agent`, `text` | `path` | `url`) — 메모·문서·보정 기록 추가');
      lines.push('   - `afterglow_ask` (`agent`, `question`) — 근거 기반으로 답변 (`agents: ["a", "b"]` 로 합동 질문)');
      lines.push('3. **다른 팀원이 보낸 에이전트 받기**');
      lines.push('   - `afterglow_share` (`action: "import"`, `path`)');
    } else {
      lines.push(`## 등록된 에이전트 (${agents.length}명)`);
      for (const a of agents.slice(0, 12)) {
        const docs = await countFilesInDir(knowledgeDir(root, a.slug));
        const ivs = await countFilesInDir(interviewsRawDir(root, a.slug));
        lines.push(
          `- **${a.slug}** (${sanitisePromptLine(a.name, 40)} · ${sanitisePromptLine(a.role, 40)}) — 지식 ${docs}건 · 인터뷰 ${ivs}회`,
        );
      }
      if (agents.length > 12) {
        lines.push(`- … 외 ${agents.length - 12}명 (\`afterglow_agent\` action="list")`);
      }

      const requested = args.agent?.trim();
      const target =
        (requested ? agents.find((a) => a.slug === requested) : undefined) || agents[0];
      lines.push('');
      lines.push(`## 다음 단계 — ${target.slug} (${sanitisePromptLine(target.name, 40)})`);
      lines.push(`- 질문하기: \`afterglow_ask\` (agent="${target.slug}", question="...")`);
      lines.push(`- 지식/보정 추가: \`afterglow_learn\` (agent="${target.slug}", text|path|url, kind="note"|"correction")`);
      lines.push(`- 추가 인터뷰 질문지: \`afterglow_interview_sheet\` (agent="${target.slug}", topic="...", questions=[...])`);
      lines.push(`- 폴더째 공유: \`afterglow_share\` (action="export", agents=["${target.slug}"], path="./bundle")`);
    }

    lines.push('');
    lines.push('## 도구 7개 한눈에 보기');
    lines.push('- `afterglow_guide` — 현재 상태와 다음 단계 안내');
    lines.push('- `afterglow_agent` — list | create | inspect | update | delete');
    lines.push('- `afterglow_learn` — 문서·메모·URL·답변 보정(correction) 추가');
    lines.push('- `afterglow_interview_sheet` — 단일 파일 HTML 인터뷰 질문지 생성');
    lines.push('- `afterglow_interview_import` — 답변 JSON 1개 원스텝 반영 + 갭 요약');
    lines.push('- `afterglow_ask` — 단독 / 합동(2~6명) 근거 기반 질문');
    lines.push('- `afterglow_share` — 에이전트 폴더 번들 export | import');

    return okReply(lines.join('\n'));
  });
}
