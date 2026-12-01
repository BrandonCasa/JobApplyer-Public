import { afterEach, expect, it, vi } from 'vitest';
import { LocalModel } from '../../src/main/model';
import { observedActionSchema } from '../../src/main/model-actions';
import { settingsSchema } from '../../src/shared/contracts';

const settings = settingsSchema.parse({});
const schema = observedActionSchema([]);
const valid = {
  kind: 'ask',
  controlId: '',
  value: '',
  evidence: '',
  reason: 'Enter your missing answer.',
};
const reply = (content: string, done_reason = 'stop') =>
  new Response(
    JSON.stringify({
      message: { content, thinking: 'Never execute this' },
      done: true,
      done_reason,
    }),
  );
afterEach(() => vi.restoreAllMocks());

it.each([
  '',
  '{"kind":',
  '```json\n{}\n```',
  JSON.stringify({ ...valid, kind: 'click', controlId: 'invented' }),
])('recovers from invalid decisions without executing or salvaging text: %s', async (content) => {
  const fetchMock = vi
    .spyOn(globalThis, 'fetch')
    .mockResolvedValueOnce(reply(content))
    .mockResolvedValueOnce(reply(JSON.stringify(valid)));
  await expect(
    new LocalModel().generate(schema, 'Choose one action.', settings, new AbortController().signal),
  ).resolves.toEqual(valid);
  expect(fetchMock).toHaveBeenCalledTimes(2);
  for (const call of fetchMock.mock.calls) {
    expect(JSON.parse(String(call[1]?.body))).toMatchObject({
      think: false,
      stream: false,
      options: { num_predict: 1536 },
    });
  }
});
it('stops after two invalid outputs with an actionable error and no raw response disclosure', async () => {
  const fetchMock = vi
    .spyOn(globalThis, 'fetch')
    .mockImplementation(async () => reply('private malformed output'));
  await expect(
    new LocalModel().generate(schema, 'Choose.', settings, new AbortController().signal),
  ).rejects.toThrow('No browser action was executed');
  expect(fetchMock).toHaveBeenCalledTimes(2);
});
it('rejects even parseable output marked truncated', async () => {
  const fetchMock = vi
    .spyOn(globalThis, 'fetch')
    .mockImplementation(async () => reply(JSON.stringify(valid), 'length'));
  await expect(
    new LocalModel().generate(schema, 'Choose.', settings, new AbortController().signal),
  ).rejects.toThrow('output limit reached');
  expect(fetchMock).toHaveBeenCalledTimes(2);
});
it('recovers an empty HTTP envelope and preserves single-request resume behavior', async () => {
  const fetchMock = vi
    .spyOn(globalThis, 'fetch')
    .mockResolvedValueOnce(new Response(''))
    .mockResolvedValueOnce(reply(JSON.stringify(valid)));
  await expect(
    new LocalModel().generate(schema, 'Choose.', settings, new AbortController().signal),
  ).resolves.toEqual(valid);
  fetchMock.mockReset().mockImplementation(async () => reply(''));
  await expect(
    new LocalModel().generate(schema, 'Choose.', settings, new AbortController().signal, 'resume'),
  ).rejects.toThrow('1 attempt');
  expect(fetchMock).toHaveBeenCalledTimes(1);
});
it('does not retry transport failures or cancelled requests', async () => {
  const fetchMock = vi
    .spyOn(globalThis, 'fetch')
    .mockRejectedValue(new TypeError('Connection failed'));
  await expect(
    new LocalModel().generate(schema, 'Choose.', settings, new AbortController().signal),
  ).rejects.toThrow('Connection failed');
  expect(fetchMock).toHaveBeenCalledTimes(1);
  fetchMock.mockClear();
  await expect(
    new LocalModel().generate(schema, 'Choose.', settings, AbortSignal.abort()),
  ).rejects.toThrow();
  expect(fetchMock).not.toHaveBeenCalled();
});
it.each([null, {}, 7, ['unexpected']])(
  'recovers malformed model message content %# without leaking a TypeError',
  async (content) => {
    const fetchMock = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(new Response(JSON.stringify({ message: { content }, done: true })))
      .mockResolvedValueOnce(reply(JSON.stringify(valid)));
    await expect(
      new LocalModel().generate(schema, 'Choose.', settings, new AbortController().signal),
    ).resolves.toEqual(valid);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  },
);
