import { describe, it, expect } from 'vitest';
import { buildSnippet, queryTokens } from '../src/snippet.js';
import { buildLexicalQuery } from '../src/search.js';

const MAX = 206;

function randomText(rand: () => number, len: number): string {
  const alphabet = 'abcdefghij klmnop qrstuv wxyz éü日本 _-.,\n';
  let out = '';
  for (let i = 0; i < len; i++) out += alphabet[Math.floor(rand() * alphabet.length)];
  return out;
}

function seeded(seed: number): () => number {
  let s = seed;
  return () => {
    s = (s * 1103515245 + 12345) % 2147483648;
    return s / 2147483648;
  };
}

describe('queryTokens', () => {
  it('lowercases, splits on non-word characters, keeps _ and drops stop words and 1-char tokens', () => {
    expect(queryTokens('Where do the Worktrees go? use_snake x')).toEqual(['worktrees', 'go', 'use_snake']);
  });

  it('feeds buildLexicalQuery without changing its output', () => {
    expect(buildLexicalQuery('How do I rotate the signing keystore?')).toBe('"rotate" OR "signing" OR "keystore"');
    expect(buildLexicalQuery('the a of')).toBeNull();
    expect(buildLexicalQuery('repeat repeat Repeat')).toBe('"repeat"');
  });
});

describe('buildSnippet', () => {
  it('centres on a token found only in the assistant text', () => {
    const assistant = `${'filler words here. '.repeat(20)}The keystore lives in the vault.${' more filler.'.repeat(20)}`;
    const snippet = buildSnippet([assistant, 'a user prompt'], 'keystore location');
    expect(snippet).toContain('keystore');
    expect(snippet.length).toBeLessThanOrEqual(MAX);
    expect(snippet.startsWith('...')).toBe(true);
    expect(snippet.endsWith('...')).toBe(true);
  });

  it('falls back to the start of the last text when no token matches', () => {
    expect(buildSnippet(['assistant says hi', 'the user asked about lunch'], 'keystore')).toBe('the user asked about lunch');
  });

  it('shows the start of a token longer than the window', () => {
    const token = 'z'.repeat(300);
    const snippet = buildSnippet([`see ${token} here`], token);
    expect(snippet.length).toBeLessThanOrEqual(MAX);
    expect(snippet).toContain('z'.repeat(200));
  });

  it('never throws, stays within the cap and keeps a token when any text has one (200 random cases)', () => {
    const rand = seeded(42);
    for (let i = 0; i < 200; i++) {
      const texts = [randomText(rand, Math.floor(rand() * 600)), randomText(rand, Math.floor(rand() * 300))];
      const query = randomText(rand, Math.floor(rand() * 20));
      const snippet = buildSnippet(texts, query);
      expect(snippet.length).toBeLessThanOrEqual(MAX);
      const tokens = queryTokens(query);
      const present = tokens.filter(t => texts.some(x => x.replace(/\s+/g, ' ').toLowerCase().includes(t)));
      if (present.length > 0) {
        const lower = snippet.toLowerCase();
        expect(tokens.some(t => lower.includes(t.length > 200 ? t.slice(0, 200) : t))).toBe(true);
      }
    }
  });
});
