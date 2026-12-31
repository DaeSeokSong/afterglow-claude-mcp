import { z } from 'zod';
import { exportBundle, importBundle } from '../bundle.js';
import { sanitisePromptLine } from '../sanitize.js';
import {
  listAgents,
  resolveRoot,
  resolveSafeInputPath,
  resolveSafeOutputPath,
} from '../storage.js';
import { elicitMissing, errorReply, okReply, safe, type ToolReply } from './types.js';

export const SHARE_ACTIONS = ['export', 'import'] as const;
export type ShareAction = (typeof SHARE_ACTIONS)[number];

export const shareShape = {
  action: z.enum(SHARE_ACTIONS).optional().describe('(필수) export | import'),
  agents: z
    .array(z.string().min(1).max(32))
    .max(50)
    .optional()
    .describe('export 시 내보낼 에이전트 slug 배열 (all: true 면 생략 가능).'),
  all: z.boolean().optional().describe('export 시 현재 저장소의 모든 에이전트 내보내기.'),
  path: z
    .string()
    .max(2_000)
    .optional()
    .describe('export 시 출력 폴더(생략 시 ./afterglow-bundle-<날짜>). import 시 번들 또는 에이전트 폴더 경로(필수).'),
  exportedBy: z.string().max(200).optional().describe('export 시 내보낸 사람 이름 (선택).'),
  overwrite: z.boolean().optional().describe('import 시 동일 slug 가 이미 있으면 덮어쓰기 (기본 false).'),
} as const;

export interface ShareArgs {
  action?: ShareAction;
  agents?: string[];
  all?: boolean;
  path?: string;
  exportedBy?: string;
  overwrite?: boolean;
}

export async function runShare(args: ShareArgs): Promise<ToolReply> {
  return safe(async () => {
    const guide = await elicitMissing('afterglow_share', args as Record<string, unknown>, [
      { name: 'action', required: true, label: '동작', enumValues: SHARE_ACTIONS },
    ]);
    if (guide) return guide;

    const { root } = resolveRoot();

    if (args.action === 'export') {
      let slugs = args.agents ?? [];
      if (args.all === true) {
        slugs = (await listAgents(root)).map((a) => a.slug);
      }
      if (slugs.length === 0) {
        return errorReply('export 할 에이전트를 `agents: [...]` 또는 `all: true` 로 지정해 주세요.');
      }
      const dateTag = new Date().toISOString().slice(0, 10);
      const outPathRaw = args.path ?? `./afterglow-bundle-${dateTag}`;
      const resolved = resolveSafeOutputPath(outPathRaw);
      if ('error' in resolved) return errorReply(resolved.error);

      const res = await exportBundle(root, slugs, resolved.path, args.exportedBy);
      const lines: string[] = [
        `✦ 번들 내보내기 완료 (${res.agents.length}명)`,
        `- 폴더: ${res.outputDir}`,
        ...res.agents.map((a) => `- **${a.slug}** (${sanitisePromptLine(a.name, 40)}) · 파일 ${a.fileCount}개 · ${a.folderHash.slice(0, 18)}…`),
      ];
      if (res.skippedSymlinks > 0) {
        lines.push(`- 보안상 심볼릭 링크 ${res.skippedSymlinks}건 제외됨`);
      }
      lines.push('');
      lines.push('폴더를 zip 등으로 묶어 팀원에게 전달하세요. 받는 사람은 `afterglow_share` (action="import", path="...") 로 바로 반입할 수 있습니다.');
      return okReply(lines.join('\n'));
    }

    if (args.action === 'import') {
      if (!args.path) {
        return (await elicitMissing('afterglow_share (import)', args as Record<string, unknown>, [
          { name: 'path', required: true, label: '받은 번들 또는 에이전트 폴더 경로', example: './afterglow-bundle-2026-12-31' },
        ]))!;
      }
      const resolved = await resolveSafeInputPath(args.path);
      if ('error' in resolved) return errorReply(resolved.error);

      const res = await importBundle(root, resolved.path, { overwrite: args.overwrite });
      const lines: string[] = [
        `✦ 번들 반입 완료 (${res.mode === 'bundle' ? 'manifest SHA-256 검증 통과' : '단일 에이전트 폴더'} · ${res.imported.length}명)`,
        ...res.imported.map((a) => `- **${a.slug}** (${sanitisePromptLine(a.name, 40)} · ${sanitisePromptLine(a.role, 40)}) · 파일 ${a.fileCount}개`),
      ];
      if (res.skippedSymlinks > 0) {
        lines.push(`- 보안상 심볼릭 링크 ${res.skippedSymlinks}건 제외됨`);
      }
      if (res.warnings.length > 0) {
        lines.push('');
        lines.push(`⚠ 프롬프트 인젝션 의심 패턴 ${res.warnings.length}건 감지 (ask 시 자동 무력화되지만 내용을 확인해 보세요):`);
        for (const w of res.warnings.slice(0, 10)) lines.push(`- ${w}`);
      }
      lines.push('');
      lines.push(`바로 질문: \`afterglow_ask\` (agent="${res.imported[0]?.slug ?? ''}", question="...")`);
      return okReply(lines.join('\n'));
    }

    return errorReply(`알 수 없는 action: ${String(args.action)}`);
  });
}
