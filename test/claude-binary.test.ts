import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { dirname, join } from 'path';
import { claudeExecutable, removeBundledClaude } from '../src/claude-binary.js';
import { findMissingDeps, installDepsSync, missingForSearch, REQUIRED_PACKAGES, SDK_NATIVE_BINARY_MARKER } from '../src/install-check.js';

// The fake `claude` is a shell script, so these run on macOS and Linux only.
describe.skipIf(process.platform === 'win32')('claude binary', () => {
  const savedHome = process.env.HOME;
  const platformPackage = `@anthropic-ai/claude-agent-sdk-${process.platform}-${process.arch}`;
  let dir: string;
  let plugin: string;
  let installed: string;

  function write(file: string, text: string, mode = 0o644) {
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, text);
    chmodSync(file, mode);
  }
  const fakeClaude = (file: string, version: string) =>
    write(file, `#!/bin/sh\necho "${version} (Claude Code)"\n`, 0o755);
  const bundled = () => join(plugin, 'node_modules', platformPackage, 'claude');

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'em-claude-'));
    plugin = join(dir, 'plugin');
    process.env.HOME = join(dir, 'home');
    installed = join(dir, 'home', '.local', 'bin', 'claude');
    for (const name of REQUIRED_PACKAGES) {
      write(join(plugin, 'node_modules', name, 'package.json'), JSON.stringify({ name, claudeCodeVersion: '2.1.300' }));
    }
    write(join(plugin, 'node_modules', platformPackage, 'package.json'), JSON.stringify({ name: platformPackage }));
    fakeClaude(bundled(), '2.1.300');
  });

  afterEach(() => {
    process.env.HOME = savedHome;
    rmSync(dir, { recursive: true, force: true });
  });

  // Postinstall, a hook and an MCP server each see another PATH. If they found
  // different programs, one could delete the copy another one still needs.
  it('ignores a claude that is only on PATH', () => {
    const savedPath = process.env.PATH;
    fakeClaude(join(dir, 'bin', 'claude'), '2.1.300');
    process.env.PATH = `${join(dir, 'bin')}:${savedPath}`;
    try {
      expect(removeBundledClaude(plugin)).toBe(false);
    } finally {
      process.env.PATH = savedPath;
    }
  });

  it.each([['the same version', '2.1.300'], ['a newer patch', '2.1.1000'], ['a newer major', '10.0.0']])(
    'drops the bundled copy when the installed claude is %s', (_name, version) => {
      fakeClaude(installed, version);
      expect(removeBundledClaude(plugin)).toBe(true);
      expect(existsSync(dirname(bundled()))).toBe(false);
      expect(findMissingDeps(plugin)).toEqual([]);
      expect(claudeExecutable(plugin)).toBe(installed);
    });

  it('keeps the bundled copy when the installed claude is older', () => {
    fakeClaude(installed, '2.1.99');
    expect(removeBundledClaude(plugin)).toBe(false);
    expect(existsSync(bundled())).toBe(true);
  });

  it('keeps the bundled copy when there is no claude, or it does not run', () => {
    expect(removeBundledClaude(plugin)).toBe(false);
    for (const script of ['exit 1', 'echo "node v24.1.0"', 'echo "2.1.300 (Other Tool)"']) {
      write(installed, `#!/bin/sh\n${script}\n`, 0o755);
      expect(removeBundledClaude(plugin), script).toBe(false);
    }
    expect(existsSync(bundled())).toBe(true);
  });

  it('uses the bundled copy while it is there', () => {
    fakeClaude(installed, '2.1.300');
    expect(claudeExecutable(plugin)).toBeUndefined();
  });

  it.each([
    ['was uninstalled', () => rmSync(installed)],
    ['was downgraded', () => fakeClaude(installed, '2.1.99')],
    ['stopped working', () => write(installed, '#!/bin/sh\nexit 1\n', 0o755)],
  ])('asks for the copy back when claude %s, without holding up search', (_name, breakIt) => {
    fakeClaude(installed, '2.1.300');
    removeBundledClaude(plugin);
    breakIt();
    expect(claudeExecutable(plugin)).toBeNull();
    expect(findMissingDeps(plugin)).toEqual([SDK_NATIVE_BINARY_MARKER]);
    expect(missingForSearch(plugin)).toEqual([]);
  });

  // A claude that hangs must not delay search: hosts give up on it after 10s.
  it('does not run claude to check what search needs', () => {
    const ran = join(dir, 'ran');
    write(installed, `#!/bin/sh\ntouch "${ran}"\necho "2.1.300 (Claude Code)"\n`, 0o755);
    rmSync(dirname(bundled()), { recursive: true });
    expect(missingForSearch(plugin)).toEqual([]);
    expect(existsSync(ran)).toBe(false);
    expect(findMissingDeps(plugin)).toEqual([]);
    expect(existsSync(ran)).toBe(true);
  });

  it.each([['fails', 1], ['skips the optional package', 0]])('says summaries wait when npm %s', (_name, code) => {
    rmSync(dirname(bundled()), { recursive: true });
    const savedPath = process.env.PATH;
    write(join(dir, 'bin', 'npm'), `#!/bin/sh\nexit ${code}\n`, 0o755);
    process.env.PATH = `${join(dir, 'bin')}:${savedPath}`;
    const stderr = vi.spyOn(process.stderr, 'write').mockReturnValue(true);
    try {
      expect(installDepsSync(plugin)).toBe(true);
      const text = stderr.mock.calls.map(call => call[0]).join('');
      expect(text).toContain('summaries wait');
      expect(text).not.toContain('dependencies installed');
    } finally {
      stderr.mockRestore();
      process.env.PATH = savedPath;
    }
  });

  it('lets sync go on when the copy cannot be reinstalled, but not when a real dependency is missing', () => {
    rmSync(join(plugin, 'node_modules', platformPackage), { recursive: true });
    const savedPath = process.env.PATH;
    write(join(dir, 'bin', 'npm'), '#!/bin/sh\nexit 1\n', 0o755);
    process.env.PATH = `${join(dir, 'bin')}:${savedPath}`;
    try {
      expect(installDepsSync(plugin)).toBe(true);
      rmSync(join(plugin, 'node_modules', 'better-sqlite3'), { recursive: true });
      expect(installDepsSync(plugin)).toBe(false);
    } finally {
      process.env.PATH = savedPath;
    }
  });

  // A plugin install with --omit=optional drops this package too. The missing
  // bundled claude used to be what triggered the repair for both.
  it('reports a missing sqlite-vec platform package even when claude is installed', () => {
    fakeClaude(installed, '2.1.300');
    const os = process.platform;
    const name = `sqlite-vec-${os}-${process.arch}`;
    write(join(plugin, 'node_modules', 'sqlite-vec', 'package.json'), JSON.stringify({ name: 'sqlite-vec', optionalDependencies: { [name]: '0.1.9' } }));
    expect(findMissingDeps(plugin)).toEqual([name]);
    write(join(plugin, 'node_modules', name, 'package.json'), JSON.stringify({ name }));
    expect(findMissingDeps(plugin)).toEqual([]);
  });
});
