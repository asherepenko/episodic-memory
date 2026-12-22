# Episodic Memory

Semantic search for agent conversations. Remember past discussions, decisions, and patterns.

> **Note:** This is a fork of [obra/episodic-memory](https://github.com/obra/episodic-memory) with additional features and fixes.

## Testimonial

From an AI coding assistant's perspective:

Episodic memory fundamentally changes how I collaborate with
developers on complex codebases. Instead of treating each conversation
as isolated, I can now search our shared history semantically -
finding not just what was discussed, but why decisions were made.

When a developer asks me to implement something "like we did with
X," I can search our past conversations, find the relevant discussion,
and understand both the technical approach and the reasoning behind
it. This means I don't have to re-explain architectural patterns,
and I avoid suggesting solutions we've already tried and rejected.

The semantic search is crucial - searching for "provider catalog"
surfaces conversations about API design patterns even when those
exact words weren't used. It captures the meaning of our discussions,
not just keyword matches.

Most valuable is that it preserves context that lives nowhere else:
the trade-offs discussed, the alternatives considered, the user's
preferences and constraints. Code comments explain what, documentation
explains how, but episodic memory preserves why - and that makes
me a far more effective collaborator across sessions.

**Concrete impact:**
 - Faster problem-solving (minutes vs. exploring/re-learning the
 codebase) - Better continuity across sessions (I remember what we
 tried before) - More informed suggestions (I understand the project's
 evolution and patterns) - Less repetition (both of us spend less
 time re-explaining context)

It's the difference between being a stateless tool and being a true
collaborative partner who remembers our journey together.

_— Claude Sonnet 4.5, October 14, 2025_
_Conversation ID: 216ad284-c782-45a4-b2ce-36775cdb5a6c_

## Installation

### As a Claude Code plugin (Recommended)

The plugin provides MCP server integration, automatic session-end indexing, and seamless access to your conversation history.

```bash
# Register the marketplace, then install
/plugin marketplace add asherepenko/episodic-memory
/plugin install episodic-memory@asherepenko-claude-marketplace
```

Or install directly from GitHub without registering the marketplace:

```bash
/plugin install github:asherepenko/episodic-memory
```

The plugin automatically:
- Indexes conversations at the end of each session
- Exposes MCP tools for searching and viewing conversations
- Makes your conversation history searchable via natural language

Plugin managers copy the plugin bundle but do not run npm lifecycle scripts at
download time. On the plugin's automatic MCP activation, episodic-memory
installs its runtime dependencies with optional packages explicitly enabled;
this includes the platform-native Claude SDK and SQLite binaries. No manual
`npm install` or first command invocation is required. The first activation can
take roughly 30–60 seconds while the dependencies are downloaded.

### As a Codex plugin

This repository includes a Codex plugin manifest at `.codex-plugin/plugin.json`.
Codex support requires `codex-cli 0.130.0` or newer.

For local testing, build the plugin, add this repo as a local marketplace, then
install/enable it from `/plugins`:

```bash
npm run build
codex features enable hooks
codex plugin marketplace add /path/to/episodic-memory
```

Then start Codex, open `/plugins`, install and enable `episodic-memory` from
`Episodic Memory Dev`, open `/hooks`, review the Episodic Memory hook, and press
`t` to trust it.

The Codex plugin:
- Syncs conversations from `~/.codex/sessions`
- Exposes the same MCP search/read tools
- Installs the same memory skill, with Codex-specific direct MCP guidance
- Runs a `SessionStart` hook after the user reviews and trusts it in `/hooks`

Enable hooks before relying on automatic sync:

```bash
codex features enable hooks
```

On older Codex releases where `codex features list` shows an active `plugin_hooks` feature, enable `plugin_hooks` instead. Do not enable it when its status is `removed`.

Then open `/hooks` in Codex, review the Episodic Memory hook, and press `t` to trust it. New or modified Codex hooks are listed but do not run until trusted.

See [docs/CODEX.md](docs/CODEX.md) for the full Codex setup, trust, troubleshooting, and E2E test workflow.

#### Manual plugin install (alternative)

If the `/plugin install` command is unavailable, clone and link manually:

```bash
# Clone the repo
git clone https://github.com/asherepenko/episodic-memory.git
cd episodic-memory
npm install && npm run build

# Install globally so the CLI is on PATH
npm install -g .

# Register the plugin with Claude Code
# Point CLAUDE_PLUGIN_ROOT to the cloned directory, then in Claude Code:
/plugin install /path/to/episodic-memory
```


## Usage

### Quick Start

```bash
# Sync conversations from agents and index them
episodic-memory sync

# Search your conversation history
episodic-memory search "React Router authentication"

# View index statistics
episodic-memory stats

# Diagnose Codex setup
episodic-memory doctor codex

# Display a conversation
episodic-memory show path/to/conversation.jsonl
```

### Command Line

```bash
# Unified command interface
episodic-memory <command> [options]

# Sync and index new conversations
episodic-memory sync

# Index conversations manually
episodic-memory index --cleanup
episodic-memory index --summaries   # index every session summary now (sync does up to 500 per run)
episodic-memory index --resummarize --since 2026-01-01T00:00:00Z --dry-run   # count summaries with no corrections data; drop --dry-run to redo them

# Search conversations
episodic-memory search "React Router authentication"
episodic-memory search --text "a1b2c3d4 parseManifest"   # keywords only
episodic-memory search --after 2025-09-01 "refactoring"
episodic-memory search --project my-app "auth flow"
episodic-memory search --git-branch feature/login "validation"
episodic-memory search --repo ~/src/my-app "auth flow"   # this repo and its worktrees only (absolute path)
episodic-memory search --text -- -dash-leading-query     # everything after -- is the query
episodic-memory search --min-score 0.7 "auth flow"   # drop weak semantic matches
episodic-memory search --all-exchanges "auth flow"   # every matching exchange, not one per conversation

# Multi-concept AND search (positional args)
episodic-memory search "React Router" "authentication" "JWT"

# Display a conversation in readable format
episodic-memory show path/to/conversation.jsonl
episodic-memory show --format html conversation.jsonl > output.html

# View statistics
episodic-memory stats
```

### Legacy Commands

The original commands are still available for backward compatibility:

```bash
episodic-memory-index
episodic-memory-search "query"
```

### In your agent

The plugin automatically syncs and indexes conversations from the harness that starts it. Reference past work in natural conversation — the `remembering-conversations` skill dispatches the `search-conversations` agent automatically when recall is needed. Example prompts:

- "How did we handle authentication in React Router?"
- "The conversation about async testing patterns"
- "Error message about sqlite-vec initialization"
- "Git commit SHA for the routing refactor"

In Codex, the skill guides the agent to use the episodic-memory MCP search/read tools directly when an agent-dispatch path is not available.

## API Configuration

By default, episodic-memory uses your Claude Code authentication for Claude Code summarization. Codex-indexed sessions with a session ID are summarized through `codex app-server` by creating an ephemeral `thread/fork`, so the summary can use Codex session context and reasoning summaries without appending to the original rollout.

To route summarization through a custom Anthropic-compatible endpoint or override the model:

```bash
# Override model (default: haiku)
export EPISODIC_MEMORY_API_MODEL=opus

# Override fallback model on error (default: sonnet)
export EPISODIC_MEMORY_API_MODEL_FALLBACK=sonnet

# Route through custom endpoint
export EPISODIC_MEMORY_API_BASE_URL=https://your-endpoint.com/api/anthropic
export EPISODIC_MEMORY_API_TOKEN=your-token

# Increase timeout for slow endpoints (milliseconds)
export EPISODIC_MEMORY_API_TIMEOUT_MS=3000000

# Override Codex binary path if needed (default: codex)
export EPISODIC_MEMORY_CODEX_BIN=/path/to/codex

# Parallel summary workers per sync (default: 2)
export EPISODIC_MEMORY_CONCURRENCY=8
```

These settings only affect episodic-memory's summarization calls, not your interactive agent sessions.

**Tuning the background hook:** the SessionStart hook runs a bare `sync --background` and inherits the session's environment, so it does not set a concurrency of its own (it defaults to `2`). To make the background sync summarize faster on a large backlog, export `EPISODIC_MEMORY_CONCURRENCY` in the environment your agent session inherits — the hook will pick it up. Raise it cautiously: higher concurrency means more simultaneous summarizer API calls and more rate-limit pressure. For a one-off manual catch-up, prefer the `--concurrency` flag (below) instead of changing the environment.

Codex summarization requires `codex-cli 0.130.0` or newer. If Codex app-server summarization is unavailable, sync logs the reason and falls back to transcript-text summarization.

### What's Affected

| Component | Uses custom config? |
|-----------|---------------------|
| Summarization | Yes (up to `--limit` calls/sync, default 50, newest first, 5-minute budget) |
| Embeddings | No (local Transformers.js) |
| Search | No (local SQLite) |
| MCP tools | No |

## Commands

### `episodic-memory sync`

**Recommended for plugin hooks.** Copies new conversations from `~/.claude/projects`, `~/.claude/transcripts`, and `~/.codex/sessions` to archive and indexes them.

Features:
- Only copies new or modified files (fast on subsequent runs)
- Archives a distilled copy: drops attachments, queue operations, API request dumps and progress records, replaces images with a placeholder, and trims tool results and large tool inputs to 2 KB (with the original size noted). Conversation text and thinking are kept whole
- Generates embeddings for semantic search
- Atomic operations - safe to run concurrently
- Idempotent - safe to call repeatedly
- Background hook output is written to `~/.config/superpowers/logs/episodic-memory.log` unless `EPISODIC_MEMORY_CONFIG_DIR` changes the memory directory

**Options:**
- `--background` — fork and return immediately (use in hooks)
- `--limit <n>` — max summaries to generate per run, newest first (default: `50`). A run also stops starting new summaries after `EPISODIC_MEMORY_SUMMARY_BUDGET_SEC` seconds (default `300`; `0` = no time limit)
- `--concurrency <n>` / `-c <n>` — parallel summary workers, `1`–`16` (overrides `EPISODIC_MEMORY_CONCURRENCY`; default `2`)

**Examples:**
```bash
# Sync all new conversations (up to 10 summaries)
episodic-memory sync

# Generate more summaries in one pass
episodic-memory sync --limit 50

# Catch up a backlog faster with 8 parallel summary workers
episodic-memory sync --limit 100 --concurrency 8

# Background mode for hooks
episodic-memory sync --background
```

**Usage in Claude Code:**
Add to `.claude/hooks/session-end`:
```bash
#!/bin/bash
episodic-memory sync --background
```

### `episodic-memory backfill`

Distills conversations archived before sync started distilling them. Rewrites each file in place (temp file and rename, original modification time kept), removes its index rows and indexes it again, because its line numbers moved.

```bash
# See how much space it would save; changes nothing
episodic-memory backfill --dry-run

# Distill one archive project, then everything
episodic-memory backfill --project -Users-me-src-app
episodic-memory backfill
```

- `--dry-run` — report bytes saved, write nothing
- `--project <name>` — one archive project directory (exact name)
- `--no-index` — skip re-indexing; the next `sync` picks the files up

A real run refuses while a sync is running.

### `episodic-memory stats`

Display index statistics including conversation counts, date ranges, and project breakdown.

```bash
episodic-memory stats
```

Stats also flags exchanges still on an old embedding model and conversations permanently skipped after repeated summary failures (retry those with `EPISODIC_MEMORY_RETRY_ALL=1 episodic-memory sync`).

### `episodic-memory status`

At-a-glance health check. Reports whether the native SQLite binding loaded, whether the index database exists, conversation/summary/exchange counts, the last sync time, stale-embedding count, and permanently-skipped (poison) conversations. Exits non-zero when the core engine is unhealthy (binding missing or database not yet created) — handy in scripts.

```bash
episodic-memory status
```

### `episodic-memory doctor`

Diagnose local integration issues.

```bash
episodic-memory doctor codex
```

The Codex doctor checks the Codex version, plugin hook feature state, MCP server registration, transcript directory, database path, and background sync log path.

```bash
episodic-memory doctor install
episodic-memory doctor install --repair
```

The install doctor finds every episodic-memory plugin install under the Claude
Code and Codex plugin caches and reports any that are missing files. A partial
`/plugin install` can leave a version directory without its `cli/` scripts or
host manifest, which surfaces only as a repeating MCP connect timeout. `--repair`
restores the missing paths from a matching local copy of the same version;
existing files are never overwritten.

The plugin also repairs itself at startup whenever one of its own entry points
survived. `doctor install --repair` is for the case where none did — run it from
any other working copy, or after reinstalling.

### Codex E2E Verification

The repository includes an opt-in live Codex E2E test. It creates an isolated temporary `CODEX_HOME`, installs a copied plugin bundle, trusts the hook, runs Codex sessions in `tmux`, and verifies archive -> summary -> index -> MCP recall.

```bash
npm run build
EPISODIC_MEMORY_RUN_CODEX_E2E=1 npm run test:codex-e2e
```

### Claude E2E Verification

The repository also includes an opt-in live Claude Code E2E test. It loads this repo as a session plugin with `--plugin-dir`, constrains the hook to a temporary transcript source, and verifies archive -> summary -> index -> MCP recall.

```bash
npm run build
EPISODIC_MEMORY_RUN_CLAUDE_E2E=1 npm run test:claude-e2e
```

This test uses your normal Claude Code auth and writes small test transcripts to your normal Claude transcript directory. The archive and index are isolated in a temporary `EPISODIC_MEMORY_CONFIG_DIR`.

### `episodic-memory index`

Manual indexing tools for bulk operations and maintenance. See `episodic-memory index --help` for full options.

Common operations:
- `--cleanup` - Index all unprocessed conversations
- `--verify` - Check index health
- `--repair` - Fix detected issues
- `--summaries` - Index every session summary (decisions and changes) into its own search tables. It takes the sync lock and prints progress. Each sync already indexes up to 500 summaries, newest first, so you only need this to catch up at once.

### `episodic-memory search`

Search indexed conversations using semantic similarity and keyword (BM25) ranking. See `episodic-memory search --help` for full options.

- **Session summaries count.** Each session's summary is searched too. A session whose summary decisions match ranks high even if no single message does, and results print up to three `Decisions:` lines.
- **`--repo PATH`** keeps results to one repo: sessions whose working directory is `PATH`, a folder under it, or a worktree under `PATH__worktrees/`. The path must be absolute. Output starts with a `Scope:` line.
- **Recent work ranks a little higher.** A year-old match can lose to a week-old one at most two places below it. Set `EPISODIC_MEMORY_RECENCY_WEIGHT` (0 to 0.5, default 0.05); `0` turns it off.

### `episodic-memory show`

Display a conversation from a JSONL file in human-readable format.

**Options:**
- `--format markdown` (default) - Plain text markdown output suitable for terminal or Claude
- `--format html` - Pretty HTML output for viewing in a browser

**Examples:**
```bash
# View in terminal
episodic-memory show conversation.jsonl | less

# Generate HTML for browser
episodic-memory show --format html conversation.jsonl > output.html
open output.html
```

## Architecture

- **Core package** - TypeScript library for indexing and searching conversations
- **CLI tools** - Unified command-line interface for manual use
- **MCP Server** - Model Context Protocol server exposing search and conversation tools
- **Claude Code plugin** - Integration with Claude Code (auto-indexing, MCP tools, hooks)
- **Codex plugin** - Integration with Codex (manifest, MCP config, hooks, skills)

## How It Works

1. **Sync** - Copies conversation files from agent transcript directories to archive
2. **Parse** - Extracts user-agent exchanges from Claude Code JSONL or Codex rollout JSONL
3. **Embed** - Generates vector embeddings using Transformers.js (local, offline)
4. **Index** - Stores in SQLite with sqlite-vec for fast similarity search
5. **Search** - Hybrid search: vector similarity and BM25 keyword ranking (SQLite FTS5) over exchanges and session summaries, fused with reciprocal rank fusion and a small recency term; one result per conversation by default

## Excluding Conversations

Conversations containing this marker anywhere in their content will be archived but not indexed:

```
<INSTRUCTIONS-TO-EPISODIC-MEMORY>DO NOT INDEX THIS CHAT</INSTRUCTIONS-TO-EPISODIC-MEMORY>
```

**Automatic exclusions:**
- Conversations where Claude generates summaries (marker in system prompt)
- Meta-conversations about conversation processing

**Use cases:**
- Sensitive work conversations
- Tool invocation sessions (summarization, analysis)
- Test or experimental sessions
- Any conversation you don't want searchable

The marker can appear in any message (user or assistant) and excludes the entire conversation from the search index.

## MCP Server

When installed as an agent plugin, episodic-memory provides an MCP (Model Context Protocol) server that exposes tools for searching and viewing conversations.

### Available MCP Tools

#### `search`

Search indexed conversations using semantic similarity and keyword (BM25) ranking.

**Single-concept search**: Pass a string query
```json
{
  "query": "React Router authentication",
  "mode": "vector",
  "limit": 10
}
```

**Multi-concept AND search**: Pass an array of concepts
```json
{
  "query": ["React Router", "authentication", "JWT"],
  "limit": 10
}
```

**Parameters:**
- `query` (string | string[]): Single string for regular search, or array of 2-5 strings for multi-concept AND search
- `mode` ('vector' | 'text' | 'both'): Search mode for single-concept searches (default: 'both')
- `limit` (number): Max results, 1-50 (default: 10)
- `after` (string, optional): Only show conversations after YYYY-MM-DD
- `before` (string, optional): Only show conversations before YYYY-MM-DD
- `project` (string, optional): Filter by project name (exact match)
- `session_id` (string, optional): Filter by session ID (exact match)
- `all_exchanges` (boolean, optional): Return every matching exchange instead of one per conversation (default: false)
- `git_branch` (string, optional): Filter by git branch name (exact match)
- `repo` (string, optional): Absolute path of a repo's main checkout. Only sessions in that repo, its subfolders and its `{repo}__worktrees/` are searched. A relative path is rejected; `/` means no filter. JSON output then carries `scope`
- `response_format` ('markdown' | 'json'): Output format (default: 'markdown'). JSON results carry `decisions` when the session summary has any

#### `read`

Read a full conversation in readable markdown format. Supports `startLine`/`endLine` pagination for large transcripts.

```json
{
  "path": "/path/to/conversation.jsonl",
  "startLine": 1,
  "endLine": 200
}
```

**Parameters:**
- `path` (string): Absolute path to the JSONL conversation file. Must resolve inside the archive directory (`~/.config/superpowers/conversation-archive/` or `$EPISODIC_MEMORY_CONFIG_DIR`); paths outside are rejected.
- `startLine` (number, optional): 1-indexed inclusive start
- `endLine` (number, optional): 1-indexed inclusive end

### Using the MCP Server Directly

The MCP server can also be used outside of Claude Code with any MCP-compatible client:

```bash
# Run the MCP server (stdio transport)
episodic-memory-mcp-server
```

## Development

```bash
# Install dependencies
npm install

# Run tests
npm test

# Build
npm run build
```

On a fresh clone, the first `npm test` downloads the embedding model, which can exceed the default per-test timeouts. Raise the ceiling with `EPISODIC_MEMORY_TEST_TIMEOUT_MS` (it only extends timeouts, never shortens them):

```bash
EPISODIC_MEMORY_TEST_TIMEOUT_MS=180000 npm test
```

### Retrieval eval

`scripts/eval-search/run.ts` measures search quality: R@5, R@10 and MRR of the gold conversation, per dev / held-out split (fixed by question id) and per question kind. Questions are JSONL lines `{"qid","kind","query","gold_session"}`, plus an optional absolute `repo` that scopes that question's search. Keep a question set built from a real archive in `.eval/` (gitignored); `scripts/eval-search/fixture/` holds a small synthetic set used by the tests. Run it against a copy of the index, never the live one, because opening a database runs migrations:

```bash
EPISODIC_MEMORY_DB_PATH=/path/to/copy/db.sqlite npx tsx scripts/eval-search/run.ts \
  --questions .eval/questions.local.jsonl --label after --options '{"mode":"both"}' \
  --ranks-out .eval/after.jsonl --compare .eval/before.jsonl
```

Tune on dev; read held-out once per change.

## License

MIT
