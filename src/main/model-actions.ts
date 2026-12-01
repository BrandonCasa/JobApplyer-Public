import { z } from 'zod';
import {
  actionSchema,
  type BrowserAction,
  type Control,
  type PageSnapshot,
} from '../shared/contracts';
import { isSkippedQuestion, questionScope, radioQuestionControls } from './answers';
import { applicationLink, requireControl } from './policy';

const kinds = ['fill', 'select', 'check', 'click', 'upload_resume', 'upload_cover'] as const;

export function applicationEntryAction(page: PageSnapshot): BrowserAction | undefined {
  const links = page.controls.filter((control) => applicationLink(control, page));
  if (!links.length || new Set(links.map((control) => control.href)).size !== 1) return undefined;
  return {
    kind: 'navigate',
    controlId: links[0]?.id ?? '',
    value: '',
    reason: 'Open the observed application form URL.',
    evidence: '',
  };
}

export function allowedActions(control: Control, controls = [control]): BrowserAction['kind'][] {
  return kinds.filter((kind) => {
    try {
      requireControl(
        {
          kind,
          controlId: control.id,
          value: kind === 'check' ? 'true' : kind === 'select' ? (control.options[0] ?? '') : '',
          reason: '',
          evidence: '',
        },
        {
          url: '',
          title: '',
          text: '',
          controls,
          blocked: null,
          fingerprint: '',
        },
      );
      return true;
    } catch {
      return false;
    }
  });
}

/** Constrain decoding to action/control pairs, before policy validates the actual value. */
export function observedActionSchema(
  controls: Control[],
  allControls = controls,
): z.ZodType<BrowserAction> {
  const choices = controls.map((control) => ({
    control,
    actions: allowedActions(control, allControls),
  }));
  const alternatives: z.ZodType<BrowserAction>[] = [
    actionSchema.extend({ kind: z.enum(['ask', 'wait', 'done']), controlId: z.literal('') }),
  ];
  for (const kind of kinds) {
    const ids = choices
      .filter((choice) => choice.actions.includes(kind))
      .map((choice) => choice.control.id);
    if (!ids.length) continue;
    alternatives.push(
      actionSchema.extend({
        kind: z.literal(kind),
        controlId: z.enum(ids),
        value: kind === 'check' ? z.enum(['true', 'false']) : actionSchema.shape.value,
      }),
    );
  }
  return z.union(alternatives);
}

/** Approval is permission to enter the exact value, not evidence it is already in the page. */
export function approvedFieldAction(
  page: PageSnapshot,
  answers: Record<string, string>,
  skipped: string[] = [],
): BrowserAction | undefined {
  for (const control of actionableControls(page.controls)) {
    if (isSkippedQuestion(page, control, skipped)) continue;
    const scope = questionScope(page, control);
    const value = scope ? answers[scope] : undefined;
    if (value === undefined) continue;
    const kind = approvedInputKind(control, page.controls);
    if (!kind) continue;
    const existing = approvedInputValue(control, kind);
    if (existing === value) continue;
    const action: BrowserAction = {
      kind,
      controlId: control.id,
      value,
      reason: 'Enter the exact answer approved for this question.',
      evidence: 'Scoped user approval',
    };
    requireControl(action, page);
    return action;
  }
  return undefined;
}

export function actionableControls(controls: Control[]): Control[] {
  const unfinished = (c: Control) =>
    c.required &&
    (c.invalid ||
      (['radio', 'checkbox'].includes(c.type)
        ? !c.checked &&
          !(
            c.type === 'radio' &&
            controls.some(
              (other) =>
                other.type === 'radio' &&
                Boolean(c.name) &&
                other.name === c.name &&
                other.frame === c.frame &&
                other.formIndex === c.formIndex &&
                other.checked,
            )
          )
        : c.type === 'file'
          ? !c.files?.length
          : !c.value.trim()));
  return controls
    .filter((c) => !c.disabled && !(c.type === 'file' && c.files?.length))
    .sort((a, b) => Number(unfinished(b)) - Number(unfinished(a)))
    .slice(0, 70);
}

/** Preserve populated text that exactly matches approval for the current question.
 * Page-provided default values alone do not establish a completed answer.
 * Native defaults alone do not prove an answer; exact approved selections do.
 * Invalid fields remain available to fix.
 */
export function unfinishedModelControls(
  page: PageSnapshot,
  answers: Record<string, string>,
): Control[] {
  return page.controls.filter((control) => {
    if (control.invalid) return true;
    if (control.type === 'radio') {
      return !radioQuestionControls(page, control).some((option) => {
        const scope = questionScope(page, option);
        return option.checked && scope && answers[scope] === 'true';
      });
    }
    if (control.tag === 'select') {
      const scope = questionScope(page, control);
      return !scope || !control.value.trim() || answers[scope] !== control.value;
    }
    if (
      control.tag === 'textarea' ||
      (control.tag === 'input' &&
        ['text', 'email', 'url', 'tel', 'search', ''].includes(control.type))
    ) {
      const scope = questionScope(page, control);
      return !control.value.trim() || !scope || answers[scope] !== control.value;
    }
    return true;
  });
}

/** Enumerate questions to resolve, without authorizing any browser input. */
export function fieldResolutionControls(
  page: PageSnapshot,
  answers: Record<string, string>,
  skipped: string[],
): Control[] {
  return unfinishedModelControls(page, answers)
    .filter(
      (control) =>
        !control.disabled &&
        control.label.trim() &&
        !isSkippedQuestion(page, control, skipped) &&
        (control.tag === 'select' ||
          control.tag === 'textarea' ||
          control.contentEditable ||
          (control.tag === 'input' &&
            ['text', 'email', 'url', 'tel', 'search', 'number', 'radio', 'password', ''].includes(
              control.type,
            ))) &&
        (control.type !== 'radio' ||
          radioQuestionControls(page, control).find((option) => !option.disabled)?.id ===
            control.id),
    )
    .sort((a, b) => Number(b.required) - Number(a.required));
}

function approvedInputKind(control: Control, controls: Control[]) {
  const kinds = allowedActions(control, controls);
  return (
    kinds.find((kind) => kind === 'select') ??
    kinds.find((kind) => kind === 'check') ??
    kinds.find((kind) => kind === 'fill')
  );
}
function approvedInputValue(control: Control, kind: BrowserAction['kind']) {
  if (kind === 'select') return control.selectedText;
  if (kind === 'check') return String(Boolean(control.checked));
  return control.value;
}
