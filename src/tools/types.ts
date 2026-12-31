import { listAgents, resolveRoot } from '../storage.js';

export type ToolReply = {
  content: Array<{ type: 'text'; text: string }>;
  isError?: boolean;
};

export function okReply(text: string): ToolReply {
  return { content: [{ type: 'text', text }] };
}

export function errorReply(message: string): ToolReply {
  return {
    content: [{ type: 'text', text: `Error: ${message}` }],
    isError: true,
  };
}

export async function safe(fn: () => Promise<ToolReply>): Promise<ToolReply> {
  try {
    return await fn();
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return errorReply(msg);
  }
}

export interface ElicitArgSpec {
  name: string;
  required: boolean;
  label: string;
  example?: string;
  enumValues?: readonly string[];
  candidates?: () => Promise<string[]>;
}

export async function slugCandidates(): Promise<string[]> {
  try {
    const { root } = resolveRoot();
    const agents = await listAgents(root);
    return agents.map((a) => a.slug);
  } catch {
    return [];
  }
}

/**
 * When a required argument is omitted, return a friendly numbered menu instead
 * of a raw zod validation error so both humans and Claude can fill it cleanly.
 */
export async function elicitMissing(
  toolName: string,
  args: Record<string, unknown>,
  specs: ElicitArgSpec[],
): Promise<ToolReply | null> {
  const missing = specs.filter((s) => {
    if (!s.required) return false;
    const v = args[s.name];
    if (v === undefined || v === null) return true;
    if (typeof v === 'string' && v.trim().length === 0) return true;
    if (Array.isArray(v) && v.length === 0) return true;
    return false;
  });
  if (missing.length === 0) return null;

  const lines: string[] = [`# ${toolName} — 입력이 더 필요해요`, ''];
  for (const s of specs) {
    const val = args[s.name];
    const hasVal =
      val !== undefined &&
      val !== null &&
      !(typeof val === 'string' && val.trim().length === 0) &&
      !(Array.isArray(val) && val.length === 0);
    if (hasVal) continue;

    const tag = s.required ? '[필수]' : '[선택]';
    const ex = s.example ? ` (예: ${s.example})` : '';
    lines.push(`- ${tag} \`${s.name}\`: ${s.label}${ex}`);
    if (s.enumValues && s.enumValues.length > 0) {
      s.enumValues.forEach((v, i) => lines.push(`    ${i + 1}. ${v}`));
    } else if (s.candidates) {
      const cands = await s.candidates();
      if (cands.length > 0) {
        cands.slice(0, 10).forEach((v, i) => lines.push(`    ${i + 1}. ${v}`));
        if (cands.length > 10) lines.push(`    … 외 ${cands.length - 10}개`);
      }
    }
  }
  lines.push('');
  lines.push('위 항목을 채워 다시 호출해 주세요.');
  return okReply(lines.join('\n'));
}

export function formatRootLabel(source: 'env' | 'local' | 'global', root: string): string {
  if (source === 'env') return `${root} (AFTERGLOW_ROOT)`;
  if (source === 'local') return `${root} (프로젝트 로컬 .afterglow/)`;
  return `${root} (전역 ~/.claude/afterglow/)`;
}

export function truncateText(s: string, max: number): string {
  return s.length <= max ? s : s.slice(0, Math.max(0, max - 1)) + '…';
}
