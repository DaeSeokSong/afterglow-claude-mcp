import { promises as fs } from 'node:fs';
import { extname, join, relative, resolve, sep } from 'node:path';
import { knowledgeDir } from './storage.js';

export const ALLOWED_KNOWLEDGE_EXT = new Set(['.md', '.txt', '.json', '.jsonl', '.csv']);
export const MAX_KNOWLEDGE_FILE_BYTES = 4 * 1024 * 1024; // 4 MB

const CHUNK_SIZE = 800;
const CHUNK_OVERLAP = 80;
const QA_MAX_CHUNK_SIZE = 1_400;

export type SourceKind = 'correction' | 'interview' | 'note';

export interface Chunk {
  relPath: string;
  sourceKind: SourceKind;
  chunkIndex: number;
  text: string;
}

export interface RetrievalHit {
  chunk: Chunk;
  score: number;
}

/* --------------------------------------------------------------- */
/* Korean + technical tokenizer                                    */
/* --------------------------------------------------------------- */

const BASE_STOPWORDS = new Set([
  '그리고', '그러나', '하지만', '그래서', '근데', '이건', '그건', '저건',
  '입니다', '있어요', '있습니다', '해요', '합니다', '하다',
  'the', 'is', 'are', 'and', 'or', 'of', 'to', 'in', 'on', 'for', 'with', 'be', 'it', 'as', 'at', 'by',
]);

const QUERY_STOPWORDS = new Set([
  // Korean conversational / framing / temporal helpers
  '후에', '전에', '이후', '이전', '어떻게', '어떡해', '무엇', '무슨', '어떤', '어디',
  '언제', '얼마나', '어느', '누가', '누구', '뭘', '뭐가', '뭐를', '알려줘', '알려주세요',
  '설명해줘', '설명해주세요', '말해줘', '말해주세요', '궁금해', '궁금합니다', '혹시',
  '보통', '정도', '경우', '상황', '방법', '건가요', '있을까', '있을까요', '해야',
  '해야해', '하나요', '해줘', '주세요', '부탁', '관련', '대해', '대한', '대해서',
  '주로', '실제', '실제로', '가장', '제일', '여기', '여기서', '그냥', '있는지', '없는지',
  '어때', '어땠어', '어땠나요', '했는지', '하는지', '되는지', '인지', '인가요', '있나요',
  '없나요', '했어', '했나요', '했어요', '하나', '할까', '할까요', '하면', '왜',
  // English question / framing words
  'what', 'how', 'why', 'when', 'where', 'who', 'which', 'does', 'did', 'do',
  'can', 'could', 'should', 'would', 'will', 'after', 'before', 'about', 'tell',
  'explain', 'please', 'any', 'some', 'this', 'that', 'there', 'from', 'into',
  'they', 'you', 'your', 'our', 'we', 'me', 'my',
]);

// Verb / predicate / question endings — ordered longest-first.
const KO_ENDINGS = [
  '해야하나요', '해야해요', '해야하나', '해야돼요', '해야돼', '해야해', '해야',
  '하시나요', '하나요', '인가요', '인지요', '인지',
  '했나요', '했어요', '합니다', '하세요', '하네요', '하는지', '하는', '하고', '하면', '해서', '해도', '했던',
  '됐나요', '됐는지', '되는지', '되나요', '되는데', '되는', '되고', '되면',
  '있나요', '있어요', '있는지', '있는',
  '없나요', '없어요', '없는지', '없는',
  '해', '함', '됨',
];

// Case / topic particles — ordered longest-first.
const KO_PARTICLES = [
  '으로서', '으로써', '에서는', '에게서', '으로', '에서', '에게', '한테', '께서',
  '이라', '라고', '이나', '에는', '에도', '까지', '부터', '마저', '조차', '처럼',
  '보다', '만큼', '하고', '이며', '으론',
  '은', '는', '이', '가', '을', '를', '의', '에', '와', '과', '도', '만', '로', '나', '든',
];

const HANGUL_ONLY = /^[가-힣]+$/;

