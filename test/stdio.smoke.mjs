#!/usr/bin/env node
/**
 * End-to-end smoke test over real MCP stdio transport for Afterglow v1.0.0.
 */
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const testDir = dirname(fileURLToPath(import.meta.url));
const repoDir = join(testDir, '..');
const entry = join(repoDir, 'dist', 'index.js');
const fixturePath = join(testDir, 'fixtures', 'sample-interview-v1.json');

// 1. CLI flags
const ver = execFileSync(process.execPath, [entry, '--version'], { encoding: 'utf8' }).trim();
assert.equal(ver, '1.0.0', `--version should be 1.0.0, got ${ver}`);
const help = execFileSync(process.execPath, [entry, '--help'], { encoding: 'utf8' });
assert.ok(help.includes('afterglow-claude-mcp'), '--help should reference new repo URL');
console.log('  cli flags          : --version 1.0.0 · --help URL  OK');

async function startClient(extraEnv = {}, cwd = repoDir) {
  const child = spawn(process.execPath, [entry], {
    stdio: ['pipe', 'pipe', 'inherit'],
    env: { ...process.env, ...extraEnv },
    cwd,
  });
  const pending = new Map();
  let buf = '';
  let nextId = 0;

  child.stdout.on('data', (chunk) => {
    buf += chunk.toString('utf8');
    let idx;
    while ((idx = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, idx).trim();
      buf = buf.slice(idx + 1);
      if (!line) continue;
      try {
        const msg = JSON.parse(line);
        if (typeof msg.id === 'number' && pending.has(msg.id)) {
          pending.get(msg.id)(msg);
          pending.delete(msg.id);
        }
      } catch {
        // ignore non-JSON noise
      }
    }
  });

  const rpc = (method, params = {}) =>
    new Promise((resolve) => {
      const id = ++nextId;
      pending.set(id, resolve);
      child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
    });

  const notify = (method, params = {}) => {
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method, params }) + '\n');
  };

  await rpc('initialize', {
    protocolVersion: '2024-11-05',
    capabilities: {},
    clientInfo: { name: 'stdio-smoke', version: '1.0.0' },
  });
  notify('notifications/initialized');

  const callTool = async (name, args = {}) => {
    const res = await rpc('tools/call', { name, arguments: args });
    assert.ok(!res.error, `tools/call ${name} RPC error: ${JSON.stringify(res.error)}`);
    const text = (res.result?.content ?? []).map((c) => c.text).join('\n');
    return { text, isError: Boolean(res.result?.isError) };
  };

  return { rpc, callTool, close: () => child.kill() };
}

const tmpRoot = await mkdtemp(join(tmpdir(), 'afterglow-v1-stdio-'));
const rootA = join(tmpRoot, 'root-a');
const rootB = join(tmpRoot, 'root-b');

