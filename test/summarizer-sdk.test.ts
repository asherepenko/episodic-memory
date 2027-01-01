import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { openConversationSyncStateStore, syncConversations } from '../src/sync/index.js';
import { summarizeConversation } from '../src/summarizer.js';
import type { ConversationExchange } from '../src/types.js';
import { suppressConsole } from './test-utils.js';

type Reply = { error?: string; text?: string; retryForever?: string };
const sdk = vi.hoisted(() => ({ reply: (_prompt: string): Reply => ({}), calls: 0, saved: [] as unknown[] }));

// Stands in for the Claude subprocess. The error replies are what Claude Code
// 2.x sent for a wrong token, a missing login, a wrong model and no network.
vi.mock('@anthropic-ai/claude-agent-sdk', () => ({
  query: ({ prompt, options }: { prompt: string | AsyncIterable<{ message: { content: string } }>; options: { abortController: AbortController; persistSession?: boolean } }) =>
    (async function* () {
      sdk.saved.push(options.persistSession ?? true);
      const prompts = typeof prompt === 'string' ? [{ message: { content: prompt } }] : prompt;
      for await (const m of prompts) {
        sdk.calls++;
        const { error, text = '<summary>Fine.</summary>', retryForever } = sdk.reply(m.message.content);
        if (retryForever) {
          yield { type: 'system', subtype: 'api_retry', attempt: 1, error: retryForever };
          await new Promise((_, reject) => options.abortController.signal.addEventListener('abort', () => reject(new Error('aborted'))));
        }
        yield { type: 'assistant', error, message: { content: [{ type: 'text', text }] } };
        yield { type: 'result', subtype: 'success', is_error: !!error, result: text };
      }
    })(),
}));

describe('syncing while Claude cannot answer', () => {
  let dir: string;
  let restore: () => void;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'em-unavailable-'));
    process.env.TEST_DB_PATH = join(dir, 'test.db');
    process.env.EPISODIC_MEMORY_CONFIG_DIR = join(dir, 'config');
    sdk.calls = 0;
    restore = suppressConsole();
  });
  afterEach(() => {
    restore();
    delete process.env.TEST_DB_PATH;
    delete process.env.EPISODIC_MEMORY_CONFIG_DIR;
    delete process.env.EPISODIC_MEMORY_API_TIMEOUT_MS;
    rmSync(dir, { recursive: true, force: true });
  });

  function writeChat(name: string, messages: number): void {
    mkdirSync(join(dir, 'source', 'proj'), { recursive: true });
    const say = (type: string, content: string) => JSON.stringify({ type, uuid: `${name}-${type}`, timestamp: '2026-12-01T00:00:00Z', isSidechain: false, message: { role: type, content } });
    if (messages === 0) {
      writeFileSync(join(dir, 'source', 'proj', `${name}.jsonl`), `${say('user', 'ok')}\n${say('assistant', 'Done.')}\n`);
      return;
    }
    const lines = Array.from({ length: messages }, (_, i) => [
      { type: 'user', uuid: `${name}-u${i}`, timestamp: '2026-12-01T00:00:00Z', isSidechain: false, message: { role: 'user', content: `${name}: please change ${i} `.repeat(40) } },
      { type: 'assistant', uuid: `${name}-a${i}`, timestamp: '2026-12-01T00:00:01Z', isSidechain: false, message: { role: 'assistant', content: `changed ${i} `.repeat(40) } },
    ]).flat();
    writeFileSync(join(dir, 'source', 'proj', `${name}.jsonl`), lines.map(l => JSON.stringify(l)).join('\n') + '\n');
  }
  const sync = () => syncConversations(join(dir, 'source'), join(dir, 'archive'), { skipIndex: true, hasClaude: true, concurrency: 1 });
  const stateOf = (name: string) => openConversationSyncStateStore().load(join(dir, 'archive', 'proj', `${name}.jsonl`)).kind;

  describe.each([['short', 1], ['long', 16]])('a %s chat', (_, messages) => {
    it.each([
      ['authentication_failed', 'Failed to authenticate. API Error: 401 Invalid bearer token'],
      ['authentication_failed', 'Not logged in · Please run /login'],
      ['billing_error', 'Credit balance is too low'],
      ['rate_limit', "You've hit your org's monthly spend limit"],
      ['model_not_found', "There's an issue with the selected model (x)."],
      ['server_error', 'API Error: Connection refused — a firewall or proxy may be blocking it (ECONNREFUSED)'],
    ])('is not blamed for %s: %s', async (error, text) => {
      sdk.reply = () => ({ error, text });
      writeChat('c', messages);
      for (let i = 0; i < 4; i++) await sync();
      sdk.reply = () => ({});
      expect((await sync()).summarized).toBe(1);
    });

    it('is not blamed when the call times out while Claude Code is retrying a dead connection', async () => {
      process.env.EPISODIC_MEMORY_API_TIMEOUT_MS = '50';
      sdk.reply = () => ({ retryForever: 'unknown' });
      writeChat('c', messages);
      for (let i = 0; i < 4; i++) await sync();
      expect(stateOf('c')).not.toBe('poison');
    });

    it('is given up after three syncs when the error is about the chat itself', async () => {
      sdk.reply = () => ({ error: 'invalid_request', text: 'Prompt is too long' });
      writeChat('c', messages);
      for (let i = 0; i < 4; i++) await sync();
      expect(sdk.calls).toBe(3);
      expect(stateOf('c')).toBe('poison');
    });
  });

  it('stops asking after three refusals in a row, so a limit does not cost a call per chat', async () => {
    sdk.reply = () => ({ error: 'rate_limit', text: "You've hit your limit" });
    for (let i = 0; i < 8; i++) writeChat(`c${i}`, 1);
    await sync();
    expect(sdk.calls).toBe(3);
  });

  it('stops asking even when chats that need no Claude come in between', async () => {
    sdk.reply = () => ({ error: 'rate_limit', text: "You've hit your limit" });
    for (let i = 0; i < 6; i++) {
      writeChat(`${i}-real`, 1);
      writeChat(`${i}-trivial`, 0);
    }
    expect((await sync()).summarized).toBe(6);
    expect(sdk.calls).toBe(3);
  });

  it('goes on past a chat that alone makes the server fail', async () => {
    sdk.reply = prompt => (/bad:/.test(prompt) ? { error: 'server_error', text: 'API Error: 500' } : {});
    for (const name of ['1-bad', '2', '3-bad', '4', '5-bad', '6', '7-bad', '8']) writeChat(name, 1);
    expect((await sync()).summarized).toBe(4);
  });
});

// Claude Code saves every session as a chat, which sync then archives like the
// user's own. With `resume` it writes our prompts into the user's chat.
it.each([
  ['short', 1, undefined],
  ['medium', 8, 'session-1'],
  ['long', 16, undefined],
  ['long', 16, 'session-1'],
])('a summary of a %s chat (%i messages, resuming %s) leaves no chat behind', async (_, messages, sessionId) => {
  const restore = suppressConsole();
  sdk.reply = () => ({});
  sdk.saved = [];
  const exchanges = Array.from({ length: messages }, (_, i) => ({
    id: `e${i}`, userMessage: `please change ${i} `.repeat(40), assistantMessage: 'changed it '.repeat(40),
  })) as unknown as ConversationExchange[];
  await summarizeConversation(exchanges, { hasClaude: true, sessionId });
  restore();
  expect(sdk.saved).toEqual([false]);
});
