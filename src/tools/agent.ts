import { z } from 'zod';
import { buildAgentMeta, renderPersonaMd } from '../persona.js';
import { sanitisePromptLine } from '../sanitize.js';
import {
  agentDir,
  agentExists,
  appendHistory,
  assertValidSlug,
  countFilesInDir,
  createAgentDirs,
  deleteAgent,
  interviewsRawDir,
  knowledgeDir,
  listAgents,
  listRelativeFiles,
  readAgentMeta,
  readHistory,
  readPersonaMd,
  resolveRoot,
  resolveRootForScope,
  writeAgentMeta,
  writePersonaMd,
  type RootScope,
} from '../storage.js';
import {
  elicitMissing,
  errorReply,
  formatRootLabel,
  okReply,
  safe,
  slugCandidates,
  truncateText,
  type ToolReply,
} from './types.js';

export const AGENT_ACTIONS = ['list', 'create', 'inspect', 'update', 'delete'] as const;
export type AgentAction = (typeof AGENT_ACTIONS)[number];

export const agentShape = {
  action: z
    .enum(AGENT_ACTIONS)
    .optional()
    .describe('(필수) list | create | inspect | update | delete'),
  slug: z
    .string()
    .min(1)
    .max(32)
    .optional()
    .describe('에이전트 식별자 (영소문자/숫자/하이픈, 예: jiyoon). list 외 필수.'),
  name: z.string().min(1).max(200).optional().describe('create/update: 실제 이름.'),
  role: z.string().min(1).max(200).optional().describe('create/update: 직무 / 담당 업무.'),
  tenure: z.string().max(200).optional().describe('create/update: 재직 기간 (선택).'),
  bio: z.string().max(4_000).optional().describe('create/update: 짧은 소개 (선택).'),
  tone: z.string().max(1_000).optional().describe('create/update: 자연어 말투 설명 (예: "간결한 해요체, 실무 팁 위주").'),
  expertise: z
    .array(z.string().max(60))
    .max(20)
    .optional()
    .describe('create/update: 전문 영역 키워드 목록 (선택).'),
  scope: z
    .enum(['auto', 'local', 'global'])
    .optional()
    .describe('create 시 저장 위치: auto(기본: .afterglow 있으면 우선, 없으면 전역) | local(현재 폴더 .afterglow/) | global(~/.claude/afterglow/).'),
  confirm: z
    .boolean()
    .optional()
    .describe('delete 시 true 를 줘야 실제 삭제됩니다.'),
} as const;

export interface AgentArgs {
  action?: AgentAction;
  slug?: string;
  name?: string;
  role?: string;
  tenure?: string;
  bio?: string;
  tone?: string;
  expertise?: string[];
  scope?: RootScope;
  confirm?: boolean;
}

export async function runAgent(args: AgentArgs): Promise<ToolReply> {
  return safe(async () => {
    const guide = await elicitMissing('afterglow_agent', args as Record<string, unknown>, [
      { name: 'action', required: true, label: '동작', enumValues: AGENT_ACTIONS },
    ]);
    if (guide) return guide;

    switch (args.action) {
      case 'list':
        return handleList();
      case 'create':
        return handleCreate(args);
      case 'inspect':
        return handleInspect(args);
      case 'update':
        return handleUpdate(args);
      case 'delete':
        return handleDelete(args);
      default:
        return errorReply(`알 수 없는 action: ${String(args.action)}`);
    }
  });
}

async function handleList(): Promise<ToolReply> {
  const { root, source } = resolveRoot();
  const agents = await listAgents(root);

  const lines: string[] = [`# Afterglow 에이전트 목록 (${agents.length}명)`, `- 저장소: ${formatRootLabel(source, root)}`, ''];
  if (agents.length === 0) {
    lines.push('등록된 에이전트가 없습니다.');
    lines.push('`afterglow_agent` (action="create", slug, name, role) 또는 `afterglow_interview_import` 로 시작하세요.');
    return okReply(lines.join('\n'));
  }

  for (const a of agents) {
    const docs = await countFilesInDir(knowledgeDir(root, a.slug));
    const ivs = await countFilesInDir(interviewsRawDir(root, a.slug));
    const updated = a.updatedAt.slice(0, 10);
    lines.push(
      `- **${a.slug}** — ${sanitisePromptLine(a.name, 40)} (${sanitisePromptLine(a.role, 50)}) · 지식 ${docs}건 · 인터뷰 ${ivs}회 · 수정 ${updated}`,
    );
  }
  return okReply(lines.join('\n'));
}

