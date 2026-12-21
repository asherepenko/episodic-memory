import { describe, it, expect } from 'vitest';
import { parseSearchArgs } from '../src/search-args.js';

describe('parseSearchArgs', () => {
  it('--rerank is an error, never a query word', () => {
    const out = parseSearchArgs(['--rerank', 'keystore']);
    expect(out.error).toMatch(/--rerank was removed/);
    expect(out.queries).toEqual(['keystore']);
  });
});
