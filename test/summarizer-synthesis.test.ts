import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { openConversationSyncStateStore, syncConversations } from '../src/sync/index.js';
import type { ConversationExchange } from '../src/types.js';
import { summarizeConversation } from '../src/summarizer.js';
import { suppressConsole } from './test-utils.js';

const sdk = vi.hoisted(() => ({ synthesis: { subtype: 'success', result: '' }, failChunk: '', prompts: 0 }));

// Stands in for the Claude subprocess: chunk prompts succeed, synthesis replies as set.
vi.mock('@anthropic-ai/claude-agent-sdk', () => ({
  query: ({ prompt }: { prompt: AsyncIterable<{ message: { content: string } }> }) => (async function* () {
    for await (const m of prompt) {
      sdk.prompts++;
      if (sdk.failChunk && m.message.content.includes(sdk.failChunk)) {
        yield { type: 'result', subtype: 'success', result: 'API Error: 400 prompt is too long' };
        continue;
      }
      yield m.message.content.includes('Synthesize these part-summaries')
        ? { type: 'result', ...sdk.synthesis }
        : { type: 'result', subtype: 'success', result: '<summary>Part done.<corrections></corrections></summary>' };
    }
  })(),
}));

const exchanges = Array.from({ length: 16 }, (_, i) => ({
  id: `e${i}`, userMessage: `please change ${i} `.repeat(10), assistantMessage: 'changed it '.repeat(10),
})) as unknown as ConversationExchange[];

describe('a failed synthesis of a long conversation', () => {
  let restore: () => void;
  beforeEach(() => { restore = suppressConsole(); });
  afterEach(() => restore());

  it.each([
    ['API Error: 529', { subtype: 'success', result: 'API Error: 529 overloaded' }],
    ['error_during_execution', { subtype: 'error_during_execution', result: '' }],
  ])('falls back to the part summaries on %s, unless told not to', async (message, reply) => {
    sdk.synthesis = reply;
    const summary = await summarizeConversation(exchanges, { hasClaude: true });
    expect(summary).toContain('Part done.');
    expect(summary).not.toContain(message);
    await expect(summarizeConversation(exchanges, { hasClaude: true, requireSynthesis: true })).rejects.toThrow(message);
  });
});

describe('syncing a long conversation', () => {
  let dir: string;
  let restore: () => void;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'em-synthesis-'));
    process.env.TEST_DB_PATH = join(dir, 'test.db');
    process.env.EPISODIC_MEMORY_CONFIG_DIR = join(dir, 'config');
    restore = suppressConsole();
  });
  afterEach(() => {
    restore();
    sdk.failChunk = '';
    delete process.env.TEST_DB_PATH;
    delete process.env.EPISODIC_MEMORY_CONFIG_DIR;
    rmSync(dir, { recursive: true, force: true });
  });

  function writeChat(messages: ConversationExchange[]): { source: string; archive: string } {
    const source = join(dir, 'source');
    mkdirSync(join(source, 'proj'), { recursive: true });
    const lines = messages.flatMap((e, i) => [
      { type: 'user', uuid: `u${i}`, timestamp: '2026-12-01T00:00:00Z', isSidechain: false, message: { role: 'user', content: e.userMessage } },
      { type: 'assistant', uuid: `a${i}`, timestamp: '2026-12-01T00:00:01Z', isSidechain: false, message: { role: 'assistant', content: e.assistantMessage } },
    ]);
    writeFileSync(join(source, 'proj', 'c.jsonl'), lines.map(l => JSON.stringify(l)).join('\n') + '\n');
    return { source, archive: join(dir, 'archive') };
  }

  // An open chat is synced again and again as it grows. Each part costs a call.
  it('asks claude only for the parts that are new since the last sync', async () => {
    sdk.synthesis = { subtype: 'success', result: '<summary>All done.</summary>' };
    const promptsFor = async (messages: ConversationExchange[]) => {
      const before = sdk.prompts;
      const { source, archive } = writeChat(messages);
      await syncConversations(source, archive, { skipIndex: true, hasClaude: true });
      return sdk.prompts - before;
    };
    const more = exchanges.slice(0, 4);

    expect(await promptsFor(exchanges)).toBe(3); // 2 parts and the synthesis
    expect(await promptsFor([...exchanges, ...more])).toBe(2); // 1 new part and the synthesis
    expect(await promptsFor([...exchanges, ...more, ...more])).toBe(2); // part 3 grew
  });

  it('is given up after three syncs when one part always fails, though the others succeed', async () => {
    const { source, archive } = writeChat(exchanges);
    sdk.failChunk = 'part 2/2';

    for (let i = 0; i < 3; i++) await syncConversations(source, archive, { skipIndex: true, hasClaude: true });
    expect(openConversationSyncStateStore().load(join(archive, 'proj', 'c.jsonl'))).toMatchObject({ kind: 'poison', attempts: 3 });
    const before = sdk.prompts;
    await syncConversations(source, archive, { skipIndex: true, hasClaude: true });
    expect(sdk.prompts).toBe(before);
  });
});
