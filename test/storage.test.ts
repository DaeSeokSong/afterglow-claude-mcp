import { promises as fs } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  assertValidSlug,
  deriveInterviewId,
  isValidInterviewId,
  resolveRoot,
  resolveRootForScope,
  resolveSafeInputPath,
} from '../src/storage.js';
import { runAgent } from '../src/tools/agent.js';

let tmpBase: string;
let savedEnvRoot: string | undefined;
let savedCwd: string;

beforeEach(async () => {
  savedEnvRoot = process.env.AFTERGLOW_ROOT;
  savedCwd = process.cwd();
  tmpBase = await fs.mkdtemp(join(tmpdir(), 'ag-storage-'));
  process.env.AFTERGLOW_ROOT = join(tmpBase, 'root');
});

afterEach(async () => {
  process.chdir(savedCwd);
  if (savedEnvRoot === undefined) delete process.env.AFTERGLOW_ROOT;
  else process.env.AFTERGLOW_ROOT = savedEnvRoot;
  await fs.rm(tmpBase, { recursive: true, force: true });
});

describe('resolveRoot', () => {
  it('prefers AFTERGLOW_ROOT env over everything else', async () => {
    const proj = join(tmpBase, 'proj');
    await fs.mkdir(join(proj, '.afterglow'), { recursive: true });
    const envRoot = join(tmpBase, 'custom-env');
    const info = resolveRoot(proj, { AFTERGLOW_ROOT: envRoot });
    expect(info).toEqual({ root: envRoot, source: 'env' });
  });

  it('walks up to nearest project .afterglow/ directory', async () => {
    const proj = join(tmpBase, 'proj');
    const nested = join(proj, 'packages', 'api');
    await fs.mkdir(join(proj, '.afterglow'), { recursive: true });
    await fs.mkdir(nested, { recursive: true });
    const info = resolveRoot(nested, {});
    expect(info).toEqual({ root: join(proj, '.afterglow'), source: 'local' });
  });

  it('ignores ~/.afterglow and falls back to global ~/.claude/afterglow', () => {
    const info = resolveRoot(homedir(), {});
    expect(info.source).toBe('global');
    expect(info.root).toBe(join(homedir(), '.claude', 'afterglow'));
  });

  it('resolveRootForScope honors explicit local scope', () => {
    const proj = join(tmpBase, 'proj');
    const info = resolveRootForScope('local', proj, {});
    expect(info).toEqual({ root: join(proj, '.afterglow'), source: 'local' });
  });
});

describe('interview IDs (unified generation & validation)', () => {
  const topics = [
    'DICOM→NRRD 변환 및 검수 프로세스',
    'API_v2 (legacy) & #3',
    '결제/정산 batch timeout!!',
    '??? → !!!',
    '',
    'Simple topic',
  ];

  it('every derived interview ID passes isValidInterviewId', () => {
    for (const [i, topic] of topics.entries()) {
      const id = deriveInterviewId(i + 1, topic);
      expect(isValidInterviewId(id), `derived id "${id}" from "${topic}" should be valid`).toBe(true);
    }
  });

  it('rejects path-traversal and malformed IDs', () => {
    expect(isValidInterviewId('../001-foo')).toBe(false);
    expect(isValidInterviewId('001/foo')).toBe(false);
    expect(isValidInterviewId('001-foo\\bar')).toBe(false);
    expect(isValidInterviewId('001-')).toBe(false);
    expect(isValidInterviewId('1-abc')).toBe(false);
    expect(isValidInterviewId('001-foo→bar')).toBe(false);
  });
});

describe('slug validation', () => {
  it('accepts valid slugs and rejects invalid ones', () => {
    expect(assertValidSlug('jiyoon')).toBe('jiyoon');
    expect(assertValidSlug('dev-kim-2')).toBe('dev-kim-2');
    expect(() => assertValidSlug('Upper')).toThrow();
    expect(() => assertValidSlug('a/b')).toThrow();
    expect(() => assertValidSlug('-lead')).toThrow();
  });
});

