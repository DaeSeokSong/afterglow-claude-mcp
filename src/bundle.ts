import { createHash } from 'node:crypto';
import { promises as fs } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { z } from 'zod';
import { AgentMetaSchema } from './persona.js';
import { scanForInjection } from './sanitize.js';
import {
  agentDir,
  agentExists,
  agentsDir,
  assertValidSlug,
  atomicWriteFile,
  readAgentMeta,
} from './storage.js';

export const BUNDLE_FORMAT = 'afterglow-bundle' as const;
export const SERVER_VERSION = '1.0.0';

export const BundleAgentSchema = z
  .object({
    slug: z.string(),
    name: z.string(),
    role: z.string(),
    folderHash: z.string(),
    fileCount: z.number().int().nonnegative(),
  })
  .strict();

export const BundleManifestSchema = z
  .object({
    format: z.literal(BUNDLE_FORMAT),
    version: z.literal(1),
    exportedAt: z.string(),
    exportedBy: z.string().optional(),
    sourceVersion: z.string(),
    agents: z.array(BundleAgentSchema).min(1),
  })
  .strict();

export type BundleManifest = z.infer<typeof BundleManifestSchema>;

const TEXT_SCAN_EXT_RE = /\.(?:md|txt|json|jsonl|csv)$/i;
const MAX_SCAN_BYTES = 1024 * 1024;

interface WalkedFile {
  abs: string;
  rel: string;
}

async function walkRegularFiles(dir: string): Promise<WalkedFile[]> {
  const out: WalkedFile[] = [];
  async function recurse(cur: string): Promise<void> {
    let entries: { name: string; isDirectory(): boolean; isFile(): boolean; isSymbolicLink(): boolean }[];
    try {
      entries = (await fs.readdir(cur, { withFileTypes: true })) as unknown as typeof entries;
    } catch {
      return;
    }
    for (const e of entries) {
      if (e.name.startsWith('.') && e.name.endsWith('.tmp')) continue;
      if (e.isSymbolicLink()) continue;
      const abs = join(cur, e.name);
      if (e.isDirectory()) await recurse(abs);
      else if (e.isFile()) {
        out.push({ abs, rel: relative(dir, abs).split(sep).join('/') });
      }
    }
  }
  await recurse(dir);
  out.sort((a, b) => (a.rel < b.rel ? -1 : a.rel > b.rel ? 1 : 0));
  return out;
}

export async function hashFolder(dir: string): Promise<{ hash: string; fileCount: number }> {
  const files = await walkRegularFiles(dir);
  const h = createHash('sha256');
  for (const f of files) {
    const bytes = await fs.readFile(f.abs);
    h.update(f.rel);
    h.update('\0');
    h.update(bytes);
    h.update('\0');
  }
  return { hash: 'sha256:' + h.digest('hex'), fileCount: files.length };
}

async function copyTreeNoSymlinks(src: string, dest: string): Promise<number> {
  await fs.mkdir(dest, { recursive: true });
  let skippedSymlinks = 0;
  let entries: { name: string; isDirectory(): boolean; isFile(): boolean; isSymbolicLink(): boolean }[];
  try {
    entries = (await fs.readdir(src, { withFileTypes: true })) as unknown as typeof entries;
  } catch {
    return 0;
  }
  for (const e of entries) {
    if (e.name.startsWith('.') && e.name.endsWith('.tmp')) continue;
    const from = join(src, e.name);
    const to = join(dest, e.name);
    if (e.isSymbolicLink()) {
      skippedSymlinks++;
      continue;
    }
    if (e.isDirectory()) {
      skippedSymlinks += await copyTreeNoSymlinks(from, to);
    } else if (e.isFile()) {
      await fs.copyFile(from, to);
    }
  }
  return skippedSymlinks;
}

async function scanFolderForInjections(dir: string): Promise<string[]> {
  const warnings: string[] = [];
  const files = await walkRegularFiles(dir);
  for (const f of files) {
    if (!TEXT_SCAN_EXT_RE.test(f.rel)) continue;
    try {
      const stat = await fs.stat(f.abs);
      if (stat.size > MAX_SCAN_BYTES) continue;
      const text = await fs.readFile(f.abs, 'utf8');
      for (const hit of scanForInjection(text)) {
        warnings.push(`${f.rel} → ${hit}`);
      }
    } catch {
      // Ignore unreadable files during advisory scan.
    }
  }
  return warnings;
}

export interface ExportBundleResult {
  outputDir: string;
  agents: Array<{ slug: string; name: string; fileCount: number; folderHash: string }>;
  skippedSymlinks: number;
}

