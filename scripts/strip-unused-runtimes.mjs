/**
 * Delete the ONNX runtimes this machine cannot use: about 300 MB.
 *
 * `onnxruntime-node` ships its library for every system and architecture in one
 * package, and `@huggingface/transformers` depends on `onnxruntime-web` for
 * browsers, which its Node build never imports. npm cannot leave either out.
 *
 * Node builtins only, like the other install scripts.
 */
import { existsSync, readdirSync, rmSync } from 'fs';
import { join } from 'path';

/**
 * @param {string} pluginRoot
 * @param {string} platform
 * @param {string} arch
 */
export function removeUnusedRuntimes(pluginRoot, platform = process.platform, arch = process.arch) {
  const nodeModules = join(pluginRoot, 'node_modules');
  const bin = join(nodeModules, 'onnxruntime-node', 'bin');
  if (!existsSync(bin)) return;
  const remove = path => rmSync(path, { recursive: true, force: true });

  for (const abi of readdirSync(bin)) {
    const systems = join(bin, abi);
    if (!existsSync(join(systems, platform, arch))) return;
    for (const system of readdirSync(systems)) {
      if (system !== platform) remove(join(systems, system));
    }
    for (const other of readdirSync(join(systems, platform))) {
      if (other !== arch) remove(join(systems, platform, other));
    }
  }
  remove(join(nodeModules, 'onnxruntime-web'));
}
