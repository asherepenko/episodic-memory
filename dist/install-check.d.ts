export declare const INSTALL_ARGS: string[];
export declare const REQUIRED_PACKAGES: string[];
/** Human-readable marker for a present SDK whose native binary is missing. */
export declare const SDK_NATIVE_BINARY_MARKER = "@anthropic-ai/claude-agent-sdk (native CLI binary)";
/**
 * What search, the MCP server and read-only commands cannot start without: the
 * required packages whose package.json is missing under
 * `<pluginRoot>/node_modules`, and sqlite-vec's native library. Only summaries
 * run `claude`, so it is neither reported nor looked for here.
 *
 * Probing each package's package.json — not just the directory — catches
 * partial extractions where the folder exists but the manifest hasn't been
 * written yet (#95 Bug 1).
 */
export declare function missingForSearch(pluginRoot: string): string[];
/**
 * Everything missing from the install, including a `claude` to write summaries
 * (see claudeBinaryMissing). Reporting that one lets the self-heal
 * `npm install` — which does NOT pass `--omit=optional` — pull the right
 * platform binary and restore summaries for `/plugin install` users on every
 * OS. Empty array means the install looks complete.
 */
export declare function findMissingDeps(pluginRoot: string): string[];
/**
 * Self-heal a missing/partial install, serialized by a file lock so that
 * concurrent entry points (MCP wrapper, CLI shims, the SessionStart hook, and
 * any `/plugin install`-triggered install) never run two `npm install`
 * processes against the same node_modules at once. Returns true when nothing
 * but the summarizer's `claude` is missing afterward.
 *
 * Output streams to stderr so it never corrupts stdout (MCP protocol / CLI
 * data). No-op (returns true) when deps are already present.
 */
export declare function installDepsSync(pluginRoot: string): boolean;
