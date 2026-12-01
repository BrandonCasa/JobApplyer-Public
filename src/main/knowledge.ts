import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';

export async function loadKnowledge(root: string): Promise<string> {
  const current = await readFile(join(root, 'profile/knowledge.md'), 'utf8');
  const clarifications = await readFile(join(root, 'profile/clarifications.md'), 'utf8');
  const files = (await readdir(join(root, 'profile/sources')).catch(() => []))
    .filter((f) => f.endsWith('.md'))
    .sort();
  const sources = await Promise.all(
    files.map(
      async (name) =>
        `\n\n# Source: ${name}\n${await readFile(join(root, 'profile/sources', name), 'utf8')}`,
    ),
  );
  return `${current}\n\n# Current clarification (takes precedence over older notes)\n${clarifications}\n${sources.join('')}`;
}

/** Deterministic lexical retrieval. Preserve candidate identity and current overrides every time. */
export function retrieveKnowledge(text: string, query: string, budget = 14000): string {
  const words = new Set(query.toLowerCase().match(/[a-z][a-z0-9+#.-]{2,}/g) ?? []);
  const chunks = text.split(/(?=^#{1,3} )/m).filter((part) => part.trim());
  const ranked = chunks
    .map((content, index) => ({
      content,
      index,
      score:
        [...words].reduce((sum, word) => sum + (content.toLowerCase().includes(word) ? 1 : 0), 0) +
        (index < 2 || /Current clarification/.test(content) ? 1000 : 0),
    }))
    .sort((a, b) => b.score - a.score || a.index - b.index);
  const selected: { content: string; index: number }[] = [];
  let length = 0;
  for (const chunk of ranked)
    if (length + chunk.content.length <= budget) {
      selected.push(chunk);
      length += chunk.content.length;
    }
  return selected
    .sort((a, b) => a.index - b.index)
    .map((chunk) => chunk.content)
    .join('\n');
}
