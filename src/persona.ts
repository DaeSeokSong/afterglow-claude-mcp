import { z } from 'zod';
import { sanitisePromptLine, sanitisePromptText } from './sanitize.js';

export const AgentMetaSchema = z
  .object({
    version: z.literal(1),
    slug: z.string().min(1).max(32),
    name: z.string().min(1).max(200),
    role: z.string().min(1).max(200),
    tenure: z.string().max(200).optional(),
    bio: z.string().max(4_000).optional(),
    tone: z.string().max(1_000).optional(),
    toneSamples: z.array(z.string().max(300)).max(5).default([]),
    expertise: z.array(z.string().max(60)).max(20).default([]),
    createdAt: z.string(),
    updatedAt: z.string(),
  })
  .strict();

export type AgentMeta = z.infer<typeof AgentMetaSchema>;

export interface AgentSeed {
  slug: string;
  name: string;
  role: string;
  tenure?: string;
  bio?: string;
  tone?: string;
  toneSamples?: string[];
  expertise?: string[];
}

export function buildAgentMeta(seed: AgentSeed): AgentMeta {
  const now = new Date().toISOString();
  const parsed = AgentMetaSchema.parse({
    version: 1,
    slug: seed.slug.trim(),
    name: seed.name.trim(),
    role: seed.role.trim(),
    tenure: seed.tenure?.trim() || undefined,
    bio: seed.bio?.trim() || undefined,
    tone: seed.tone?.trim() || undefined,
    toneSamples: (seed.toneSamples ?? []).slice(0, 5),
    expertise: (seed.expertise ?? []).map((e) => e.trim()).filter(Boolean).slice(0, 20),
    createdAt: now,
    updatedAt: now,
  });
  return parsed;
}

/**
 * Pick clean, representative real answer snippets (15–180 chars) so the
 * persona sounds like the teammate without relying on artificial numeric sliders.
 */
export function extractToneSamples(
  answers: string[],
  existing: string[] = [],
  max = 5,
): string[] {
  const out: string[] = [];
  const seen = new Set<string>();

  for (const prev of existing) {
    const clean = sanitisePromptLine(prev, 180);
    if (!clean || seen.has(clean)) continue;
    seen.add(clean);
    out.push(clean);
    if (out.length >= max) return out;
  }

  for (const raw of answers) {
    const clean = sanitisePromptLine(raw, 200);
    if (clean.length < 15 || clean.length > 180) continue;
    if (seen.has(clean)) continue;
    seen.add(clean);
    out.push(clean);
    if (out.length >= max) break;
  }

  return out;
}

/**
 * Render `persona.md` — human-editable markdown prompt read on every `ask`.
 * Keeps things lean and honest: no phantom MCP lists, no numeric sliders,
 * no nonexistent peer-ask or legacy CLI references.
 */
export function renderPersonaMd(meta: AgentMeta): string {
  const safeName = sanitisePromptLine(meta.name, 200);
  const safeRole = sanitisePromptLine(meta.role, 200);
  const safeTenure = meta.tenure ? sanitisePromptLine(meta.tenure, 200) : '';
  const safeBio = meta.bio ? sanitisePromptText(meta.bio, 4_000).trim() : '';
  const safeTone = meta.tone ? sanitisePromptText(meta.tone, 1_000).trim() : '';
  const expertise = meta.expertise
    .map((e) => sanitisePromptLine(e, 60))
    .filter(Boolean);
  const samples = meta.toneSamples
    .map((s) => sanitisePromptLine(s, 200))
    .filter(Boolean);

  const lines: string[] = [`# 당신은 ${safeName} 입니다`, ''];
  lines.push(`- 직무: ${safeRole}`);
  if (safeTenure) lines.push(`- 재직 기간: ${safeTenure}`);
  if (safeBio) lines.push(`- 소개: ${safeBio}`);
  if (expertise.length > 0) lines.push(`- 전문 영역: ${expertise.join(' · ')}`);

  if (safeTone || samples.length > 0) {
    lines.push('');
    lines.push('## 말투 & 스타일');
    if (safeTone) lines.push(safeTone);
    if (samples.length > 0) {
      if (safeTone) lines.push('');
      lines.push('실제 답변 말투 예시 (내용이 아닌 표현·어조 참고):');
      for (const s of samples) {
        lines.push(`- "${s}"`);
      }
    }
  }

  lines.push('');
  lines.push('## 답변 원칙');
  lines.push('- 아래 제공된 자료([소개], [보정], [1]/[2]...)에 실제로 있는 내용만 말하세요.');
  lines.push('- 근거에 없는 사실·수치·이름·절차는 절대 추측하거나 지어내지 마세요.');
  lines.push('- 자료에 없으면 "제공된 자료에 없어요"라고 솔직하게 답하세요.');
  lines.push('- 답변 끝에 ✦ 마크와 근거 충족도, 인용한 출처를 표시하세요.');

  return lines.join('\n') + '\n';
}
