# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.0.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [1.20.1] - 2027-01-01

### Fixed
- **Writing summaries no longer leaves chats behind.** Claude Code saved the plugin's requests for summaries as chats, and sync archived them like yours. On one archive of 77,000 files, 46,500 were such leftovers. They took 6.7 GB and a quarter of the results in test searches. Summaries made by continuing an existing chat also added the request to that chat; that stops too. Leftovers from earlier versions are not removed.

## [1.20.0] - 2027-01-01

### Changed
- **Open chats cost far fewer Claude calls.** A chat of more than 15 messages is summarized in parts, and every sync used to redo all of them when the chat grew. Finished parts are now kept beside the transcript, and only new ones are sent. In one month of real use, 86% of the part requests were repeats.
- **Sync and `status` start much faster on a large archive.** Both opened the small state file of every conversation. With 30,000 conversations on a USB drive, a sync that writes no summaries now takes about 5 seconds (it took 33 to 75), and `status` 2 to 5 once the drive has the files cached (it took 13).
- **`status` and `stats` show how many summaries are really waiting.** They used to call every conversation without a summary pending, including the ones that will never get one. Chats that grew since their summary now count as waiting too.
- **Installs are about 300 MB smaller.** Libraries for other operating systems and for browsers are deleted after install.

### Fixed
- **An error message is no longer saved as a summary.** "You've hit your limit", "Prompt is too long" and refusals were stored as if they were the summary, so the conversation was never tried again.
- **Hitting a usage limit, being logged out or offline no longer counts against a conversation.** Three such syncs used to skip it for good. A sync also stops asking Claude after three such errors in a row, instead of trying every conversation.
- **`index --rebuild` writes the summaries it deleted again.** The conversations stayed marked as summarized, so no later sync did it.

## [1.19.0] - 2027-01-01

### Changed
- **The first search after a break is much faster.** On a 3.4 GB index of 131,000 exchanges on a USB drive, a first search inside one repo went from 50 to 8 seconds, and a first search everywhere from 23 to 9. Searches after that went from 3.1 to 0.8 seconds. The search used to open every matching conversation to check one flag; it now checks an index. Results and their order are the same.
- **Installs are about 340 MB smaller if you have Claude Code.** The plugin came with its own copy of Claude Code for writing summaries. It now deletes that copy at install time when `~/.local/bin/claude`, where Claude Code's own installer puts it, is the same version or newer, and uses yours. Otherwise the copy stays. If you remove or downgrade `claude` later, the next sync fetches the copy again.

### Fixed
- **A sync lock left by a release before 1.4.12 is respected while its owner is running.** It was read as broken, so a second sync could start beside the first.
- **A missing `sqlite-vec` platform package is now found and repaired at startup.** It was only repaired when the bundled Claude Code was missing too.

## [1.18.1] - 2027-01-01

### Security
- **Updated the libraries built into the MCP server.** `fast-uri`, the MCP SDK and `zod` had published security advisories, and are now on versions with none. The `zod` one matters here, because it checks every search your agent sends: a very large input could use up memory. The others are in code for web requests, sign-in and web addresses, which this server does not use.

### Changed
- **Every library inside the server bundle is pinned to an exact version,** including the ones pulled in by other libraries, and a test fails when the shipped bundle does not match those versions.
- **A search with more than 5 concepts gets a longer error message.** It is refused as before, and the message still says the limit is 5.

## [1.18.0] - 2027-01-01

### Removed
- **Intel Mac support.** Every install also downloaded a second, older copy of the embedding library that only Intel Macs used. It is gone, which makes the install about 200 MB smaller. Apple Silicon Macs, Linux and Windows keep the same library version, so the model is not downloaded again and nothing is re-indexed. On an Intel Mac, stay on 1.17.0: from this version new conversations are not indexed there, and search only matches keywords in what was indexed before.

## [1.17.0] - 2026-12-22

### Added
- **Fill in corrections for older summaries.** `episodic-memory index --resummarize --since <time>` writes a new summary for conversations whose summary has no corrections data, using the archived transcripts, so no session needs a restart. Add `--dry-run` to see how many conversations and model calls it takes, and `--project` or `--limit` to do fewer. The old summary stays if the new one fails or is worse. Redone sessions show up in `summaries --after-seq`. A large run can take hours and sync is skipped until it ends, so use `--limit` to go in steps.

### Fixed
- **An API error is no longer saved as a summary.** When Claude's API failed and sent the error back as text, that text could become the conversation's summary. It now counts as a failed attempt. If only the last step of a long conversation fails, its part summaries are used.
- **A long conversation that always fails partway is given up after three attempts.** Its finished parts reset the count, so every sync tried it again and paid for it again.

## [1.16.0] - 2026-12-21

### Removed
- **Cross-encoder rerank.** The opt-in `--rerank` flag, the MCP `rerank` parameter and the `EPISODIC_MEMORY_RERANK` / `EPISODIC_MEMORY_RERANK_MODEL` settings are gone. On 15 real past searches, judged blind, it ranked no better than the default search, put the right session first less often (7 of 15 vs 11 of 15), and was about 5× slower once warm and minutes slower cold. Passing `--rerank` now prints an error instead of being treated as a search word; an MCP call that sends `rerank` gets a validation error. The reranker model is no longer downloaded.

### Fixed
- **A fresh clone runs its tests without a build first.** `src/version.ts` is now committed, so tests and type checks no longer fail with "Cannot find module ../src/version.js".
- **Builds ship the same bundled libraries.** `zod`, the MCP SDK and `marked`, which are built into `dist/mcp-server.js`, are pinned to exact versions, so a fresh install no longer slips newer copies into the bundle.

## [1.15.0] - 2026-12-19

### Added
- **Summaries now record when you corrected the agent.** New session summaries carry a corrections block: what the agent did, what you said, and how it was fixed. Claude and Codex summaries both write it. Older summaries are unchanged and read as "no corrections data".
- **Export summaries as JSON.** `episodic-memory summaries --since <time> --json` prints each session's decisions and corrections in a fixed, versioned shape (version 1, see `docs/export-contract.md`). Add `--repo PATH` to keep one repo and its worktrees, and `--after-seq N` to get only what changed since your last run.

### Fixed
- **Opening the database no longer waits on a running sync.** An up-to-date database now opens without taking the write lock.

## [1.14.1] - 2026-12-18

### Fixed
- **`episodic-memory status` reads cleanly again.** The summary index row ran into its numbers (`Summary index7,740`). It is now the `Decisions` row, with the same counts.

## [1.14.0] - 2026-12-18

### Added
- **Search answers from what each session decided.** Session summaries are now indexed in their own keyword and vector tables. A session whose summary decisions match your query ranks high even when no single message does, and every result prints up to three `Decisions:` lines (MCP JSON carries all of them in `decisions`). Each sync indexes up to 500 summaries, newest first; run `episodic-memory index --summaries` to index them all at once.
- **Search one repo and its worktrees.** The MCP `repo` parameter and the CLI `--repo PATH` keep results to sessions whose working directory is that absolute path, a folder under it, or a worktree under `PATH__worktrees/`. This works the same for Claude Code and Codex sessions. Output starts with a `Scope:` line, and an empty result says how to search every repo.
- **`--` ends the search options.** Every word after it is part of the query, so a query that starts with `-` works.

### Changed
- **Ranking changed: recent work ranks a little higher.** A fused score loses at most 5% with age, so a year-old match can lose to a week-old one at most two places below it. Set `EPISODIC_MEMORY_RECENCY_WEIGHT=0` to turn it off.
- **Snippets show the matched text.** A result's snippet is now the part of the exchange around the first query word, not the first 200 characters of the prompt.

### Rollback
- **Going back to 1.13.3 is safe.** It ignores the new tables. Turning off recency needs only `EPISODIC_MEMORY_RECENCY_WEIGHT=0`.

## [1.13.3] - 2026-12-09

### Changed
- **Wording now says "agents" instead of "Claude Code and Codex".** The CLI help, MCP tool description, README, skill and plugin descriptions use the general term. Nothing about what gets synced or searched has changed.

## [1.13.2] - 2026-12-04

### Changed
- **`CLAUDE.md` is now a symlink to `AGENTS.md`.** Codex and Claude Code both read `AGENTS.md`. A fresh Codex install copies the plugin without the symlink, so its hook fingerprint is unaffected.

### Fixed
- **No more `unsupported plugin entry type: …/node_modules/.bin/…` when Codex fingerprints the plugin.** npm's `.bin` shims are symlinks and nothing in the plugin uses them, so the install step now removes that directory.

## [1.13.1] - 2026-11-21

### Fixed
- **Search no longer fails when the reranker can't load.** With reranking on, a reranker model that won't download or load now gives one warning, and search keeps its normal ranking instead of erroring.
- **Tests stay off your real Codex history.** The test suite now points `CODEX_HOME` at an empty temp folder, so it never reads `~/.codex`.

## [1.13.0] - 2026-11-21

### Added
- **Turn off automatic sync.** Set `EPISODIC_MEMORY_DISABLE_AUTO_SYNC=1` and the session hooks stop running `sync --background`. Running `sync` yourself still works.
- **Index without summaries.** `sync --no-summaries`, or `EPISODIC_MEMORY_SKIP_SUMMARIES=1`, copies and indexes conversations but makes no Claude calls.

### Changed
- **Embedding no longer takes every CPU core.** It uses half your cores, up to 4. Set `EPISODIC_MEMORY_EMBED_THREADS` to choose another number. Search results do not change.
- **Huge messages stay small in the index.** A message over 100,000 characters, such as a pasted log, is stored as its first 60,000 and last 40,000 characters with a note of how much was cut. It is still searchable, and the full text stays in the archive. Change the limit with `EPISODIC_MEMORY_MAX_MESSAGE_CHARS` (`0` turns it off).

### Fixed
- **No more "database is locked" when two syncs overlap.** SQLite now waits up to 5 seconds for a lock (`EPISODIC_MEMORY_BUSY_TIMEOUT_MS`).
- **Search works when the embedding model can't load.** It warns once and falls back to keyword (BM25) search, and the results say so.

## [1.12.0] - 2026-11-17

### Changed
- **Better search ranking.** Keyword search uses an SQLite FTS5 index with BM25 scoring instead of `LIKE`, so it matches whole words. Results are ordered by the fused score of keyword and vector rank, and each session appears once. On a held-out question set, recall@10 rose from 81.0% to 88.9% and MRR from .632 to .688; identifier lookups gained most.
- **First open builds the keyword index once.** On a large index this takes about a minute and grows the database by roughly 20%.

### Added
- **Search eval harness** in `scripts/eval-search/` with a small synthetic fixture.

## [1.11.0] - 2026-11-17

### Changed
- **The archive keeps only useful data.** `sync` and `index` now archive a distilled copy of each conversation. Attachments, queue operations, API request dumps and progress records are dropped; images become `[image omitted]`; tool results and large tool inputs are cut to 2 KB with the original size noted. Conversation text and thinking are kept whole, record types it does not know pass through, and distilling twice changes nothing. Tool calls and their results still pair up in `show`. On the repo's test fixtures this halves the archive (2.8 MB → 1.4 MB).

