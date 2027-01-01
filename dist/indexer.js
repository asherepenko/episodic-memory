import fs from 'fs';
import path from 'path';
import { initDatabase, insertExchange, purgeArchivePath } from './db.js';
import { copyDistilled } from './archive-distill.js';
import { parseConversation } from './parser.js';
import { initEmbeddings, generateExchangeEmbedding } from './embeddings.js';
import { ClaudeUnavailableError, summarizeConversation } from './summarizer.js';
import { createUi, plural } from './cli-ui.js';
import { fullProjectName } from './sync-report.js';
import { getArchiveDir, getExcludedProjects, getConversationSourceDirs, findJsonlFiles, entryIsDirectory } from './paths.js';
import { openConversationSyncStateStore, isRetriable, } from './sync/conversation-sync-state.js';
/**
 * Queue decision for the indexer path, driven by ConversationSyncState.
 *
 * Complete → already summarized, skip. Poison past the retry threshold
 * (isRetriable false) → skip. Everything else (pending/stale/inProgress, and
 * still-retriable poison) → queue. The sidecar is the sole queue/retry
 * authority; the `-summary.txt` file is pure derived content.
 */
export function shouldQueueForSummaryState(state) {
    if (state.kind === 'complete')
        return false;
    return isRetriable(state);
}
/** Keep a failed summary retryable on a later run (#96), up to the retry limit. */
function recordSummaryFailure(store, archivePath, error) {
    if (error instanceof ClaudeUnavailableError)
        return;
    store.recordFailure(archivePath, error instanceof Error ? error.message : String(error));
}
/**
 * Cheap up-front scan of the work an index run faces: how many projects and
 * conversation files are in scope. Pure directory listing — no parsing, no DB —
 * so it can be reported before the slow archive/parse/summarize phase begins.
 * Mirrors the indexer's own walk: skips non-directories, excluded projects, and
 * projects with no .jsonl files; honors an optional single-project limit.
 */
