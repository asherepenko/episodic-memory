#!/usr/bin/env node
import { fileURLToPath } from 'url';
import { dirname, join } from 'path';
import { spawn } from 'child_process';
import { realpathSync } from 'fs';
const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(realpathSync(__filename));
const command = process.argv[2];
const args = process.argv.slice(3);
function runScript(scriptPath, scriptArgs) {
    return new Promise((resolve, reject) => {
        const child = spawn(process.execPath, [scriptPath, ...scriptArgs], {
            stdio: 'inherit',
        });
        child.on('exit', (code) => {
            if (code === 0) {
                resolve();
            }
            else {
                // The command already printed its own report; pass the code through quietly.
                process.exit(code ?? 1);
            }
        });
        child.on('error', (err) => {
            reject(new Error(`Failed to run command: ${err.message}`));
        });
    });
}
function showHelp() {
    console.log(`episodic-memory - Manage and search agent conversations

USAGE:
  episodic-memory <command> [options]

COMMANDS:
  sync        Sync conversations from agents and index them
  index       Index conversations for search
  search      Search indexed conversations
  show        Display a conversation in readable format
  stats       Show index statistics
  status      At-a-glance health check (engine, index, sync, summaries)
  doctor      Diagnose agent integration issues
  backfill    Distill conversations archived before distilling existed
  summaries   Export session summaries as versioned JSON for other tools
              (see docs/export-contract.md; not the same as 'index --summaries')

Run 'episodic-memory <command> --help' for command-specific help.

EXAMPLES:
  # Index all conversations
  episodic-memory index --cleanup

  # Search for something
  episodic-memory search "React Router auth"

  # Display a conversation
  episodic-memory show path/to/conversation.jsonl

  # Generate HTML output
  episodic-memory show --format html conversation.jsonl > output.html`);
}
async function main() {
    // Compiled location: <plugin>/dist/cli/episodic-memory.js → distDir is parent.
    const distDir = dirname(__dirname);
    try {
        switch (command) {
            case 'index':
                await runScript(join(__dirname, 'index-conversations.js'), args);
                break;
            case 'search':
                await runScript(join(distDir, 'search-cli.js'), args);
                break;
            case 'show':
                await runScript(join(distDir, 'show-cli.js'), args);
                break;
            case 'stats':
                await runScript(join(distDir, 'stats-cli.js'), args);
                break;
            case 'summaries':
                await runScript(join(distDir, 'summaries-cli.js'), args);
                break;
            case 'status':
                await runScript(join(distDir, 'status-cli.js'), args);
                break;
            case 'doctor':
                await runScript(join(distDir, 'doctor-cli.js'), args);
                break;
            case 'backfill':
                await runScript(join(distDir, 'backfill-cli.js'), args);
                break;
            case 'sync':
                await runScript(join(distDir, 'sync-cli.js'), args);
                break;
            case '--help':
            case '-h':
            case undefined:
                showHelp();
                break;
            default:
                console.error(`Unknown command: ${command}`);
                console.error('Try: episodic-memory --help');
                process.exit(1);
        }
    }
    catch (error) {
        console.error(`Error: ${error.message}`);
        process.exit(1);
    }
}
main().catch((error) => {
    console.error(`Unexpected error: ${error.message}`);
    process.exit(1);
});
