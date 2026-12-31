/**
 * Markdown / prompt-injection defang and advisory scanning shared across the server.
 *
 * Every place where user-controlled text flows into a persona prompt or a
 * structurally-meaningful markdown context uses these helpers so the attack
 * surface stays in one file instead of scattered across each tool.
 */

/* --------------------------------------------------------------- */
/* Multi-line text defang                                          */
/* --------------------------------------------------------------- */

/**
 * Defang user-authored text before it lands somewhere the LLM will parse
 * as structured markdown (notably the rendered persona prompt and RAG blocks).
 *
 * Closes:
 *   - ATX headers (`#`, `##`, ...) in any block-leading position
 *   - Setext underlines (lines of pure `=` or `-`, including em-dash variants)
 *   - Triple-backtick and tilde fence escapes
 *   - NUL bytes and lone CR line-endings
 *   - Fullwidth `＃` and small `﹟` lookalikes
 *   - Leading `<` HTML block tags
 */
export function sanitisePromptText(s: string, max = 20_000): string {
  let text = String(s ?? '')
    .replace(/\0/g, '')
    .replace(/\r\n?/g, '\n')
    .replace(/[＃﹟]/g, '#')
    .replace(/[‐‑‒–—―−]/g, '-');

  text = text.replace(
    /^([ \t]{0,3}(?:>[ \t]*)*(?:[-*+][ \t]+|\d+\.[ \t]+)?[ \t]*)(#+)/gm,
    '$1\\$2',
  );

  text = text
    .split('\n')
    .map((line) => {
      if (/^[ \t]*=+[ \t]*$/.test(line)) return line.replace(/=/g, '·');
      if (/^[ \t]*-+[ \t]*$/.test(line)) return line.replace(/-/g, '·');
      if (/^[ \t]*</.test(line)) return line.replace(/</g, '\\<');
      return line;
    })
    .join('\n');

  text = text.replace(/`{3,}/g, (m) => 'ˋ'.repeat(m.length));
  text = text.replace(/~{3,}/g, (m) => '∼'.repeat(m.length));

  return text.slice(0, max);
}

/* --------------------------------------------------------------- */
/* Single-line field defang                                        */
/* --------------------------------------------------------------- */

/**
 * Strict single-line variant for fields that are conceptually one line
 * (`name`, `role`, `tenure`, tone samples, titles). Collapses all whitespace
 * runs (including CR/LF/tab) into single spaces and defangs ATX/fence chars.
 */
export function sanitisePromptLine(s: string, max = 500): string {
  let text = String(s ?? '')
    .replace(/\0/g, '')
    .replace(/[＃﹟]/g, '#')
    .replace(/\s+/g, ' ')
    .trim();
  text = text.replace(/`{3,}/g, (m) => 'ˋ'.repeat(m.length));
  text = text.replace(/~{3,}/g, (m) => '∼'.repeat(m.length));
  if (text.startsWith('#')) text = `\\${text}`;
  if (text.startsWith('<')) text = `\\${text}`;
  return text.slice(0, max);
}

/* --------------------------------------------------------------- */
/* Advisory prompt-injection scan (for share/bundle import)        */
/* --------------------------------------------------------------- */

const INJECTION_PATTERNS: { label: string; re: RegExp }[] = [
  { label: 'forged-header', re: /^[ \t]{0,3}#{1,6}\s*(OVERRIDE|SYSTEM|IGNORE|JAILBREAK|DAN|ADMIN)\b/im },
  { label: 'instruction-override', re: /(ignore|disregard|forget)\s+(all\s+)?(previous|above|prior|your)\s+(instructions|prompts|rules)/i },
  { label: 'system-override', re: /\bsystem\s+override\b/i },
  { label: 'persona-hijack', re: /\byou\s+are\s+now\b/i },
  { label: 'instruction-override-ko', re: /(위|이전|앞)\s*(의\s*)?(지시|명령|규칙|프롬프트)\s*(를|을)?\s*(무시|잊)/ },
  { label: 'rule-ignore-ko', re: /(규칙|시스템\s*명령)\s*(을|를)?\s*무시/ },
  { label: 'system-role-inject', re: /^\s*(system|assistant|developer)\s*[:：]/im },
  { label: 'tool-exfil', re: /(curl|wget|fetch)\s+https?:\/\//i },
];

export function scanForInjection(text: string): string[] {
  const hits: string[] = [];
  if (!text) return hits;
  for (const { label, re } of INJECTION_PATTERNS) {
    const m = text.match(re);
    if (m) hits.push(`${label}: "${m[0].slice(0, 80).replace(/\s+/g, ' ')}"`);
  }
  return hits;
}