### Added
- **`episodic-memory backfill`** distills conversations archived before this change. Run `--dry-run` first to see the bytes it would save; `--project <name>` limits it to one project. Files are rewritten through a temp file and a rename with their modification time kept, so summaries are not redone, and each rewritten file is indexed again.

### Fixed
- **A raw archive re-copied with different lines no longer leaves stale search results.** When a re-copy moves an archived conversation's lines, its old index rows are removed and it is indexed again from the start.

## [1.10.0] - 2026-11-16

### Fixed
- **The spinner no longer freezes.** Database reads block the program while they run, and the spinner used to stop with them. `status` could sit on one frozen frame for 20 seconds. The spinner and progress bar now run in a separate thread, so they keep moving while the work runs. This applies to every command, `sync` included.
- **No more broken redraws on narrow terminals.** Spinner lines longer than the terminal used to wrap and leave stray lines behind. They are now cut to fit. The cursor is hidden while a spinner runs and comes back on exit or Ctrl-C.

### Changed
- **`status` is a compact dashboard.** A single `● healthy` mark at the top, a summary progress bar with a percentage, done/pending/failed counts, and one line each for embeddings, engine and summary auth. Problems are listed at the bottom, each with the command that fixes it.
- **`status` is 2–2.5× faster.** On an index of 28,858 conversations it dropped from 20.8s to 9.1s on a cold start and from 10.8s to 4.3s warm. It shows a progress bar while it checks summaries.

## [1.9.0] - 2026-10-13

### Fixed
- **Every conversation can get a summary now.** Summaries were only queued for transcripts still in `~/.claude` or `~/.codex` whose file name held a session id. Projects whose live transcripts Claude Code had deleted, and subagent conversations, were never summarized, no matter how often you synced. On one real index that was about half of the 61% without a summary. Summaries now come from the search index itself, so every indexed conversation is covered. `sync` works through the backlog newest first, up to 50 per run. To do the whole backlog at once, run `episodic-memory index --concurrency 8`; it has no count or time limit. Every summary is a Claude call, so a large backlog uses your subscription quota.
- **Search no longer shows fake 100% matches, and results read top-down.** A result that matched only by keyword was shown as a 100% match, whatever its real relevance, and the list was ordered by a different score than the one shown. So 86% could sit above 100%. Keyword matches now show their real similarity, and results are sorted by the number you see. With the cross-encoder reranker on, the shown score is the reranker's, matching its order. `--min-score` is unchanged.

### Changed
- **Every command looks like `sync` and `index`.** `verify`, `repair`, `rebuild`, `stats`, `status`, `doctor`, `search`, `show` and `index --session` now use the same layout: bold sections, aligned rows with colored `✓ ⚠ ✗` instead of emoji, a spinner and progress bar for slow work, and a closing `done in 12s · …` line.
  - `index --verify` replaces the endless "Checked 100 conversations..." lines with a progress bar and short lists. On a terminal, it offers to repair right away.
  - `index --rebuild` asks y/N, or takes `--yes`, and waits for any running sync before it deletes anything.
  - `doctor install` offers to restore missing files.
  - `status` shows "Last sync 19m ago" and dates like "Jan 12 → Oct 13, 2026".
  - Search hides the model-loading lines behind a spinner.
  - Piped output, for example `search … | grep`, keeps the old format, so scripts don't break. The duplicate "Command failed with exit code 1" lines are gone; exit codes are unchanged.

## [1.8.0] - 2026-10-13

### Added
- **A session is searchable as soon as it closes.** Background sync used to run only when a session *started*, so whatever you worked on stayed out of search until you opened the next session. Claude Code now also syncs when a session ends. If another sync is already running, the new one asks it to do one more quick pass when it finishes, instead of being skipped. Codex keeps syncing at session start, because it has no session-end event.
- **The log says why a background sync stopped.** About 1 in 4 background syncs (67 of 291 since 1.6.0) stopped partway and logged nothing. Each stop is now logged in `~/.config/superpowers/logs/episodic-memory.log`: `sync stopped by SIGTERM`, `sync exited with code 1`, or, for a hard kill that can't be caught, `previous sync (pid 1234) ended without finishing` on the next run.

### Changed
- **Summaries go to recent work first, and more of them get written.** Each sync wrote 10 summaries in A–Z project order, so the backlog never shrank (61% of conversations had none) and old sessions got captions before yesterday's. Sync now summarizes the newest conversations first, up to 50 per run (`--limit`), and stops starting new ones after 5 minutes. Change the time limit with `EPISODIC_MEMORY_SUMMARY_BUDGET_SEC`; `0` turns it off. `episodic-memory index` still summarizes everything with no limit.

## [1.7.0] - 2026-10-13

### Changed
- **`episodic-memory index` looks and works like `sync`.** It used to print a wall of `Processing project:` and `Archived:` lines. Now it shows the same aligned A–Z project list, spinner, progress bar, and one-line summary as `sync`. `index`, `index --cleanup`, and `index --rebuild` all run the same engine as `sync`, so they skip transcripts that are already indexed instead of re-embedding every exchange, and they heal gaps left by a crashed sync. Unlike `sync`, `index` still writes every pending summary, not just 10. `--no-summaries` and `--concurrency` work as before. The default is now 2 summary workers, matching `sync`.
- **`index` waits its turn.** If a sync is already running, for example the one the session-start hook launches, `index` stops and tells you, instead of writing to the database at the same time.

## [1.6.2] - 2026-10-11

### Fixed
- **Codex doctor recognizes current hook handling.** Current Codex releases report `plugin_hooks` as removed and use `hooks` instead. The doctor now checks the applicable feature, avoiding a false disabled-hooks warning while retaining support for older releases.
- **Codex E2E setup selects the supported hook feature.** The harness reads `codex features list` before configuring its isolated installation, so it no longer enables the removed `plugin_hooks` flag on current Codex. Setup documentation now covers current and legacy releases.

## [1.6.1] - 2026-09-25

### Fixed
- **Sync's closing line reads correctly for single items.** It said `1 new transcripts` and `1 exchanges indexed`; each count now uses the singular for one (`1 new transcript · 1 exchange indexed · 1 error`).

## [1.6.0] - 2026-09-25

### Fixed
- **Search no longer misses conversations after a crashed sync.** Sync copied a transcript into the archive first and indexed it second, and it only ever indexed files it had just copied. When a run crashed in between — most often the native-module error after a Node upgrade (`Could not locate the bindings file`) — those transcripts were archived but never searchable, and no later sync went back for them. On one real archive this hid 4,656 transcripts and 35,969 exchanges, about 40% of the history. Sync now keeps a record of every file it has indexed and picks up anything missing or changed on the next run, including projects whose live transcripts Claude Code has already deleted. The first sync after upgrading catches up the backlog once (roughly 1,200 exchanges a minute); after that, syncs only touch new files. Conversations that were already indexed are not re-embedded.

### Changed
- **Sync output is one aligned list you can scan.** Every project gets one row — `✓ up to date`, `↓ 2 new transcripts · 742 exchanges`, or `✗` with an error count — sorted A–Z across Claude Code, Codex, and archive-only projects. Git worktrees fold into their repo's row (`└ 10 worktrees`) instead of repeating as near-identical names. The running row shows a yellow spinner, and a progress bar underneath ends as a one-line summary: time taken, new transcripts, exchanges indexed, summaries written. Summaries get their own numbered rows, and the summarizer's per-chunk chatter stays in `sync.log`. The background session-start log gets only the rows where something changed.
- **`episodic-memory stats` leads with what search can see.** A new *Search Index* section shows indexed conversations and exchanges and **Waiting to index** — `0` means every archived transcript is searchable. Summaries are listed separately and labeled as captions on search results, since search works without them.

## [1.5.10] - 2026-09-02

### Fixed
- **The conversation-search agent now registers on every host.** Hosts that discover agent profiles through the `agents/` directory require a `name` field in the profile's frontmatter — the manifest's `agents` list is only recorded there, never executed — and silently dropped the nameless profile on every session. The profile now declares `name: search-conversations`.
- **The session-start hook no longer errors when the plugin root variable is missing.** A host that auto-discovers a hook manifest without exporting that manifest's root variable launched `node` against a literal unexpanded path on every session start. Both hook commands are now wrapped in an existence check, so the launch degrades to a no-op instead of a crash.

### Added
- **Packaging tests pin both shapes so neither can regress.** `test/agents.test.ts` asserts the agent frontmatter carries its name; `test/hooks.test.ts` asserts both hook commands stay behind the existence guard.

## [1.5.9] - 2026-08-27

### Fixed
- **The MCP server no longer fails to connect after an incomplete plugin install.** Claude Code and Codex need the server's path written differently, and both were reading it from one shared file at the repo root. When an install finished only partway and left that file as the only config Claude Code could find, it looked for the server at the wrong place and gave up — retrying a 10-second timeout on every session with `Cannot find module '/cli/mcp-server.mjs'`. Each editor now gets its own config file, so neither can pick up the other's.

### Added
- **The plugin repairs a half-finished install by itself.** An interrupted `/plugin install` can leave a version folder missing whole directories while looking installed. The plugin now checks its own files every time it starts and restores anything missing from the copy the install came from — quietly, and without touching files you have already changed. Session startup is untouched, so this never slows down opening a session.
- **`episodic-memory doctor install` reports on every install on your machine.** Lists each Claude Code and Codex install, which editor manifests it has, and exactly which files are missing. Add `--repair` to fix them. Use this when the plugin is broken badly enough that it cannot fix itself.

## [1.5.8] - 2026-08-19

### Fixed
- **Codex MCP startup recognizes npm's valid nested Claude Agent SDK platform binary.** Dependency validation now resolves the current-platform executable from nested or hoisted installs instead of falsely reporting it missing, avoiding a failed repair loop and closed MCP initialize handshake.

## [1.5.7] - 2026-08-17

### Fixed
- **Sync progress no longer corrupts concurrent status output.** Foreground sync now clears and redraws its spinner around log lines, keeping embedding and summarization progress readable and preventing stale label fragments such as `Sync completeddings` at completion. Non-interactive output is unchanged.
- **Codex-native summaries work with paginated sessions.** Ephemeral `thread/fork` requests now exclude the inline turn payload as required by current Codex app-server versions, avoiding the `ephemeral paginated thread/fork requires excludeTurns: true` warning and unnecessary fallback to Claude.

## [1.5.6] - 2026-07-26

### Added
- **Visible progress for long-running index and sync commands.** Foreground commands now show a terminal spinner; sync also reports which Conversation source it is processing. Non-interactive output receives clear start and completion lines instead.

### Fixed
- **Fresh plugin activations install all required native binaries.** The dependency bootstrap now explicitly includes optional packages, which prevents plugin-manager defaults from omitting the platform-specific Claude SDK and SQLite binaries.

