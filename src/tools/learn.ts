import { promises as fs } from 'node:fs';
import { basename, extname, join } from 'node:path';
import { z } from 'zod';
import { ALLOWED_KNOWLEDGE_EXT, MAX_KNOWLEDGE_FILE_BYTES } from '../rag.js';
import { sanitisePromptLine } from '../sanitize.js';
import {
  agentExists,
  appendHistory,
  assertValidSlug,
  atomicWriteFile,
  knowledgeCorrectionsDir,
  knowledgeDir,
  knowledgeNotesDir,
  listRelativeFiles,
  resolveRoot,
  resolveSafeInputPath,
  safeFileStem,
} from '../storage.js';
import {
  elicitMissing,
  errorReply,
  okReply,
  safe,
  slugCandidates,
  type ToolReply,
} from './types.js';

const MAX_FILES_PER_LEARN = 200;
const MAX_URL_BYTES = 2 * 1024 * 1024;
const URL_TIMEOUT_MS = 10_000;

export const learnShape = {
  agent: z.string().min(1).max(32).optional().describe('(필수) 지식을 추가할 에이전트 slug.'),
  text: z
    .string()
    .max(500_000)
    .optional()
    .describe('직접 붙여넣을 메모·지식·보정 내용 (.md 로 저장).'),
  path: z
    .string()
    .max(2_000)
    .optional()
    .describe('가져올 파일 또는 폴더 경로 (~/Downloads 등 외부 일반 경로 허용, .ssh/.env 등 민감 경로 차단).'),
  url: z
    .string()
    .max(2_000)
    .optional()
    .describe('가져올 텍스트/마크다운/웹 페이지 URL (최대 2MB).'),
  title: z.string().max(120).optional().describe('text/url 저장 시 파일 제목 (생략 시 타임스탬프).'),
  kind: z
    .enum(['note', 'correction'])
    .optional()
    .describe('note(일반 지식, 기본) | correction(잘못된 답변 보정·최우선 규칙).'),
} as const;

export interface LearnArgs {
  agent?: string;
  text?: string;
  path?: string;
  url?: string;
  title?: string;
  kind?: 'note' | 'correction';
}

function timestampStem(): string {
  return new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
}

async function uniquePath(dir: string, stem: string, ext: string): Promise<string> {
  let candidate = join(dir, `${stem}${ext}`);
  let n = 2;
  while (true) {
    try {
      await fs.access(candidate);
      candidate = join(dir, `${stem}-${n}${ext}`);
      n++;
    } catch {
      return candidate;
    }
  }
}

function htmlToPlainText(html: string): string {
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|li|h[1-6]|tr)>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

async function collectFiles(target: string): Promise<string[]> {
  const out: string[] = [];
  async function walk(cur: string): Promise<void> {
    if (out.length >= MAX_FILES_PER_LEARN) return;
    let entries: { name: string; isDirectory(): boolean; isFile(): boolean; isSymbolicLink(): boolean }[];
    try {
      entries = (await fs.readdir(cur, { withFileTypes: true })) as unknown as typeof entries;
    } catch {
      return;
    }
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const e of entries) {
      if (out.length >= MAX_FILES_PER_LEARN) return;
      if (e.name.startsWith('.')) continue;
      if (e.isSymbolicLink()) continue;
      const full = join(cur, e.name);
      if (e.isDirectory()) await walk(full);
      else if (e.isFile()) out.push(full);
    }
  }
  await walk(target);
  return out;
}

