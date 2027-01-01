/**
 * Which `claude` the summarizer runs.
 *
 * The Agent SDK ships its own copy of Claude Code (about 340 MB) in a platform
 * package. Most people who have Claude transcripts also have that same program
 * installed, so postinstall deletes the copy when the installed one is at least
 * as new, and the summarizer uses the installed one from then on.
 *
 * Node builtins only: the CLI shims load this before dependencies exist.
 */
import { accessSync, constants, existsSync, readFileSync, rmSync, statSync } from 'fs';
import { createRequire } from 'module';
import { homedir } from 'os';
import { join } from 'path';
import { execFileSync } from 'child_process';
export const SDK_PACKAGE = '@anthropic-ai/claude-agent-sdk';
const BINARY_NAME = process.platform === 'win32' ? 'claude.exe' : 'claude';
function isExecutableFile(path) {
    try {
        accessSync(path, constants.X_OK);
        return statSync(path).isFile();
    }
    catch {
        return false;
    }
}
function platformPackages() {
    const base = `${SDK_PACKAGE}-${process.platform}-${process.arch}`;
    return process.platform === 'linux' ? [base, `${base}-musl`] : [base];
}
/**
 * Whether the SDK's own copy is present. npm may hoist the platform package
 * beside the SDK or nest it under the SDK's node_modules. Resolve from the SDK
 * first, then probe both layouts in case package exports block the subpath.
 */
function hasBundledClaude(nodeModules) {
    const sdkDir = join(nodeModules, SDK_PACKAGE);
    const requireFromSdk = createRequire(join(sdkDir, 'package.json'));
    return platformPackages().some((name) => {
        try {
            if (isExecutableFile(requireFromSdk.resolve(`${name}/${BINARY_NAME}`)))
                return true;
        }
        catch {
            // Exports may reject direct subpath resolution; probe the known layouts.
        }
        return [join(sdkDir, 'node_modules'), nodeModules].some(dir => isExecutableFile(join(dir, name, BINARY_NAME)));
    });
}
/**
 * `claude --version` prints e.g. `2.1.358 (Claude Code)`. The time limit stays
 * well under the 10s after which the host kills our hooks.
 */
function claudeVersion(path) {
    try {
        const output = execFileSync(path, ['--version'], {
            encoding: 'utf-8', timeout: 5_000, killSignal: 'SIGKILL', stdio: ['ignore', 'pipe', 'ignore'],
        });
        const match = output.match(/^(\d+)\.(\d+)\.(\d+)\S* \(Claude Code\)/);
        return match ? match.slice(1).map(Number) : null;
    }
    catch {
        return null;
    }
}
function isAtLeast(version, minimum) {
    const i = version.findIndex((n, idx) => n !== minimum[idx]);
    return i === -1 || version[i] > minimum[i];
}
/**
 * The user's own `claude`, when it runs and is at least the version this SDK
 * was built for. Only the native installer's fixed location counts, not PATH:
 * postinstall, hooks and MCP servers each see another PATH, and if they found
 * different programs one would delete the copy another one needs.
 */
function findUsableClaude(nodeModules) {
    const path = join(homedir(), '.local', 'bin', BINARY_NAME);
    if (!isExecutableFile(path))
        return null;
    try {
        const sdk = JSON.parse(readFileSync(join(nodeModules, SDK_PACKAGE, 'package.json'), 'utf-8'));
        const minimum = String(sdk.claudeCodeVersion).split('.').map(Number);
        const version = claudeVersion(path);
        return version && minimum.length === 3 && !minimum.some(Number.isNaN) && isAtLeast(version, minimum) ? path : null;
    }
    catch {
        return null;
    }
}
/** Whether summaries have a `claude` to run: the SDK's copy or the user's own. */
export function hasClaude(nodeModules) {
    return hasBundledClaude(nodeModules) || findUsableClaude(nodeModules) !== null;
}
/** Path to hand the SDK, undefined to let it use its own copy, or null when there is no claude at all. */
export function claudeExecutable(pluginRoot) {
    const nodeModules = join(pluginRoot, 'node_modules');
    return hasBundledClaude(nodeModules) ? undefined : findUsableClaude(nodeModules);
}
/**
 * Delete the SDK's copy when the user's own `claude` can replace it. Returns
 * whether it was deleted. The whole package folder goes, so a later
 * `npm install` restores it if needed.
 */
export function removeBundledClaude(pluginRoot) {
    const nodeModules = join(pluginRoot, 'node_modules');
    if (findUsableClaude(nodeModules) === null)
        return false;
    const folders = platformPackages()
        .flatMap(name => [join(nodeModules, name), join(nodeModules, SDK_PACKAGE, 'node_modules', name)])
        .filter(folder => existsSync(folder));
    for (const folder of folders)
        rmSync(folder, { recursive: true, force: true });
    return folders.length > 0;
}
