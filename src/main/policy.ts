import type { BrowserAction, Control, PageSnapshot } from '../shared/contracts';

export function publicUrl(input: string, test = process.env.JOBAPPLYER_TEST === '1'): string {
  const url = new URL(input);
  const host = url.hostname.toLowerCase();
  if (test && host === '127.0.0.1' && url.protocol === 'http:') return url.toString();
  if (
    url.protocol !== 'https:' ||
    url.username ||
    url.password ||
    !host.includes('.') ||
    /^(localhost|127\.|10\.|192\.168\.|169\.254\.|0\.|172\.(1[6-9]|2\d|3[01])\.)/.test(host) ||
    host.includes(':') ||
    /\.(local|internal)$/.test(host)
  )
    throw new Error('Only public HTTPS websites are allowed');
  return url.toString();
}
export function challenge(text: string, url: string): string | null {
  if (
    /\/checkpoint\b|\/challenge\b|complete (the |this )?captcha|solve (the |this )?captcha|captcha (challenge|verification|failed)|verify (you are|you're) human|unusual (activity|traffic)|security verification|i.m not a robot/i.test(
      `${url} ${text}`,
    )
  )
    return 'Verification challenge: open the browser and resolve it manually.';
  if (/too many requests|rate limit exceeded|temporarily restricted|try again later/i.test(text))
    return 'The site requested a cooldown. Automation has stopped.';
  if (
    /\/login\b|\/signin\b|\/authwall\b/.test(url) ||
    /enter (the |your )?(verification|security) code|check your (email|inbox)|sign in to continue/i.test(
      text,
    )
  )
    return 'Sign-in or email verification requires your input.';
  return null;
}
export function isSubmission(control: Control): boolean {
  // JavaScript buttons and anchors can submit even when their native type or label says Next.
  // Treat every automated click as a possible submission; labels are not a security boundary.
  return (
    ['a', 'button', 'input'].includes(control.tag) ||
    ['button', 'radio', 'checkbox', 'switch'].includes(control.role ?? '')
  );
}
export function submissionRisk(control: Control): 'routine' | 'commitment' | 'ambiguous' {
  if (
    ['checkbox', 'radio', 'switch'].includes(control.type) ||
    ['checkbox', 'radio', 'switch'].includes(control.role ?? '')
  )
    return 'routine';
  const label = control.label.trim();
  if (
    /\b(submit|send|finali[sz]e|complete application|finish application|apply now)\b/i.test(label)
  )
    return 'commitment';
  if (
    /\b(back|previous|upload|choose file|add|edit|save|select|open|view|register|sign up|create account|verify email)\b/i.test(
      label,
    )
  )
    return 'routine';
  if (
    control.type === 'submit' ||
    ['button', 'a'].includes(control.tag) ||
    control.role === 'button'
  )
    return 'ambiguous';
  return 'routine';
}
/** Direct navigation never invokes a page's click handlers. Only observed entry links qualify. */
export function applicationLink(control: Control, page: PageSnapshot): boolean {
  if (control.tag !== 'a' || control.disabled || !control.href || control.formAction) return false;
  if (
    !/^(application|apply(?: now| here| for (?:this|the) (?:job|position))?|start (?:your |an? )?application)$/i.test(
      control.label.trim(),
    )
  )
    return false;
  // Do not discard partially completed forms or follow a link from a submission/review page.
  if (
    page.controls.some(
      (c) =>
        ['textarea', 'select'].includes(c.tag) ||
        /\bsubmit\b|send application|confirm application/i.test(c.label) ||
        (c.tag === 'input' && !['hidden', 'search', 'button', 'submit'].includes(c.type)),
    )
  )
    return false;
  try {
    const target = publicUrl(control.href);
    return (
      target !== page.url &&
      !/submit|withdraw|delete|confirm|logout|signout|finalize/i.test(decodeURIComponent(target))
    );
  } catch {
    return false;
  }
}
export function isSensitive(control: Control): boolean {
  return /disabilit|ethnic|race\b|hispanic|veteran|gender|sexual|agree|certify|attest|consent|signature|password|verification code|social security|ssn\b|date of birth/i.test(
    `${control.label} ${control.type}`,
  );
}
export function requireControl(action: BrowserAction, page: PageSnapshot): Control {
  const control = page.controls.find((c) => c.id === action.controlId);
  if (!control) throw new Error('Model selected a control that was not observed');
  if (control.disabled) throw new Error('Target control is disabled');
  if (action.kind === 'navigate' && !applicationLink(control, page))
    throw new Error(
      'Only an observed application entry link on an unfilled landing page can be navigated',
    );
  validateClickSafety(action, control, page);
  validateTextInput(action, control);
  validateChoiceInput(action, control);
  validateClickInput(action, control);
  validateDocumentInput(action, control);
  validateActivation(action, control);
  validateDrag(action, control, page);
  return control;
}
export function submissionConfirmed(text: string): boolean {
  if (
    /\b(no application|not (?:been )?(?:submitted|received)|unable to|failed|error|try again|could not|couldn't)\b/i.test(
      text,
    )
  )
    return false;
  // Complete affirmative lines only: conditional instructions and negations are not receipts.
  return text
    .split(/[\r\n]+/)
    .some((line) =>
      /^(?:(?:your )?application (?:has been |was )?(?:successfully )?(?:submitted|received)|thank you for applying|thanks for applying)[.!]?$/i.test(
        line.trim(),
      ),
    );
}
function normalized(value: string): string {
  return value.trim().replace(/\s+/g, ' ').toLowerCase();
}
export function answerIsGrounded(
  action: BrowserAction,
  _control: Control,
  _sources: string,
  answers: Record<string, string>,
  scope?: string,
): boolean {
  const approved = scope ? answers[scope] : undefined;
  // Even Name/Email may describe a reference or employer. Facts do not establish question ownership.
  return approved !== undefined && normalized(action.value) === normalized(approved);
}