async function handleCreate(args: AgentArgs): Promise<ToolReply> {
  const guide = await elicitMissing('afterglow_agent (create)', args as Record<string, unknown>, [
    { name: 'slug', required: true, label: '새 에이전트 식별자 (영소문자/숫자/하이픈)', example: 'jiyoon' },
    { name: 'name', required: true, label: '실제 이름', example: '이지윤' },
    { name: 'role', required: true, label: '직무 / 담당 업무', example: '데이터 파이프라인 엔지니어' },
  ]);
  if (guide) return guide;

  const slug = assertValidSlug(args.slug!);
  const { root, source } = resolveRootForScope(args.scope ?? 'auto');

  if (await agentExists(root, slug)) {
    return errorReply(
      `에이전트 "${slug}" 가 이미 존재합니다 (${agentDir(root, slug)}). 수정하려면 action="update" 를 사용하세요.`,
    );
  }

  const meta = buildAgentMeta({
    slug,
    name: args.name!,
    role: args.role!,
    tenure: args.tenure,
    bio: args.bio,
    tone: args.tone,
    expertise: args.expertise,
  });

  await createAgentDirs(root, slug);
  await writeAgentMeta(root, meta);
  await writePersonaMd(root, slug, renderPersonaMd(meta));
  await appendHistory(root, slug, 'create', `${meta.name} (${meta.role})`);

  const lines: string[] = [
    `✦ 에이전트 생성 완료: **${slug}** (${sanitisePromptLine(meta.name, 80)})`,
    `- 저장 위치: ${formatRootLabel(source, root)}`,
    `- 폴더: ${agentDir(root, slug)}`,
    '- 상태: 바로 질문·학습·인터뷰 반영 가능 (별도 init/sign 불필요)',
    '',
    '다음 단계:',
    `- 자료 추가: \`afterglow_learn\` (agent="${slug}", text|path|url)`,
    `- 인터뷰 질문지: \`afterglow_interview_sheet\` (agent="${slug}", topic="...", questions=[...])`,
    `- 질문하기: \`afterglow_ask\` (agent="${slug}", question="...")`,
  ];
  return okReply(lines.join('\n'));
}

async function handleInspect(args: AgentArgs): Promise<ToolReply> {
  const guide = await elicitMissing('afterglow_agent (inspect)', args as Record<string, unknown>, [
    { name: 'slug', required: true, label: '조회할 에이전트 slug', candidates: slugCandidates },
  ]);
  if (guide) return guide;

  const slug = assertValidSlug(args.slug!);
  const { root, source } = resolveRoot();
  if (!(await agentExists(root, slug))) {
    return errorReply(`에이전트 "${slug}" 를 찾을 수 없습니다 (${formatRootLabel(source, root)}).`);
  }

  const meta = await readAgentMeta(root, slug);
  const persona = await readPersonaMd(root, slug).catch(() => '(persona.md 없음)');
  const kFiles = await listRelativeFiles(knowledgeDir(root, slug));
  const rawInterviews = await listRelativeFiles(interviewsRawDir(root, slug));
  const history = await readHistory(root, slug, 10);

  const lines: string[] = [
    `# 에이전트 상세 — ${meta.slug} (${sanitisePromptLine(meta.name, 80)})`,
    `- 저장소: ${formatRootLabel(source, root)}`,
    `- 경로: ${agentDir(root, slug)}`,
    `- 직무: ${sanitisePromptLine(meta.role, 120)}`,
  ];
  if (meta.tenure) lines.push(`- 재직 기간: ${sanitisePromptLine(meta.tenure, 120)}`);
  if (meta.expertise.length > 0) lines.push(`- 전문 영역: ${meta.expertise.join(' · ')}`);
  lines.push(`- 생성: ${meta.createdAt} · 수정: ${meta.updatedAt}`);
  lines.push(`- 인터뷰 원본: ${rawInterviews.length}건 · 검색 지식 파일: ${kFiles.length}건`);
  lines.push('');

  lines.push('## 지식 파일 (`knowledge/`)');
  if (kFiles.length === 0) {
    lines.push('(비어 있음 — `afterglow_learn` 또는 `afterglow_interview_import` 로 추가하세요)');
  } else {
    for (const f of kFiles.slice(0, 30)) lines.push(`- ${f}`);
    if (kFiles.length > 30) lines.push(`- … 외 ${kFiles.length - 30}개`);
  }
  lines.push('');

  lines.push('## `persona.md` 미리보기');
  lines.push(truncateText(persona.trim(), 1_200));

  if (history.length > 0) {
    lines.push('');
    lines.push('## 최근 이력');
    for (const h of history) {
      lines.push(`- [${h.ts.slice(0, 19)}] ${h.event}: ${sanitisePromptLine(truncateText(h.detail, 120), 120)}`);
    }
  }

  return okReply(lines.join('\n'));
}

