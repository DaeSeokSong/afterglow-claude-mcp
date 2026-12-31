import { existsSync, promises as fs, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, isAbsolute, join, resolve, sep } from 'node:path';
import { AgentMetaSchema, type AgentMeta } from './persona.js';

export type RootSource = 'env' | 'local' | 'global';
export type RootScope = 'auto' | 'local' | 'global';

export interface RootInfo {
  root: string;
  source: RootSource;
}

export interface HistoryEntry {
  ts: string;
  event: string;
  detail: string;
}

/* --------------------------------------------------------------- */
/* Root resolution (AFTERGLOW_ROOT > nearest .afterglow > global)  */
/* --------------------------------------------------------------- */

export function resolveRoot(
  cwd: string = process.cwd(),
  env: NodeJS.ProcessEnv = process.env,
): RootInfo {
  const fromEnv = env.AFTERGLOW_ROOT?.trim();
  if (fromEnv) {
    return { root: resolve(fromEnv), source: 'env' };
  }

  const home = resolve(homedir());
  let dir = resolve(cwd);
  while (true) {
    if (dir !== home) {
      const candidate = join(dir, '.afterglow');
      try {
        if (existsSync(candidate) && statSync(candidate).isDirectory()) {
          return { root: candidate, source: 'local' };
        }
      } catch {
        // Ignore unreadable parent dirs and keep walking up.
      }
    }
    const parent = dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }

  return { root: join(home, '.claude', 'afterglow'), source: 'global' };
}

export function resolveRootForScope(
  scope: RootScope = 'auto',
  cwd: string = process.cwd(),
  env: NodeJS.ProcessEnv = process.env,
): RootInfo {
  if (scope === 'local') {
    return { root: join(resolve(cwd), '.afterglow'), source: 'local' };
  }
  if (scope === 'global') {
    return { root: join(resolve(homedir()), '.claude', 'afterglow'), source: 'global' };
  }
  return resolveRoot(cwd, env);
}

/* --------------------------------------------------------------- */
/* Slug & interview ID helpers (single source of truth)            */
/* --------------------------------------------------------------- */

const SLUG_RE = /^[a-z0-9][a-z0-9-]{0,31}$/;
const INTERVIEW_ID_RE = /^[0-9]{3}(?:-[\p{L}\p{N}]+(?:-[\p{L}\p{N}]+)*)?$/u;

export function isValidSlug(slug: string): boolean {
  return SLUG_RE.test(slug);
}

export function assertValidSlug(slug: string): string {
  const trimmed = String(slug ?? '').trim();
  if (!isValidSlug(trimmed)) {
    throw new Error(
      `유효하지 않은 에이전트 slug "${trimmed}" 입니다. 영문 소문자·숫자·하이픈만 1~32자로 입력하세요 (예: jiyoon, dev-kim).`,
    );
  }
  return trimmed;
}

export function slugifyAscii(input: string, fallback = 'agent'): string {
  const s = String(input ?? '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 32)
    .replace(/-+$/g, '');
  return s && isValidSlug(s) ? s : fallback;
}

export function deriveInterviewId(ordinal: number, topic: string): string {
  const padded = String(Math.max(1, Math.floor(ordinal))).padStart(3, '0');
  const slugPart = String(topic ?? '')
    .normalize('NFC')
    .replace(/[^\p{L}\p{N}]+/gu, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48)
    .replace(/-+$/g, '');
  return slugPart ? `${padded}-${slugPart}` : padded;
}

export function isValidInterviewId(id: string): boolean {
  if (!id || id.length > 64 || id.includes('\0')) return false;
  if (id.includes('..') || id.includes('/') || id.includes('\\')) return false;
  return INTERVIEW_ID_RE.test(id);
}

export function safeFileStem(title: string, fallback = 'note'): string {
  const cleaned = String(title ?? '')
    .normalize('NFC')
    .replace(/\0/g, '')
    .replace(/[^\p{L}\p{N}._-]+/gu, '-')
    .replace(/^\.+|\.+$/g, '')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80);
  return cleaned || fallback;
}

/* --------------------------------------------------------------- */
/* Safe path guards (allow ~/Downloads, block secrets & sys dirs)  */
/* --------------------------------------------------------------- */

function expandHome(input: string): string {
  if (input === '~') return homedir();
  if (input.startsWith('~/') || input.startsWith('~\\')) {
    return join(homedir(), input.slice(2));
  }
  return input;
}

function isInside(target: string, base: string): boolean {
  const t = resolve(target);
  const b = resolve(base);
  return t === b || t.startsWith(b + sep);
}

const SENSITIVE_HOME_ENTRIES = [
  '.ssh',
  '.aws',
  '.gnupg',
  '.kube',
  '.docker',
  '.npmrc',
  '.netrc',
  '.git-credentials',
  join('.config', 'gh'),
];

const SYSTEM_BLOCKED_INPUT = ['/etc', '/proc', '/sys', '/root'];
const SYSTEM_BLOCKED_OUTPUT = ['/etc', '/usr', '/bin', '/sbin', '/proc', '/sys', '/root'];