function validateClickSafety(action: BrowserAction, control: Control, page: PageSnapshot): void {
  if (
    ['click', 'double_click'].includes(action.kind) &&
    page.controls.some(
      (field) =>
        field.invalid &&
        !field.disabled &&
        field.frame === control.frame &&
        (field.formAction ?? '') === (control.formAction ?? '') &&
        field.formIndex === control.formIndex,
    )
  )
    throw new Error('Complete the invalid fields in this form before clicking its buttons');
  if (['click', 'double_click'].includes(action.kind) && isSensitive(control))
    throw new Error('Consent and sensitive buttons require manual interaction in the browser');
  if (
    ['click', 'double_click'].includes(action.kind) &&
    /withdraw|delete|remove|unsubscribe|purchase|checkout|pay\b|cancel|reject|decline|sign out|log out/i.test(
      control.label,
    )
  )
    throw new Error('Destructive or unrelated actions require manual interaction');
}

function validateTextInput(action: BrowserAction, control: Control): void {
  if (
    ['fill', 'fill_credential'].includes(action.kind) &&
    !['input', 'textarea'].includes(control.tag) &&
    !(action.kind === 'fill' && control.contentEditable)
  )
    throw new Error('Target is not a text input');
  if (
    action.kind === 'fill' &&
    ['file', 'password', 'hidden', 'checkbox', 'radio', 'submit', 'button'].includes(control.type)
  )
    throw new Error('Target is not a permitted text field');
  if (action.kind === 'fill_credential' && control.type !== 'password')
    throw new Error('Credential action requires a password field');
  if (control.maxLength > 0 && action.value.length > control.maxLength)
    throw new Error('Answer exceeds field length');
}

function validateChoiceInput(action: BrowserAction, control: Control): void {
  if (
    action.kind === 'select' &&
    (control.tag !== 'select' || !control.options.includes(action.value))
  )
    throw new Error('Model selected an unavailable option');
  if (
    action.kind === 'check' &&
    !['checkbox', 'radio'].includes(control.type) &&
    !['checkbox', 'radio', 'switch'].includes(control.role ?? '')
  )
    throw new Error('Target is not a checkbox or radio');
  if (
    action.kind === 'check' &&
    (!['true', 'false'].includes(action.value) ||
      ((control.type === 'radio' || control.role === 'radio') && action.value === 'false'))
  )
    throw new Error('Checkbox state must be true or false; radio choices can only be selected');
}

function validateClickInput(action: BrowserAction, control: Control): void {
  if (
    ['click', 'double_click'].includes(action.kind) &&
    control.tag === 'input' &&
    !['submit', 'button'].includes(control.type)
  )
    throw new Error('Use a typed fill/check action for input controls');
}

function validateDocumentInput(action: BrowserAction, control: Control): void {
  if (action.kind.startsWith('upload_') && control.type !== 'file')
    throw new Error('Target is not a file input');
  if (action.kind.startsWith('upload_')) {
    if (control.files?.length)
      throw new Error('A document is already attached; inspect it before replacing it manually');
    const purpose = `${control.label} ${control.name ?? ''}`;
    const resume = /\bresume\b|résumé|\bcv\b|curriculum vitae/i.test(purpose);
    const cover = /cover[\s_-]*letter/i.test(purpose);
    if (
      (action.kind === 'upload_resume' && (!resume || cover)) ||
      (action.kind === 'upload_cover' && (!cover || resume))
    )
      throw new Error('Document field purpose is ambiguous or does not match; attach it manually');
  }
}

function validateActivation(action: BrowserAction, control: Control): void {
  if (
    action.kind === 'click' &&
    !['a', 'button', 'input'].includes(control.tag) &&
    !['button', 'checkbox', 'radio', 'switch', 'combobox', 'option', 'link'].includes(
      control.role ?? '',
    )
  )
    throw new Error('Target is not clickable');
  if (
    action.kind === 'double_click' &&
    (submissionRisk(control) !== 'routine' ||
      ['a', 'button', 'input'].includes(control.tag) ||
      control.formIndex !== undefined ||
      ['button', 'link'].includes(control.role ?? '') ||
      /\b(create account|register|sign up|verify email)\b/i.test(control.label))
  )
    throw new Error('Consequential controls cannot be double-clicked');
}

function validateDrag(action: BrowserAction, control: Control, page: PageSnapshot): void {
  if (action.kind === 'drag') {
    const destination = page.controls.find((item) => item.id === action.value);
    if (
      !control.draggable ||
      !destination ||
      destination.frame !== control.frame ||
      destination.disabled ||
      !destination.visible ||
      destination.occluded
    )
      throw new Error('Drag requires an observed, available destination');
    if (submissionRisk(control) !== 'routine' || submissionRisk(destination) !== 'routine')
      throw new Error('Consequential controls cannot be dragged');
  }
}