describe('resolveSafeInputPath', () => {
  it('allows regular files outside cwd (like Downloads)', async () => {
    const outsideDir = join(tmpBase, 'downloads');
    const projDir = join(tmpBase, 'project');
    await fs.mkdir(outsideDir, { recursive: true });
    await fs.mkdir(projDir, { recursive: true });
    const f = join(outsideDir, 'notes.md');
    await fs.writeFile(f, 'hello', 'utf8');

    const res = await resolveSafeInputPath(f, projDir);
    expect('path' in res).toBe(true);
  });

  it('blocks sensitive paths and secret filenames', async () => {
    expect('error' in (await resolveSafeInputPath('/etc/passwd'))).toBe(true);
    expect('error' in (await resolveSafeInputPath('~/.ssh/id_rsa'))).toBe(true);
    expect('error' in (await resolveSafeInputPath('~/.aws/credentials'))).toBe(true);
    expect('error' in (await resolveSafeInputPath(join(tmpBase, '.env')))).toBe(true);
    expect('error' in (await resolveSafeInputPath(join(tmpBase, '.env.production')))).toBe(true);
    expect('error' in (await resolveSafeInputPath(join(tmpBase, 'server.pem')))).toBe(true);
    expect('error' in (await resolveSafeInputPath(join(tmpBase, 'private.key')))).toBe(true);
  });

  it('allows safe .env.example template files', async () => {
    const res = await resolveSafeInputPath(join(tmpBase, '.env.example'));
    expect('path' in res).toBe(true);
  });

  it('blocks symlinks pointing to sensitive files', async () => {
    const link = join(tmpBase, 'innocent.txt');
    await fs.symlink('/etc/passwd', link);
    const res = await resolveSafeInputPath(link, tmpBase);
    expect('error' in res).toBe(true);
  });
});

describe('afterglow_agent CRUD', () => {
  it('creates, lists, inspects, updates, and deletes (with confirm gate)', async () => {
    const created = await runAgent({
      action: 'create',
      slug: 'minsu',
      name: '김민수',
      role: '백엔드 엔지니어',
      tone: '간결한 해요체',
      expertise: ['결제', '배치'],
    });
    expect(created.isError).toBeUndefined();
    expect(created.content[0].text).toContain('minsu');

    // No phantom boilerplate in persona.md
    const inspected = await runAgent({ action: 'inspect', slug: 'minsu' });
    expect(inspected.content[0].text).toContain('김민수');
    expect(inspected.content[0].text).not.toContain('peer-ask');
    expect(inspected.content[0].text).not.toContain('add-source');
    expect(inspected.content[0].text).not.toContain('존댓말 80/100');

    const listed = await runAgent({ action: 'list' });
    expect(listed.content[0].text).toContain('minsu');

    const updated = await runAgent({ action: 'update', slug: 'minsu', role: '시니어 백엔드 엔지니어' });
    expect(updated.content[0].text).toContain('role');

    // Delete without confirm refuses deletion safely
    const warn = await runAgent({ action: 'delete', slug: 'minsu' });
    expect(warn.content[0].text).toContain('confirm: true');
    expect((await runAgent({ action: 'list' })).content[0].text).toContain('minsu');

    // Delete with confirm removes agent
    const deleted = await runAgent({ action: 'delete', slug: 'minsu', confirm: true });
    expect(deleted.content[0].text).toContain('삭제 완료');
    expect((await runAgent({ action: 'list' })).content[0].text).not.toContain('**minsu**');
  });

  it('creates project-local agent with scope="local"', async () => {
    const proj = join(tmpBase, 'my-repo');
    await fs.mkdir(proj, { recursive: true });
    process.chdir(proj);
    delete process.env.AFTERGLOW_ROOT;

    const created = await runAgent({
      action: 'create',
      slug: 'local-dev',
      name: '로컬팀원',
      role: '개발자',
      scope: 'local',
    });
    expect(created.isError).toBeUndefined();
    expect(created.content[0].text).toContain('.afterglow');
    const stat = await fs.stat(join(proj, '.afterglow', 'agents', 'local-dev', 'agent.json'));
    expect(stat.isFile()).toBe(true);
  });
});
