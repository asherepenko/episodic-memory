import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { spawnSync } from 'child_process';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { initDatabase } from '../src/db.js';
import { EMBEDDING_VERSION } from '../src/embeddings.js';

const root = path.resolve(__dirname, '..');
const REPO = '/r/dotfiles';

interface Seed {
  name: string;
  user: string;
  cwd: string;
  decisions?: string;
}

describe('MCP search repo scope', () => {
  let dir: string;
  let env: Record<string, string>;
  let client: Client;
  const archive = (name: string) => path.join(dir, 'archive', 'proj', `${name}.jsonl`);

  function seed(db: ReturnType<typeof initDatabase>, s: Seed): void {
    fs.mkdirSync(path.dirname(archive(s.name)), { recursive: true });
    fs.writeFileSync(archive(s.name), '');
    const id = `ex-${s.name}`;
    const ts = '2026-01-01T00:00:00.000Z';
    db.prepare(`INSERT INTO exchanges (id, project, timestamp, user_message, assistant_message, archive_path,
      line_start, line_end, is_sidechain, session_id, cwd, embedding_version) VALUES (?, 'proj', ?, ?, 'ok', ?, 1, 2, 0, ?, ?, ?)`)
      .run(id, ts, s.user, archive(s.name), `sess-${s.name}`, s.cwd, EMBEDDING_VERSION);
    if (!s.decisions) return;
    db.prepare(`INSERT INTO session_summaries (archive_path, exchange_id, session_id, project, cwd, timestamp, decisions, changes, body, summary_mtime_ms)
      VALUES (?, ?, ?, 'proj', ?, ?, ?, '', ?, 0)`)
      .run(archive(s.name), id, `sess-${s.name}`, s.cwd, ts, s.decisions, s.decisions);
  }

  async function search(args: Record<string, unknown>): Promise<{ text: string; isError: boolean }> {
    const res = await client.callTool({ name: 'search', arguments: { mode: 'text', ...args } });
    const content = res.content as Array<{ type: string; text: string }>;
    return { text: content[0].text, isError: Boolean(res.isError) };
  }

  beforeAll(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'em-mcp-search-'));
    env = {
      ...(process.env as Record<string, string>),
      TEST_DB_PATH: path.join(dir, 'test.db'),
      EPISODIC_MEMORY_CONFIG_DIR: path.join(dir, 'config'),
    };
    process.env.TEST_DB_PATH = env.TEST_DB_PATH;
    process.env.EPISODIC_MEMORY_CONFIG_DIR = env.EPISODIC_MEMORY_CONFIG_DIR;
    const db = initDatabase();
    seed(db, { name: 'inEx', user: 'zebra exchange hit', cwd: `${REPO}/agents` });
    seed(db, { name: 'inSum', user: 'what should we have for lunch', cwd: REPO, decisions: 'zebra summary decision' });
    seed(db, { name: 'outEx', user: 'zebra exchange hit elsewhere', cwd: '/elsewhere' });
    seed(db, { name: 'outSum', user: 'what should we have for lunch', cwd: '/elsewhere', decisions: 'zebra summary decision elsewhere' });
    db.close();
    delete process.env.TEST_DB_PATH;
    delete process.env.EPISODIC_MEMORY_CONFIG_DIR;

    client = new Client({ name: 'mcp-search-test', version: '0.0.0' });
    await client.connect(new StdioClientTransport({ command: process.execPath, args: [path.join(root, 'dist/mcp-server.js')], env, stderr: 'ignore' }));
  }, 60_000);

  afterAll(async () => {
    await client?.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('mcp: a relative repo is a validation error', async () => {
    const res = await search({ query: 'zebra', repo: 'rel/path' });
    expect(res.isError).toBe(true);
    // The schema rejects it before the search runs: normalizeRepo's own error says `got "..."` instead.
    expect(res.text).toMatch(/repo must be an absolute path/);
    expect(res.text).toContain('"path"');
    expect(res.text).not.toContain('got "');
  });

  it('mcp: rerank is no longer a parameter', async () => {
    const res = await search({ query: 'zebra', rerank: true });
    expect(res.isError).toBe(true);
    expect(res.text).toMatch(/rerank/);
  });

  it('mcp: repo scopes both the exchange and the summary search', async () => {
    const unscoped = JSON.parse((await search({ query: 'zebra', response_format: 'json' })).text);
    expect(unscoped.results).toHaveLength(4);
    expect(unscoped.scope).toBeUndefined();

    const scoped = JSON.parse((await search({ query: 'zebra', repo: REPO, response_format: 'json' })).text);
    const found = scoped.results.map((r: { exchange: { archivePath: string } }) => path.basename(r.exchange.archivePath, '.jsonl')).sort();
    expect(found).toEqual(['inEx', 'inSum']);
  });

  it('mcp: JSON output carries scope and decisions, markdown starts with the Scope line', async () => {
    const json = JSON.parse((await search({ query: 'zebra', repo: `${REPO}/`, response_format: 'json' })).text);
    expect(json.scope).toBe(REPO);
    const withDecisions = json.results.find((r: { decisions?: string[] }) => r.decisions);
    expect(withDecisions.decisions).toEqual(['zebra summary decision']);

    const md = (await search({ query: 'zebra', repo: REPO })).text;
    expect(md.startsWith(`Scope: ${REPO} and its worktrees\n`)).toBe(true);
    expect(md).toContain('   Decisions:\n   - zebra summary decision\n');
  });
});

describe('CLI --repo validation', () => {
  it('cli: a relative --repo exits 2 with an absolute-path message', () => {
    const res = spawnSync(process.execPath, [path.join(root, 'dist/cli/episodic-memory.js'), 'search', '--repo', 'rel/path', 'zebra'], { encoding: 'utf-8', timeout: 30_000 });
    expect(res.status).toBe(2);
    expect(res.stderr).toMatch(/absolute/);
  });
});
