import { promises as fs } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import {
  AfterglowInterviewV1Schema,
  analyzeInterviewGaps,
  renderInterviewMarkdown,
  renderInterviewSheetHtml,
  type InterviewSheetQuestionInput,
} from '../interview.js';
import { buildAgentMeta, extractToneSamples, renderPersonaMd } from '../persona.js';
import { sanitisePromptLine } from '../sanitize.js';
import {
  agentExists,
  appendHistory,
  assertValidSlug,
  atomicWriteFile,
  createAgentDirs,
  deriveInterviewId,
  interviewsRawDir,
  isValidInterviewId,
  knowledgeInterviewsDir,
  nextInterviewOrdinal,
  readAgentMeta,
  resolveRoot,
  resolveSafeInputPath,
  resolveSafeOutputPath,
  writeAgentMeta,
  writePersonaMd,
} from '../storage.js';
import { elicitMissing, errorReply, okReply, safe, type ToolReply } from './types.js';

const MAX_IMPORT_BYTES = 5 * 1024 * 1024; // 5 MB

/* --------------------------------------------------------------- */
/* afterglow_interview_sheet                                       */
/* --------------------------------------------------------------- */

export const interviewSheetShape = {
  agent: z
    .string()
    .min(1)
    .max(32)
    .optional()
    .describe('(필수) 대상 에이전트 slug (영소문자/숫자/하이픈). 아직 생성 전이어도 됩니다.'),
  topic: z
    .string()
    .min(1)
    .max(200)
    .optional()
    .describe('(필수) 인터뷰 주제. 예: "DICOM→NRRD 변환 및 검수 프로세스".'),
  questions: z
    .array(
      z.object({
        title: z.string().min(1).max(200).describe('짧은 질문 제목.'),
        body: z.string().min(1).max(4_000).describe('질문 본문 (인라인 `코드` 와 줄바꿈 지원).'),
        context: z.string().max(500).optional().describe('선택: 관련 파일/함수/배경 한 줄.'),
      }),
    )
    .min(1)
    .max(200)
    .optional()
    .describe('(필수) 질문 목록.'),
  interviewee: z.string().max(200).optional().describe('답변자(퇴사자) 이름. 에이전트가 이미 있으면 자동 사용.'),
  role: z.string().max(200).optional().describe('답변자 직무/역할 (선택).'),
  interviewer: z.string().max(200).optional().describe('인터뷰 진행자 이름 (선택).'),
  outputPath: z
    .string()
    .max(2_000)
    .optional()
    .describe('HTML 저장 경로 (생략 시 ./afterglow-interview-<agent>-<id>.html).'),
} as const;

export interface InterviewSheetArgs {
  agent?: string;
  topic?: string;
  questions?: InterviewSheetQuestionInput[];
  interviewee?: string;
  role?: string;
  interviewer?: string;
  outputPath?: string;
}

export async function runInterviewSheet(args: InterviewSheetArgs): Promise<ToolReply> {
  return safe(async () => {
    const guide = await elicitMissing('afterglow_interview_sheet', args as Record<string, unknown>, [
      { name: 'agent', required: true, label: '대상 에이전트 slug', example: 'jiyoon' },
      { name: 'topic', required: true, label: '인터뷰 주제', example: '결제 배치 장애 대응 프로세스' },
      { name: 'questions', required: true, label: '질문 배열 [{ title, body, context? }]' },
    ]);
    if (guide) return guide;

    const slug = assertValidSlug(args.agent!);
    const topic = args.topic!.trim();
    const { root } = resolveRoot();

    const exists = await agentExists(root, slug);
    const meta = exists ? await readAgentMeta(root, slug) : null;
    const ordinal = await nextInterviewOrdinal(root, slug);
    const interviewId = deriveInterviewId(ordinal, topic);

    const intervieweeName = args.interviewee?.trim() || meta?.name || slug;
    const intervieweeRole = args.role?.trim() || meta?.role || undefined;
    const intervieweeTenure = meta?.tenure || undefined;

    const questions = args.questions!.map((q, idx) => ({
      id: `q${String(idx + 1).padStart(2, '0')}`,
      num: `Q${idx + 1}`,
      title: q.title.trim(),
      body: q.body.trim(),
      context: q.context?.trim() || undefined,
    }));

    const html = renderInterviewSheetHtml({
      interviewId,
      agent: slug,
      topic,
      interviewee: {
        name: intervieweeName,
        role: intervieweeRole,
        tenure: intervieweeTenure,
      },
      interviewer: args.interviewer?.trim() || undefined,
      createdAt: new Date().toISOString(),
      questions,
    });

    const defaultOut = `./afterglow-interview-${slug}-${interviewId}.html`;
    const resolvedOut = resolveSafeOutputPath(args.outputPath ?? defaultOut);
    if ('error' in resolvedOut) return errorReply(resolvedOut.error);

    await atomicWriteFile(resolvedOut.path, html);

    const lines: string[] = [
      `✦ HTML 인터뷰 질문지 생성 완료 (${questions.length}문항)`,
      `- 파일: ${resolvedOut.path}`,
      `- 인터뷰 ID: \`${interviewId}\``,
      `- 대상: ${sanitisePromptLine(intervieweeName, 60)}${intervieweeRole ? ` (${sanitisePromptLine(intervieweeRole, 60)})` : ''}`,
      '',
      '다음 단계:',
      '1. 이 HTML 파일 1개를 담당자에게 전달하세요 (외부 네트워크·설치 불필요, 브라우저 자동 저장).',
      '2. 담당자가 작성을 마치고 **답변 완료 · JSON 저장** 으로 내려받은 JSON 파일 1개를 받으세요.',
      '3. `afterglow_interview_import` (path="<받은 JSON>") 한 번만 호출하면 에이전트 생성·RAG 인덱싱·갭 요약이 끝납니다.',
    ];
    return okReply(lines.join('\n'));
  });
}

