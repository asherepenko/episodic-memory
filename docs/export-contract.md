# Summaries export contract

`episodic-memory summaries` prints session summaries as one JSON document for other tools. This page is the contract. The current version is **1**.

## Command

```text
episodic-memory summaries (--since <time> | --after-seq <N>) [--repo <abs-path>] --json
```

Pass exactly one of `--since` and `--after-seq`. `--json` is required.

| Flag | Meaning |
|------|---------|
| `--since <time>` | Bootstrap. Sessions whose `ended_at` is at or after `<time>`. |
| `--after-seq <N>` | Incremental. Rows written after change counter `N`. `N` is a non-negative integer. |
| `--repo <path>` | Only sessions whose working directory is `<path>`, a directory under it, or a checkout under `<path>__worktrees/`. Absolute; at most once; `/` is refused. |

`--since` accepts `YYYY-MM-DDTHH:MM:SS`, an optional fraction of 1 to 3 digits, and `Z` or an `±HH:MM` offset, for example `2026-01-01T00:00:00Z` or `2026-01-01T02:00:00.5+02:00`. The date must exist (`2026-02-30` is refused), and the time converted to UTC must stay within years 0000 to 9999.

## Output

Compact JSON on stdout, followed by one newline:

```json
{
  "version": 1,
  "max_seq": 42,
  "sessions": [
    {
      "session_id": "4b1d…",
      "path": "/Users/me/.config/superpowers/conversation-archive/proj/4b1d….jsonl",
      "cwd": "/Users/me/Projects/app",
      "ended_at": "2026-12-18T14:06:49.540Z",
      "seq": 41,
      "decisions": ["Decided X over Y because Z"],
      "corrections": [
        { "action": "ran the whole test suite", "correction": "run only affected tests", "fix": "ran the affected tests" }
      ]
    }
  ]
}
```

## Fields

| Field | Type | Meaning |
|-------|------|---------|
| `version` | number | Contract version. Always `1` here. |
| `max_seq` | number | The change counter's current value, read in the same snapshot as `sessions`. `0` before any write. Present even when `sessions` is empty. |
| `sessions[].session_id` | string or null | Agent session id. |
| `sessions[].path` | string | The archived transcript. Unique per row; use it as the key. |
| `sessions[].cwd` | string or null | Working directory of the session. |
| `sessions[].ended_at` | string or null | Time of the session's last exchange, ISO 8601 UTC with milliseconds. |
| `sessions[].seq` | number or null | Change counter value of the row's last write. `null` for rows not written since the counter existed. |
| `sessions[].decisions` | string[] | Decision lines from the summary, in order. May be empty. |
| `sessions[].corrections` | object[] or null | Times the user corrected the agent. See Semantics. |

Each correction has three non-empty strings: `action` (what the agent did), `correction` (what the user said), and `fix` (what the agent did instead).

## Semantics

- `corrections: []` means the summary has a corrections block and it is blank: the summary was checked and held no corrections.
- `corrections: null` means there is no corrections data: the summary was written before corrections existed, or the model left the block out or unfinished, or the block had text but no line could be parsed. Treat `null` as no evidence either way.
- A block where some lines parse and others do not keeps the parsed lines and drops the rest; the result is the list of parsed lines.
- A stored value that is not a list of complete corrections is exported as `null`.

## Cursor and consumer flow

1. First run: `summaries --since <start> --json`. Store `max_seq`.
2. Every later run: `summaries --after-seq <stored max_seq> --json`. Store the new `max_seq`.

The counter is stored in the database. It goes up in commit order on every summary write, and on every change to a row's session id, cwd or end time. It never goes down, even when rows are deleted, so `--after-seq` never skips a row.

A row is exported again when it changes (a regenerated summary, or a new cwd). Deduplicate by `path` and keep the row with the highest `seq`.

`--after-seq` is upsert-only. Deletions, and rows that became pointer or trivial summaries and left the index, are never reported. A consumer that must drop vanished rows re-runs `--since` periodically (for example weekly) and reconciles by `path`: any path it holds that the full run no longer returns is gone.

Rows written before the counter existed have `seq: null`. Only `--since` returns them.

## Ordering

- `--after-seq`: by `seq`, ascending.
- `--since`: by `ended_at`, ascending, then by `path`.

## Exit codes

| Code | Meaning | Output |
|------|---------|--------|
| 0 | Success | The document on stdout |
| 1 | Runtime error, such as an unreadable database | A message on stderr |
| 2 | Usage error: a missing, repeated, unknown or invalid flag, or a positional argument | One reason line and the usage line on stderr; nothing on stdout |

## Versioning

- Adding a field keeps version 1. Consumers must ignore fields they do not know.
- Renaming or removing a field, or changing a field's type or meaning, bumps the version.