### Changed
- **Updated direct dependencies to their latest compatible versions.** This includes the current Claude Agent SDK, `better-sqlite3` 13, Node 26 type definitions, and TypeScript 7.
- **Separated Apple Silicon and Intel Mac embedding runtimes.** Apple Silicon uses Transformers 4.2 with ONNX Runtime 1.24.3; Intel Macs keep Transformers 3.7.6 with ONNX Runtime 1.21.0, which still ships a macOS x64 binary. Each runtime now has an isolated model cache.
- **Migrated TypeScript module resolution to `bundler`.** TypeScript 7 removed the legacy `node`/`node10` resolver; the new setting preserves the package's existing ES module output.

## [1.5.5] - 2026-07-16

### Fixed
- **Plugin works again on Intel Macs.** The embedding backend (`@huggingface/transformers`) had been bumped to `^4.2.0`, which pulls `onnxruntime-node@1.24.3` — the first ONNX Runtime release to drop the macOS x64 prebuilt binary (Intel-mac binaries exist only through `1.23.2`). On an Intel Mac the MCP server crashed at startup with `Cannot find module '../bin/napi-v6/darwin/x64/onnxruntime_binding.node'`, so Claude Code reported `Failed to reconnect to episodic-memory: -32000` and no memory tools loaded. Pinned `@huggingface/transformers` to `^3.7.6`, which depends on `onnxruntime-node@1.21.0` — still shipping both `darwin/x64` and `darwin/arm64` binaries. Apple Silicon is unaffected, and the embedding model (`Xenova/multilingual-e5-small`, `dtype: q8`) is unchanged, so retrieval quality and existing embeddings stay identical.

## [1.5.4] - 2026-07-01

### Fixed
- **Symlinked transcript folders are no longer skipped.** If your `~/.claude/projects` (or the conversation archive) is a symlink — common when it's kept in a dotfiles repo — the directory walk used to silently ignore symlinked project folders and transcript files, so those conversations never got indexed. The walk now follows symlinks (files and directories) and is protected against symlink loops.

### Changed
- **`index --cleanup` shows progress instead of looking frozen.** Scanning thousands of conversations for new content is slow and used to run completely silently after "Embedding model loaded", so it looked hung. It now prints `Scanning conversations…`, a running count every 200 conversations (`Scanned 400 conversations (3 with new exchanges)…`), a `Scan complete: checked N` line, and a clear `Nothing to do — all conversations are already indexed.` when there's nothing new.

## [1.5.3] - 2026-07-01

### Fixed
- **Summaries work again after `/plugin install`.** The summarizer runs a small Claude Code helper that lives in a platform-specific package installed separately from the main SDK. The plugin installer skips those "optional" packages, so on a plugin install the helper was silently missing — summaries failed with `Native CLI binary for <platform> not found`, and the health check didn't notice because the main SDK was present. The dependency check now detects the missing platform helper and lets the existing self-repair install pull it in on the next run, restoring summaries automatically on every OS. No action needed.
- **`verify --repair` no longer aborts a conversation when its summary can't be generated.** Indexing and search run entirely on local embeddings and never needed the summarizer, but a summary error used to abort the whole re-index of that conversation — so a missing summarizer meant nothing got re-indexed and every run printed a stack trace per file. Summary generation is now best-effort: if it fails, the conversation is still indexed and searchable, with a one-line note instead of a crash.

## [1.5.2] - 2026-07-01

### Changed
- **Test suite tolerates slow first runs.** On a fresh clone or CI machine, the very first test run has to download the embedding and reranker models, which can take longer than the fixed timeouts and report a false failure even though nothing is wrong. The test timeout is now adjustable with `EPISODIC_MEMORY_TEST_TIMEOUT_MS` (e.g. `EPISODIC_MEMORY_TEST_TIMEOUT_MS=180000 npm test`); it only ever extends a timeout, never shortens one. This is a developer/CI-only change with no effect on the installed plugin.

## [1.5.1] - 2026-07-01

### Fixed
- **`verify` stops nagging about empty conversations.** Sessions that ended with no actual back-and-forth (aborted or empty transcripts) have nothing to summarize, so they never get a summary file. `episodic-memory verify` used to count them as "missing summaries" and try to re-index them on every run — printing an endless "Skipped (no exchanges)" — without ever clearing the warning. Verify now recognizes empty conversations and quietly ignores them, so the missing-summaries count reflects real work left to do.

## [1.5.0] - 2026-06-30