export async function runLearn(args: LearnArgs): Promise<ToolReply> {
  return safe(async () => {
    const guide = await elicitMissing('afterglow_learn', args as Record<string, unknown>, [
      { name: 'agent', required: true, label: '지식을 추가할 에이전트 slug', candidates: slugCandidates },
    ]);
    if (guide) return guide;

    const slug = assertValidSlug(args.agent!);
    const { root } = resolveRoot();
    if (!(await agentExists(root, slug))) {
      return errorReply(
        `에이전트 "${slug}" 를 찾을 수 없습니다. 먼저 \`afterglow_agent\` (action="create") 로 만들어 주세요.`,
      );
    }

    if (args.text === undefined && !args.path && !args.url) {
      return errorReply('`text`, `path`, `url` 중 하나는 꼭 필요합니다.');
    }

    const kind = args.kind ?? 'note';
    const destDir = kind === 'correction' ? knowledgeCorrectionsDir(root, slug) : knowledgeNotesDir(root, slug);
    await fs.mkdir(destDir, { recursive: true });

    const added: string[] = [];
    const skipped: string[] = [];

    if (args.text !== undefined) {
      const content = args.text.trim();
      if (!content) return errorReply('`text` 가 비어 있습니다.');
      const stem = args.title ? safeFileStem(args.title) : timestampStem();
      const target = await uniquePath(destDir, stem, '.md');
      const header = args.title
        ? `# ${sanitisePromptLine(args.title, 120)}\n\n`
        : kind === 'correction'
          ? `# 보정 기록 (${new Date().toISOString()})\n\n`
          : '';
      await atomicWriteFile(target, header + content + '\n');
      added.push(basename(target));
    }

    if (args.path) {
      const resolved = await resolveSafeInputPath(args.path);
      if ('error' in resolved) return errorReply(resolved.error);
      let stat;
      try {
        stat = await fs.stat(resolved.path);
      } catch {
        return errorReply(`경로를 찾을 수 없습니다: ${resolved.path}`);
      }

      if (stat.isFile()) {
        const ext = extname(resolved.path).toLowerCase();
        if (!ALLOWED_KNOWLEDGE_EXT.has(ext)) {
          return errorReply(
            `지원하지 않는 확장자(${ext || '없음'})입니다. 지원 형식: ${Array.from(ALLOWED_KNOWLEDGE_EXT).join(', ')}`,
          );
        }
        if (stat.size > MAX_KNOWLEDGE_FILE_BYTES) {
          return errorReply(`파일이 너무 큽니다 (최대 ${MAX_KNOWLEDGE_FILE_BYTES / 1024 / 1024}MB).`);
        }
        const stem = args.title
          ? safeFileStem(args.title)
          : safeFileStem(basename(resolved.path, ext));
        const target = await uniquePath(destDir, stem, ext);
        await fs.copyFile(resolved.path, target);
        added.push(basename(target));
      } else if (stat.isDirectory()) {
        const files = await collectFiles(resolved.path);
        for (const f of files) {
          const check = await resolveSafeInputPath(f);
          if ('error' in check) {
            skipped.push(`${basename(f)} (보안 차단)`);
            continue;
          }
          const ext = extname(check.path).toLowerCase();
          if (!ALLOWED_KNOWLEDGE_EXT.has(ext)) {
            skipped.push(`${basename(f)} (미지원 확장자)`);
            continue;
          }
          const fstat = await fs.stat(check.path).catch(() => null);
          if (!fstat || fstat.size > MAX_KNOWLEDGE_FILE_BYTES) {
            skipped.push(`${basename(f)} (용량 초과)`);
            continue;
          }
          const stem = safeFileStem(basename(check.path, ext));
          const target = await uniquePath(destDir, stem, ext);
          await fs.copyFile(check.path, target);
          added.push(basename(target));
        }
      }
    }

    if (args.url) {
      let parsedUrl: URL;
      try {
        parsedUrl = new URL(args.url.trim());
      } catch {
        return errorReply(`유효하지 않은 URL 입니다: ${args.url}`);
      }
      if (parsedUrl.protocol !== 'http:' && parsedUrl.protocol !== 'https:') {
        return errorReply('http:// 또는 https:// URL 만 지원합니다.');
      }

      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), URL_TIMEOUT_MS);
      let rawText: string;
      let contentType = '';
      try {
        const res = await fetch(parsedUrl.toString(), { signal: controller.signal });
        if (!res.ok) {
          return errorReply(`URL 요청 실패: HTTP ${res.status} ${res.statusText}`);
        }
        contentType = res.headers.get('content-type') ?? '';
        const buf = Buffer.from(await res.arrayBuffer());
        if (buf.length > MAX_URL_BYTES) {
          return errorReply(`URL 응답이 너무 큽니다 (최대 ${MAX_URL_BYTES / 1024 / 1024}MB).`);
        }
        rawText = buf.toString('utf8');
      } catch (err) {
        return errorReply(`URL 가져오기 실패: ${err instanceof Error ? err.message : String(err)}`);
      } finally {
        clearTimeout(timer);
      }

      const body = contentType.includes('text/html') ? htmlToPlainText(rawText) : rawText.trim();
      if (!body) return errorReply('URL 에서 추출한 텍스트가 비어 있습니다.');
      const stem = args.title ? safeFileStem(args.title) : safeFileStem(parsedUrl.hostname + '-' + timestampStem());
      const target = await uniquePath(destDir, stem, '.md');
      const doc = `# ${sanitisePromptLine(args.title ?? parsedUrl.toString(), 120)}\n\n- 출처: ${parsedUrl.toString()}\n\n${body}\n`;
      await atomicWriteFile(target, doc);
      added.push(basename(target));
    }

    if (added.length === 0) {
      return errorReply(
        `추가된 파일이 없습니다.${skipped.length > 0 ? ` (건너뜀: ${skipped.slice(0, 5).join(', ')})` : ''}`,
      );
    }

    const subdirName = kind === 'correction' ? 'corrections' : 'notes';
    await appendHistory(root, slug, `learn:${kind}`, `+${added.length} files (${added.slice(0, 5).join(', ')})`);
    const totalFiles = (await listRelativeFiles(knowledgeDir(root, slug))).length;

    const lines: string[] = [
      `✦ 지식 추가 완료 — **${slug}** (\`knowledge/${subdirName}/\`, +${added.length}건 · 전체 ${totalFiles}건)`,
      ...added.slice(0, 10).map((f) => `- ${f}`),
    ];
    if (added.length > 10) lines.push(`- … 외 ${added.length - 10}건`);
    if (skipped.length > 0) {
      lines.push(`- 건너뜀 ${skipped.length}건: ${skipped.slice(0, 5).join(', ')}${skipped.length > 5 ? ' …' : ''}`);
    }
    if (kind === 'correction') {
      lines.push('- 보정 기록은 다음 `afterglow_ask` 에서 `[보정]` 최우선 근거로 표시됩니다.');
    }
    lines.push('');
    lines.push(`바로 질문: \`afterglow_ask\` (agent="${slug}", question="...")`);
    return okReply(lines.join('\n'));
  });
}
