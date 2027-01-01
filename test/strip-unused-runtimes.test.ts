import { afterEach, beforeEach, expect, it } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
// @ts-expect-error plain .mjs script without types
import { removeUnusedRuntimes } from '../scripts/strip-unused-runtimes.mjs';

let root: string;
const bin = (...parts: string[]) => join(root, 'node_modules', 'onnxruntime-node', 'bin', 'napi-v6', ...parts);
const web = () => join(root, 'node_modules', 'onnxruntime-web');

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'em-runtimes-'));
  for (const dir of [bin('darwin', 'arm64'), bin('linux', 'arm64'), bin('linux', 'x64'), bin('win32', 'x64'), web()]) {
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'file'), 'x');
  }
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

it('keeps only the runtime for this system', () => {
  removeUnusedRuntimes(root, 'linux', 'x64');
  expect(existsSync(bin('linux', 'x64', 'file'))).toBe(true);
  for (const gone of [bin('linux', 'arm64'), bin('darwin'), bin('win32'), web()]) expect(existsSync(gone), gone).toBe(false);
});

it('touches nothing when this system has no runtime of its own', () => {
  removeUnusedRuntimes(root, 'darwin', 'x64');
  for (const kept of [bin('darwin', 'arm64'), bin('linux', 'x64'), bin('win32', 'x64'), web()]) expect(existsSync(kept), kept).toBe(true);
});

it('does nothing without the package', () => {
  rmSync(join(root, 'node_modules'), { recursive: true });
  expect(() => removeUnusedRuntimes(root, 'linux', 'x64')).not.toThrow();
});
