import { plural, tildify, truncateMiddle, type Ui } from './cli-ui.js';
import { fullProjectName } from './sync-report.js';
import type { ConversationExchange, SearchResult, MultiConceptResult } from './types.js';
import { formatDecisions } from './search.js';

const SNIPPET_WIDTH = 100;

/** One numbered result block: project, date, score, dim snippet, dim location. */
function renderResult(ui: Ui, index: number, exchange: ConversationExchange, score: string | undefined, snippet: string, decisions?: string[]): void {
  const date = new Date(exchange.timestamp).toISOString().split('T')[0];
  const label = truncateMiddle(`${index + 1}. ${fullProjectName(exchange.project)}`, 44);
  ui.line(`  ${ui.paint('bold', label.padEnd(44))} ${date}${score ? `  ${score}` : ''}`);
  const shown = formatDecisions(decisions, '     ');
  if (shown) shown.trimEnd().split('\n').forEach(line => ui.line(line));
  const flat = snippet.replace(/\s+/g, ' ').trim();
  if (flat) ui.line(`     ${ui.paint('dim', truncateMiddle(flat, SNIPPET_WIDTH))}`);
  ui.sub(`${truncateMiddle(tildify(exchange.archivePath), 90)}:${exchange.lineStart}-${exchange.lineEnd}`);
}

export function renderSingleResults(ui: Ui, results: SearchResult[], query: string, repo?: string): void {
  if (repo) ui.line(`  Scope: ${repo} and its worktrees`);
  ui.heading(`${plural(results.length, 'result')} for "${query}"`);
  ui.line();
  results.forEach((r, i) => {
    renderResult(ui, i, r.exchange, r.similarity !== undefined ? `${Math.round(r.similarity * 100)}% match` : undefined, r.snippet, r.decisions);
  });
}

export function renderMultiResults(ui: Ui, results: MultiConceptResult[], queries: string[], repo?: string): void {
  if (repo) ui.line(`  Scope: ${repo} and its worktrees`);
  ui.heading(`${plural(results.length, 'result')} matching all of ${queries.map(q => `"${q}"`).join(' + ')}`);
  ui.line();
  results.forEach((r, i) => {
    const scores = r.conceptSimilarities.map((sim, j) => `${queries[j]}: ${Math.round(sim * 100)}%`).join(', ');
    renderResult(ui, i, r.exchange, `${Math.round(r.averageSimilarity * 100)}% avg`, r.snippet, r.decisions);
    ui.line(`     ${ui.paint('dim', scores)}`);
  });
}