function stripOnce(tok: string, suffixes: readonly string[]): string {
  for (const s of suffixes) {
    if (tok.length > s.length && tok.endsWith(s) && tok.length - s.length >= 2) {
      return tok.slice(0, tok.length - s.length);
    }
  }
  return tok;
}

/**
 * Strip Korean verb/question endings first, then case/topic particles,
 * keeping at least a 2-syllable stem so short nouns aren't mangled.
 */
export function stripKoreanSuffix(tok: string): string {
  if (!HANGUL_ONLY.test(tok)) return tok;
  const afterEnding = stripOnce(tok, KO_ENDINGS);
  return stripOnce(afterEnding, KO_PARTICLES);
}

export function tokenize(
  text: string,
  opts: { dropQueryStopwords?: boolean } = {},
): string[] {
  const dropQ = opts.dropQueryStopwords === true;
  return text
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .map(stripKoreanSuffix)
    .filter((t) => {
      if (t.length < 2) return false;
      if (BASE_STOPWORDS.has(t)) return false;
      if (dropQ && QUERY_STOPWORDS.has(t)) return false;
      return true;
    });
}

function isHangulTerm(t: string): boolean {
  return HANGUL_ONLY.test(t) && t.length >= 2;
}

/**
 * Exact match OR Korean compound prefix match (e.g. "병원" ↔ "병원별",
 * "파싱" ↔ "파싱룰", "검수" ↔ "검수하기").
 */
export function termMatchesDoc(
  qTerm: string,
  docTermSet: Set<string>,
  docHangulTerms: string[],
): boolean {
  if (docTermSet.has(qTerm)) return true;
  if (!isHangulTerm(qTerm)) return false;
  return docHangulTerms.some((dt) => dt.startsWith(qTerm));
}

/* --------------------------------------------------------------- */
/* Document chunking (Q&A-aware for interviews)                    */
/* --------------------------------------------------------------- */

export function chunkText(text: string, size = CHUNK_SIZE, overlap = CHUNK_OVERLAP): string[] {
  const clean = text.replace(/\r\n?/g, '\n').trim();
  if (!clean) return [];
  if (clean.length <= size) return [clean];

  const paragraphs = clean.split(/\n{2,}/);
  const chunks: string[] = [];
  let buf = '';

  for (const para of paragraphs) {
    const p = para.trim();
    if (!p) continue;
    if (p.length > size) {
      if (buf) {
        chunks.push(buf.trim());
        buf = '';
      }
      let start = 0;
      while (start < p.length) {
        const end = Math.min(start + size, p.length);
        const slice = p.slice(start, end).trim();
        if (slice) chunks.push(slice);
        if (end >= p.length) break;
        start = Math.max(0, end - overlap);
      }
      continue;
    }

    const candidate = buf ? `${buf}\n\n${p}` : p;
    if (candidate.length <= size) {
      buf = candidate;
    } else {
      if (buf) chunks.push(buf.trim());
      const tail = overlap > 0 && buf.length > overlap ? buf.slice(-overlap).trim() : '';
      buf = tail && `${tail}\n\n${p}`.length <= size ? `${tail}\n\n${p}` : p;
    }
  }
  if (buf.trim()) chunks.push(buf.trim());
  return chunks;
}

