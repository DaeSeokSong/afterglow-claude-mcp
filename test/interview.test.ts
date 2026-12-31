import { promises as fs } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { readAgentMeta } from '../src/storage.js';
import { runInterviewImport, runInterviewSheet } from '../src/tools/interview.js';

let tmpBase: string;
let savedEnvRoot: string | undefined;
const fixturePath = join(process.cwd(), 'test', 'fixtures', 'sample-interview-v1.json');

beforeEach(async () => {
  savedEnvRoot = process.env.AFTERGLOW_ROOT;
  tmpBase = await fs.mkdtemp(join(tmpdir(), 'ag-interview-'));
  process.env.AFTERGLOW_ROOT = join(tmpBase, 'root');
});

afterEach(async () => {
  if (savedEnvRoot === undefined) delete process.env.AFTERGLOW_ROOT;
  else process.env.AFTERGLOW_ROOT = savedEnvRoot;
  await fs.rm(tmpBase, { recursive: true, force: true });
});

describe('afterglow_interview_sheet', () => {
  it('generates standalone HTML with Korean/arrow topic, inline code, extra notes, and XSS escaping', async () => {
    const outHtml = join(tmpBase, 'sheet.html');
    const res = await runInterviewSheet({
      agent: 'minsu',
      topic: 'DICOM→NRRD 변환 및 검수 프로세스',
      interviewee: '김민수',
      role: '데이터 검수',
      interviewer: '박지현',
      outputPath: outHtml,
      questions: [
        {
          title: 'parse.py 실행 전 확인 사항',
          body: '실행 전 `parse.py` 와 `</script><script>alert(1)</script>` 처리를 알려주세요.\n두 번째 줄.',
          context: 'scripts/parse.py',
        },
      ],
    });

    expect(res.isError).toBeUndefined();
    expect(res.content[0].text).toContain('001-DICOM-NRRD');

    const html = await fs.readFile(outHtml, 'utf8');
    expect(html).toContain('<code>parse.py</code>');
    expect(html).toContain('질문에 없지만 꼭 알아야 할 것 (자유 메모)');
    expect(html).toContain('임시 저장');
    expect(html).toContain('불러오기');
    expect(html).toContain('답변 완료 · JSON 저장');
    // Must never contain raw </script><script> injection inside HTML or JSON
    expect(html).not.toContain('</script><script>alert(1)</script>');
    expect(html).not.toContain('https://');
  });
});

describe('afterglow_interview_import', () => {
  it('imports v1.0 JSON in one step: auto-creates agent, writes RAG markdown, extracts tone samples, reports gaps', async () => {
    const res = await runInterviewImport({ path: fixturePath });
    expect(res.isError).toBeUndefined();
    const txt = res.content[0].text;
    expect(txt).toContain('minsu');
    expect(txt).toContain('에이전트 생성');
    expect(txt).toContain('답변 6');
    expect(txt).toContain('해당 없음(N/A) 1');
    expect(txt).toContain('답변 곤란 1');
    expect(txt).toContain('후속 질문 추천');
    expect(txt).toContain('Q6');

    const root = process.env.AFTERGLOW_ROOT!;
    const mdPath = join(root, 'agents', 'minsu', 'knowledge', 'interviews', '001-batch-pipeline-inspection.md');
    const md = await fs.readFile(mdPath, 'utf8');
    expect(md).toContain('### Q1. ingest.py 실행 전 사전 확인 사항');
    expect(md).toContain('해당 없음 (N/A) — 2024년 이후 미사용');
    expect(md).toContain('답변 곤란 — 보안 담당자 문의 필요');
    expect(md).toContain('## 추가 메모');
    expect(md).toContain('--raw --sample');

    const meta = await readAgentMeta(root, 'minsu');
    expect(meta.toneSamples.length).toBeGreaterThan(0);

    // Duplicate import fails without overwrite
    const dup = await runInterviewImport({ path: fixturePath });
    expect(dup.isError).toBe(true);
    expect(dup.content[0].text).toContain('overwrite: true');

    // Overwrite succeeds cleanly
    const over = await runInterviewImport({ path: fixturePath, overwrite: true });
    expect(over.isError).toBeUndefined();
    expect(over.content[0].text).toContain('에이전트 업데이트');
  });

  it('rejects malformed JSON with a clear error', async () => {
    const res = await runInterviewImport({ json: JSON.stringify({ hello: 'world' }) });
    expect(res.isError).toBe(true);
    expect(res.content[0].text).toContain('afterglow-interview');
  });
});