try {
  // 2. Full toolset (7 tools + 7 prompts + annotations + happy path)
  const client = await startClient({ AFTERGLOW_ROOT: rootA }, tmpRoot);
  try {
    const toolsRes = await client.rpc('tools/list');
    const tools = toolsRes.result.tools;
    assert.equal(tools.length, 7, `expected 7 tools, got ${tools.map((t) => t.name).join(',')}`);
    const byName = new Map(tools.map((t) => [t.name, t]));
    assert.equal(byName.get('afterglow_guide').annotations.readOnlyHint, true);
    assert.equal(byName.get('afterglow_ask').annotations.readOnlyHint, true);
    assert.equal(byName.get('afterglow_agent').annotations.destructiveHint, true);
    assert.equal(byName.get('afterglow_learn').annotations.openWorldHint, true);

    const promptsRes = await client.rpc('prompts/list');
    assert.equal(promptsRes.result.prompts.length, 7, 'expected 7 prompts');
    console.log('  tools & prompts    : 7 tools (annotations verified) + 7 prompts  OK');

    // Empty guide
    const g0 = await client.callTool('afterglow_guide');
    assert.ok(g0.text.includes('Afterglow v1.0'));

    // Create + learn (note + correction)
    const cr = await client.callTool('afterglow_agent', {
      action: 'create',
      slug: 'jihyun',
      name: '박지현',
      role: '플랫폼 엔지니어',
    });
    assert.ok(!cr.isError, cr.text);

    const ln = await client.callTool('afterglow_learn', {
      agent: 'jihyun',
      title: '배포 체크리스트',
      text: 'ArgoCD 블루그린 배포 전 readiness probe를 확인합니다.',
    });
    assert.ok(!ln.isError, ln.text);

    const lc = await client.callTool('afterglow_learn', {
      agent: 'jihyun',
      kind: 'correction',
      title: '롤백 기준 보정',
      text: '5xx 에러율이 2%를 넘으면 즉시 직전 태그로 롤백합니다.',
    });
    assert.ok(!lc.isError, lc.text);

    // Interview sheet + one-step import
    const sh = await client.callTool('afterglow_interview_sheet', {
      agent: 'minsu',
      topic: 'DICOM→NRRD 테스트',
      questions: [{ title: '사전 체크', body: '`parse.py` 전에 뭘 보나요?' }],
      outputPath: join(tmpRoot, 'sheet.html'),
    });
    assert.ok(!sh.isError, sh.text);

    const imp = await client.callTool('afterglow_interview_import', { path: fixturePath });
    assert.ok(!imp.isError, imp.text);
    assert.ok(imp.text.includes('에이전트 생성'));

    // Completions (slug, comma multi-slug, action)
    const compSlug = await client.rpc('completion/complete', {
      ref: { type: 'ref/prompt', name: 'ask' },
      argument: { name: 'agent', value: 'mi' },
    });
    assert.ok(compSlug.result.completion.values.includes('minsu'), 'slug completion failed');

    const compMulti = await client.rpc('completion/complete', {
      ref: { type: 'ref/prompt', name: 'ask' },
      argument: { name: 'agent', value: 'jihyun,mi' },
    });
    assert.ok(compMulti.result.completion.values.includes('jihyun,minsu'), 'multi-slug completion failed');

    const compAction = await client.rpc('completion/complete', {
      ref: { type: 'ref/prompt', name: 'agent' },
      argument: { name: 'action', value: 'cr' },
    });
    assert.ok(compAction.result.completion.values.includes('create'), 'action completion failed');
    console.log('  completions        : slug("mi") · multi("jihyun,mi") · action("cr")  OK');

    // Ask (single grounded, refusal, joint)
    const ask1 = await client.callTool('afterglow_ask', {
      agent: 'minsu',
      question: 'vis_align 정렬 이상은 어떻게 판단해?',
    });
    assert.ok(ask1.text.includes('근거 충분'), ask1.text);

    const ask2 = await client.callTool('afterglow_ask', {
      agent: 'minsu',
      question: 'PostgreSQL 샤딩은 어떻게 설정했어?',
    });
    assert.ok(ask2.text.includes('근거 없음'), ask2.text);

    const askJ = await client.callTool('afterglow_ask', {
      agents: ['minsu', 'jihyun'],
      question: 'ArgoCD 블루그린 배포',
    });
    assert.ok(askJ.text.includes('합동 질문 컨텍스트 · 2명'), askJ.text);
    assert.ok(askJ.text.includes('[jihyun:1]'), askJ.text);

    // Export bundle
    const bundleDir = join(tmpRoot, 'exported-bundle');
    const ex = await client.callTool('afterglow_share', {
      action: 'export',
      all: true,
      path: bundleDir,
    });
    assert.ok(!ex.isError, ex.text);
    console.log('  full workflow      : guide · agent · learn · sheet · import · ask(single/refuse/joint) · export  OK');

    // Import into second root
    const clientB = await startClient({ AFTERGLOW_ROOT: rootB }, tmpRoot);
    try {
      const im = await clientB.callTool('afterglow_share', { action: 'import', path: bundleDir });
      assert.ok(!im.isError, im.text);
      assert.ok(im.text.includes('SHA-256 검증 통과'), im.text);
      const askB = await clientB.callTool('afterglow_ask', {
        agent: 'jihyun',
        question: '5xx 에러율 롤백 기준은?',
      });
      assert.ok(askB.text.includes('[근거 B] 사용자 보정'), askB.text);
    } finally {
      clientB.close();
    }
    console.log('  share roundtrip    : import into root-b + correction query  OK');
  } finally {
    client.close();
  }

  // 3. Core toolset (4 tools + 4 prompts)
  const coreClient = await startClient({ AFTERGLOW_ROOT: rootA, AFTERGLOW_TOOLSETS: 'core' }, tmpRoot);
  try {
    const tRes = await coreClient.rpc('tools/list');
    assert.equal(tRes.result.tools.length, 4, 'core mode should expose 4 tools');
    const pRes = await coreClient.rpc('prompts/list');
    assert.equal(pRes.result.prompts.length, 4, 'core mode should expose 4 prompts');
    console.log('  toolsets=core      : 4 tools + 4 prompts  OK');
  } finally {
    coreClient.close();
  }
} finally {
  await rm(tmpRoot, { recursive: true, force: true });
}
