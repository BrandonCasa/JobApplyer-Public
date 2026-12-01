import { createHash } from 'node:crypto';
import type { Control, PageSnapshot } from '../shared/contracts';

/** Native radio options are one question, not competing navigation actions. */
export function radioQuestionControls(page: PageSnapshot, control: Control): Control[] {
  if (control.type !== 'radio' || !control.name || !control.question?.trim()) return [];
  return page.controls.filter(
    (other) =>
      other.type === 'radio' &&
      other.name === control.name &&
      other.question === control.question &&
      other.frame === control.frame &&
      other.formIndex === control.formIndex &&
      other.formAction === control.formAction &&
      other.formMethod === control.formMethod,
  );
}

export function radioOptionText(control: Control): string {
  const prefix = `${control.question}:`;
  return (
    control.label.startsWith(prefix) ? control.label.slice(prefix.length) : control.label
  ).trim();
}

function identity(control: Control) {
  return JSON.stringify([
    control.frame,
    control.tag,
    control.type,
    control.name ?? '',
    control.label,
    control.question ?? '',
    control.formAction ?? '',
    control.formMethod ?? '',
    control.formIndex ?? '',
    control.options,
    control.optionDetails ?? [],
  ]);
}

/** Leaving a blank optional text field alone never clears a value or activates a control. */
export function canSkipQuestion(control: Control): boolean {
  return (
    !control.required &&
    !control.disabled &&
    !control.value.trim() &&
    (control.tag === 'textarea' ||
      (control.tag === 'input' &&
        ['text', 'url', 'email', 'tel', 'search', 'number', ''].includes(control.type)))
  );
}

export function isSkippedQuestion(
  page: PageSnapshot,
  control: Control,
  skipped: string[],
): boolean {
  if (!canSkipQuestion(control)) return false;
  const scope = skipQuestionScope(page, control);
  // Legacy entries retain their stricter context binding; do not guess their target.
  const legacy = questionScope(page, control);
  return (
    (scope !== null && skipped.includes(scope)) || (legacy !== null && skipped.includes(legacy))
  );
}

/** A leave-blank decision performs no input. Bind it to this job's page and field,
 * independently of upload status, selected-choice summaries, and other page text.
 * Required/populated/disabled fields are still rechecked on every observation.
 */
export function skipQuestionScope(page: PageSnapshot, control: Control): string | null {
  const field = identity(control);
  if (
    !control.name ||
    !control.label.trim() ||
    page.controls.filter((candidate) => identity(candidate) === field).length !== 1
  )
    return null;
  return `skip:${createHash('sha256')
    .update(JSON.stringify([page.url, page.title, field]))
    .digest('hex')}`;
}

/** Changed questions invalidate approval; ambiguous anonymous choices require manual input. */
export function questionScope(page: PageSnapshot, control: Control): string | null {
  if (
    ['checkbox', 'radio'].includes(control.type) &&
    /^(yes|no|true|false)$/i.test(control.label.trim())
  )
    return null;
  const field = identity(control);
  if (page.controls.filter((candidate) => identity(candidate) === field).length !== 1) return null;
  const localContext =
    control.name && control.label.trim()
      ? [page.url, page.title, field]
      : [
          page.url,
          page.title,
          page.questionContextFingerprint ?? page.text.replace(/\s+/g, ' ').trim(),
          field,
        ];
  return `question:${createHash('sha256').update(JSON.stringify(localContext)).digest('hex')}`;
}
