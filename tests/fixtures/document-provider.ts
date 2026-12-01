import { createServer } from 'node:http';
import type { Page } from '@playwright/test';
import { z } from 'zod';

/** Controlled HTTP provider: exercises the real SDK and validation without live inference. */
export async function documentProvider(page: Page) {
  let requests = 0;
  let active = 0;
  let peak = 0;
  const server = createServer(async (request, response) => {
    response.setHeader('Content-Type', 'application/json');
    if (request.url === '/api/tags') {
      response.end(JSON.stringify({ models: [{ name: 'document-fixture' }] }));
      return;
    }
    if (request.url !== '/api/chat') {
      response.writeHead(404).end();
      return;
    }
    active++;
    peak = Math.max(peak, active);
    try {
      let body = '';
      for await (const chunk of request) {
        body += String(chunk);
        if (body.length > 100000) throw new Error('Fixture input too large');
      }
      const input = z
        .object({
          model: z.string(),
          messages: z.array(z.object({ role: z.string(), content: z.string() })),
        })
        .parse(JSON.parse(body));
      const prompt = z
        .object({ fields: z.array(z.object({ id: z.string(), source: z.string() })) })
        .parse(JSON.parse(input.messages.at(-1)?.content ?? '{}'));
      requests++;
      response.end(
        JSON.stringify({
          model: input.model,
          done: true,
          done_reason: 'stop',
          message: {
            role: 'assistant',
            content: JSON.stringify({
              variants: prompt.fields.map(({ id, source }) => ({ id, values: [source] })),
            }),
          },
        }),
      );
    } catch {
      response.writeHead(400).end(JSON.stringify({ error: 'Invalid controlled provider request' }));
    } finally {
      active--;
    }
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Missing provider port');
  await page.evaluate(async (host) => {
    const state = await window.jobapplyer.snapshot();
    await window.jobapplyer.command({
      type: 'settings',
      settings: { ...state.settings, model: 'document-fixture', ollamaHost: host },
    });
  }, `http://127.0.0.1:${address.port}`);
  return {
    metrics: () => ({ requests, peak }),
    close: () =>
      new Promise<void>((done, reject) =>
        server.close((error) => (error ? reject(error) : done())),
      ),
  };
}