const SECRET_BASENAME_RE = /^(?:\.env(?:\.(?!example$|sample$|template$).*)?|id_rsa(?:\..*)?|id_ed25519(?:\..*)?|credentials\.json|secrets\.json|secrets\.ya?ml)$/i;
const SECRET_EXT_RE = /\.(?:pem|key|p12|pfx)$/i;

function isBlockedSecretPath(candidate: string, isOutput: boolean): string | null {
  const norm = resolve(candidate);
  const home = resolve(homedir());

  const sysList = isOutput ? SYSTEM_BLOCKED_OUTPUT : SYSTEM_BLOCKED_INPUT;
  for (const sysDir of sysList) {
    if (isInside(norm, sysDir)) {
      return `시스템 보호 경로(${sysDir})에는 접근할 수 없어요.`;
    }
  }

  for (const entry of SENSITIVE_HOME_ENTRIES) {
    const full = join(home, entry);
    if (isInside(norm, full)) {
      return `보안상 민감한 경로(~/${entry.replace(/\\/g, '/')})에는 접근할 수 없어요.`;
    }
  }

  if (!isOutput) {
    const name = basename(norm);
    if (SECRET_BASENAME_RE.test(name) || SECRET_EXT_RE.test(name)) {
      return `보안상 민감한 파일(${name})은 읽을 수 없어요.`;
    }
  }

  return null;
}

export async function resolveSafeInputPath(
  inputPath: string,
  cwd: string = process.cwd(),
): Promise<{ path: string } | { error: string }> {
  if (!inputPath || inputPath.includes('\0')) {
    return { error: '경로가 비어 있거나 유효하지 않습니다.' };
  }
  const expanded = expandHome(inputPath.trim());
  const abs = isAbsolute(expanded) ? resolve(expanded) : resolve(cwd, expanded);

  const rawBlock = isBlockedSecretPath(abs, false);
  if (rawBlock) return { error: rawBlock };

  // Also resolve symlinks if the path exists so symlinks cannot bypass guards.
  let finalPath = abs;
  try {
    finalPath = await fs.realpath(abs);
    const realBlock = isBlockedSecretPath(finalPath, false);
    if (realBlock) return { error: realBlock };
  } catch {
    // Non-existent path: return the resolved path so caller gives a clear ENOENT error.
  }

  return { path: finalPath };
}

export function resolveSafeOutputPath(
  outputPath: string,
  cwd: string = process.cwd(),
): { path: string } | { error: string } {
  if (!outputPath || outputPath.includes('\0')) {
    return { error: '출력 경로가 비어 있거나 유효하지 않습니다.' };
  }
  const expanded = expandHome(outputPath.trim());
  const abs = isAbsolute(expanded) ? resolve(expanded) : resolve(cwd, expanded);

  const block = isBlockedSecretPath(abs, true);
  if (block) return { error: block };

  return { path: abs };
}

/* --------------------------------------------------------------- */
/* Directory layout helpers                                        */
/* --------------------------------------------------------------- */

export const agentsDir = (root: string) => join(root, 'agents');
export const agentDir = (root: string, slug: string) => join(agentsDir(root), slug);
export const agentMetaPath = (root: string, slug: string) => join(agentDir(root, slug), 'agent.json');
export const personaMdPath = (root: string, slug: string) => join(agentDir(root, slug), 'persona.md');
export const knowledgeDir = (root: string, slug: string) => join(agentDir(root, slug), 'knowledge');
export const knowledgeNotesDir = (root: string, slug: string) => join(knowledgeDir(root, slug), 'notes');
export const knowledgeInterviewsDir = (root: string, slug: string) => join(knowledgeDir(root, slug), 'interviews');
export const knowledgeCorrectionsDir = (root: string, slug: string) => join(knowledgeDir(root, slug), 'corrections');
export const interviewsRawDir = (root: string, slug: string) => join(agentDir(root, slug), 'interviews');
export const historyPath = (root: string, slug: string) => join(agentDir(root, slug), 'history.jsonl');

/* --------------------------------------------------------------- */
/* Atomic write & Agent CRUD                                       */
/* --------------------------------------------------------------- */

export async function atomicWriteFile(filePath: string, content: string): Promise<void> {
  const dir = dirname(filePath);
  await fs.mkdir(dir, { recursive: true });
  const tmp = join(dir, `.${basename(filePath)}.${process.pid}.${Date.now()}.tmp`);
  try {
    await fs.writeFile(tmp, content, 'utf8');
    await fs.rename(tmp, filePath);
  } catch (err) {
    await fs.unlink(tmp).catch(() => {});
    throw err;
  }
}

export async function createAgentDirs(root: string, slug: string): Promise<void> {
  await Promise.all([
    fs.mkdir(knowledgeNotesDir(root, slug), { recursive: true }),
    fs.mkdir(knowledgeInterviewsDir(root, slug), { recursive: true }),
    fs.mkdir(knowledgeCorrectionsDir(root, slug), { recursive: true }),
    fs.mkdir(interviewsRawDir(root, slug), { recursive: true }),
  ]);
}

