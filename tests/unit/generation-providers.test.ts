import { afterEach, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { generateWithProvider } from '../../src/main/generation-providers';
import { settingsSchema } from '../../src/shared/contracts';

afterEach(() => vi.restoreAllMocks());

it('uses the selected provider key and validates its structured response', async () => {
  const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
    new Response(
      JSON.stringify({
        output: [
          { content: [{ type: 'output_text', text: JSON.stringify({ answer: 'grounded' }) }] },
        ],
      }),
    ),
  );
  const settings = settingsSchema.parse({ generationProvider: 'openai', model: 'gpt-4.1-mini' });
  const result = await generateWithProvider(
    z.object({ answer: z.literal('grounded') }),
    'Write',
    settings,
    { get: () => 'private-key' },
    new AbortController().signal,
  );
  expect(result).toEqual({ answer: 'grounded' });
  expect(fetchMock.mock.calls[0]?.[1]?.headers).toMatchObject({
    Authorization: 'Bearer private-key',
  });
  expect(String(fetchMock.mock.calls[0]?.[1]?.body)).toContain('json_schema');
});

it('never sends a request when the chosen provider has no key', async () => {
  const fetchMock = vi.spyOn(globalThis, 'fetch');
  await expect(
    generateWithProvider(
      z.object({ answer: z.string() }),
      'Write',
      settingsSchema.parse({ generationProvider: 'gemini' }),
      { get: () => null },
      new AbortController().signal,
    ),
  ).rejects.toThrow('Configure the gemini API key');
  expect(fetchMock).not.toHaveBeenCalled();
});
