// Operator-driven live acceptance. Uses the normal persistent app profile; never fills or submits.
import { _electron as electron } from '@playwright/test';
import { createInterface } from 'node:readline';
const env = { ...process.env };
delete env.ELECTRON_RUN_AS_NODE;
delete env.JOBAPPLYER_TEST;
delete env.JOBAPPLYER_DATA_DIR;
const app = await electron.launch({ args: ['out/main/index.js'], env });
const page = await app.firstWindow();
if (!process.argv.includes('--resume')) await page.evaluate(() => window.jobapplyer.command({ type: 'browser', session: 'discovery', action: 'login' }));
console.log('Live acceptance ready. Commands: snapshot, browser, discover, mail, close. Discovery is limited to one job for this acceptance run.');
const lines = createInterface({ input: process.stdin });
try {
  for await (const line of lines) {
    const command = line.trim();
    if (command === 'close') break;
    try {
      if (command === 'snapshot') {
        const snapshot = await page.evaluate(async () => {
          const state = await window.jobapplyer.snapshot();
          return { running: state.running, phase: state.phase, jobs: state.jobs.map(j => ({ id: j.id, title: j.title, company: j.company, url: j.url, status: j.status, note: j.note })), events: state.events.slice(0, 5) };
        });
        console.log(JSON.stringify(snapshot));
      } else if (command === 'cards') {
        for (const window of app.windows().filter(window => window !== page)) console.log(JSON.stringify(await window.evaluate(() => ({ url: location.href, cards: [...document.querySelectorAll('button,[role="button"],[data-job-id],li')].filter(el => /Early Engineer|Turbo AI|Prism Data|Backend Engineer/.test(el.textContent ?? '') && (el.textContent?.length ?? 0) < 1200).slice(0, 15).map(el => el.outerHTML.slice(0, 8000)) }))));
      } else if (command === 'browser') {
        const windows = app.windows().filter(window => window !== page);
        for (const window of windows) console.log(JSON.stringify(await window.evaluate(() => ({ url: location.href, title: document.title, text: document.body.innerText.slice(0, 18000), links: [...document.querySelectorAll('a[href]')].map(a => ({ text: a.textContent?.trim().slice(0, 100), href: a.getAttribute('href') })).filter(a => /job|apply/i.test(a.href ?? '')).slice(0, 40) }))));
      } else if (command === 'mail') {
        await page.evaluate(() => window.jobapplyer.command({ type: 'browser', session: 'mail', action: 'external_mail' }));
        console.log('Manual Gmail session opened.');
      } else if (command === 'discover') {
        await page.evaluate(async () => {
          const state = await window.jobapplyer.snapshot();
          await window.jobapplyer.command({ type: 'settings', settings: { ...state.settings, batchSize: 1 } });
          await window.jobapplyer.command({ type: 'run', mode: 'discover' });
        });
        console.log('Discovery started.');
      } else console.log('Unknown command.');
    } catch (error) { console.error(String(error)); }
  }
} finally { lines.close(); await app.close(); }
