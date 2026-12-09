import { describe, expect, it } from 'vitest';
import { readFileSync } from 'fs';
import { join } from 'path';

const REPO_ROOT = join(import.meta.dirname, '..');

function read(relPath: string): string {
  return readFileSync(join(REPO_ROOT, relPath), 'utf-8');
}

describe('Codex-aware skills', () => {
  it('documents both Claude Code and Codex invocation paths in the skill', () => {
    const skill = read('skills/remembering-conversations/SKILL.md');

    expect(skill).toContain('Claude Code');
    expect(skill).toContain('Codex');
    expect(skill).toContain('Task tool');
    expect(skill).toContain('MCP tools directly');
  });

  it('describes episodic memory as cross-harness instead of Claude-only', () => {
    expect(read('skills/remembering-conversations/MCP-TOOLS.md'))
      .toContain('agent conversations');
    expect(read('agents/search-conversations.md'))
      .toContain('agent conversations');
    expect(read('prompts/search-agent.md'))
      .toContain('agent conversations');
    expect(read('src/mcp-server.ts'))
      .toContain('agent conversations');
    expect(read('README.md'))
      .toContain('Codex plugin');
    expect(read('README.md'))
      .toContain('~/.codex/sessions');
  });
});
