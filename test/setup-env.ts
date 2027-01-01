import fs from 'fs';
import os from 'os';
import path from 'path';

// Keep tests off the real ~/.codex and ~/.config/superpowers. A test that needs
// its own directories sets CODEX_HOME or EPISODIC_MEMORY_CONFIG_DIR, which
// override these; the config fallback holds after such a test deletes its own.
process.env.CODEX_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'em-codex-home-'));
process.env.XDG_CONFIG_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'em-config-home-'));
delete process.env.EPISODIC_MEMORY_CONFIG_DIR;
delete process.env.EPISODIC_MEMORY_DB_PATH;
delete process.env.PERSONAL_SUPERPOWERS_DIR;