export function chunkDocument(text: string, relPath: string): string[] {
  const clean = text.replace(/\r\n?/g, '\n').trim();
  if (!clean) return [];

  const normRel = relPath.replace(/\\/g, '/');
  if (normRel.startsWith('interviews/') || /^### Q\d+/m.test(clean)) {
    const sections = clean.split(/(?=^### Q\d+)/m);
    const out: string[] = [];
    for (const sec of sections) {
      const trimmed = sec.trim();
      if (!trimmed) continue;
      // Skip tiny document header preamble with no real content if Q sections follow.
      if (sections.length > 1 && !/^### Q\d+/m.test(trimmed) && trimmed.length < 40) continue;
      if (trimmed.length <= QA_MAX_CHUNK_SIZE) {
        out.push(trimmed);
      } else {
        out.push(...chunkText(trimmed, CHUNK_SIZE, CHUNK_OVERLAP));
      }
    }
    if (out.length > 0) return out;
  }

  return chunkText(clean, CHUNK_SIZE, CHUNK_OVERLAP);
}

/* --------------------------------------------------------------- */
/* Knowledge loader                                                */
/* --------------------------------------------------------------- */

export interface LoadedKnowledge {
  corrections: Chunk[];
  searchable: Chunk[];
  totalFiles: number;
}

function classifySourceKind(relPath: string): SourceKind {
  const norm = relPath.replace(/\\/g, '/');
  if (norm.startsWith('corrections/')) return 'correction';
  if (norm.startsWith('interviews/')) return 'interview';
  return 'note';
}

export async function loadKnowledgeChunks(root: string, slug: string): Promise<LoadedKnowledge> {
  const baseDir = knowledgeDir(root, slug);
  let realBase: string;
  try {
    realBase = await fs.realpath(baseDir);
  } catch {
    return { corrections: [], searchable: [], totalFiles: 0 };
  }

  const corrections: Chunk[] = [];
  const searchable: Chunk[] = [];
  let totalFiles = 0;

  async function walk(dir: string): Promise<void> {
    let entries: { name: string; isDirectory(): boolean; isFile(): boolean; isSymbolicLink(): boolean }[];
    try {
      entries = (await fs.readdir(dir, { withFileTypes: true })) as unknown as typeof entries;
    } catch {
      return;
    }
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const e of entries) {
      if (e.name.startsWith('.')) continue;
      const abs = join(dir, e.name);
      if (e.isSymbolicLink()) {
        // Skip symlinks that escape knowledge/.
        try {
          const target = await fs.realpath(abs);
          const resolvedBase = resolve(realBase);
          if (target !== resolvedBase && !target.startsWith(resolvedBase + sep)) continue;
        } catch {
          continue;
        }
      }
      if (e.isDirectory()) {
        await walk(abs);
      } else if (e.isFile()) {
        const ext = extname(e.name).toLowerCase();
        if (!ALLOWED_KNOWLEDGE_EXT.has(ext)) continue;
        let stat;
        try {
          stat = await fs.stat(abs);
        } catch {
          continue;
        }
        if (stat.size > MAX_KNOWLEDGE_FILE_BYTES) continue;

        let text: string;
        try {
          text = await fs.readFile(abs, 'utf8');
        } catch {
          continue;
        }
        totalFiles++;
        const relPath = relative(baseDir, abs).split(sep).join('/');
        const sourceKind = classifySourceKind(relPath);
        const parts = chunkDocument(text, relPath);
        const target = sourceKind === 'correction' ? corrections : searchable;
        parts.forEach((part, idx) => {
          target.push({ relPath, sourceKind, chunkIndex: idx, text: part });
        });
      }
    }
  }

  await walk(baseDir);
  return { corrections, searchable, totalFiles };
}

/* --------------------------------------------------------------- */
/* BM25 ranking (with Korean compound prefix matching)             */
/* --------------------------------------------------------------- */

const BM25_K1 = 1.5;
const BM25_B = 0.75;
const PREFIX_MATCH_WEIGHT = 0.85;

export function bm25Rank(chunks: Chunk[], query: string, topK: number): RetrievalHit[] {
  if (chunks.length === 0 || topK <= 0) return [];

  let qTerms = Array.from(new Set(tokenize(query, { dropQueryStopwords: true })));
  if (qTerms.length === 0) {
    qTerms = Array.from(new Set(tokenize(query, { dropQueryStopwords: false })));
  }
  if (qTerms.length === 0) return [];

  const docs = chunks.map((chunk) => {
    const toks = tokenize(chunk.text);
    const tf = new Map<string, number>();
    const hangul = new Set<string>();
    for (const t of toks) {
      tf.set(t, (tf.get(t) ?? 0) + 1);
      if (isHangulTerm(t)) hangul.add(t);
    }
    return { chunk, tf, len: toks.length, hangulTerms: Array.from(hangul) };
  });

  const N = docs.length;
  const avgdl = docs.reduce((acc, d) => acc + d.len, 0) / Math.max(1, N);

  // Precompute document-term match weight & df per query term.
  const matchCache = new Map<string, number[]>();
  const df = new Map<string, number>();
  for (const qt of qTerms) {
    const weights: number[] = new Array(N).fill(0);
    let count = 0;
    const qtIsHangul = isHangulTerm(qt);
    for (let i = 0; i < N; i++) {
      const d = docs[i];
      const exactTf = d.tf.get(qt) ?? 0;
      if (exactTf > 0) {
        weights[i] = exactTf;
        count++;
      } else if (qtIsHangul) {
        let prefixTf = 0;
        for (const ht of d.hangulTerms) {
          if (ht.startsWith(qt)) {
            prefixTf += (d.tf.get(ht) ?? 0) * PREFIX_MATCH_WEIGHT;
          }
        }
        if (prefixTf > 0) {
          weights[i] = prefixTf;
          count++;
        }
      }
    }
    matchCache.set(qt, weights);
    df.set(qt, count);
  }

  const scored: RetrievalHit[] = [];
  for (let i = 0; i < N; i++) {
    const d = docs[i];
    if (d.len === 0) continue;
    let score = 0;
    for (const qt of qTerms) {
      const tfVal = matchCache.get(qt)![i];
      if (tfVal <= 0) continue;
      const docFreq = df.get(qt) ?? 0;
      const idf = Math.log(1 + (N - docFreq + 0.5) / (docFreq + 0.5));
      const norm = tfVal * (BM25_K1 + 1) / (tfVal + BM25_K1 * (1 - BM25_B + BM25_B * (d.len / Math.max(1, avgdl))));
      score += idf * norm;
    }
    if (score > 0) {
      scored.push({ chunk: d.chunk, score: Math.round(score * 1000) / 1000 });
    }
  }

  scored.sort((a, b) => b.score - a.score);
  return scored.slice(0, topK);
}

/* --------------------------------------------------------------- */
/* Grounding gate (anti-hallucination)                             */
/* --------------------------------------------------------------- */

export type GroundingVerdict = 'none' | 'weak' | 'partial' | 'grounded';

export interface GroundingAssessment {
  verdict: GroundingVerdict;
  coverage: number;
  confidence: number;
  matched: string[];
  missing: string[];
  queryTerms: number;
}

export const GROUNDING_WEAK_FLOOR = 0.34;
export const GROUNDING_STRONG_FLOOR = 0.67;

export function assessGrounding(query: string, sourceTexts: string[]): GroundingAssessment {
  let qTerms = Array.from(new Set(tokenize(query, { dropQueryStopwords: true })));
  if (qTerms.length === 0) {
    qTerms = Array.from(new Set(tokenize(query, { dropQueryStopwords: false })));
  }
  if (qTerms.length === 0) {
    return { verdict: 'none', coverage: 0, confidence: 0, matched: [], missing: [], queryTerms: 0 };
  }

  const docTermSet = new Set<string>();
  const docHangulSet = new Set<string>();
  for (const s of sourceTexts) {
    if (!s) continue;
    for (const t of tokenize(s, { dropQueryStopwords: false })) {
      docTermSet.add(t);
      if (isHangulTerm(t)) docHangulSet.add(t);
    }
  }
  const docHangulTerms = Array.from(docHangulSet);

  const matched: string[] = [];
  const missing: string[] = [];
  for (const qt of qTerms) {
    if (termMatchesDoc(qt, docTermSet, docHangulTerms)) matched.push(qt);
    else missing.push(qt);
  }

  const coverage = matched.length / qTerms.length;
  let verdict: GroundingVerdict;
  if (coverage === 0) verdict = 'none';
  else if (coverage < GROUNDING_WEAK_FLOOR) verdict = 'weak';
  else if (coverage < GROUNDING_STRONG_FLOOR) verdict = 'partial';
  else verdict = 'grounded';

  return {
    verdict,
    coverage,
    confidence: Math.round(coverage * 100),
    matched,
    missing,
    queryTerms: qTerms.length,
  };
}
