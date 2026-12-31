import { describe, expect, it } from 'vitest';
import {
  assessGrounding,
  bm25Rank,
  chunkDocument,
  stripKoreanSuffix,
  tokenize,
  type Chunk,
} from '../src/rag.js';

describe('Korean tokenization & suffix stripping', () => {
  it('strips Korean verb/question endings and particles', () => {
    expect(stripKoreanSuffix('검증해야')).toBe('검증');
    expect(stripKoreanSuffix('판단해')).toBe('판단');
    expect(stripKoreanSuffix('검수하는지')).toBe('검수');
    expect(stripKoreanSuffix('정렬은')).toBe('정렬');
    expect(stripKoreanSuffix('병원에서')).toBe('병원');
    // Keep 2-syllable nouns intact
    expect(stripKoreanSuffix('회의')).toBe('회의');
  });

  it('drops conversational query framing words when requested', () => {
    const toks = tokenize('NRRD export 후에 뭘 검증해야 해?', { dropQueryStopwords: true });
    expect(toks).toContain('nrrd');
    expect(toks).toContain('export');
    expect(toks).toContain('검증');
    expect(toks).not.toContain('후에');
    expect(toks).not.toContain('뭘');
  });
});

describe('Q&A-aware chunking', () => {
  it('keeps each ### Q block intact as a single chunk', () => {
    const md = [
      '# 인터뷰 제목',
      '',
      '- 인터뷰 ID: 001-test',
      '',
      '### Q1. 첫 번째 질문',
      '질문: 첫 번째 내용',
      '답변: 첫 번째 답변',
      '',
      '### Q2. 두 번째 질문',
      '질문: 두 번째 내용',
      '답변: 두 번째 답변',
    ].join('\n');

    const chunks = chunkDocument(md, 'interviews/001-test.md');
    expect(chunks.some((c) => c.includes('### Q1.') && c.includes('첫 번째 답변'))).toBe(true);
    expect(chunks.some((c) => c.includes('### Q2.') && c.includes('두 번째 답변'))).toBe(true);
  });
});

describe('BM25 & grounding gate', () => {
  const chunks: Chunk[] = [
    {
      relPath: 'interviews/001-inspection.md',
      sourceKind: 'interview',
      chunkIndex: 0,
      text: '### Q6. vis_align 정렬 이상 판단 기준\n질문: vis_align에서 정렬이 이상하다고 판단하는 기준은?\n답변: 눈으로만 봅니다. 오차로는 검증하지 않았습니다.',
    },
    {
      relPath: 'interviews/001-inspection.md',
      sourceKind: 'interview',
      chunkIndex: 1,
      text: '### Q10. NRRD export 후 검증 방법\n질문: export.py 실행 후 NRRD 파일 검증 방법이 있나요?\n답변: 없습니다.',
    },
    {
      relPath: 'interviews/001-inspection.md',
      sourceKind: 'interview',
      chunkIndex: 2,
      text: '### Q9. 병원별 DICOM 특이 케이스\n질문: 병원별로 DICOM 구조가 달라 생기는 특이 케이스?\n답변: 모든 dcm 파일을 다 읽는 식으로 했습니다.',
    },
  ];

  it('ranks Q10 first and achieves grounded verdict for Korean conversational query', () => {
    const q = 'NRRD export 후에 뭘 검증해야 해?';
    const hits = bm25Rank(chunks, q, 3);
    expect(hits[0]?.chunk.text).toContain('Q10');

    const g = assessGrounding(q, hits.map((h) => h.chunk.text));
    expect(g.verdict).toBe('grounded');
    expect(g.confidence).toBe(100);
  });

  it('matches Korean compound stems (병원 ↔ 병원별)', () => {
    const q = '병원 DICOM 케이스는 어떻게 처리해?';
    const hits = bm25Rank(chunks, q, 3);
    expect(hits[0]?.chunk.text).toContain('Q9');

    const g = assessGrounding(q, [chunks[2].text]);
    expect(g.verdict).toBe('grounded');
    expect(g.matched).toContain('병원');
  });

  it('achieves grounded verdict for vis_align judgment query', () => {
    const q = 'vis_align 정렬 이상은 어떻게 판단해?';
    const hits = bm25Rank(chunks, q, 3);
    expect(hits[0]?.chunk.text).toContain('Q6');

    const g = assessGrounding(q, hits.map((h) => h.chunk.text));
    expect(g.verdict).toBe('grounded');
    expect(g.confidence).toBe(100);
  });

  it('returns none for unrelated topics and empty sources', () => {
    expect(assessGrounding('PostgreSQL 샤딩은 어떻게 설정했어?', chunks.map((c) => c.text)).verdict).toBe('none');
    expect(assessGrounding('아무 질문이나', []).verdict).toBe('none');
  });

  it('returns partial when only half of key terms are present', () => {
    const g = assessGrounding('NRRD export 쿠버네티스 배포', [chunks[1].text]);
    expect(g.verdict).toBe('partial');
    expect(g.missing.length).toBeGreaterThan(0);
  });
});
