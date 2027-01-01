/**
 * Dependency-health probing shared by the MCP server wrapper and the CLI
 * spawn shims. Imports only Node builtins so it stays importable even when
 * `node_modules` is empty or partially extracted.
 *
 * Runtime-required packages are externalized from the MCP server bundle (see
 * the `bundle` script in package.json). The bundle inline-imports these at
 * runtime via Node's resolver, so a partial `node_modules` extraction —
 * directory exists but the package is missing its package.json — surfaces as a
 * confusing `ERR_MODULE_NOT_FOUND` *after* the wrapper has already declared
 * dependencies healthy and launched the server (#95 Bug 1). It is also the
 * failure mode behind a `/plugin install` that never ran `npm install` at all:
 * the CLI crashes on the first missing import (`@anthropic-ai/claude-agent-sdk`).
 *
 * Only the direct runtime dependencies that are externalized from the bundle
 * are probed. Transitive/optional externals are deliberately excluded:
 *   - onnxruntime-node: an optional native backend for @huggingface/transformers.
 *     It is not a direct dependency and is not always installed (transformers
 *     falls back to its wasm backend), so probing it produces false positives
 *     and a spurious reinstall on every CLI invocation.
 *   - sharp, fsevents: optional / OS-specific; missing them is not fatal.
 *   - proper-lockfile: intentionally absent — this fork backs file locks with
 *     Node builtins (see file-lock.ts).
 */
import { existsSync, readFileSync } from 'fs';
import { join } from 'path';
import { spawnSync } from 'child_process';
import { hasClaude, SDK_PACKAGE } from './claude-binary.js';
import { acquireFileLock, releaseFileLock } from './file-lock.js';
const INSTALL_LOCK = '.episodic-memory-install.lock';
export const INSTALL_ARGS = ['install', '--no-audit', '--no-fund', '--include=optional'];
/** Cross-platform synchronous sleep (no busy-wait), for lock-wait polling. */
function sleepSync(ms) {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}
export const REQUIRED_PACKAGES = [
    '@anthropic-ai/claude-agent-sdk',
    '@huggingface/transformers',
    'better-sqlite3',
    'sqlite-vec',
];
/** Human-readable marker for a present SDK whose native binary is missing. */
export const SDK_NATIVE_BINARY_MARKER = `${SDK_PACKAGE} (native CLI binary)`;
/**
 * The Claude Agent SDK spawns a Claude Code binary from a SEPARATE optional
 * platform package (e.g. `@anthropic-ai/claude-agent-sdk-darwin-arm64`).
 * `/plugin install` runs with `--omit=optional`, so the SDK lands without it
 * and summaries throw "Native CLI binary for <platform> not found". The user's
 * own `claude` serves as well, and postinstall drops the copy when it can.
 * Only meaningful when the SDK itself is present: otherwise REQUIRED_PACKAGES
 * already reports it and this would double-report.
 */
function claudeBinaryMissing(nodeModules) {
    return existsSync(join(nodeModules, SDK_PACKAGE, 'package.json'))
        && !hasClaude(nodeModules);
}
/**
 * sqlite-vec's native library also comes as an optional platform package, which
 * `--omit=optional` drops. Returns its name when this platform has one and it
 * is not installed.
 */
function missingSqliteVecPackage(nodeModules) {
    const name = `sqlite-vec-${process.platform === 'win32' ? 'windows' : process.platform}-${process.arch}`;
    try {
        const { optionalDependencies = {} } = JSON.parse(readFileSync(join(nodeModules, 'sqlite-vec', 'package.json'), 'utf-8'));
        if (!(name in optionalDependencies))
            return null;
    }
    catch {
        return null;
    }
    const installed = [join(nodeModules, name), join(nodeModules, 'sqlite-vec', 'node_modules', name)]
        .some(dir => existsSync(join(dir, 'package.json')));
    return installed ? null : name;
}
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
export function missingForSearch(pluginRoot) {
    const nodeModules = join(pluginRoot, 'node_modules');
    if (!existsSync(nodeModules)) {
        return REQUIRED_PACKAGES.slice();
    }
    const missing = REQUIRED_PACKAGES.filter(pkg => !existsSync(join(nodeModules, pkg, 'package.json')));
    const sqliteVec = missingSqliteVecPackage(nodeModules);
    if (sqliteVec)
        missing.push(sqliteVec);
    return missing;
}
/**
 * Everything missing from the install, including a `claude` to write summaries
 * (see claudeBinaryMissing). Reporting that one lets the self-heal
 * `npm install` — which does NOT pass `--omit=optional` — pull the right
 * platform binary and restore summaries for `/plugin install` users on every
 * OS. Empty array means the install looks complete.
 */
export function findMissingDeps(pluginRoot) {
    const missing = missingForSearch(pluginRoot);
    if (claudeBinaryMissing(join(pluginRoot, 'node_modules')))
        missing.push(SDK_NATIVE_BINARY_MARKER);
    return missing;
}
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
export function installDepsSync(pluginRoot) {
    if (findMissingDeps(pluginRoot).length === 0)
        return true;
    const lockPath = join(pluginRoot, INSTALL_LOCK);
    const lock = acquireFileLock(lockPath);
    if (!lock) {
        // Another installer holds the lock. Don't race a second npm install — wait
        // for the holder to finish (deps appear), up to ~120s.
        for (let i = 0; i < 120 && missingForSearch(pluginRoot).length > 0; i++) {
            sleepSync(1000);
        }
        return missingForSearch(pluginRoot).length === 0;
    }
    try {
        const isWindows = process.platform === 'win32';
        const npmBin = isWindows ? 'npm.cmd' : 'npm';
        process.stderr.write('episodic-memory: installing dependencies (first run only, ~30-60s)...\n');
        // Plugin managers may set npm_config_omit=optional while materializing a
        // plugin. Explicitly include optionals because both the Claude Agent SDK
        // and native SQLite packages ship platform binaries through that channel.
        const result = spawnSync(npmBin, INSTALL_ARGS, {
            cwd: pluginRoot,
            stdio: ['ignore', 'inherit', 'inherit'],
            shell: isWindows,
        });
        const missing = findMissingDeps(pluginRoot);
        if (missing.length === 0) {
            process.stderr.write('episodic-memory: dependencies installed.\n');
            return true;
        }
        // npm also exits 0 when it could not download an optional package.
        if (missing.every(dep => dep === SDK_NATIVE_BINARY_MARKER)) {
            process.stderr.write(`episodic-memory: could not download Claude Code (npm status=${result.status ?? 'unknown'}); ` +
                'Claude summaries wait until a later sync can. Everything else works.\n');
            return true;
        }
        process.stderr.write(`episodic-memory: dependency install failed (status=${result.status ?? 'unknown'}). ` +
            `Run manually: cd "${pluginRoot}" && npm install\n`);
        return false;
    }
    finally {
        releaseFileLock(lock);
    }
}
