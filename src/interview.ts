import { z } from 'zod';
import { sanitisePromptLine, sanitisePromptText } from './sanitize.js';

export const InterviewStatusSchema = z.enum(['answered', 'na', 'declined', 'unanswered']);
export type InterviewStatus = z.infer<typeof InterviewStatusSchema>;

export const InterviewAnswerItemSchema = z
  .object({
    id: z.string().min(1).max(128),
    num: z.string().min(1).max(16),
    title: z.string().min(1).max(200),
    body: z.string().max(4_000),
    context: z.string().max(500).optional(),
    status: InterviewStatusSchema,
    answer: z.string().max(12_000).default(''),
    note: z.string().max(1_000).optional(),
  })
  .strict();

export type InterviewAnswerItem = z.infer<typeof InterviewAnswerItemSchema>;

export const AfterglowInterviewV1Schema = z
  .object({
    format: z.literal('afterglow-interview'),
    version: z.literal(1),
    interviewId: z.string().min(1).max(64),
    agent: z.string().min(1).max(32),
    topic: z.string().min(1).max(200),
    interviewee: z
      .object({
        name: z.string().min(1).max(200),
        role: z.string().max(200).optional(),
        tenure: z.string().max(200).optional(),
      })
      .strict(),
    interviewer: z.string().max(200).optional(),
    createdAt: z.string(),
    exportedAt: z.string().optional(),
    answers: z.array(InterviewAnswerItemSchema).min(1).max(200),
    extraNotes: z.string().max(20_000).optional(),
  })
  .strict();

export type AfterglowInterviewV1 = z.infer<typeof AfterglowInterviewV1Schema>;

export interface InterviewSheetQuestionInput {
  title: string;
  body: string;
  context?: string;
}

export interface InterviewSheetSpec {
  interviewId: string;
  agent: string;
  topic: string;
  interviewee: {
    name: string;
    role?: string;
    tenure?: string;
  };
  interviewer?: string;
  createdAt: string;
  questions: Array<{
    id: string;
    num: string;
    title: string;
    body: string;
    context?: string;
  }>;
}

/* --------------------------------------------------------------- */
/* HTML escaping & safe inline formatting                          */
/* --------------------------------------------------------------- */

