import type { Control, PageSnapshot } from '../shared/contracts';
import { radioOptionText, radioQuestionControls } from './answers';

export function observedAnswerOptions(page: PageSnapshot, control: Control) {
  if (control.type === 'radio')
    return radioQuestionControls(page, control)
      .filter((option) => !option.disabled)
      .map((option) => ({ controlId: option.id, value: 'true', text: radioOptionText(option) }));
  if (control.tag === 'select')
    return (control.optionDetails ?? control.options.map((value) => ({ value, text: value })))
      .filter((option) => option.value.trim())
      .map((option) => ({ controlId: control.id, ...option }));
  return [];
}

/** An exact, explicitly labelled profile URL needs no probabilistic entailment vote.
 * Jev still ranks its suitability for the field with the ordinary thresholds.
 */
export function exactProfileCandidate(control: Control, value: string, evidence: string): boolean {
  if (
    control.type !== 'url' &&
    !/^(?:your )?(?:linkedin|github)(?: (?:profile|url|link))?$/i.test(control.label.trim())
  )
    return false;
  return evidence.split(/\r?\n/).some((line) => {
    const match =
      /^(LinkedIn|GitHub|(?:Personal )?Website|Portfolio)(?: (?:profile|url|link))?:\s*(https:\/\/\S+)\s*$/i.exec(
        line.trim(),
      );
    return Boolean(
      match &&
        match[2] === value &&
        control.label.toLowerCase().includes((match[1] ?? '').toLowerCase()),
    );
  });
}