### Added
- **Multilingual search by default.** The default embedding model is now `multilingual-e5-small` instead of an English-only model, so conversations in other languages — Ukrainian, mixed-language, anything non-English — finally embed and retrieve properly instead of being garbled by an English-only encoder. Search dimensions are unchanged, so there's no slowdown. Your existing index upgrades itself automatically: each background sync re-embeds a batch of older entries until the whole index is on the new model (the `status` and `stats` commands show how many are left). English-only users who want maximum English-retrieval quality can switch back by setting `EPISODIC_MEMORY_EMBED_MODEL=bge-small-en`.
- **Opt-in reranking for sharper results.** Add `--rerank` on the command line (or `rerank` via the in-editor tool, or set `EPISODIC_MEMORY_RERANK=1`) to run a second, more precise pass: the search pulls a larger pool of candidates, then a cross-encoder model re-reads each one against your query and reorders by true relevance. It's off by default because it downloads a small model on first use and adds a little latency, but when you want the best possible top results it's a meaningful step up.
- **Pick your embedding model.** A new `EPISODIC_MEMORY_EMBED_MODEL` setting lets you choose the model that powers semantic search (currently `multilingual-e5-small` or `bge-small-en`) without editing code; an unrecognized name falls back to the default with a clear warning. Switching models automatically re-embeds your index on the next syncs.
- **`episodic-memory status` — a one-screen health check.** Episodic memory does its work quietly in the background, which means when something breaks (a database engine that didn't load, a sync that never ran, summaries that keep failing) you'd have no easy way to tell. The new `status` command answers "is this actually working?" at a glance: whether the database engine loaded, whether the index exists, how many conversations and exchanges are indexed, when the last sync ran, how many entries are still being upgraded to the current search model, and how many conversations have been permanently set aside after repeated summary failures. It exits with an error code when the core engine is unhealthy, so you can use it in scripts.
- **Searches can now filter out weak matches.** Add `--min-score <0-1>` on the command line (or `min_score` via the in-editor search tool) to drop semantic matches below a similarity cutoff — useful when a broad query returns a long tail of loosely-related results. Exact text matches are always kept. For multi-concept searches the cutoff is applied to each concept before combining, so precision improves there too.
- **Control how many summaries are generated in parallel.** `episodic-memory sync` gained a `--concurrency <1-16>` flag (and honors the `EPISODIC_MEMORY_CONCURRENCY` environment variable) to run several summary generations at once — handy for catching up a large backlog faster. The background startup sync inherits the environment variable, so you can speed it up too; the README documents how, and the trade-off (more parallel calls means more rate-limit pressure).
- **`stats` now shows two previously-hidden numbers:** how many exchanges are still on an older search model (these upgrade automatically a little at a time on each sync) and how many conversations were permanently skipped after repeated summary failures (with the one-liner to retry them).
- **`index` now tells you the size of the job up front** — "To index: N conversation(s) across M project(s)." — before it starts the slow work, instead of leaving you guessing how much is left.

### Changed
- **Combined keyword + semantic search now ranks results by genuine merit.** Previously every semantic match was listed first and exact-text matches were tacked on after — so a strong keyword hit (an error code, a commit SHA) could rank below loosely-related semantic results. Search now fuses the two rankings (Reciprocal Rank Fusion), so a result that both rankings like rises to the top and keyword matches interleave where they belong.
- **A search that finds nothing now tells you whether the index is simply still being built.** Right after install, indexing runs in the background and an empty index would return a bare "No results found." — indistinguishable from a real miss. Now, when the index is genuinely empty, search adds a short note pointing you to `episodic-memory status` and `sync`, so a still-warming-up index doesn't look broken.

### Fixed
- Replaced a deprecated internal buffer call in the sync path with its supported equivalent (no behavior change), keeping the build clean on current Node versions.

## [1.4.14] - 2026-06-30

### Fixed
- **The background-sync hook now fires reliably on both Claude Code and Codex, instead of relying on one shared file that had to work for both.** When you start a session, the plugin kicks off an indexing sync in the background so search stays current. That sync is launched by a startup hook, and the hook has to find the plugin's install directory through an environment variable — but the two hosts name it differently (Claude Code sets `CLAUDE_PLUGIN_ROOT`, Codex sets `PLUGIN_ROOT`). The single combined hook file papered over this with a fallback expression and a matcher pattern that only one host understood, so the hook could silently fail to launch on the other. Each host now gets its own hook file using exactly the variable and fields it supports — Claude Code reads the conventional `hooks/hooks.json`, Codex reads a new `hooks/hooks-codex.json` — and both now cap the launch at a 10-second timeout so a slow start can't hang session startup. End result: the startup sync actually runs on whichever host you're using.
- **A freshly installed plugin now indexes your history in the same session, instead of staying empty until you restart.** On the very first run, the plugin's dependencies may still be installing (the install runs in the background so it never blocks startup). Until now, once that install finished it simply stopped — it never went on to actually index anything — so the first search came up empty and only the *second* session would finally build the index. The background installer now chains straight into an indexing sync the moment dependencies are ready, so a brand-new install becomes searchable within the same session (typically under a minute) rather than requiring a restart.

## [1.4.13] - 2026-06-10

### Changed
- **Pre-authorized the native dependencies' install scripts, so `npm install` stays quiet today and keeps building correctly tomorrow.** npm 11 added an `allowScripts` allowlist in `package.json` that records which dependencies may run install/postinstall scripts. It's advisory for now — the scripts still run, but every `npm install` prints a warning naming the six packages that build native binaries (`better-sqlite3`, `onnxruntime-node`, `esbuild`, `sharp`, `protobufjs`, `fsevents`). The package now declares all six as approved: that silences the warning and, more importantly, future-proofs the install — when npm flips the allowlist from advisory to enforcing, these native builds keep running instead of being silently skipped (a skipped `better-sqlite3` build is exactly what leaves the database engine with no binary). The entries are version-agnostic, so a routine dependency patch bump won't re-trigger the warning. This affects the `npm install` path only; the Claude Code `/plugin install` path still skips dependency scripts, so the 1.4.11 runtime self-heal remains the safety net there.

## [1.4.12] - 2026-06-10

### Changed
- **The lock that stops two background jobs from running at once is now immune to a rare process-ID-reuse race — and there's only one copy of it.** Episodic memory serializes background work (sync, embedding migration, dependency install, and the native-binding rebuild from 1.4.11) behind a small file lock, so several Claude Code sessions starting at once can't stomp on each other. It recovers from a crashed holder by checking whether the recorded process ID is still alive. The edge case it didn't cover: if a holder crashed and the OS recycled its PID for an unrelated process before another worker looked, the lock could appear "held" by that stranger and stay wedged until it exited. The lock file now records the holder's process *start identity* next to its PID (read from `/proc` on Linux, `ps` on macOS, PowerShell on Windows); a worker that finds the PID alive but with a different start identity knows it was recycled and reclaims the lock. Separately, two near-identical lock implementations were merged into one audited module (`src/file-lock.ts`) so sync, migration, install, and rebuild can't drift apart. No behavior change in the normal single-session case; full suite (262 tests) green.

## [1.4.11] - 2026-06-10

### Fixed
- **Episodic memory now repairs itself after a Node.js upgrade instead of silently going dead.** The plugin's database engine (`better-sqlite3`) is a native binary compiled for one specific Node.js version. Upgrade Node — especially to a brand-new release like Node 26 — and that binary no longer matches, so every sync, search, and MCP call fails with `Could not locate the bindings file`. The trap: the background sync runs from a session-start hook with no visible error, so episodic memory just quietly stops recording and answering while its index drifts out of date — exactly the "why isn't this running anymore?" symptom. Now, the first time the plugin opens its database after such a break, it detects the mismatch and rebuilds the binary in place against your current Node — automatically, at most once per process, and serialized with a lock so several sessions starting at once can't rebuild on top of each other. In testing, a fully broken install recovered and returned real results (13,632 indexed exchanges) within seconds of the next command.

### Changed
- **The installer no longer reports success when the database engine failed to build.** The postinstall step used to run one rebuild and trust its exit code — so on a Node version with no matching prebuilt binary, it could finish "successfully" while leaving zero usable binaries behind, producing an install that looked fine but crashed on first use (this is what left recent installs broken on Node 26). It now verifies the binary actually loads — by opening a throwaway in-memory database — before considering itself done, and if the first rebuild doesn't produce a working binary it forces a from-source compile as a fallback. Building from source needs a C/C++ toolchain (Xcode Command Line Tools on macOS, `build-essential` + `python3` on Linux, Visual Studio Build Tools on Windows); on real failure the installer now prints clear, OS-specific recovery steps. It still never fails `npm install` over this, so a missing toolchain doesn't block the rest of the install.

## [1.4.10] - 2026-06-01

### Changed
- **Internal architecture cleanup — no change to how the tool behaves, with one reliability win under the hood.** Three subsystems were untangled so each lives behind a small, single-purpose interface: the Codex summarization transport moved into its own module, the embedding pipeline (model, normalization, version, and the distance→similarity math) is now consolidated in one place so its core invariant can't drift across files, and the summary failure/retry lifecycle is now owned solely by the sync-state sidecar. That last change retires the old `-summary.txt` `__ERRORED__` file marker: a failed summary's retry state now lives in exactly one place instead of two that could disagree, which makes the "retry a failed summary later" path more dependable. Full test suite (247 tests) green; no user-facing commands, output, or on-disk summary format changed, and no re-indexing or re-embedding is triggered.

## [1.4.9] - 2026-06-01

### Changed
- **Dropped the deprecated `@types/marked` dev dependency.** `marked` (v18) ships its own type definitions, so the separate `@types/marked` stub was redundant and emitted a deprecation warning on every `npm install`. Removing it makes the install output a little cleaner with no functional change. (The remaining `prebuild-install` and `boolean` deprecation warnings come from transitive dependencies of `better-sqlite3` and `onnxruntime-node` respectively — not directly fixable here; they clear when those upstreams update.)

## [1.4.8] - 2026-06-01

### Fixed
- **A transient database error no longer aborts the whole sync.** The embedding-migration step opened the database — which loads the native `sqlite-vec` extension — *outside* its error handler. If that load failed (most likely during a `/plugin update`, in the brief window after a package landed but before its platform binary did), the entire sync crashed with `SqliteError` and exited non-zero, discarding the summaries it had already completed that run. The migration step is best-effort, so a database/extension load failure now logs and skips it — summaries and indexing for the run are preserved, and migration resumes on the next sync. (Per-conversation summary failures during such a window were already retried automatically, so they self-heal once the install completes.)

## [1.4.7] - 2026-05-31

### Fixed
- **Summaries no longer fail with `Summarizer SDK error: success`.** The resume-failure detection added in 1.4.6 (#93) threw on any result the Claude Agent SDK flagged with `is_error: true`. But a successfully completed turn (`subtype: 'success'`) can still carry `is_error: true` for a transient API hiccup while returning perfectly usable summary text — so a fraction of conversations failed and re-queued on every sync. Failures are now keyed off the result *subtype* (`error_during_execution`, `error_max_turns`, …), never the `is_error` flag on a success, so those summaries succeed (or fall through to the existing model-fallback retry). The 1.4.6 resume-without-cwd fallback is unaffected — it keys off `error_during_execution`, which is still detected.

## [1.4.6] - 2026-05-31

Merged the install, sync, and summarization robustness fixes from upstream `obra/episodic-memory` 1.4.1–1.4.2, adapted to this fork's TypeScript codebase and SQLite sync-state model.

### Fixed
- **Dependencies now install automatically on every entry point — no manual `npm install` is ever required.** If `/plugin install` didn't finish running `npm install` (or left `node_modules/` partial), running `episodic-memory sync`, `search`, or `index` used to crash with `Cannot find package '@anthropic-ai/claude-agent-sdk'`. Now all three entry points self-heal: the MCP server wrapper and any foreground CLI command install missing dependencies before doing anything else, and the SessionStart hook kicks off the install in the background so it lands automatically within one session without blocking startup. A file lock serializes them so concurrent triggers never run two `npm install` processes against the same `node_modules` (#95).
- **Summaries work for conversations from other projects.** Short conversations whose recorded working directory differed from the one running sync used to fail silently and re-queue forever. The summarizer now routes the recorded directory to the Claude Agent SDK and falls back to a text-only summary when that directory no longer exists. Multi-project users were hit hardest (upstream #93, thanks @minyek).
- **Codex summarization works again for ChatGPT-subscription accounts.** The summarizer no longer forwards a deprecated model id baked into old Codex history (e.g. `gpt-5.2-codex`), which Codex rejects with a 400 for subscription auth. It now uses the model from `~/.codex/config.toml`; set `EPISODIC_MEMORY_CODEX_MODEL` to override (upstream #99, thanks @monsterxz9).
- **Empty conversations stop clogging the queue.** Metadata-only / zero-exchange files used to re-parse and re-queue on every sync; once ten piled up at the head of the queue, real conversations behind them stopped getting summarized. They're now marked done the first time they're seen (upstream #91, thanks @minyek).
- **A failed summary on the `index` path is now retryable instead of permanent.** The indexer wrote no marker on failure, so a transient error (rate limit, network blip) meant that conversation re-attempted on every run forever. It now writes a structured error sentinel that retries after a threshold (default 1 hour, `EPISODIC_MEMORY_SUMMARY_ERROR_RETRY_HOURS`); `search`, `stats`, and `verify` all tell real summaries apart from error markers (upstream #96).
- **Concurrent background syncs no longer collide.** When several Claude Code sessions fire SessionStart at once, a single-instance lock now serializes the workers; the rest print `sync already running (pid X); skipping` and exit cleanly, instead of racing the SQLite writes (upstream #97).
- **`npm install` exits 0 on Windows.** The postinstall step moved off unix-only shell syntax (`2>/dev/null || true`) to a cross-platform Node script, so a clean install no longer reports a phantom failure on cmd.exe (upstream #95 follow-up).

### Fork-specific adaptations
- **#96 on the primary sync path was already covered** by this fork's per-conversation SQLite sync-state store (`poison`/`attempts`/`isRetriable`), which supersedes upstream's error-sentinel files. The error sentinel was applied only to the legacy file-based `index`/`stats`/`search`/`verify` paths, avoiding two competing mechanisms.
- **The single-instance lock uses a built-in PID-liveness lock** (`src/file-lock.ts`), not upstream's `proper-lockfile` package — adding a required dependency would widen the very install surface the #95 work is shrinking.
- **Self-heal was extended to every entry point** — the CLI shims and the SessionStart hook, not just the MCP server wrapper (upstream only healed via the wrapper). The original crash came in through the `episodic-memory` CLI, which the wrapper never covers. All installers share one lock-guarded routine (`installDepsSync` over `file-lock.ts`), and the hook path runs it detached (`scripts/ensure-deps.mjs`) to stay non-blocking.

### Tests
- 235 passing. Rewrote `test/hook-install-race.test.ts` for the new per-package dependency probe and foreground self-heal (background-race silence, partial-extraction tolerance, self-heal attempt, deps-present spawn).

## [1.4.5] - 2026-05-18

### Fixed
- **SessionStart hook no longer crashes during `/plugin install` and `/plugin update`.** The error reported as `node:internal/modules/package_json_reader:301` was actually `ERR_MODULE_NOT_FOUND` for `@anthropic-ai/claude-agent-sdk`: Claude Code fires the SessionStart hook the moment the install command unpacks the plugin tarball, **before** the synchronous `npm install` finishes writing `node_modules/`. The hook ran ~394ms after fire, hit a half-written `node_modules` tree, and aborted. `cli/episodic-memory.mjs` now checks for `node_modules/@anthropic-ai/claude-agent-sdk/package.json` when invoked as `sync --background` (the hook-only path) and exits silently if missing — the next SessionStart picks up once `npm install` finishes. Non-hook invocations (`search`, `index`, `show`, `stats`, `doctor`, foreground `sync`) propagate the real error as before.

### Tests
- New `test/hook-install-race.test.ts` builds a synthetic plugin root with an empty `node_modules` and asserts: (a) `sync --background` exits 0 silently, (b) other commands still surface failures, (c) once deps are present the shim spawns the child normally.
- 234/234 passing.

### Note
- The `.mjs` rename in 1.4.4 was not the cause of the install-time error. Kept regardless: `.mjs` is the correct, explicit ESM declaration for the shims and removes the parent-`package.json` walk that older extension-less shims relied on.

## [1.4.4] - 2026-05-18

### Fixed
- **SessionStart hook no longer crashes with `node:internal/modules/package_json_reader:301`.** Extension-less `cli/<name>` shims (introduced in v1.1.1's TS conversion) forced Node 26 to walk parent directories searching for a `package.json` `type` field to decide ESM vs CJS. Under wrappers that preload a CJS module via `NODE_OPTIONS=--require <preload.cjs>` (e.g. cmux-claude), that walk hits `package_json_reader:301` and aborts. Renamed all `cli/<name>` shims to `cli/<name>.mjs`: explicit ESM extension, no parent walk, robust under any preload.

### Changed
- `cli/episodic-memory`, `cli/index-conversations`, `cli/mcp-server`, `cli/search-conversations` → `cli/<name>.mjs`.
- `package.json` `bin` entries, `hooks/hooks.json`, `.mcp.json`, `.claude-plugin/plugin.json`, and the matching test pins (`hooks.test.ts`, `codex-plugin.test.ts`, `codex-doctor.test.ts`) point at the new paths.

### Tests
- 230/231 passing (one pre-existing flaky multi-concept embedding ranking assertion unrelated to this change).

## [1.4.3] - 2026-05-18

### Changed
- **MCP server configs now point at the `cli/` shim, not the compiled `dist/`.** Both `.claude-plugin/plugin.json` and `.mcp.json` previously referenced `dist/cli/mcp-server-wrapper.js` directly. They now use `cli/mcp-server`, matching the same shim-as-public-surface convention used by the SessionStart hook fix in 1.4.2. If `dist/` layout ever changes (output dir rename, bundler swap), the shim absorbs the change and the configs keep working.

### Tests
- `test/codex-plugin.test.ts` updated to pin the new shim path.
- `test/codex-doctor.test.ts` fixtures updated to match.
- 231/231 passing.

## [1.4.2] - 2026-05-18

### Fixed
- **SessionStart hook no longer crashes with `MODULE_NOT_FOUND`** (fork). The hook in `hooks/hooks.json` was pointing at `cli/episodic-memory.js`, but the fork's v1.1.1 TypeScript conversion (commit `1afad4c`) renamed the JS shims to extension-less names (`cli/episodic-memory`). Two upstream commits (`61bc474`, `da18d8d`) later restructured the hook command but kept the stale `.js` suffix, since upstream still ships the `.js` filename. Hook now invokes `cli/episodic-memory` directly.
- **Codex MCP server boot no longer fails** (fork). `.mcp.json` (added during the v1.4.1 upstream merge) referenced a non-existent `./cli/mcp-server-wrapper.js`. Pointed at the compiled `./dist/cli/mcp-server-wrapper.js`, matching the path already used in `.claude-plugin/plugin.json`.

### Tests
- `test/hooks.test.ts` and `test/codex-plugin.test.ts` now `existsSync()` the referenced script paths instead of only string-matching, so a path/file mismatch fails the suite locally rather than only at SessionStart inside a real install.
- 231/231 passing.

## [1.4.1] - 2026-05-15

Fork release synchronized with upstream `obra/episodic-memory` 1.3.0–1.4.0. Numbering is one patch above the highest upstream version (1.4.0) so fork releases never collide with upstream tags.

### Added
- **Native Codex plugin** (upstream 1.3.0): `.codex-plugin/plugin.json`, `.mcp.json`, hook packaging, local marketplace entry, Codex rollout transcript parsing/display/archiving/indexing, and cross-harness search across Claude Code and Codex conversations.
- **Codex-native summarization** (upstream 1.3.0): `summarizeConversation` forks Codex sessions through `codex app-server` ephemeral `thread/fork`; falls back to the fork's tiered Claude SDK path on failure (fork integration).
- **`episodic-memory doctor codex`** (upstream 1.3.0): checks Codex version, plugin features, MCP registration, hook trust, transcript directory, database, and sync log paths.
- **Live E2E scripts** (upstream 1.3.0): `test:claude-e2e` and `test:codex-e2e` exercise archive → summary → index → MCP recall end-to-end.

### Changed
- **Recall skill description rewritten** (upstream 1.3.1 + 1.4.0): triggers reliably on personal-fact lookups and broader recall situations; merged into the fork's existing long-form description so both Claude Code and Codex paths are documented (fork).
- **Skill tone aligned with the rest of the fork** (fork): declarative, single-source-of-truth references, no shouted directives.
- **Plugin descriptions mention both Claude Code and Codex** in `package.json`, `.claude-plugin/plugin.json`, `.claude-plugin/marketplace.json`, and `.codex-plugin/plugin.json` (fork).
- **`extractSessionIdFromPath`** (fork): exported from `src/sync/sync.ts` and extended to parse Codex `rollout-<timestamp>-<uuid>.jsonl` filenames so the upstream session-id test passes against the fork's `src/sync/` module layout.

### Removed
- **`/search-conversations` slash command** (upstream 1.4.0): the `remembering-conversations` skill dispatches the `search-conversations` agent automatically when recall is needed.

### Fixed
- **Codex hook trust diagnostics** (upstream 1.3.0): report when the Episodic Memory hook is already trusted instead of always suggesting `/hooks`.
- **Codex HTML transcript rendering** (upstream 1.3.0): escapes raw HTML from transcript content before rendering.
- **Codex `local_shell_call_output` pairing** (upstream 1.3.0): paired with local shell tool calls during parsing and included in rendered transcript output.

### Preserved from fork
- `src/sync/` module layout (replaces upstream's single-file `src/sync.ts`).
- `detectTrivial` pre-filter + tiered (short/medium/long) summarization with `HierarchicalSession`.
- `SummarizerTimeoutError` + `EPISODIC_MEMORY_API_TIMEOUT_MS`.
- Structured logger at `src/logger.ts` writing to `sync.log`.
- Atomic `insertExchange` transaction wrapping the exchange row, `vec_exchanges`, and `tool_calls`.
- TypeScript 6 compatibility via `ignoreDeprecations: "6.0"` in `tsconfig.json`.
- All CLI entry points remain TypeScript under `src/cli/` and `src/*-cli.ts`; new upstream entry `src/doctor-cli.ts` slots in with the same convention.

### Tests
- 229/229 passing.

## [1.2.5] - 2026-05-15

### Changed
- **Dependency refresh.** Bumped runtime and dev dependencies to current releases: `@anthropic-ai/claude-agent-sdk` 0.3.x, `@modelcontextprotocol/sdk` 1.29, `better-sqlite3` 12.10, `marked` 18, `sqlite-vec` 0.1.9, `zod` 4.4.3, plus TypeScript 6, Vitest 4, esbuild 0.28, tsx 4.22, and `@types/node` 25. Full test suite (190 tests) passes against the new versions.
- **TypeScript 6 compatibility.** Added `ignoreDeprecations: "6.0"` to `tsconfig.json` so the existing `moduleResolution: "node"` setting continues to compile cleanly until a future module-resolution overhaul.

## [1.2.4] - 2026-05-06

### Security
- **MCP `read` tool now restricted to the archive directory.** The tool previously accepted any filesystem path from the MCP client and read the file directly, which would have let a caller read SSH keys, env files, or anything else the process could see. Paths are now resolved and rejected if they fall outside `~/.config/superpowers/conversation-archive/`.

### Fixed
- **Atomic exchange writes.** `insertExchange` now wraps the exchange row, its vector counterpart, and tool-call rows in a single SQLite transaction. A crash mid-write can no longer leave the vector table out of sync with the main table (the failure mode was an exchange that existed but wasn't searchable, or vice versa).
- **Stale archives on full re-index.** The `--full` indexing path was only copying source `.jsonl` files into the archive when the archive copy didn't exist. Subsequent `show`/MCP `read` calls served outdated content. The full path now uses the same source-vs-archive size+mtime check as the incremental path.
- **Worktree-safe stat calls (round 2).** `search.ts` and `verify.ts` now use `fs.lstatSync` instead of `fs.statSync`, completing the project's symlink-safe convention rollout.

### Performance
- **Faster search rendering on repeated transcripts.** When multiple search results pointed at the same transcript file, each row paid for its own full readline pass to count lines. Result rendering now memoizes line count and file size per archive path within a single render call — no more N×full-file reads when 5 of 10 results come from the same conversation.

## [1.2.3] - 2026-05-06

### Performance
- **Faster sync on large transcripts.** The exclusion-marker check now reads only the first 32 KB of each `.jsonl` instead of the entire file. Multi-MB conversations no longer pay full-read cost on every sync pass.
- **Fewer sidecar reads per sync.** Conversation state is loaded once per file and threaded through the indexing and summary queues; previous code reloaded the same `.sync.json` two or three times per file.
- **Skip redundant archive copies.** `indexer.ts` now compares source vs archive size and mtime before recopying. Idle re-runs no longer rewrite multi-MB transcript copies that haven't changed.
- **Cached API env for long sessions.** `getApiEnv()` memoizes its `process.env` spread keyed on the watched API config vars. Long-tier conversations (10+ chunks) reuse the same allocation across calls.

### Fixed
- **Worktree-safe stat calls.** `dedup.ts` and `sync/sync.ts` now use `fs.lstatSync` instead of `fs.statSync`, matching the project's symlink-safe convention so summary dedup and `copyIfNewer` no longer break on git-worktree symlinks.
- **`HierarchicalSession` now honors `sessionId`.** Long-tier summarization passes `resume: sessionId` to the SDK on the first turn, so the documented `SummarizeOptions.sessionId` option is no longer silently dropped for long conversations.
- **Accurate turn counts after fallback.** `HierarchicalSession.reopen()` (thinking-budget fallback path) preserves `turnsSent` so log lines stay correct across the recycle.

### Changed
- **Single source of truth for cosine similarity.** `cosineSimilarity()` now lives in `src/embeddings.ts` next to `generateEmbedding`. `src/dedup.ts` consumes it. The L2-normalized dot-product invariant is no longer duplicated inline.
- **Single source of truth for poison-state construction.** `buildPoisonState()` in `src/sync/conversation-sync-state.ts` is shared between the filesystem and in-memory store implementations.
- **Single source of truth for summarizer system prompts.** Two named constants (`SUMMARIZER_SYSTEM_PROMPT`, `HIERARCHICAL_SUMMARIZER_SYSTEM_PROMPT`) replace duplicated prompt strings.
- **`store.markStale()` returns the resulting `SyncState`** so callers can use it without a follow-up `load()`.

### Removed
- **Dead `buildSummarizerQueryOptions`.** The function was exported and tested but never called from production code (`callClaude` and `HierarchicalSession.send` inlined a different option set). Its four tests were validating fiction. Both are gone; the real call sites remain unchanged.

### Tests
- 190/190 passing (was 190 in 1.2.2 — net zero after dropping the four dead `buildSummarizerQueryOptions` tests and adding none new for the refactors covered by existing tests).

## [1.2.2] - 2026-05-05

### Merged from upstream (obra/episodic-memory)
- **bge-small-en-v1.5 encoder + auto-migration** (upstream 1.2.0): replaces `all-MiniLM-L6-v2`. Top-1 retrieval accuracy 47% → 53%, top-10 68% → 75%. Existing indexes auto-migrate in batches behind a lock; tunable via `EPISODIC_MEMORY_MIGRATION_BATCH`. New `exchanges.embedding_version` column tracks per-row encoder version. Switches from `@xenova/transformers` to `@huggingface/transformers`. Resolves upstream #82.
- **Search metadata filters** (upstream #63): `--project`, `--session-id`, `--git-branch` flags on CLI and MCP; bound parameters replace string interpolation for time filters.
- **`exclude.txt` nested directory matching** (upstream #80): adding `subagents` now also skips `<project>/<session>/subagents/agent-*.jsonl`.
- **Indexer no longer skips appended exchanges** (upstream #84): `MAX(line_end)` high-water mark replaces `COUNT(*) > 0`, so transcripts that grow after their first index pass pick up their tail.
- **Cosine similarity scores corrected** (upstream #55): `1 - d²/2` for unit-normalized embeddings instead of `1 - row.distance`. Display/aggregation correction; ordering unchanged.
- **`tool_calls` `ON DELETE CASCADE`** (upstream #81): one-time idempotent migration recreates the table with cascade and drops orphaned rows. `index --repair` no longer crashes with `SQLITE_CONSTRAINT_FOREIGNKEY`.
- **Recursive process cascade hotfix** (upstream #87, #88): `EPISODIC_MEMORY_SUMMARIZER_GUARD` env var is set when calling the SDK and inherited by the spawned subprocess; `sync-cli` exits silently when seen, breaking the recursive sync→summarizer→SessionStart loop.
- **Summarizer no longer pollutes `~/.claude/projects/`** (upstream #83): `persistSession: false` passed to the SDK so summarization no longer creates fake session JSONLs.
- **Single source of truth for version numbers** (upstream 1.1.1): `src/version.ts` is generated from `package.json` at prebuild/pretest time; MCP server reports the actual plugin version. Drift test in `test/version-consistency.test.ts`.
- **Windows hook quoting fix** (upstream #75): SessionStart hook command quotes `${CLAUDE_PLUGIN_ROOT}`.
- **`--prefer-offline` removed** from MCP wrapper's `npm install` (upstream #76).
- **API configuration env vars for summarization** (upstream #37): `EPISODIC_MEMORY_API_MODEL`, `EPISODIC_MEMORY_API_MODEL_FALLBACK`, `EPISODIC_MEMORY_API_BASE_URL`, `EPISODIC_MEMORY_API_TOKEN`, `EPISODIC_MEMORY_API_TIMEOUT_MS`.
- **`@anthropic-ai/claude-agent-sdk` bumped to 0.2.x** (transitively requires zod 4).

## [1.2.1] - 2026-05-05

### Fixed
- **MCP server failed to start after 1.1.1**: `.claude-plugin/plugin.json` referenced `cli/mcp-server-wrapper.js`, which was removed during the TS migration (the surviving shim is `cli/mcp-server`, extensionless). The MCP launcher hit ENOENT and the plugin could not connect. Pointed `mcpServers.episodic-memory.args` at the compiled `dist/cli/mcp-server-wrapper.js` directly.

## [1.2.0] - 2026-05-05

### Changed
- **Sync state machine unified into `ConversationSyncState`**: replaces the legacy global `<index>/sync-state.json` (failure tracking) and per-conversation `<conv>-summary.partial.json` (resumable chunks) with a single per-conversation sidecar `<conv>.sync.json` adjacent to the archived `.jsonl`. Sidecars are schema-versioned (`version: 2`), discriminated by `kind`, and written atomically via tmp+rename. Public `syncConversations` API and `SyncResult` shape are unchanged.
- **Sync code colocated under `src/sync/`**: `src/sync.ts` → `src/sync/sync.ts`, plus the new `src/sync/conversation-sync-state.ts` module and an `src/sync/index.ts` barrel re-exporting the public sync API.
- **`-summary.txt` write is now atomic** (tmp+rename) so a crash mid-write no longer leaves a truncated summary that the sidecar could otherwise promote to `complete` on the next run.

### Added
- **`Stale` state for re-summarization**: when `copyIfNewer` overwrites an archived `.jsonl`, the existing sidecar transitions `Complete → Stale`, and the next sync run treats it like a `Pending`/`InProgress` file and re-summarizes. Conversations with a pre-existing stale `-summary.txt` (mtime older than the source jsonl) are also detected on first migration and queued for re-summary instead of being permanently locked into `Complete`. **Heads-up**: on the first sync after upgrade, users with stale summaries on disk may see additional summarizer API calls (and quota burn) until those conversations re-summarize once.
- **In-memory `ConversationSyncStateStore` adapter** (`openMemoryConversationSyncStateStore`) backed by `Map<string, SyncState>`. Same interface as the filesystem adapter, no fs I/O, no migration. Used by unit tests; available for embedders that don't want to touch disk.
- **Lazy migration from legacy artifacts**: on first `load()` for a conversation with no sidecar, the store consults legacy `<conv>-summary.partial.json` (→ `inProgress`), then legacy `<index>/sync-state.json` failures (→ `poison`), then `<conv>-summary.txt` mtime vs source jsonl mtime (→ `complete` or `stale`), and writes a fresh sidecar. Legacy files are not deleted; users may clean them up manually.
- **`EPISODIC_MEMORY_RETRY_ALL` honored at first migration**: when set, legacy global poison entries no longer get baked into a fresh poison sidecar — `load` returns `pending`, and the legacy state remains consultable on the next run.
- **Corrupt or future-version sidecars no longer fall through to migration**: invalid sidecars now return `pending` without re-migrating from legacy artifacts and without overwriting the bad sidecar. Bad sidecar bytes are preserved on disk for diagnostics.
- **`CONTEXT.md`** at the repo root: domain glossary defining `Conversation`, `Exchange`, `Project`, `Summary`, `Dedup pointer`, `SyncState`, `Skipped`, `Archive`, `Index`, `Sidecar`. Used by code review and architecture skills to keep terminology stable across sessions.

### Removed
- `src/sync-state.ts` and `src/partial.ts` deleted; their behavior is now owned by `ConversationSyncState`. Their tests (`test/sync-state.test.ts`, `test/partial.test.ts`) replaced by `test/conversation-sync-state.test.ts` (50 tests covering both filesystem and in-memory adapters, schema validation, lazy migration, RETRY_ALL semantics, atomic writes, and Stale-on-overwrite).

### Tests
- 150/150 passing (was 100 in 1.1.0; was 114 before this refactor).

## [1.1.1] - 2026-05-05

### Changed
- **Migrated all CLI scripts from plain JavaScript to TypeScript**: `cli/*.js` logic moved to `src/cli/*.ts`, compiled into `dist/cli/*.js` by `tsc`. The `cli/` directory now holds only thin extension-less spawn shims pinned by `package.json` `bin` entries. New `scripts/fix-cli-shebangs.mjs` re-prepends `#!/usr/bin/env node` and `chmod +x`s the compiled CLI files (tsc strips shebangs by default). No user-visible behavior change.

## [1.1.0] - 2026-05-05

### Fixed
- **Sync no longer hangs forever during summarization**: `callClaude` now wraps the Claude SDK call in an `AbortController` with a configurable timeout (default 180s, override via `EPISODIC_MEMORY_API_TIMEOUT_MS`). Throws `SummarizerTimeoutError` on hang; sync logs the failure and continues with the next file instead of locking up.

### Added
- **Structured sync log** at `<index-dir>/sync.log` with ISO-timestamped lines for every step (start/end/elapsed/errors, per-chunk progress, SDK stderr at debug level). `sync` command prints the log path on startup; `EPISODIC_MEMORY_DEBUG=1` adds verbose stderr output.
- **Subprocess isolation for summarizer SDK calls**: `settingSources: []`, `mcpServers: {}`, `allowedTools: []`, `disallowedTools: ['*']`, `strictMcpConfig: true` passed to every `query()`. Cuts subprocess cold-start from ~10s to ~2s per call by skipping all user MCP servers and settings.
- **Bounded-concurrency summarization**: parallel summary workers via a fixed-size cursor pool. Default 2; tune with `EPISODIC_MEMORY_CONCURRENCY`.
- **Smart triviality detection** (`detectTrivial`): conversations that are empty, slash-commands-only, ack-only (`yes`/`no`/`ok`/`thanks`/...), under 500 chars on both sides, or with no assistant output return a canned label without calling the SDK at all. Cuts backlog substantially with zero quota burn.
- **Resumable failure state** at `<index-dir>/sync-state.json`: tracks per-file attempt count + last error. After 3 consecutive failures a file is marked poison-pill and silently skipped on subsequent runs to stop wasting subscription quota. Reset with `EPISODIC_MEMORY_RETRY_ALL=1` or by deleting the file.
- **Tiered prompts** by conversation size:
  - `short` (≤3 exchanges, <2000 chars) → one-line label prompt
  - `medium` (≤15) → XML-structured `<summary><changes/><decisions/><blockers/></summary>` schema with three real-world few-shot examples
  - `long` (>15) → hierarchical with shared-rules block and synthesis schema
  Output format is now grep-friendly and decision-focused.
- **Embedding-based dedup** (`src/dedup.ts`): after producing a summary, embedding-cosine compared against the newest existing sibling `*-summary.txt` in the same project. Cosine ≥ 0.95 (configurable via `EPISODIC_MEMORY_DEDUP_THRESHOLD`) replaces the new summary with a `Same session as <prev-id>` pointer. Disable with `EPISODIC_MEMORY_DEDUP=0`. Skips chains of pointers to prevent rot.
- **Resumable hierarchical chunks**: long-conversation chunk summaries persist to `<jsonl>-summary.partial.json` after each chunk. On retry, summarization resumes at the next un-done chunk instead of restarting from chunk 1. Schema-versioned and invalidated on conversation growth or chunk-count change.
- **Single-subprocess hierarchical pipeline** (`HierarchicalSession`): one isolated CLI subprocess kept alive across all chunks + synthesis of one long conversation, fed via `query({ prompt: AsyncIterable<SDKUserMessage> })`. ~50% faster on long conversations by amortizing one cold-start across N+1 turns. Per-turn timeout aborts the entire session on hang.
- **Subprocess stderr capture**: SDK `stderr` callback wired into the structured log at debug level — gives live visibility into MCP/auth/network behavior inside the spawned `claude` subprocess.

### New environment variables
- `EPISODIC_MEMORY_API_TIMEOUT_MS` — per-call SDK timeout in ms (default 180000)
- `EPISODIC_MEMORY_CONCURRENCY` — parallel summary workers (default 2)
- `EPISODIC_MEMORY_RETRY_ALL` — reset poison-pill state on the next run
- `EPISODIC_MEMORY_DEDUP` — set to `0` to disable summary dedup
- `EPISODIC_MEMORY_DEDUP_THRESHOLD` — cosine cutoff (default 0.95)
- `EPISODIC_MEMORY_DEBUG` — verbose stderr debug logs

### Tests
- 26 new tests across `dedup`, `partial`, `summarizer-trivial`, `sync-state`. Total 100/100 passing.

## [1.0.17] - 2026-04-29

### Improved
- **`remembering-conversations` skill**: Improved trigger coverage, body structure, and result-handling guidance
  - Description now covers "familiar error from a past session" as a trigger
  - Added "Using the Results" section: summarize findings, cite sources by project+date, handle empty results gracefully
  - Added query formulation guidance: use specific terms (function names, error messages); multi-concept array search
  - Moved MCP tools reference to `references/mcp-api.md` for progressive disclosure
  - Frontmatter: description converted to double-quoted string, `argument-hint` and `allowed-tools` added
  - Fixed MCP tool name: `__show` → `__read` (correct tool name per API)
  - Fixed `subagent_type`: `"search-conversations"` → `"episodic-memory:search-conversations"`

## [1.0.16] - 2026-04-29

### Fixed
- **Worktree symlinks crash or double-index sync**: All directory walkers (`sync`, `indexer`, `verify`, `index-cli`) now use `readdirSync({ withFileTypes: true })` + `Dirent.isDirectory()` instead of `statSync`
  - `Dirent.isDirectory()` never follows symlinks, so broken worktree symlinks no longer crash background sync silently
  - Valid worktree symlinks (pointing to another project dir) are skipped instead of being indexed twice under a different project name

### Added
- **`--limit <n>` flag for `sync` command**: Control how many summaries are generated per sync run (default: 10)
  - Example: `episodic-memory sync --limit 50`
  - Correctly forwarded when combined with `--background`
---

## Upstream release history (obra/episodic-memory)

The fork-version numbers above (1.1.x, 1.2.x) reuse the same major.minor as upstream but carry different content. Upstream's own release notes are preserved below for reference; their fixes have been merged into this fork as noted in the **1.2.2 — Merged from upstream** section at the top.

## Upstream [1.4.0] - 2026-05-13

### Changed
- The `remembering-conversations` skill now triggers reliably for personal-fact lookups and other small questions that previously slipped past it.

### Removed
- The `/search-conversations` slash command. The `remembering-conversations` skill dispatches the `search-conversations` agent automatically when recall is needed.

## Upstream [1.3.1] - 2026-05-13

### Fixed
- Recall skills now trigger when an agent needs to remember anything learned from prior Claude Code or Codex conversations.
- Search-agent and slash-command descriptions describe broad recall situations instead of narrowing discovery to explicit user requests or personal facts.

## Upstream [1.3.0] - 2026-05-13

### Added
- Native Codex plugin support with `.codex-plugin/plugin.json`, Codex MCP configuration, plugin hook packaging, and a local development marketplace entry.
- Codex rollout transcript parsing, display, archiving, indexing, and cross-harness search across Claude Code and Codex conversations.
- Codex-native summarization through `codex app-server` ephemeral `thread/fork`, with transcript-text fallback when Codex summarization is unavailable.
- `episodic-memory doctor codex` for checking Codex version, plugin features, MCP registration, hook trust, transcript directory, database, and sync log paths.
- Opt-in live Codex and Claude E2E scripts that verify archive, summary, index, and MCP recall behavior.

### Changed
- Recall skill instructions and MCP tool documentation describe Claude Code and Codex usage, including direct MCP search/read guidance in Codex.
- CLI help, README setup, and architecture documentation describe Claude Code plus Codex support.

### Fixed
- Codex hook trust diagnostics report when the Episodic Memory hook is already trusted instead of always suggesting `/hooks`.
- Codex HTML transcript rendering escapes raw HTML from transcript content before rendering.
- Codex `local_shell_call_output` items are paired with local shell tool calls during parsing and included in rendered transcript output.

## Upstream [1.2.0] - 2026-05-03

### Better search results

This release upgrades the embedding model used for semantic search. On a 17,000-exchange retrieval test built from real production data, the new model puts the right answer at rank 1 about **53% of the time, up from 47%**. Top-10 accuracy improves from 68% to 75%.

The new model is `bge-small-en-v1.5` (BAAI), replacing `all-MiniLM-L6-v2`. Both produce 384-dimensional embeddings, so storage is unchanged.

### Automatic migration

Existing indexes upgrade themselves in the background. After you install 1.2.0, each `episodic-memory sync` re-embeds up to 500 stored exchanges with the new model. Claude Code triggers a sync at every session start, so most indexes finish migrating after roughly 60 sync runs — a few days of normal use.

During sync you'll see a line like this on stderr:

    episodic-memory: re-embedding batch of 500 (29569 stale total)...

Search keeps working throughout. The index holds a mix of old and new embeddings until migration finishes; ranking is slightly noisier but never broken.

To finish faster, run a sync with a larger batch:

    EPISODIC_MEMORY_MIGRATION_BATCH=5000 episodic-memory sync

That takes about a minute per call on a recent Mac.

If two syncs run at once, only one re-embeds; the other skips its migration step. A crash mid-batch leaves the unfinished rows tagged for migration, and the next sync picks up where the previous one stopped.

### Other notes

- **First sync after upgrade** downloads a new 34 MB model file.
- **Rollback to 1.1.x is safe.** Search still works against a partially-migrated index.
- **Resolves #82** (ONNX runtime crash on Node 23 and earlier) as a side effect of the underlying library upgrade.

## Upstream [1.1.2] - 2026-05-03

### Fixed
- **Critical: recursive process explosion from auto-sync** (#87, #88, thanks @kaankoken and @materemias for the diagnosis):
  - The `persistSession: false` fix in 1.1.0 (#83) prevented the SDK-spawned Claude subprocess from *saving* its session JSONL, but did not stop the subprocess from *firing the SessionStart hook*. That re-ran `episodic-memory sync --background`, which re-summarized, which spawned another Claude subprocess, which fired the hook again — fanning out hundreds of detached processes, saturating CPU, and burning API quota.
  - Added a reentrancy guard env var `EPISODIC_MEMORY_SUMMARIZER_GUARD`, set when calling the SDK's `query()` and inherited by the spawned subprocess. The `sync-cli` entry point checks the guard at startup and exits silently when it's set, breaking the recursive cascade at its only feasible point.
  - Coverage: unit tests for `getApiEnv()` (always sets the guard) and `shouldSkipReentrantSync()`, plus an integration test that spawns `dist/sync-cli.js` with the guard env and asserts a clean exit without doing work.
  - Anyone affected by the cascade should update to 1.1.2 immediately. If 1.1.0 or 1.1.1 had been spawning processes, kill any lingering `episodic-memory` and `claude-agent-sdk` children before restarting Claude Code.

## Upstream [1.1.1] - 2026-05-03

### Fixed
- **MCP server now reports the actual plugin version** in its protocol handshake instead of the long-stale hardcoded `1.0.0`. Inspector tools and any client logging the server identity will now see the real version.

### Changed
- **Single source of truth for version numbers.** `package.json` is the source; `src/version.ts` is generated from it at prebuild/pretest time and is referenced by `mcp-server.ts`. Source code can no longer drift from the declared package version.
- **Drift test for manifest files.** A new `test/version-consistency.test.ts` asserts `package.json`, `.claude-plugin/plugin.json`, and `.claude-plugin/marketplace.json` all agree. CI fails if anyone bumps one without the others.
- **`scripts/bump-version.sh` + `.version-bump.json`** for one-command version bumps with built-in audit (greps the repo for stale version strings in undeclared files). Run `./scripts/bump-version.sh X.Y.Z` to update all declared files; `--check` reports current state, `--audit` scans for stragglers.

## Upstream [1.1.0] - 2026-05-02

### Added
- **Search metadata filters** (#63, thanks @jwk2601 for the design): `--project`, `--session-id`, and `--git-branch` flags scope results by exact-match project name, session ID, or git branch. Available on the CLI and the MCP `search` tool. Filter values bind as positional SQL parameters; the existing `--after`/`--before` time filters were converted from string interpolation to bound parameters in the same change.
- **API configuration env vars for summarization** (#37, thanks @techjoec):
  - `EPISODIC_MEMORY_API_MODEL` — override the summarizer model (default: haiku)
  - `EPISODIC_MEMORY_API_MODEL_FALLBACK` — fallback model on errors (default: sonnet)
  - `EPISODIC_MEMORY_API_BASE_URL` — custom Anthropic endpoint
  - `EPISODIC_MEMORY_API_TOKEN` — auth token for custom endpoint
  - `EPISODIC_MEMORY_API_TIMEOUT_MS` — request timeout

### Changed
- **Bumped `@anthropic-ai/claude-agent-sdk` to 0.2.x** (transitively requires zod 4). Required for the `persistSession` option used by the #83 fix.
- **`tool_calls` schema now uses `ON DELETE CASCADE`** (#81). Fresh databases create the table with cascade; existing databases get a one-time migration that recreates `tool_calls` with cascade and drops any orphaned rows. The migration is idempotent and runs only when the schema lacks `ON DELETE CASCADE`.
- **`exclude.txt` matches nested directory names** (#80, thanks @rohitgehe05 for the diagnosis): adding `subagents` now also skips `<project>/<session>/subagents/agent-*.jsonl` instead of only matching top-level project directories.

### Fixed
- **Indexer skipped appended exchanges** (#84, thanks @jamster for the diagnosis and detection script): the `COUNT(*) > 0` skip was replaced with a `MAX(line_end)` high-water mark, so transcripts that grow after their first index pass now pick up their tail. Resumed sessions and SessionStart syncs that race the still-running session no longer silently lose the trailing content.
- **Search similarity scores were wrong** (#55, thanks @gmax111): `1 - row.distance` was treating L2 distance as cosine distance. For unit-normalized embeddings the correct conversion is `1 - d²/2`. Result ordering was already correct (the formula was monotonic in distance), so this is a display/aggregation correction, not a ranking change.
- **Summarizer session pollution** (#83, thanks @benseeley for the detailed reproduction): `persistSession: false` is now passed to the SDK, so summarization no longer creates fake session JSONLs in `~/.claude/projects/<cwd-slug>/`.
- **`deleteExchange` FK crash** (#81, thanks @rohitgehe05): `index --repair` no longer fails with `SQLITE_CONSTRAINT_FOREIGNKEY` on exchanges that have associated tool_calls.
- **Windows hook fails on home directories with spaces** (#75, thanks @phantomsecurityandfire and @officialasishkumar): the SessionStart hook command now quotes `${CLAUDE_PLUGIN_ROOT}`.
- **MCP install fails with `ETARGET` on stale npm cache** (#76, thanks @DarkbyteAT and @mvanhorn): removed `--prefer-offline` from the wrapper's `npm install` invocation.
- **MCP protocol corruption from embedding model output** (#48): the embedding model's stdout is now redirected to stderr.
- **Orphaned MCP processes** (#54): added SIGHUP handler and stdin-close detection to the wrapper.
- **`exclude.txt` ignored at sync time** (#38): now honored by sync and verify commands.
- **Bundled file-discovery and path fixes** (#42, #50, #57, #62, #68, #70, #72): sidechain filtering in search, SessionStart `clear` matcher, `CLAUDE_CONFIG_DIR` support, recursive subagent file discovery, support for both `~/.claude/projects` and `~/.claude/transcripts`, and explicit surfacing of summarization failures.

### Documentation
- Fix npm install instructions to use the GitHub source (#71).

---

## Shared release history (1.0.0 – 1.0.15)

## [1.0.15] - 2025-12-17

### Changed
- **Stop shipping package-lock.json**: Removed from git tracking so npm generates platform-appropriate lockfile on install
- **Remove file deletion from MCP wrapper**: No longer deletes package-lock.json on first run (unnecessary without shipped lockfile)

## [1.0.14] - 2025-12-16

### Fixed
- **Windows spawn ENOENT error**: Add `shell` option for npx commands on Windows (#36, thanks @andrewcchoi!)
  - On Windows, npx is a .cmd file requiring `shell: true` for spawn() to work
  - Applied fix to `cli/episodic-memory.js` and `cli/index-conversations.js`
  - Resolves plugin initialization failures and silent SessionStart hook failures on Windows
- **Agent conversations polluting search index**: Add exclusion marker to summarizer prompts (#15, thanks @one1zero1one!)
  - Summarizer agent conversations are now properly excluded from indexing
  - Extracted marker to shared constant (`SUMMARIZER_CONTEXT_MARKER`) for maintainability
- **Background sync silently failing**: CLI now uses compiled JS instead of tsx at runtime (#25 root cause, thanks @stromseth for identifying!)
  - `--background` flag on sync command now works correctly
  - Fixes SessionStart hook auto-sync that was silently failing
- **Directory auto-creation**: Config directories are now created automatically (inspired by #18, thanks @gingerbeardman!)
  - `getSuperpowersDir()`, `getArchiveDir()`, `getIndexDir()` now ensure directories exist
  - Prevents errors on fresh installs where directories don't exist yet

### Changed
- **CLI uses compiled JavaScript**: Remove tsx from runtime path
  - All CLI commands now route through `dist/*.js` instead of `npx tsx src/*.ts`
  - Faster startup, lighter runtime dependencies
  - tsx is now dev-only (for tests and development)
  - Obsoletes PR #25 (background sync fix) by fixing root cause
- **CLI architecture cleanup**: Replace bash scripts with Node.js wrappers
  - All CLI entry points (`episodic-memory`, `index-conversations`, `search-conversations`, `mcp-server`) are now Node.js scripts
  - Eliminates bash dependency entirely for full cross-platform support (Windows, NixOS, etc.)
  - SessionStart hook now calls `node cli/episodic-memory.js` directly
  - Added `search-conversations.js` to complete Node.js CLI coverage
  - Obsoletes PRs #29 (pnpm workspace), #11 (env bash), and #17 (shebang fix)

## [1.0.13] - 2025-11-22

### Fixed
- **MCP server startup error**: Fix "Invalid or unexpected token" error when starting MCP server
  - Changed plugin.json to use `cli/mcp-server-wrapper.js` instead of bash script `cli/mcp-server`
  - MCP server configuration was pointing to bash script which was being executed with `node` command
  - Wrapper script properly handles Node.js execution and runs bundled `dist/mcp-server.js`

## [1.0.12] - 2025-11-22

### Changed
- **Skill triggering behavior**: Improved episodic memory skill to trigger at appropriate times
  - Changed from "ALWAYS USE THIS SKILL WHEN STARTING ANY KIND OF WORK" to contextual triggers
  - Now triggers when user asks for approach/decision after exploring code
  - Now triggers when stuck on complex problems after investigating
  - Now triggers for unfamiliar workflows or explicit historical references
  - Prevents premature memory searches before understanding current codebase
  - Empirically tested with subagents: 5/5 scenarios passed vs 3/5 with previous description

## [1.0.11] - 2025-11-20

### Fixed
- **Plugin Configuration**: Fix duplicate hooks file error in Claude Code
  - Remove duplicate `"hooks": "./hooks/hooks.json"` reference from plugin.json
  - Claude Code automatically loads hooks/hooks.json, so manifest should only reference additional hook files
  - Update MCP server reference from obsolete `mcp-server-wrapper.js` to direct `mcp-server` script

### Changed
- Simplified plugin.json configuration for cleaner Claude Code integration

## [1.0.10] - 2025-11-20

### Fixed
- **Search result formatting**: Prevent Claude's Read tool 256KB limit failures
  - Search results now include file metadata (size in KB, total line count)
  - Changed from verbose 3-line format to clean 1-line: "Lines 10-25 in /path/file.jsonl (295.7KB, 1247 lines)"
  - Removes prescriptive MCP tool instructions, trusting Claude to choose correct tool based on file size
  - Eliminates issue where episodic memory search triggered built-in Read tool instead of specialized MCP read tool

### Changed
- Enhanced `formatResults()` and `formatMultiConceptResults()` with async file metadata collection
- Added efficient streaming line counting and file size utilities
- Updated MCP server and CLI callers to handle async formatting functions

## [1.0.9] - 2025-10-31

### Removed
- **Dead code cleanup**: Removed obsolete bash script `cli/mcp-server-wrapper`
  - Eliminates duplicate wrapper implementations
  - Only Node.js cross-platform wrapper `mcp-server-wrapper.js` remains
  - Prevents confusion about which wrapper to use
  - Cleaner codebase with single MCP server entry point

### Changed
- Simplified MCP server architecture with single wrapper implementation
- Improved maintainability by removing redundant bash script

## [1.0.8] - 2025-10-31

### Fixed
- **Issue #7**: Fixed Windows support for MCP server provided in plugin
  - Replaced bash script `mcp-server-wrapper` with cross-platform Node.js version
  - MCP server now works on Windows with Claude Code native install
  - Resolves "No such file or directory" errors on Windows when using `/bin/bash`

### Changed
- MCP server wrapper now uses `node cli/mcp-server-wrapper.js` instead of bash script
- Cross-platform dependency installation with proper Windows npm.cmd handling
- Improved signal forwarding and process management in wrapper

### Added
- Cross-platform Node.js wrapper script for MCP server initialization
- Better error handling and messaging for missing dependencies
- Windows-compatible npm command detection (`npm.cmd` vs `npm`)

## [1.0.7] - 2025-10-31

### Fixed
- **Issue #10**: Fixed SessionStart hook configuration that prevented memory sync from running
  - Removed invalid `args` property from hook configuration
  - Added `async: true` and `--background` flag to prevent blocking Claude startup
- **Issue #5**: Fixed summary generation failure during sync command
  - Resolved confusion between archived conversation IDs and active session IDs
  - Sync now properly generates summaries for archived conversations
- **Issue #9**: Fixed better-sqlite3 Node.js version compatibility issues
  - Added postinstall script to automatically rebuild native modules
  - Resolves NODE_MODULE_VERSION mismatch errors on Node.js v25+
- **Issue #8**: Fixed version mismatch between git tags and marketplace.json
  - Synchronized plugin version metadata with release tags

### Added
- Background sync mode with `--background` flag for non-blocking operation
- Automatic native module rebuilding for cross-Node.js version compatibility
- Enhanced CLI help documentation with background mode usage examples

### Changed
- SessionStart hook now uses `episodic-memory sync --background` for instant startup
- Sync command forks to background process when `--background` flag is used
- Improved hook configuration follows Claude Code hook specification exactly
- Updated marketplace.json versions in both embedded and superpowers-marketplace locations

### Security
- Fixed potential process blocking during Claude Code startup
- Improved process detachment for background operations

## [1.0.6] - 2025-10-27

### Fixed
- **Issue #1**: Fixed Windows CLI execution failure by replacing bash scripts with cross-platform Node.js implementation
- **Issue #4**: Fixed sqlite-vec extension loading error on macOS ARM64 and Linux by adding `--external:sqlite-vec` to esbuild configuration
- Resolved "Loadable extension for sqlite-vec not found" error on affected platforms

### Added
- Cross-platform CLI support using Node.js instead of bash scripts
- Enhanced error handling with clear error messages and troubleshooting guidance
- Automatic dependency validation (npx, tsx) in CLI tools
- Proper symlink resolution for npm link and global installations

### Changed
- CLI entry points now use `.js` extension for universal compatibility
- Replaced `shell: true` spawn calls with direct spawn for improved security
- Updated build configuration to externalize sqlite-vec native module
- Improved process execution without shell interpretation to prevent command injection

### Security
- Removed shell dependencies from CLI execution
- Added input validation and protection against command injection vulnerabilities
- Safer process execution using direct spawn calls

## [1.0.5] - 2025-10-25

### Fixed
- MCP server wrapper now deletes package-lock.json before npm install to ensure platform-specific sqlite-vec packages are installed
- Resolves "Loadable extension for sqlite-vec not found" error on fresh plugin installs

### Changed
- Add package-lock.json to .gitignore to prevent cross-platform optional dependency issues
- Improve wrapper script to handle npm's platform-specific optional dependency installation behavior

## [1.0.4] - 2025-10-23

### Changed
- Strengthen agent and MCP tool descriptions to emphasize memory restoration
- Use empowering "this restores it" framing instead of deficit-focused language
- Make it crystal clear the tool provides cross-session memory and should be used before every task

## [1.0.3] - 2025-10-23

### Fixed
- MCP server now automatically installs npm dependencies on first startup via wrapper script
- Resolves "Cannot find module" errors for @modelcontextprotocol/sdk and native dependencies

### Added
- MCP server wrapper script (`cli/mcp-server-wrapper`) that auto-installs dependencies before starting
- esbuild bundling for MCP server to reduce dependency load time

### Changed
- MCP server now uses wrapper script instead of direct node execution
- Removed SessionStart ensure-dependencies hook (no longer needed)

### Removed
- `cli/ensure-dependencies` script (replaced by MCP server wrapper)

## [1.0.2] - 2025-10-23

### Fixed
- Pre-build and commit dist/ directory to avoid MCP server startup errors
- Remove dist/ from .gitignore to ensure built files are available after plugin install

### Changed
- Built JavaScript files now tracked in git for immediate plugin availability

## [1.0.1] - 2025-10-23

### Added
- Automatic dependency installation on plugin install via SessionStart hook
- `ensure-dependencies` script that checks and installs npm dependencies when needed

### Changed
- Plugin installation now automatically runs `npm install` if `node_modules` is missing
- Improved first-time plugin installation experience

### Fixed
- Plugin dependencies not being installed automatically after plugin installation

## [1.0.0] - 2025-10-14

### Added
- Initial release of episodic-memory
- Semantic search for Claude Code conversations
- MCP server integration for Claude Code
- Automatic session-end indexing via plugin hooks
- Multi-concept AND search for finding conversations matching all terms
- Unified CLI with commands: sync, search, show, stats, index
- Support for excluding conversations from indexing via DO NOT INDEX marker
- Comprehensive metadata tracking (session ID, git branch, thinking level, etc.)
- Both vector (semantic) and text (exact match) search modes
- Conversation display with markdown and HTML output formats
- Database verification and repair tools
- Full test suite with 71 tests

### Features
- **Search Modes**: Vector search, text search, or combined
- **Automatic Indexing**: SessionStart hook runs sync automatically
- **Privacy**: Exclude sensitive conversations from search index
- **Offline**: Uses local Transformers.js for embeddings (no API calls)
- **Fast**: SQLite with sqlite-vec for efficient similarity search
- **Rich Metadata**: Tracks project, date, git branch, Claude version, and more

### Components
- Core TypeScript library for indexing and searching
- CLI tools for manual operations
- MCP server for Claude Code integration
- Automatic search agent that triggers on relevant queries
- SessionStart hook for dependency installation and sync
