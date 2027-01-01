import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import type { ConversationExchange } from '../src/types.js';
import { ClaudeUnavailableError, extractSummary, summarizeConversation } from '../src/summarizer.js';
import { suppressConsole } from './test-utils.js';

const exchanges = [{
  id: 'e1', sessionId: 'session-123', userMessage: 'please change this '.repeat(50), assistantMessage: 'changed it',
}] as unknown as ConversationExchange[];
const fromCodex = exchanges.map(e => ({ ...e, harness: 'codex' as const }));

const fakeCodex = `#!${process.execPath}
if (process.argv[2] === '--version') { console.log('codex-cli 0.130.0'); process.exit(0); }
const reply = (id, result) => console.log(JSON.stringify({ id, result }));
require('readline').createInterface({ input: process.stdin }).on('line', line => {
  const { id, method } = JSON.parse(line);
  if (method === 'initialize') reply(id, { userAgent: 'fake' });
  if (method === 'thread/fork') reply(id, { thread: { id: 'fork' } });
  if (method === 'turn/start') {
    reply(id, { turn: { id: 'turn', status: 'inProgress' } });
    console.log(JSON.stringify({ method: 'item/agentMessage/delta', params: { delta: '<summary>Written by Codex.</summary>' } }));
    console.log(JSON.stringify({ method: 'turn/completed', params: { turn: { id: 'turn', status: 'completed' } } }));
  }
});
`;

// The fake `codex` is a script with a shebang, so these run on macOS and Linux only.
describe.skipIf(process.platform === 'win32')('summaries without claude', () => {
  let dir: string;
  let restore: () => void;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'em-no-claude-'));
    process.env.EPISODIC_MEMORY_CODEX_BIN = join(dir, 'codex');
    restore = suppressConsole();
  });
  afterEach(() => {
    restore();
    delete process.env.EPISODIC_MEMORY_CODEX_BIN;
    rmSync(dir, { recursive: true, force: true });
  });

  it('still come from Codex for a Codex conversation', async () => {
    writeFileSync(join(dir, 'codex'), fakeCodex, { mode: 0o755 });
    expect(await summarizeConversation(fromCodex, { hasClaude: false })).toBe('Written by Codex.');
  });

  it('fail with ClaudeUnavailableError when only claude could write them', async () => {
    await expect(summarizeConversation(exchanges, { hasClaude: false })).rejects.toThrow(ClaudeUnavailableError);
    await expect(summarizeConversation(fromCodex, { hasClaude: false })).rejects.toThrow(ClaudeUnavailableError);
  });
});

// Claude Code hands an error back as ordinary reply text. Saved as a summary, it
// marks the conversation done and nothing ever tries again.
describe('a reply that is not a summary', () => {
  it.each(['Prompt is too long', "You've hit your limit", "I can't produce that synthesis as requested.", '{"outcome":"allow"}'])(
    'is an error: %s', text => {
      expect(() => extractSummary(text)).toThrow(text.slice(0, 20));
    });

  it('does not reject a summary that quotes such an error', () => {
    expect(extractSummary("<summary>Fixed \"You've hit your limit\" being saved.</summary>")).toContain('being saved');
  });
});
