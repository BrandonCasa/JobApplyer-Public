import { existsSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { bounded } from '../../src/main/async';
import { runProcess } from '../../src/main/documents';
import { challenge, requireControl } from '../../src/main/policy';
import { Store } from '../../src/main/store';
import type { Control, PageSnapshot } from '../../src/shared/contracts';

describe('review round 2 regressions', () => {
  it('does not mistake passive reCAPTCHA branding for a challenge', () => {
    expect(
      challenge(
        'This site is protected by reCAPTCHA and the Google Privacy Policy applies.',
        'https://example.com',
      ),
    ).toBeNull();
    expect(challenge('Please complete the CAPTCHA challenge', 'https://example.com')).toBeTruthy();
  });
  it.each(['radio', 'checkbox'])('allows observed custom %s controls', (role) => {
    const control: Control = {
      id: '1',
      frame: 1,
      tag: 'button',
      type: 'button',
      role,
      label: 'Preferred schedule: Day',
      value: '',
      required: false,
      options: [],
      href: '',
      maxLength: -1,
    };
    const page: PageSnapshot = {
      url: '',
      title: '',
      text: '',
      controls: [control],
      blocked: null,
      fingerprint: '',
    };
    expect(
      requireControl(
        { kind: 'check', controlId: '1', value: 'true', evidence: '', reason: '' },
        page,
      ),
    ).toBe(control);
  });
  it('cancels bounded browser work and rejects delayed results', async () => {
    const signal = new AbortController();
    const cancel = vi.fn();
    const operation = bounded(() => new Promise<string>(() => {}), signal.signal, 10000, cancel);
    signal.abort();
    await expect(operation).rejects.toThrow();
    expect(cancel).toHaveBeenCalledOnce();
    await expect(bounded(() => new Promise(() => {}), undefined, 5)).rejects.toThrow('exceeded');
  });
  it('counts manual confirmations once and never double-counts an automatic attempt', () => {
    const store = new Store(':memory:', 'Candidate');
    const add = (n: number) =>
      store.add({
        title: 'Engineer',
        company: 'Employer',
        url: `https://example.com/${n}`,
        description: 'Build reliable software systems and infrastructure.',
      });
    const first = add(1);
    store.update(first.id, { status: 'needs_input' });
    store.confirmSubmission(first.id, true);
    store.confirmSubmission(first.id, true);
    expect(store.submissionCount()).toBe(1);
    const second = add(2);
    store.update(second.id, { status: 'applying' });
    store.beginSubmission(second.id, 2);
    store.confirmSubmission(second.id, true);
    expect(store.submissionCount()).toBe(2);
    const third = add(3);
    store.update(third.id, { status: 'applying' });
    expect(() => store.beginSubmission(third.id, 2)).toThrow('limit');
    expect(store.job(third.id).status).toBe('applying');
    store.close();
  });
  it('cancels the entire document process tree before returning', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'jobapplyer-tree-'));
    const ready = join(directory, 'ready');
    const late = join(directory, 'late');
    const descendant = `require('node:fs').writeFileSync(${JSON.stringify(ready)},'ready');setTimeout(()=>require('node:fs').writeFileSync(${JSON.stringify(late)},'late'),2500);`;
    const parent = `require('node:child_process').spawn(process.execPath,['-e',${JSON.stringify(descendant)}],{stdio:'inherit'});setInterval(()=>{},1000);`;
    const controller = new AbortController();
    const running = runProcess(process.execPath, ['-e', parent], controller.signal);
    const assertion = expect(running).rejects.toThrow('cancelled');
    for (let i = 0; i < 100 && !existsSync(ready); i++)
      await new Promise((resolve) => setTimeout(resolve, 10));
    expect(existsSync(ready)).toBe(true);
    controller.abort();
    await assertion;
    await new Promise((resolve) => setTimeout(resolve, 2800));
    expect(existsSync(late)).toBe(false);
  }, 10000);
});
