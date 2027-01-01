import { expect, it } from 'vitest';
import { homedir } from 'os';
import { join } from 'path';
import { getArchiveDir, getDbPath, getIndexDir } from '../src/paths.js';

// Tests set EPISODIC_MEMORY_CONFIG_DIR and delete it again, and some never set
// it. Whatever then runs must not land in the developer's own memory.
it('never falls back to the real config directory', () => {
  const real = join(homedir(), '.config', 'superpowers');
  for (const path of [getIndexDir(), getArchiveDir(), getDbPath()]) expect(path.startsWith(real), path).toBe(false);
});