export async function exportBundle(
  root: string,
  slugs: string[],
  outputDir: string,
  exportedBy?: string,
): Promise<ExportBundleResult> {
  if (slugs.length === 0) {
    throw new Error('내보낼 에이전트가 없습니다.');
  }

  const bundleAgentsDir = join(outputDir, 'agents');
  await fs.mkdir(bundleAgentsDir, { recursive: true });

  const manifestAgents: BundleManifest['agents'] = [];
  let totalSkippedSymlinks = 0;

  for (const rawSlug of slugs) {
    const slug = assertValidSlug(rawSlug);
    if (!(await agentExists(root, slug))) {
      throw new Error(`에이전트 "${slug}" 를 찾을 수 없습니다.`);
    }
    const meta = await readAgentMeta(root, slug);
    const dest = join(bundleAgentsDir, slug);
    await fs.rm(dest, { recursive: true, force: true });
    totalSkippedSymlinks += await copyTreeNoSymlinks(agentDir(root, slug), dest);
    const { hash, fileCount } = await hashFolder(dest);
    manifestAgents.push({
      slug: meta.slug,
      name: meta.name,
      role: meta.role,
      folderHash: hash,
      fileCount,
    });
  }

  const manifest: BundleManifest = {
    format: BUNDLE_FORMAT,
    version: 1,
    exportedAt: new Date().toISOString(),
    exportedBy: exportedBy?.trim() || undefined,
    sourceVersion: SERVER_VERSION,
    agents: manifestAgents,
  };

  await atomicWriteFile(join(outputDir, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n');

  return {
    outputDir,
    agents: manifestAgents,
    skippedSymlinks: totalSkippedSymlinks,
  };
}

export interface ImportBundleResult {
  mode: 'bundle' | 'bare-folder';
  imported: Array<{ slug: string; name: string; role: string; fileCount: number }>;
  warnings: string[];
  skippedSymlinks: number;
}

async function exists(p: string): Promise<boolean> {
  try {
    await fs.access(p);
    return true;
  } catch {
    return false;
  }
}

export async function importBundle(
  root: string,
  inputDir: string,
  opts: { overwrite?: boolean } = {},
): Promise<ImportBundleResult> {
  const overwrite = opts.overwrite === true;
  const manifestPath = join(inputDir, 'manifest.json');
  const bareMetaPath = join(inputDir, 'agent.json');

  const warnings: string[] = [];
  const imported: ImportBundleResult['imported'] = [];
  let totalSkippedSymlinks = 0;

  if (await exists(manifestPath)) {
    const raw = await fs.readFile(manifestPath, 'utf8');
    let parsedJson: unknown;
    try {
      parsedJson = JSON.parse(raw);
    } catch {
      throw new Error('manifest.json 파싱에 실패했습니다.');
    }
    const manifest = BundleManifestSchema.parse(parsedJson);

    // Pre-validate every agent before mutating root.
    const verified: Array<{ src: string; slug: string; name: string; role: string; fileCount: number }> = [];
    for (const entry of manifest.agents) {
      const slug = assertValidSlug(entry.slug);
      const src = join(inputDir, 'agents', slug);
      if (!(await exists(join(src, 'agent.json')))) {
        throw new Error(`번들 내 에이전트 폴더(agents/${slug}/agent.json)가 없습니다.`);
      }
      const { hash, fileCount } = await hashFolder(src);
      if (hash !== entry.folderHash) {
        throw new Error(
          `무결성 검증 실패 (${slug}): 폴더 해시가 manifest.json 과 다릅니다. 파일이 변조되었거나 손상되었습니다.`,
        );
      }
      const meta = AgentMetaSchema.parse(JSON.parse(await fs.readFile(join(src, 'agent.json'), 'utf8')));
      if (meta.slug !== slug) {
        throw new Error(`번들 slug 불일치: manifest=${slug}, agent.json=${meta.slug}`);
      }
      if (!overwrite && (await agentExists(root, slug))) {
        throw new Error(
          `에이전트 "${slug}" 가 이미 존재합니다. 덮어쓰려면 overwrite: true 를 지정하세요.`,
        );
      }
      verified.push({ src, slug, name: meta.name, role: meta.role, fileCount });
    }

    await fs.mkdir(agentsDir(root), { recursive: true });
    for (const v of verified) {
      const dest = agentDir(root, v.slug);
      const warns = await scanFolderForInjections(v.src);
      warnings.push(...warns.map((w) => `[${v.slug}] ${w}`));
      await fs.rm(dest, { recursive: true, force: true });
      totalSkippedSymlinks += await copyTreeNoSymlinks(v.src, dest);
      imported.push({ slug: v.slug, name: v.name, role: v.role, fileCount: v.fileCount });
    }

    return { mode: 'bundle', imported, warnings, skippedSymlinks: totalSkippedSymlinks };
  }

  if (await exists(bareMetaPath)) {
    const rawMeta = await fs.readFile(bareMetaPath, 'utf8');
    const meta = AgentMetaSchema.parse(JSON.parse(rawMeta));
    const slug = assertValidSlug(meta.slug);
    if (!overwrite && (await agentExists(root, slug))) {
      throw new Error(
        `에이전트 "${slug}" 가 이미 존재합니다. 덮어쓰려면 overwrite: true 를 지정하세요.`,
      );
    }
    const { fileCount } = await hashFolder(inputDir);
    const warns = await scanFolderForInjections(inputDir);
    warnings.push(...warns.map((w) => `[${slug}] ${w}`));

    await fs.mkdir(agentsDir(root), { recursive: true });
    const dest = agentDir(root, slug);
    await fs.rm(dest, { recursive: true, force: true });
    totalSkippedSymlinks += await copyTreeNoSymlinks(inputDir, dest);
    imported.push({ slug, name: meta.name, role: meta.role, fileCount });

    return { mode: 'bare-folder', imported, warnings, skippedSymlinks: totalSkippedSymlinks };
  }

  throw new Error(
    `유효한 Afterglow 번들 또는 에이전트 폴더가 아닙니다 (${inputDir}). manifest.json 또는 agent.json 이 필요합니다.`,
  );
}
