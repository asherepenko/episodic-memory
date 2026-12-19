import { describe, it, expect } from 'vitest';
import {
  extractSummary,
  buildShortPrompt,
  buildMediumPrompt,
  buildChunkPrompt,
  buildSynthesisPrompt,
} from '../src/summarizer.js';
import { buildCodexSummaryPrompt } from '../src/codex-summarizer.js';
import { parseSummary } from '../src/summary-index.js';
import { SUMMARIZER_CONTEXT_MARKER } from '../src/constants.js';
import { examplesFrom } from './prompt-examples.js';

const prompts: Record<string, string> = {
  short: buildShortPrompt('conversation'),
  medium: buildMediumPrompt('conversation', true),
  chunk: buildChunkPrompt('conversation', 1, 2),
  synthesis: buildSynthesisPrompt(['part one', 'part two']),
  codex: buildCodexSummaryPrompt(),
};

describe('prompt examples', () => {
  for (const [name, prompt] of Object.entries(prompts)) {
    it(`${name} examples carry a non-empty corrections list`, () => {
      const examples = examplesFrom(prompt);
      expect(examples.length).toBeGreaterThanOrEqual(1);
      for (const ex of examples) {
        const parsed = parseSummary(extractSummary(ex));
        expect(parsed.corrections).not.toBeNull();
        expect(parsed.corrections!.length).toBeGreaterThanOrEqual(1);
      }
    });
  }

  it('medium prompt keeps two examples', () => {
    expect(examplesFrom(prompts.medium)).toHaveLength(2);
  });
});

describe('corrections schema text', () => {
  for (const name of ['medium', 'synthesis', 'codex']) {
    it(`${name} describes corrections and one decision per line`, () => {
      const p = prompts[name];
      expect(p).toContain('<corrections>');
      expect(p).toContain('action :: correction :: fix');
      expect(p).toMatch(/one per line/i);
      expect(p).toMatch(/empty tag if none/i);
    });
  }

  it('chunk prompt asks for a corrections block', () => {
    expect(prompts.chunk).toContain('<corrections>');
    expect(prompts.chunk).toContain('action :: correction :: fix');
  });

  it('synthesis prompt merges chunk corrections', () => {
    expect(prompts.synthesis).toMatch(/merge[^\n]*corrections/i);
  });

  it('short prompt requires a corrections block, empty when none', () => {
    expect(prompts.short).toContain('<corrections>');
    expect(prompts.short).toMatch(/required/i);
    expect(prompts.short).toMatch(/empty/i);
  });

  it('short outputs with and without corrections both parse to a list', () => {
    const withOne = '<summary>Renamed fetchPage to loadPage.\n<corrections>\nrenamed callers :: keep the old name :: kept deprecated alias\n</corrections></summary>';
    const empty = '<summary>Renamed fetchPage to loadPage.\n<corrections></corrections></summary>';
    expect(parseSummary(extractSummary(withOne)).corrections).toHaveLength(1);
    expect(parseSummary(extractSummary(empty)).corrections).toEqual([]);
  });

  it('codex prompt keeps the marker and no-inspection rules', () => {
    expect(prompts.codex.startsWith(SUMMARIZER_CONTEXT_MARKER)).toBe(true);
    expect(prompts.codex).toContain('Do not inspect files');
    expect(prompts.codex).not.toContain('Bad:');
  });
});