export async function agentExists(root: string, slug: string): Promise<boolean> {
  if (!isValidSlug(slug)) return false;
  try {
    await fs.access(agentMetaPath(root, slug));
    return true;
  } catch {
    return false;
  }
}

export async function readAgentMeta(root: string, slug: string): Promise<AgentMeta> {
  const raw = await fs.readFile(agentMetaPath(root, slug), 'utf8');
  return AgentMetaSchema.parse(JSON.parse(raw));
}

export async function writeAgentMeta(root: string, meta: AgentMeta): Promise<void> {
  const validated = AgentMetaSchema.parse(meta);
  await atomicWriteFile(agentMetaPath(root, validated.slug), JSON.stringify(validated, null, 2) + '\n');
}

export async function readPersonaMd(root: string, slug: string): Promise<string> {
  return fs.readFile(personaMdPath(root, slug), 'utf8');
}

export async function writePersonaMd(root: string, slug: string, md: string): Promise<void> {
  await atomicWriteFile(personaMdPath(root, slug), md);
}

export async function listAgents(root: string): Promise<AgentMeta[]> {
  const dir = agentsDir(root);
  let entries: { name: string; isDirectory(): boolean }[];
  try {
    entries = (await fs.readdir(dir, { withFileTypes: true })) as unknown as typeof entries;
  } catch {
    return [];
  }
  const agents: AgentMeta[] = [];
  for (const e of entries) {
    if (!e.isDirectory() || !isValidSlug(e.name)) continue;
    try {
      agents.push(await readAgentMeta(root, e.name));
    } catch {
      // Skip malformed agent directories instead of breaking listing.
    }
  }
  agents.sort((a, b) => a.slug.localeCompare(b.slug));
  return agents;
}

export async function deleteAgent(root: string, slug: string): Promise<void> {
  assertValidSlug(slug);
  await fs.rm(agentDir(root, slug), { recursive: true, force: true });
}

export async function appendHistory(
  root: string,
  slug: string,
  event: string,
  detail: string,
): Promise<void> {
  const line = JSON.stringify({ ts: new Date().toISOString(), event, detail }) + '\n';
  await fs.mkdir(agentDir(root, slug), { recursive: true });
  await fs.appendFile(historyPath(root, slug), line, 'utf8');
}

export async function readHistory(
  root: string,
  slug: string,
  limit = 20,
): Promise<HistoryEntry[]> {
  let raw: string;
  try {
    raw = await fs.readFile(historyPath(root, slug), 'utf8');
  } catch {
    return [];
  }
  const lines = raw.split('\n').filter((l) => l.trim().length > 0);
  const tail = lines.slice(-Math.max(1, limit));
  const out: HistoryEntry[] = [];
  for (const line of tail) {
    try {
      const obj = JSON.parse(line) as HistoryEntry;
      if (obj && typeof obj.ts === 'string' && typeof obj.event === 'string') {
        out.push({ ts: obj.ts, event: obj.event, detail: String(obj.detail ?? '') });
      }
    } catch {
      // Ignore corrupt line.
    }
  }
  return out;
}

export async function nextInterviewOrdinal(root: string, slug: string): Promise<number> {
  let max = 0;
  for (const dir of [interviewsRawDir(root, slug), knowledgeInterviewsDir(root, slug)]) {
    try {
      const names = await fs.readdir(dir);
      for (const name of names) {
        const m = name.match(/^(\d{3})(?:[-.]|$)/);
        if (m) {
          const n = Number(m[1]);
          if (n > max) max = n;
        }
      }
    } catch {
      // Dir may not exist yet.
    }
  }
  return max + 1;
}

export async function countFilesInDir(dir: string): Promise<number> {
  let count = 0;
  async function walk(cur: string): Promise<void> {
    let entries: { name: string; isDirectory(): boolean; isFile(): boolean }[];
    try {
      entries = (await fs.readdir(cur, { withFileTypes: true })) as unknown as typeof entries;
    } catch {
      return;
    }
    for (const e of entries) {
      if (e.name.startsWith('.')) continue;
      const full = join(cur, e.name);
      if (e.isDirectory()) await walk(full);
      else if (e.isFile()) count++;
    }
  }
  await walk(dir);
  return count;
}

export async function listRelativeFiles(dir: string): Promise<string[]> {
  const out: string[] = [];
  async function walk(cur: string, prefix: string): Promise<void> {
    let entries: { name: string; isDirectory(): boolean; isFile(): boolean }[];
    try {
      entries = (await fs.readdir(cur, { withFileTypes: true })) as unknown as typeof entries;
    } catch {
      return;
    }
    for (const e of entries) {
      if (e.name.startsWith('.')) continue;
      const rel = prefix ? `${prefix}/${e.name}` : e.name;
      const full = join(cur, e.name);
      if (e.isDirectory()) await walk(full, rel);
      else if (e.isFile()) out.push(rel);
    }
  }
  await walk(dir, '');
  out.sort();
  return out;
}
