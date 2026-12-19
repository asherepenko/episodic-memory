export function examplesFrom(prompt: string): string[] {
  const lines = prompt.split('\n');
  const examples: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    if (lines[i] !== 'Example:') continue;
    const block: string[] = [];
    let started = false;
    for (let j = i + 1; j < lines.length; j++) {
      if (!started && lines[j].trim() === '') continue;
      if (!started && !lines[j].startsWith('<summary>')) break;
      started = true;
      block.push(lines[j]);
      if (lines[j].includes('</summary>')) break;
    }
    if (started) examples.push(block.join('\n'));
  }
  return examples;
}
