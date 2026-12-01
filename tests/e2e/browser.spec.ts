import { randomUUID } from 'node:crypto';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import { PydollBrowsers } from '../../src/main/pydoll-browsers';
import type { BrowserAction } from '../../src/shared/contracts';

const action = (kind: BrowserAction['kind'], controlId: string, value = ''): BrowserAction => ({
  kind,
  controlId,
  value,
  evidence: '',
  reason: 'Local browser fixture',
});

test('PyDoll observes and humanizes real Chromium interactions', async () => {
  test.setTimeout(180_000);
  const previousTest = process.env.JOBAPPLYER_TEST;
  process.env.JOBAPPLYER_TEST = '1';
  const server = createServer((request, response) => {
    response.setHeader('Content-Type', 'text/html');
    if (request.url === '/frame') {
      response.end('<label>Frame city<input name="city"></label>');
      return;
    }
    response.end(`<!doctype html><title>Browser fixture</title>
      <a href="/next">Continue</a>
      <label>Full name<input name="name" required></label>
      <label>Password<input name="password" type="password"></label>
      <label>Resume<input name="resume" type="file"></label>
      <button type="button" onclick="this.textContent='Clicked'">Next</button>
      <button type="button" onclick="this.textContent='Credential length '+document.querySelector('[name=password]').value.length">Check credential</button>
      <div id="shadow"></div><iframe src="/frame"></iframe>
      <script>document.querySelector('#shadow').attachShadow({mode:'open'}).innerHTML='<label>Shadow answer<input name="shadow"></label>';</script>`);
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Missing local fixture port');
  const base = `http://127.0.0.1:${address.port}`;
  const driver = new PydollBrowsers(
    process.cwd(),
    mkdtempSync(join(tmpdir(), 'jobapplyer-pydoll-e2e-')),
    false,
  );
  try {
    await driver.navigate('application', base);
    let page = await driver.snapshot('application');
    expect(page.text).toContain('Full name');
    const name = page.controls.find((control) => control.label === 'Full name');
    expect(name).toBeDefined();
    expect(name?.rect).toMatchObject({ width: expect.any(Number), height: expect.any(Number) });
    expect(name?.visible).toBe(true);
    expect(page.controls.some((control) => control.label === 'Shadow answer')).toBe(true);
    expect(page.controls.some((control) => control.label === 'Frame city')).toBe(true);
    if (!name) throw new Error('Name control missing');
    await driver.act(
      'application',
      action('fill', name.id, 'Fixture Person'),
      page,
      undefined,
      undefined,
      randomUUID(),
      'fixture-job',
    );
    page = await driver.snapshot('application');
    expect(page.controls.find((control) => control.label === 'Full name')?.value).toBe(
      'Fixture Person',
    );

    const password = page.controls.find((control) => control.type === 'password');
    if (!password) throw new Error('Password field missing');
    expect(password.value).toBe('');
    await driver.act(
      'application',
      action('fill_credential', password.id, 'fixture-secret'),
      page,
      undefined,
      undefined,
      randomUUID(),
      'fixture-job',
    );
    page = await driver.snapshot('application');
    expect(page.controls.find((control) => control.type === 'password')?.value).toBe('');
    const checkCredential = page.controls.find((control) => control.label === 'Check credential');
    if (!checkCredential) throw new Error('Credential check button missing');
    await driver.act(
      'application',
      action('click', checkCredential.id),
      page,
      undefined,
      undefined,
      randomUUID(),
      'fixture-job',
    );
    page = await driver.snapshot('application');
    expect(page.controls.some((control) => control.label === 'Credential length 14')).toBe(true);

    const upload = page.controls.find((control) => control.type === 'file');
    if (!upload) throw new Error('File input missing');
    const pdf = join(mkdtempSync(join(tmpdir(), 'jobapplyer-upload-e2e-')), 'resume.pdf');
    writeFileSync(pdf, '%PDF-1.7\nFixture upload');
    await driver.act(
      'application',
      action('upload_resume', upload.id),
      page,
      pdf,
      undefined,
      randomUUID(),
      'fixture-job',
    );
    page = await driver.snapshot('application');
    const next = page.controls.find((control) => control.label === 'Next');
    if (!next) throw new Error('Next button missing');
    const stalePage = page;
    await driver.act(
      'application',
      action('click', next.id),
      page,
      undefined,
      undefined,
      randomUUID(),
      'fixture-job',
    );
    page = await driver.snapshot('application');
    expect(page.controls.some((control) => control.label === 'Clicked')).toBe(true);

    await expect(
      driver.act('application', action('fill', name.id, 'Late value'), stalePage),
    ).rejects.toThrow('Stale page observation');
    expect(page.controls.find((control) => control.label === 'Full name')?.value).toBe(
      'Fixture Person',
    );
  } finally {
    await driver.close();
    server.closeAllConnections();
    await new Promise<void>((done) => server.close(() => done()));
    if (previousTest === undefined) delete process.env.JOBAPPLYER_TEST;
    else process.env.JOBAPPLYER_TEST = previousTest;
  }
});
