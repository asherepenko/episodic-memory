#!/usr/bin/env node
/**
 * Remove `node_modules/.bin` from a plugin install.
 *
 * Codex fingerprints the entire plugin root before trusting a hook
 * (codex-rs/hooks/src/engine/plugin_fingerprint.rs). That walk rejects any
 * entry that is neither a regular file nor a directory, and npm fills
 * `node_modules/.bin` with symlinks, so every SessionStart hook fails with
 * `unsupported plugin entry type: <root>/node_modules/.bin/<first link>`.
 *
 * Nothing in the plugin runs those shims (the CLI, MCP server and hooks all go
 * through `cli/*.mjs`), so the directory is simply deleted. Dev scripts must
 * not depend on it either: `package.json` invokes tsc / esbuild / vitest by
 * path, never by bare name.
 *
 * Node builtins only, so it stays loadable when dist/ is missing.
 */
import { rmSync, statSync } from 'fs';
import { join } from 'path';

/**
 * @param {string} pluginRoot
 * @returns {boolean} true when a `.bin` directory was removed
 */
export function removeNpmBinShims(pluginRoot) {
  const binDir = join(pluginRoot, 'node_modules', '.bin');
  let stats;
  try {
    stats = statSync(binDir);
  } catch {
    return false;
  }
  if (!stats.isDirectory()) return false;
  rmSync(binDir, { recursive: true, force: true });
  return true;
}
