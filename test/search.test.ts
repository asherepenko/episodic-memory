import { describe, it, expect } from 'vitest';
import { repoCwdClause } from '../src/search.js';

describe('repoCwdClause', () => {
  it('matches the repo, paths under it and its worktrees', () => {
    const { sql, params } = repoCwdClause('s', '/r');
    expect(params).toEqual(['/r', '/r/', '/r0', '/r__worktrees/', '/r__worktrees0']);
    expect(sql).toContain('s.cwd');
    expect(sql.trim().startsWith('(')).toBe(true);
    expect(sql).not.toMatch(/^\s*AND/);
  });
});