export function escapeHtml(s: string): string {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * Safely render question body: HTML-escape everything first, then convert
 * inline `code` spans and newlines to `<code>`/`<br>`.
 */
export function formatBodyHtml(body: string): string {
  const escaped = escapeHtml(body);
  return escaped
    .replace(/`([^`\n]+)`/g, '<code>$1</code>')
    .replace(/\r\n?|\n/g, '<br>');
}

/** Safely embed JSON inside a `<script>` tag (prevents `</script>` breakouts). */
function safeJsonForScript(value: unknown): string {
  return JSON.stringify(value)
    .replace(/</g, '\\u003c')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
}

/* --------------------------------------------------------------- */
/* Self-contained offline HTML interview sheet                     */
/* --------------------------------------------------------------- */

export function renderInterviewSheetHtml(spec: InterviewSheetSpec): string {
  const storageKey = `afterglow:v1:${spec.agent}:${spec.interviewId}`;
  const downloadName = `${spec.agent}-${spec.interviewId}-answers.json`;
  const progressName = `${spec.agent}-${spec.interviewId}-progress.json`;

  const embeddedSpec = {
    format: 'afterglow-interview',
    version: 1,
    interviewId: spec.interviewId,
    agent: spec.agent,
    topic: spec.topic,
    interviewee: spec.interviewee,
    interviewer: spec.interviewer,
    createdAt: spec.createdAt,
    questions: spec.questions,
  };

  const cardsHtml = spec.questions
    .map((q) => {
      const ctxHtml = q.context
        ? `<div class="q-context">${escapeHtml(q.context)}</div>`
        : '';
      return `
    <section class="card" data-qid="${escapeHtml(q.id)}">
      <div class="q-header">
        <span class="q-num">${escapeHtml(q.num)}</span>
        <div class="q-heading">
          <div class="q-title">${escapeHtml(q.title)}</div>
          ${ctxHtml}
        </div>
      </div>
      <div class="q-body">${formatBodyHtml(q.body)}</div>
      <div class="status-group" role="radiogroup" aria-label="${escapeHtml(q.num)} 답변 상태">
        <label class="pill"><input type="radio" name="st-${escapeHtml(q.id)}" value="answered" checked><span>답변 작성</span></label>
        <label class="pill"><input type="radio" name="st-${escapeHtml(q.id)}" value="na"><span>해당 없음 (N/A)</span></label>
        <label class="pill"><input type="radio" name="st-${escapeHtml(q.id)}" value="declined"><span>답변 곤란</span></label>
      </div>
      <textarea class="answer-input" rows="4" placeholder="여기에 실제 경험과 판단 기준을 자유롭게 적어주세요."></textarea>
      <input class="note-input" type="text" placeholder="(선택) 사유 한 줄 — 예: 담당 업무가 아님 / 대외비" style="display:none;">
    </section>`;
    })
    .join('\n');

  const metaSpans = [
    `<span>대상: ${escapeHtml(spec.interviewee.name)}${spec.interviewee.role ? ` (${escapeHtml(spec.interviewee.role)})` : ''}</span>`,
    spec.interviewer ? `<span>인터뷰어: ${escapeHtml(spec.interviewer)}</span>` : '',
    `<span>ID: ${escapeHtml(spec.interviewId)}</span>`,
  ]
    .filter(Boolean)
    .join('');

  return `<!DOCTYPE html>
<html lang="ko">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>Afterglow 인터뷰 — ${escapeHtml(spec.topic)}</title>
  <style>
    *, *::before, *::after { box-sizing: border-box; margin: 0; padding: 0; }
    body {
      font-family: -apple-system, BlinkMacSystemFont, 'Pretendard', 'Apple SD Gothic Neo', 'Noto Sans KR', 'Segoe UI', sans-serif;
      background: #f4f5f7;
      color: #1a1a2e;
      padding: 36px 20px 120px;
      line-height: 1.6;
    }
    .container { max-width: 800px; margin: 0 auto; }
    header {
      background: #1a1a2e;
      color: #fff;
      border-radius: 14px;
      padding: 28px 32px;
      margin-bottom: 24px;
      box-shadow: 0 6px 20px rgba(26, 26, 46, 0.14);
    }
    .brand { font-size: 0.78rem; letter-spacing: 0.08em; text-transform: uppercase; color: #f0a87a; font-weight: 700; margin-bottom: 6px; }
    header h1 { font-size: 1.35rem; font-weight: 700; margin-bottom: 10px; line-height: 1.35; }
    header .meta { font-size: 0.84rem; color: #b8bfd6; display: flex; flex-wrap: wrap; gap: 6px 18px; }
    header .guide {
      margin-top: 16px;
      background: rgba(255, 255, 255, 0.08);
      border-radius: 10px;
      padding: 12px 16px;
      font-size: 0.83rem;
      line-height: 1.65;
      color: #dbe0f0;
    }
    .card {
      background: #fff;
      border-radius: 12px;
      padding: 24px 28px;
      margin-bottom: 18px;
      box-shadow: 0 2px 8px rgba(0, 0, 0, 0.05);
      border: 1px solid #e7e9f0;
      transition: box-shadow 0.18s ease, opacity 0.18s ease;
    }
    .card:hover { box-shadow: 0 4px 16px rgba(0, 0, 0, 0.08); }
    .card.is-muted { opacity: 0.72; background: #fafbfd; }
    .card.extra-card { border-left: 4px solid #b5482c; }
    .q-header { display: flex; align-items: flex-start; gap: 12px; margin-bottom: 12px; }
    .q-num {
      background: #1a1a2e;
      color: #fff;
      font-size: 0.74rem;
      font-weight: 700;
      border-radius: 6px;
      padding: 3px 9px;
      white-space: nowrap;
      margin-top: 2px;
    }
    .q-heading { flex: 1; }
    .q-title { font-size: 1.02rem; font-weight: 700; color: #16162a; }
    .q-context {
      display: inline-block;
      margin-top: 4px;
      font-size: 0.76rem;
      color: #4f5878;
      background: #eef1f8;
      border-radius: 6px;
      padding: 2px 8px;
    }
    .q-body { font-size: 0.9rem; color: #3c4257; line-height: 1.7; margin-bottom: 16px; }
    .q-body code {
      background: #f0f2f7;
      border: 1px solid #e1e5ef;
      border-radius: 4px;
      padding: 1px 5px;
      font-family: 'JetBrains Mono', ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
      font-size: 0.84em;
      color: #b5482c;
    }
    .status-group { display: flex; flex-wrap: wrap; gap: 8px; margin-bottom: 12px; }
    .pill { cursor: pointer; user-select: none; }
    .pill input { position: absolute; opacity: 0; pointer-events: none; }
    .pill span {
      display: inline-block;
      font-size: 0.8rem;
      font-weight: 600;
      padding: 5px 12px;
      border-radius: 999px;
      border: 1px solid #d4d9e6;
      background: #fff;
      color: #4d556e;
      transition: all 0.14s ease;
    }
    .pill input:checked + span {
      background: #1a1a2e;
      color: #fff;
      border-color: #1a1a2e;
    }
    .pill input[value="na"]:checked + span { background: #5c647a; border-color: #5c647a; }
    .pill input[value="declined"]:checked + span { background: #b5482c; border-color: #b5482c; }
    textarea, .note-input {
      width: 100%;
      font-family: inherit;
      font-size: 0.92rem;
      color: #1a1a2e;
      border: 1px solid #d5dae6;
      border-radius: 8px;
      padding: 12px 14px;
      background: #fcfcfd;
      transition: border-color 0.15s ease, box-shadow 0.15s ease;
    }
    textarea { resize: vertical; min-height: 96px; line-height: 1.6; }
    .note-input { margin-top: 8px; padding: 9px 12px; font-size: 0.86rem; }
    textarea:focus, .note-input:focus {
      outline: none;
      border-color: #1a1a2e;
      box-shadow: 0 0 0 3px rgba(26, 26, 46, 0.08);
      background: #fff;
    }
    .footer-bar {
      position: fixed;
      left: 0;
      right: 0;
      bottom: 0;
      background: rgba(255, 255, 255, 0.96);
      backdrop-filter: blur(8px);
      border-top: 1px solid #dde2ec;
      padding: 12px 20px;
      z-index: 50;
    }
    .footer-inner {
      max-width: 800px;
      margin: 0 auto;
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      justify-content: space-between;
      gap: 10px;
    }
    .progress-wrap { display: flex; flex-direction: column; gap: 2px; }
    .progress-text { font-size: 0.88rem; font-weight: 700; color: #1a1a2e; }
    .save-status { font-size: 0.76rem; color: #6a728a; }
    .actions { display: flex; flex-wrap: wrap; gap: 8px; }
    button, .file-btn {
      font-family: inherit;
      font-size: 0.82rem;
      font-weight: 600;
      border-radius: 8px;
      padding: 8px 13px;
      border: 1px solid #d2d7e4;
      background: #fff;
      color: #2c334a;
      cursor: pointer;
      display: inline-flex;
      align-items: center;
      transition: background 0.14s ease, border-color 0.14s ease;
    }
    button:hover, .file-btn:hover { background: #f2f4f9; border-color: #b8c0d4; }
    button.primary {
      background: #1a1a2e;
      color: #fff;
      border-color: #1a1a2e;
      padding: 8px 16px;
    }
    button.primary:hover { background: #2c2c4d; }
    .file-btn input { display: none; }
    @media (max-width: 600px) {
      body { padding: 20px 12px 150px; }
      header, .card { padding: 20px 18px; }
    }
  </style>
</head>
<body>
  <div class="container">
    <header>
      <div class="brand">✦ Afterglow Interview Sheet</div>
      <h1>${escapeHtml(spec.topic)}</h1>
      <div class="meta">${metaSpans}</div>
      <div class="guide">
        각 질문에 편하게 답변해 주세요. 해당 없는 항목은 <strong>해당 없음 (N/A)</strong>, 말하기 어려운 항목은 <strong>답변 곤란</strong>을 선택할 수 있습니다.<br>
        작성 내용은 브라우저에 <strong>자동 저장</strong>되며, 끝난 뒤 아래 <strong>답변 완료 · JSON 저장</strong> 버튼으로 받은 파일 1개만 전달해 주시면 됩니다.
      </div>
    </header>

    <main id="questions">
${cardsHtml}

      <section class="card extra-card">
        <div class="q-header">
          <span class="q-num">+</span>
          <div class="q-heading">
            <div class="q-title">질문에 없지만 꼭 알아야 할 것 (자유 메모)</div>
          </div>
        </div>
        <div class="q-body">후임자가 자주 놓치거나, 위 질문 외에 미리 알면 좋은 팁·주의사항이 있다면 자유롭게 적어주세요.</div>
        <textarea id="extra-notes" rows="4" placeholder="(선택) 자유롭게 작성..."></textarea>
      </section>
    </main>
  </div>

  <div class="footer-bar">
    <div class="footer-inner">
      <div class="progress-wrap">
        <span class="progress-text" id="progress-text">0 / ${spec.questions.length} 완료</span>
        <span class="save-status" id="save-status">자동 저장 준비됨</span>
      </div>
      <div class="actions">
        <button type="button" id="btn-save-progress">임시 저장</button>
        <label class="file-btn">불러오기<input type="file" id="input-load-progress" accept=".json,application/json"></label>
        <button type="button" id="btn-reset">초기화</button>
        <button type="button" class="primary" id="btn-export">답변 완료 · JSON 저장</button>
      </div>
    </div>
  </div>

  <script>
    const SPEC = ${safeJsonForScript(embeddedSpec)};
    const STORAGE_KEY = ${safeJsonForScript(storageKey)};
    const DOWNLOAD_NAME = ${safeJsonForScript(downloadName)};
    const PROGRESS_NAME = ${safeJsonForScript(progressName)};

    const cards = Array.from(document.querySelectorAll('.card[data-qid]'));
    const extraEl = document.getElementById('extra-notes');
    const progressEl = document.getElementById('progress-text');
    const statusEl = document.getElementById('save-status');
    let saveTimer = null;

    function readState() {
      const items = cards.map((card) => {
        const id = card.dataset.qid;
        const checked = card.querySelector('input[type="radio"]:checked');
        const mode = checked ? checked.value : 'answered';
        const answer = card.querySelector('.answer-input').value;
        const note = card.querySelector('.note-input').value;
        return { id, mode, answer, note };
      });
      return { items, extraNotes: extraEl.value };
    }

    function applyState(state) {
      if (!state || !Array.isArray(state.items)) return;
      const byId = new Map(state.items.map((x) => [x.id, x]));
      for (const card of cards) {
        const entry = byId.get(card.dataset.qid);
        if (!entry) continue;
        const mode = ['answered', 'na', 'declined'].includes(entry.mode) ? entry.mode : 'answered';
        const radio = card.querySelector('input[type="radio"][value="' + mode + '"]');
        if (radio) radio.checked = true;
        card.querySelector('.answer-input').value = typeof entry.answer === 'string' ? entry.answer : '';
        card.querySelector('.note-input').value = typeof entry.note === 'string' ? entry.note : '';
      }
      extraEl.value = typeof state.extraNotes === 'string' ? state.extraNotes : '';
      syncCardUI();
    }

    function syncCardUI() {
      let done = 0;
      for (const card of cards) {
        const checked = card.querySelector('input[type="radio"]:checked');
        const mode = checked ? checked.value : 'answered';
        const answerEl = card.querySelector('.answer-input');
        const noteEl = card.querySelector('.note-input');
        const isMuted = mode === 'na' || mode === 'declined';
        card.classList.toggle('is-muted', isMuted);
        answerEl.style.display = isMuted ? 'none' : 'block';
        noteEl.style.display = isMuted ? 'block' : 'none';
        if (isMuted || answerEl.value.trim().length > 0) done++;
      }
      progressEl.textContent = done + ' / ' + cards.length + ' 완료';
    }

    function persist() {
      try {
        localStorage.setItem(STORAGE_KEY, JSON.stringify({ savedAt: new Date().toISOString(), state: readState() }));
        const now = new Date();
        statusEl.textContent = '자동 저장됨 (' + now.toTimeString().slice(0, 8) + ')';
      } catch {
        statusEl.textContent = '브라우저 저장 불가 — 임시 저장 버튼을 사용하세요';
      }
    }

    function scheduleSave() {
      syncCardUI();
      clearTimeout(saveTimer);
      saveTimer = setTimeout(persist, 250);
    }

    function downloadJson(obj, filename) {
      const blob = new Blob([JSON.stringify(obj, null, 2)], { type: 'application/json;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    }

    function buildExportPayload() {
      const state = readState();
      const byId = new Map(state.items.map((x) => [x.id, x]));
      const answers = SPEC.questions.map((q) => {
        const entry = byId.get(q.id) || { mode: 'answered', answer: '', note: '' };
        const trimmedAnswer = (entry.answer || '').trim();
        const trimmedNote = (entry.note || '').trim();
        let status = 'unanswered';
        if (entry.mode === 'na') status = 'na';
        else if (entry.mode === 'declined') status = 'declined';
        else if (trimmedAnswer.length > 0) status = 'answered';

        const out = {
          id: q.id,
          num: q.num,
          title: q.title,
          body: q.body,
          status,
          answer: status === 'answered' ? trimmedAnswer : '',
        };
        if (q.context) out.context = q.context;
        if (trimmedNote) out.note = trimmedNote;
        return out;
      });

      const payload = {
        format: SPEC.format,
        version: SPEC.version,
        interviewId: SPEC.interviewId,
        agent: SPEC.agent,
        topic: SPEC.topic,
        interviewee: SPEC.interviewee,
        createdAt: SPEC.createdAt,
        exportedAt: new Date().toISOString(),
        answers,
      };
      if (SPEC.interviewer) payload.interviewer = SPEC.interviewer;
      const extra = (state.extraNotes || '').trim();
      if (extra) payload.extraNotes = extra;
      return payload;
    }

    for (const card of cards) {
      card.addEventListener('change', scheduleSave);
      card.addEventListener('input', scheduleSave);
    }
    extraEl.addEventListener('input', scheduleSave);

    document.getElementById('btn-save-progress').addEventListener('click', () => {
      downloadJson({ savedAt: new Date().toISOString(), interviewId: SPEC.interviewId, state: readState() }, PROGRESS_NAME);
      statusEl.textContent = '임시 저장 파일 다운로드됨';
    });

    document.getElementById('input-load-progress').addEventListener('change', (ev) => {
      const file = ev.target && ev.target.files && ev.target.files[0];
      if (!file) return;
      const reader = new FileReader();
      reader.onload = () => {
        try {
          const obj = JSON.parse(String(reader.result));
          if (!obj || !obj.state) throw new Error('임시 저장 파일 형식이 올바르지 않습니다.');
          if (obj.interviewId && obj.interviewId !== SPEC.interviewId) {
            if (!confirm('다른 인터뷰(' + obj.interviewId + ') 파일입니다. 그래도 불러올까요?')) return;
          }
          applyState(obj.state);
          persist();
          statusEl.textContent = '임시 저장 파일 불러옴';
        } catch (err) {
          statusEl.textContent = '불러오기 실패: ' + (err && err.message ? err.message : err);
        }
      };
      reader.readAsText(file, 'utf-8');
      ev.target.value = '';
    });

    document.getElementById('btn-reset').addEventListener('click', () => {
      if (!confirm('작성한 모든 내용을 초기화할까요?')) return;
      try { localStorage.removeItem(STORAGE_KEY); } catch {}
      applyState({ items: SPEC.questions.map((q) => ({ id: q.id, mode: 'answered', answer: '', note: '' })), extraNotes: '' });
      statusEl.textContent = '초기화됨';
    });

    document.getElementById('btn-export').addEventListener('click', () => {
      const payload = buildExportPayload();
      persist();
      downloadJson(payload, DOWNLOAD_NAME);
      statusEl.textContent = 'JSON 저장 완료: ' + DOWNLOAD_NAME;
    });

    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed && parsed.state) {
          applyState(parsed.state);
          statusEl.textContent = '이전 작성 내용 복원됨';
        }
      }
    } catch {}
    syncCardUI();
  </script>
</body>
</html>
`;
}

/* --------------------------------------------------------------- */
/* Q&A Markdown rendering (indexed directly by BM25 RAG)           */
/* --------------------------------------------------------------- */

export function renderInterviewMarkdown(interview: AfterglowInterviewV1): string {
  const lines: string[] = [];
  lines.push(`# ${sanitisePromptLine(interview.topic, 200)}`);
  lines.push('');
  lines.push(`- 인터뷰 ID: ${sanitisePromptLine(interview.interviewId, 64)}`);
  const intervieweeDesc = interview.interviewee.role
    ? `${interview.interviewee.name} (${interview.interviewee.role})`
    : interview.interviewee.name;
  lines.push(`- 인터뷰이: ${sanitisePromptLine(intervieweeDesc, 200)}`);
  if (interview.interviewer) {
    lines.push(`- 인터뷰어: ${sanitisePromptLine(interview.interviewer, 200)}`);
  }
  lines.push(`- 일시: ${sanitisePromptLine(interview.exportedAt ?? interview.createdAt, 64)}`);
  lines.push('');

  for (const item of interview.answers) {
    lines.push(`### ${sanitisePromptLine(item.num, 16)}. ${sanitisePromptLine(item.title, 200)}`);
    if (item.context) {
      lines.push(`- 배경: ${sanitisePromptLine(item.context, 500)}`);
    }
    if (item.body.trim()) {
      lines.push(`질문: ${sanitisePromptText(item.body, 4_000).trim()}`);
    }
    if (item.status === 'answered') {
      lines.push(`답변: ${sanitisePromptText(item.answer, 12_000).trim()}`);
    } else if (item.status === 'na') {
      const note = item.note?.trim() ? ` — ${sanitisePromptLine(item.note, 500)}` : '';
      lines.push(`답변: 해당 없음 (N/A)${note}`);
    } else if (item.status === 'declined') {
      const note = item.note?.trim() ? ` — ${sanitisePromptLine(item.note, 500)}` : '';
      lines.push(`답변: 답변 곤란${note}`);
    } else {
      lines.push('답변: (미답변)');
    }
    lines.push('');
  }

  if (interview.extraNotes && interview.extraNotes.trim()) {
    lines.push('## 추가 메모');
    lines.push(sanitisePromptText(interview.extraNotes, 20_000).trim());
    lines.push('');
  }

  return lines.join('\n');
}

/* --------------------------------------------------------------- */
/* Gap & follow-up analysis                                        */
/* --------------------------------------------------------------- */

export interface InterviewGapReport {
  total: number;
  answered: number;
  na: number;
  declined: number;
  unanswered: number;
  shortOrUncertain: Array<{ num: string; title: string; reason: string }>;
  unansweredOrDeclined: Array<{ num: string; title: string; status: InterviewStatus }>;
}

const UNCERTAINTY_RE = /(없습니다|없음|모르|모름|아마|아직|글쎄|못\s*찾|확실하지|기억\s*안|not sure|tbd|unknown)/i;

export function analyzeInterviewGaps(interview: AfterglowInterviewV1): InterviewGapReport {
  let answered = 0;
  let na = 0;
  let declined = 0;
  let unanswered = 0;
  const shortOrUncertain: InterviewGapReport['shortOrUncertain'] = [];
  const unansweredOrDeclined: InterviewGapReport['unansweredOrDeclined'] = [];

  for (const item of interview.answers) {
    if (item.status === 'answered') {
      answered++;
      const trimmed = item.answer.trim();
      const reasons: string[] = [];
      if (trimmed.length < 20) reasons.push(`짧은 답변(${trimmed.length}자)`);
      const m = trimmed.match(UNCERTAINTY_RE);
      if (m) reasons.push(`불확실/없음 표현("${m[0]}")`);
      if (reasons.length > 0) {
        shortOrUncertain.push({ num: item.num, title: item.title, reason: reasons.join(', ') });
      }
    } else if (item.status === 'na') {
      na++;
    } else if (item.status === 'declined') {
      declined++;
      unansweredOrDeclined.push({ num: item.num, title: item.title, status: 'declined' });
    } else {
      unanswered++;
      unansweredOrDeclined.push({ num: item.num, title: item.title, status: 'unanswered' });
    }
  }

  return {
    total: interview.answers.length,
    answered,
    na,
    declined,
    unanswered,
    shortOrUncertain,
    unansweredOrDeclined,
  };
}