/* --------------------------------------------------------------- */
/* afterglow_interview_import                                      */
/* --------------------------------------------------------------- */

export const interviewImportShape = {
  path: z
    .string()
    .max(2_000)
    .optional()
    .describe('답변 JSON 파일 경로 (~/Downloads 등 외부 일반 경로 허용). path 또는 json 중 하나 필수.'),
  json: z
    .string()
    .max(MAX_IMPORT_BYTES)
    .optional()
    .describe('인라인 답변 JSON 문자열 (path 대신 직접 전달할 때).'),
  agent: z
    .string()
    .min(1)
    .max(32)
    .optional()
    .describe('대상 에이전트 slug 덮어쓰기 (생략 시 JSON 안의 agent 사용).'),
  overwrite: z
    .boolean()
    .optional()
    .describe('같은 interviewId 가 이미 있을 때 덮어쓸지 여부 (기본 false).'),
} as const;

export interface InterviewImportArgs {
  path?: string;
  json?: string;
  agent?: string;
  overwrite?: boolean;
}

export async function runInterviewImport(args: InterviewImportArgs): Promise<ToolReply> {
  return safe(async () => {
    if (!args.path && !args.json) {
      return elicitMissing('afterglow_interview_import', args as Record<string, unknown>, [
        { name: 'path', required: true, label: '담당자에게 받은 v1.0 답변 JSON 경로 (또는 json 인자)', example: '~/Downloads/jiyoon-001-answers.json' },
      ]).then((m) => m!);
    }

    let raw: string;
    if (args.json !== undefined) {
      if (Buffer.byteLength(args.json, 'utf8') > MAX_IMPORT_BYTES) {
        return errorReply('JSON 데이터가 너무 큽니다 (최대 5MB).');
      }
      raw = args.json;
    } else {
      const resolved = await resolveSafeInputPath(args.path!);
      if ('error' in resolved) return errorReply(resolved.error);
      let buf: Buffer;
      try {
        buf = await fs.readFile(resolved.path);
      } catch (err) {
        return errorReply(`파일을 읽을 수 없습니다: ${err instanceof Error ? err.message : String(err)}`);
      }
      if (buf.length > MAX_IMPORT_BYTES) {
        return errorReply('답변 JSON 파일이 너무 큽니다 (최대 5MB).');
      }
      raw = buf.toString('utf8');
    }

    let parsedJson: unknown;
    try {
      parsedJson = JSON.parse(raw);
    } catch {
      return errorReply('유효한 JSON 파일이 아닙니다. HTML 에서 "답변 완료 · JSON 저장" 으로 받은 파일인지 확인하세요.');
    }

    const parsed = AfterglowInterviewV1Schema.safeParse(parsedJson);
    if (!parsed.success) {
      const issues = parsed.error.issues
        .slice(0, 5)
        .map((i) => `${i.path.join('.') || '(root)'}: ${i.message}`)
        .join('; ');
      return errorReply(
        `Afterglow v1.0 인터뷰 JSON 형식이 아닙니다 (${issues}). \`format: "afterglow-interview"\`, \`version: 1\` 형식을 확인하세요.`,
      );
    }

    const data = parsed.data;
    const slug = assertValidSlug(args.agent ?? data.agent);
    if (!isValidInterviewId(data.interviewId)) {
      return errorReply(`유효하지 않은 interviewId 입니다: "${sanitisePromptLine(data.interviewId, 64)}"`);
    }

    const { root } = resolveRoot();
    const rawDest = join(interviewsRawDir(root, slug), `${data.interviewId}.json`);
    const mdDest = join(knowledgeInterviewsDir(root, slug), `${data.interviewId}.md`);

    const exists = await agentExists(root, slug);
    if (exists && args.overwrite !== true) {
      const alreadyExists = await fs
        .access(rawDest)
        .then(() => true)
        .catch(() => false);
      if (alreadyExists) {
        return errorReply(
          `인터뷰 "${data.interviewId}" 가 이미 에이전트 "${slug}" 에 반영되어 있습니다. 덮어쓰려면 \`overwrite: true\` 를 지정하세요.`,
        );
      }
    }

    const answeredTexts = data.answers
      .filter((a) => a.status === 'answered' && a.answer.trim().length > 0)
      .map((a) => a.answer);

    let meta;
    let actionLabel: '생성' | '업데이트';
    if (!exists) {
      meta = buildAgentMeta({
        slug,
        name: data.interviewee.name,
        role: data.interviewee.role ?? '팀원',
        tenure: data.interviewee.tenure,
        toneSamples: extractToneSamples(answeredTexts),
      });
      await createAgentDirs(root, slug);
      actionLabel = '생성';
    } else {
      meta = await readAgentMeta(root, slug);
      if (!meta.tenure && data.interviewee.tenure) meta.tenure = data.interviewee.tenure;
      meta.toneSamples = extractToneSamples(answeredTexts, meta.toneSamples);
      meta.updatedAt = new Date().toISOString();
      await createAgentDirs(root, slug);
      actionLabel = '업데이트';
    }

    const normalizedData = { ...data, agent: slug };
    const markdown = renderInterviewMarkdown(normalizedData);

    await atomicWriteFile(rawDest, JSON.stringify(normalizedData, null, 2) + '\n');
    await atomicWriteFile(mdDest, markdown);
    await writeAgentMeta(root, meta);
    await writePersonaMd(root, slug, renderPersonaMd(meta));

    const gaps = analyzeInterviewGaps(normalizedData);
    await appendHistory(
      root,
      slug,
      'interview_import',
      `${data.interviewId} (답변 ${gaps.answered}/${gaps.total}, N/A ${gaps.na}, 거절 ${gaps.declined}, 미답변 ${gaps.unanswered})`,
    );

    const lines: string[] = [
      `✦ 인터뷰 반영 완료 — **${slug}** (${sanitisePromptLine(meta.name, 60)}) 에이전트 ${actionLabel}`,
      `- 인터뷰: \`${data.interviewId}\` — "${sanitisePromptLine(data.topic, 120)}"`,
      `- 원본 JSON: ${rawDest}`,
      `- 검색용 Markdown: ${mdDest} (즉시 RAG 검색 대상)`,
      `- 결과: 전체 ${gaps.total}문항 · 답변 ${gaps.answered} · 해당 없음(N/A) ${gaps.na} · 답변 곤란 ${gaps.declined} · 미답변 ${gaps.unanswered}`,
    ];

    if (gaps.unansweredOrDeclined.length > 0) {
      lines.push('');
      lines.push(`### 미답변 / 답변 곤란 (${gaps.unansweredOrDeclined.length}건)`);
      for (const item of gaps.unansweredOrDeclined.slice(0, 10)) {
        lines.push(`- ${item.num}. ${sanitisePromptLine(item.title, 80)} (${item.status === 'declined' ? '답변 곤란' : '미답변'})`);
      }
    }

    if (gaps.shortOrUncertain.length > 0) {
      lines.push('');
      lines.push(`### 후속 질문 추천 (${gaps.shortOrUncertain.length}건 — 짧거나 불확실한 답변)`);
      for (const item of gaps.shortOrUncertain.slice(0, 10)) {
        lines.push(`- ${item.num}. ${sanitisePromptLine(item.title, 80)} — ${item.reason}`);
      }
    }

    lines.push('');
    lines.push(`바로 질문: \`afterglow_ask\` (agent="${slug}", question="${sanitisePromptLine(data.answers[0]?.title ?? '질문', 60)}")`);
    return okReply(lines.join('\n'));
  });
}