export function scanIndexScope(sourceDirs, excludedDirSet, limitToProject) {
    let projects = 0;
    let conversations = 0;
    for (const sourceDir of sourceDirs) {
        let entries;
        try {
            entries = fs.readdirSync(sourceDir, { withFileTypes: true });
        }
        catch {
            continue;
        }
        for (const entry of entries) {
            if (!entryIsDirectory(sourceDir, entry))
                continue;
            if (excludedDirSet.has(entry.name))
                continue;
            if (limitToProject && entry.name !== limitToProject)
                continue;
            const files = findJsonlFiles(path.join(sourceDir, entry.name), excludedDirSet);
            if (files.length === 0)
                continue;
            projects++;
            conversations += files.length;
        }
    }
    return { projects, conversations };
}
// Set max output tokens for Claude SDK (used by summarizer)
process.env.CLAUDE_CODE_MAX_OUTPUT_TOKENS = '20000';
// Increase max listeners for concurrent API calls
import { EventEmitter } from 'events';
EventEmitter.defaultMaxListeners = 20;
// Archive the conversation distilled (only when the source is newer). When the
// re-copy moves the archive's existing lines (a raw copy from before distill),
// its indexed exchange ids no longer match: drop them so it is indexed whole.
function archiveConversation(db, sourcePath, archivePath) {
    const { copied, shifted } = copyDistilled(sourcePath, archivePath);
    if (shifted)
        purgeArchivePath(db, archivePath);
    return copied;
}
// Process items in batches with limited concurrency
async function processBatch(items, processor, concurrency) {
    const results = [];
    for (let i = 0; i < items.length; i += concurrency) {
        const batch = items.slice(i, i + concurrency);
        const batchResults = await Promise.all(batch.map(processor));
        results.push(...batchResults);
    }
    return results;
}
function sessionIdForSummary(exchanges) {
    return exchanges.find(exchange => exchange.sessionId)?.sessionId;
}
export async function indexConversations(limitToProject, maxConversations, concurrency = 1, noSummaries = false) {
    console.log('Initializing database...');
    const db = initDatabase();
    console.log('Loading embedding model...');
    await initEmbeddings();
    if (noSummaries) {
        console.log('⚠️  Running in no-summaries mode (skipping AI summaries)');
    }
    console.log('Scanning for conversation files...');
    const sourceDirs = getConversationSourceDirs();
    const ARCHIVE_DIR = getArchiveDir();
    let totalExchanges = 0;
    let conversationsProcessed = 0;
    const store = openConversationSyncStateStore();
    const excludedProjects = getExcludedProjects();
    const excludedDirSet = new Set(excludedProjects);
    // Up-front summary of the work ahead, before the slow parse/summarize phase.
    const scope = scanIndexScope(sourceDirs, excludedDirSet, limitToProject);
    if (scope.conversations === 0) {
        console.log('No conversations found to index.');
    }
    else {
        console.log(`To index: ${scope.conversations} conversation(s) across ${scope.projects} project(s).`);
    }
    for (const sourceDir of sourceDirs) {
        for (const projectEntry of fs.readdirSync(sourceDir, { withFileTypes: true })) {
            if (!entryIsDirectory(sourceDir, projectEntry))
                continue;
            const project = projectEntry.name;
            // Skip excluded projects
            if (excludedProjects.includes(project)) {
                console.log(`\nSkipping excluded project: ${project}`);
                continue;
            }
            // Skip if limiting to specific project
            if (limitToProject && project !== limitToProject)
                continue;
            const projectPath = path.join(sourceDir, project);
            const files = findJsonlFiles(projectPath, excludedDirSet);
            if (files.length === 0)
                continue;
            console.log(`\nProcessing project: ${project} (${files.length} conversations)`);
            if (concurrency > 1)
                console.log(`  Concurrency: ${concurrency}`);
            // Create archive directory for this project
            const projectArchive = path.join(ARCHIVE_DIR, project);
            fs.mkdirSync(projectArchive, { recursive: true });
            const toProcess = [];
            for (const file of files) {
                const sourcePath = path.join(projectPath, file);
                const archivePath = path.join(projectArchive, file);
                // Copy to archive (ensure parent dirs exist for subagent files).
                // Refresh when the source has changed so show/read serve current content.
                if (archiveConversation(db, sourcePath, archivePath)) {
                    console.log(`  Archived: ${file}`);
                }
                // Parse the archived copy: its line numbers are the ones show/read use.
                const exchanges = await parseConversation(archivePath, project, archivePath);
                if (exchanges.length === 0) {
                    console.log(`  Skipped ${file} (no exchanges)`);
                    continue;
                }
                toProcess.push({
                    file,
                    sourcePath,
                    archivePath,
                    summaryPath: archivePath.replace('.jsonl', '-summary.txt'),
                    exchanges
                });
            }
            // Batch summarize conversations in parallel (unless --no-summaries)
            if (!noSummaries) {
                // Queue decision is driven by ConversationSyncState (the sidecar), not by
                // the presence/content of -summary.txt. store.load() migrates any legacy
                // -summary.txt into a Complete/Stale state on first read.
                const needsSummary = toProcess.filter(c => shouldQueueForSummaryState(store.load(c.archivePath)));
                if (needsSummary.length > 0) {
                    console.log(`  Generating ${needsSummary.length} summaries (concurrency: ${concurrency})...`);
                    await processBatch(needsSummary, async (conv) => {
                        try {
                            const summary = await summarizeConversation(conv.exchanges, sessionIdForSummary(conv.exchanges));
                            fs.writeFileSync(conv.summaryPath, summary, 'utf-8');
                            // File written; mark Complete. If save throws after the write, the file
                            // persists but state stays non-complete, so the next run re-summarizes
                            // and overwrites — benign, not a corrupt state.
                            store.clearFailure(conv.archivePath);
                            store.save(conv.archivePath, { kind: 'complete', lastUpdated: new Date().toISOString() });
                            const wordCount = summary.split(/\s+/).length;
                            console.log(`  ✓ ${conv.file}: ${wordCount} words`);
                            return summary;
                        }
                        catch (error) {
                            // Record the failure in SyncState so it is retryable on a later run
                            // (and eventually poisoned past the retry threshold) (#96).
                            recordSummaryFailure(store, conv.archivePath, error);
                            console.log(`  ✗ ${conv.file}: ${error}`);
                            return null;
                        }
                    }, concurrency);
                }
            }
            else {
                console.log(`  Skipping ${toProcess.length} summaries (--no-summaries mode)`);
            }
            // Now process embeddings and DB inserts (fast, sequential is fine)
            for (const conv of toProcess) {
                for (const exchange of conv.exchanges) {
                    const toolNames = exchange.toolCalls?.map(tc => tc.toolName);
                    const embedding = await generateExchangeEmbedding(exchange.userMessage, exchange.assistantMessage, toolNames);
                    insertExchange(db, exchange, embedding, toolNames);
                }
                totalExchanges += conv.exchanges.length;
                conversationsProcessed++;
                // Check if we hit the limit
                if (maxConversations && conversationsProcessed >= maxConversations) {
                    console.log(`\nReached limit of ${maxConversations} conversations`);
                    db.close();
                    console.log(`✅ Indexing complete! Conversations: ${conversationsProcessed}, Exchanges: ${totalExchanges}`);
                    return;
                }
            }
        }
    } // end sourceDir loop
    db.close();
    console.log(`\n✅ Indexing complete! Conversations: ${conversationsProcessed}, Exchanges: ${totalExchanges}`);
}
export async function indexSession(sessionId, concurrency = 1, noSummaries = false) {
    const ui = createUi();
    const startedAt = Date.now();
    const id8 = sessionId.slice(0, 8);
    const outcome = await ui.task(`indexing ${id8}...`, () => indexSessionWork(sessionId, noSummaries));
    if (!outcome.found) {
        ui.row('fail', id8, 'not found');
        ui.sub('check the id, or run `episodic-memory sync` first');
        ui.done(startedAt, ['0 sessions'], { ok: false });
        return;
    }
    const label = `${fullProjectName(outcome.project ?? '')} · ${id8}`;
    const details = [plural(outcome.exchanges, 'exchange')];
    if (outcome.summary === 'summarized')
        details.push('summarized');
    if (outcome.summary === 'summary failed')
        details.push('summary failed');
    ui.row(outcome.summary === 'summary failed' ? 'warn' : 'new', label, details.join(' · '));
    if (outcome.summaryError)
        ui.sub(outcome.summaryError);
    ui.done(startedAt, ['1 session']);
}
async function indexSessionWork(sessionId, noSummaries) {
    const outcome = { found: false, exchanges: 0 };
    // Find the conversation file for this session
    const sourceDirs = getConversationSourceDirs();
    const ARCHIVE_DIR = getArchiveDir();
    const excludedProjects = getExcludedProjects();
    const excludedDirSet = new Set(excludedProjects);
    // Open the SyncState store once, mirroring indexConversations/indexUnprocessed.
    const store = openConversationSyncStateStore();
    let found = false;
    for (const sourceDir of sourceDirs) {
        for (const projectEntry of fs.readdirSync(sourceDir, { withFileTypes: true })) {
            if (!entryIsDirectory(sourceDir, projectEntry))
                continue;
            const project = projectEntry.name;
            if (excludedProjects.includes(project))
                continue;
            const projectPath = path.join(sourceDir, project);
            const files = findJsonlFiles(projectPath, excludedDirSet).filter(f => f.includes(sessionId));
            if (files.length > 0) {
                found = true;
                outcome.found = true;
                outcome.project = project;
                const file = files[0];
                const sourcePath = path.join(projectPath, file);
                const db = initDatabase();
                await initEmbeddings();
                const projectArchive = path.join(ARCHIVE_DIR, project);
                fs.mkdirSync(projectArchive, { recursive: true });
                const archivePath = path.join(projectArchive, file);
                // Archive (ensure parent dirs exist for subagent files)
                archiveConversation(db, sourcePath, archivePath);
                // Parse and summarize
                const exchanges = await parseConversation(archivePath, project, archivePath);
                if (exchanges.length > 0) {
                    // Generate summary (unless --no-summaries). Queue decision and failure
                    // recording both flow through ConversationSyncState.
                    const summaryPath = archivePath.replace('.jsonl', '-summary.txt');
                    if (!noSummaries && shouldQueueForSummaryState(store.load(archivePath))) {
                        fs.mkdirSync(path.dirname(summaryPath), { recursive: true });
                        try {
                            const summary = await summarizeConversation(exchanges, sessionIdForSummary(exchanges));
                            fs.writeFileSync(summaryPath, summary, 'utf-8');
                            // File written; mark Complete. If save throws after the write, the file
                            // persists but state stays non-complete, so the next run re-summarizes
                            // and overwrites — benign, not a corrupt state.
                            store.clearFailure(archivePath);
                            store.save(archivePath, { kind: 'complete', lastUpdated: new Date().toISOString() });
                            outcome.summary = 'summarized';
                        }
                        catch (error) {
                            // Record the failure in SyncState so it is retryable on a later run (#96).
                            recordSummaryFailure(store, archivePath, error);
                            outcome.summary = 'summary failed';
                            outcome.summaryError = error instanceof Error ? error.message : String(error);
                        }
                    }
                    // Index
                    for (const exchange of exchanges) {
                        const toolNames = exchange.toolCalls?.map(tc => tc.toolName);
                        const embedding = await generateExchangeEmbedding(exchange.userMessage, exchange.assistantMessage, toolNames);
                        insertExchange(db, exchange, embedding, toolNames);
                    }
                    outcome.exchanges = exchanges.length;
                }
                db.close();
                break;
            }
        }
        if (found)
            break;
    } // end sourceDir loop
    return outcome;
}
export async function indexUnprocessed(concurrency = 1, noSummaries = false) {
    console.log('Finding unprocessed conversations...');
    if (concurrency > 1)
        console.log(`Concurrency: ${concurrency}`);
    if (noSummaries)
        console.log('⚠️  Running in no-summaries mode (skipping AI summaries)');
    const db = initDatabase();
    await initEmbeddings();
    const store = openConversationSyncStateStore();
    const sourceDirs = getConversationSourceDirs();
    const ARCHIVE_DIR = getArchiveDir();
    const excludedProjects = getExcludedProjects();
    const excludedDirSet = new Set(excludedProjects);
    const unprocessed = [];
    // Scanning parses every source transcript to find exchanges past the
    // high-water mark, which is silent and slow across thousands of files.
    // Emit periodic progress so the run never looks hung (be responsive).
    let scanned = 0;
    const SCAN_PROGRESS_EVERY = 200;
    console.log('Scanning conversations for new exchanges...');
    // Collect all unprocessed conversations from all source dirs
    for (const sourceDir of sourceDirs) {
        for (const projectEntry of fs.readdirSync(sourceDir, { withFileTypes: true })) {
            if (!entryIsDirectory(sourceDir, projectEntry))
                continue;
            const project = projectEntry.name;
            if (excludedProjects.includes(project))
                continue;
            const projectPath = path.join(sourceDir, project);
            const files = findJsonlFiles(projectPath, excludedDirSet);
            for (const file of files) {
                scanned++;
                if (scanned % SCAN_PROGRESS_EVERY === 0) {
                    console.log(`  Scanned ${scanned} conversations (${unprocessed.length} with new exchanges)...`);
                }
                const sourcePath = path.join(projectPath, file);
                const projectArchive = path.join(ARCHIVE_DIR, project);
                const archivePath = path.join(projectArchive, file);
                const summaryPath = archivePath.replace('.jsonl', '-summary.txt');
                // Refresh the archive when the source is newer. Runs before the high-water
                // read: a re-copy that moved lines purges the file's rows, resetting it to 0.
                archiveConversation(db, sourcePath, archivePath);
                // High-water mark: index exchanges past the last line we've already covered.
                // Archived conversations only grow at the end, so MAX(line_end) tells us where to resume.
                const hw = db.prepare('SELECT COALESCE(MAX(line_end), 0) as maxLine FROM exchanges WHERE archive_path = ?').get(archivePath);
                const maxIndexedLine = hw.maxLine;
                // Parse and filter to exchanges past the high-water mark
                const exchanges = await parseConversation(archivePath, project, archivePath);
                const newExchanges = maxIndexedLine > 0
                    ? exchanges.filter(e => e.lineStart > maxIndexedLine)
                    : exchanges;
                if (newExchanges.length === 0)
                    continue;
                unprocessed.push({ project, file, sourcePath, archivePath, summaryPath, exchanges: newExchanges });
            }
        }
    } // end sourceDir loop
    console.log(`Scan complete: checked ${scanned} conversation(s).`);
    if (unprocessed.length === 0) {
        console.log('✅ Nothing to do — all conversations are already indexed.');
        db.close();
        return;
    }
    console.log(`Found ${unprocessed.length} unprocessed conversation(s).`);
    // Batch process summaries (unless --no-summaries)
    if (!noSummaries) {
        const needsSummary = unprocessed.filter(c => shouldQueueForSummaryState(store.load(c.archivePath)));
        if (needsSummary.length > 0) {
            console.log(`Generating ${needsSummary.length} summaries (concurrency: ${concurrency})...\n`);
            await processBatch(needsSummary, async (conv) => {
                try {
                    const summary = await summarizeConversation(conv.exchanges, sessionIdForSummary(conv.exchanges));
                    fs.writeFileSync(conv.summaryPath, summary, 'utf-8');
                    store.clearFailure(conv.archivePath);
                    store.save(conv.archivePath, { kind: 'complete', lastUpdated: new Date().toISOString() });
                    const wordCount = summary.split(/\s+/).length;
                    console.log(`  ✓ ${conv.project}/${conv.file}: ${wordCount} words`);
                    return summary;
                }
                catch (error) {
                    // Record the failure in SyncState so it is retryable on a later run (#96).
                    recordSummaryFailure(store, conv.archivePath, error);
                    console.log(`  ✗ ${conv.project}/${conv.file}: ${error}`);
                    return null;
                }
            }, concurrency);
        }
    }
    else {
        console.log(`Skipping summaries for ${unprocessed.length} conversations (--no-summaries mode)\n`);
    }
    // Now index embeddings
    console.log(`\nIndexing embeddings...`);
    for (const conv of unprocessed) {
        for (const exchange of conv.exchanges) {
            const toolNames = exchange.toolCalls?.map(tc => tc.toolName);
            const embedding = await generateExchangeEmbedding(exchange.userMessage, exchange.assistantMessage, toolNames);
            insertExchange(db, exchange, embedding, toolNames);
        }
    }
    db.close();
    console.log(`\n✅ Processed ${unprocessed.length} conversations`);
}
