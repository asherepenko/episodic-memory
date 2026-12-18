export type SummaryKind = 'structured' | 'prose' | 'pointer' | 'trivial';

export interface ParsedSummary {
  kind: SummaryKind;
  decisions: string[];
  changes: string;
  body: string;
}

const ANY_TAG = /<\/?[A-Za-z][^<>]*>/g;

// A section ends at its close tag or at the next tag of any kind, so a
// summary truncated mid-output still yields the sections that were written.
function sectionText(text: string, tag: string): string {
  const open = new RegExp(`<${tag}\\s*>`, 'i').exec(text);
  if (!open) return '';
  const rest = text.slice(open.index + open[0].length);
  const end = rest.search(/<\/?[A-Za-z]/);
  return end === -1 ? rest : rest.slice(0, end);
}

function collapse(s: string): string {
  return s.replace(/\s+/g, ' ').trim();
}

export function parseSummary(text: string): ParsedSummary {
  const decisions = sectionText(text, 'decisions')
    .split('\n')
    .map(line => line.trim().replace(/^[-*] /, '').trim())
    .filter(line => line.length > 0);
  const changes = sectionText(text, 'changes').trim();
  const body = collapse(text.replace(ANY_TAG, ' '));

  let kind: SummaryKind = 'prose';
  const trimmed = text.trim();
  if (decisions.length > 0 || changes.length > 0) kind = 'structured';
  else if (trimmed.startsWith('Same session as')) kind = 'pointer';
  else if (trimmed.startsWith('Trivial conversation')) kind = 'trivial';

  return { kind, decisions, changes, body };
}