async function handleUpdate(args: AgentArgs): Promise<ToolReply> {
  const guide = await elicitMissing('afterglow_agent (update)', args as Record<string, unknown>, [
    { name: 'slug', required: true, label: '수정할 에이전트 slug', candidates: slugCandidates },
  ]);
  if (guide) return guide;

  const slug = assertValidSlug(args.slug!);
  const { root, source } = resolveRoot();
  if (!(await agentExists(root, slug))) {
    return errorReply(`에이전트 "${slug}" 를 찾을 수 없습니다 (${formatRootLabel(source, root)}).`);
  }

  const meta = await readAgentMeta(root, slug);
  const changed: string[] = [];

  if (args.name !== undefined) {
    meta.name = args.name.trim();
    changed.push('name');
  }
  if (args.role !== undefined) {
    meta.role = args.role.trim();
    changed.push('role');
  }
  if (args.tenure !== undefined) {
    meta.tenure = args.tenure.trim() || undefined;
    changed.push('tenure');
  }
  if (args.bio !== undefined) {
    meta.bio = args.bio.trim() || undefined;
    changed.push('bio');
  }
  if (args.tone !== undefined) {
    meta.tone = args.tone.trim() || undefined;
    changed.push('tone');
  }
  if (args.expertise !== undefined) {
    meta.expertise = args.expertise.map((e) => e.trim()).filter(Boolean).slice(0, 20);
    changed.push('expertise');
  }

  if (changed.length === 0) {
    return errorReply('수정할 필드를 하나 이상 지정해 주세요 (name, role, tenure, bio, tone, expertise).');
  }

  meta.updatedAt = new Date().toISOString();
  await writeAgentMeta(root, meta);
  await writePersonaMd(root, slug, renderPersonaMd(meta));
  await appendHistory(root, slug, 'update', `fields: ${changed.join(', ')}`);

  return okReply(
    `✦ 에이전트 "${slug}" 업데이트 완료 (${changed.join(', ')}).\n- \`persona.md\` 도 함께 재생성했습니다.`,
  );
}

async function handleDelete(args: AgentArgs): Promise<ToolReply> {
  const guide = await elicitMissing('afterglow_agent (delete)', args as Record<string, unknown>, [
    { name: 'slug', required: true, label: '삭제할 에이전트 slug', candidates: slugCandidates },
  ]);
  if (guide) return guide;

  const slug = assertValidSlug(args.slug!);
  const { root, source } = resolveRoot();
  if (!(await agentExists(root, slug))) {
    return errorReply(`에이전트 "${slug}" 를 찾을 수 없습니다 (${formatRootLabel(source, root)}).`);
  }

  if (args.confirm !== true) {
    const meta = await readAgentMeta(root, slug);
    const docs = await countFilesInDir(knowledgeDir(root, slug));
    return okReply(
      [
        `⚠ 삭제 확인 필요: **${slug}** (${sanitisePromptLine(meta.name, 60)})`,
        `- 경로: ${agentDir(root, slug)}`,
        `- 포함 지식 파일: ${docs}건`,
        '',
        '영구 삭제되며 되돌릴 수 없습니다. 정말 삭제하려면 `confirm: true` 를 함께 전달해 주세요.',
      ].join('\n'),
    );
  }

  await deleteAgent(root, slug);
  return okReply(`✦ 에이전트 "${slug}" 삭제 완료 (${agentDir(root, slug)}).`);
}
