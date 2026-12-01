import { z } from 'zod';
import {
  actionSchema,
  type BrowserAction,
  type Control,
  type PageSnapshot,
} from '../shared/contracts';
import { isSkippedQuestion, radioOptionText, radioQuestionControls } from './answers';
import { unfinishedModelControls } from './model-actions';
import { isSensitive } from './policy';

export interface SelectionDiagnostic {
  stage: 'control_selection';
  outcome:
    | 'selected'
    | 'value_resolution'
    | 'no_suitable_choice'
    | 'low_probability'
    | 'low_confidence'
    | 'no_controls';
  controlCount: number;
  probability?: number;
  confidence?: number;
}

export interface SelectionContext {
  answers?: Record<string, string>;
  skippedQuestions?: string[];
  documents?: { resume: boolean; cover: boolean };
  report?: (diagnostic: SelectionDiagnostic) => void;
}

const choiceAnswer = z.object({
  type: z.literal('choice'),
  choice: z.string(),
  probabilities: z.record(z.string(), z.number().min(0).max(1)),
  confidence: z.number().min(0).max(1),
});
export type JevChoice = z.infer<typeof choiceAnswer>;

export class JevClient {
  constructor(
    private readonly key: () => string | null,
    private readonly model: string | (() => string) = 'jev-latest',
  ) {}

  private async chooseChunk(
    state: unknown,
    instruction: string,
    options: { id: string; description: unknown }[],
    signal: AbortSignal,
  ): Promise<JevChoice> {
    const key = this.key();
    if (!key) throw new Error('Configure a TypeSafe Jev API key in Settings');
    const criteria = Object.fromEntries(options.map(({ id, description }) => [id, description]));
    criteria.__none__ = 'None of these options safely matches the request';
    const response = await fetch('https://api.typesafe.ai/v1/systemone', {
      method: 'POST',
      headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        state,
        model: typeof this.model === 'string' ? this.model : this.model(),
        questions: {
          selection: { type: 'choice', instructions: instruction, criteria },
        },
      }),
      signal: AbortSignal.any([signal, AbortSignal.timeout(30000)]),
      redirect: 'error',
    });
    if (!response.ok) throw new Error(`Jev request failed (${response.status})`);
    const data = z
      .object({ answers: z.object({ selection: choiceAnswer }) })
      .parse(await response.json());
    const answer = data.answers.selection;
    if (
      !(answer.choice in criteria) ||
      !Object.keys(criteria).every((id) => id in answer.probabilities)
    )
      throw new Error('Jev returned an option outside the observed choices');
    return answer;
  }

  /** Hierarchical selection keeps every candidate available under Jev's 255-option limit. */
  async choose(
    state: unknown,
    instruction: string,
    options: { id: string; description: unknown }[],
    signal: AbortSignal,
  ): Promise<JevChoice | null> {
    if (
      new Set(options.map((item) => item.id)).size !== options.length ||
      options.some((item) => item.id === '__none__' || !item.id)
    )
      throw new Error('Jev choice IDs must be unique and nonempty');
    if (!options.length) return null;
    // Every request already includes none. Preserve the full comparison and its scores.
    if (options.length <= 200) return this.chooseChunk(state, instruction, options, signal);
    const winners: { id: string; description: unknown }[] = [];
    let lastAnswer: JevChoice | null = null;
    for (let index = 0; index < options.length; index += 200) {
      const chunk = options.slice(index, index + 200);
      const answer = await this.chooseChunk(state, instruction, chunk, signal);
      lastAnswer = answer;
      if (answer.choice !== '__none__') {
        const selected = chunk.find((item) => item.id === answer.choice);
        if (selected) winners.push(selected);
      }
    }
    if (!winners.length) return lastAnswer;
    // Compare winners from separate batches against none.
    if (winners.length === 1) {
      const answer = await this.chooseChunk(state, instruction, winners, signal);
      return answer;
    }
    return this.choose(state, instruction, winners, signal);
  }

  async chooseConfident(
    state: unknown,
    instruction: string,
    options: { id: string; description: unknown }[],
    signal: AbortSignal,
    report?: (answer: JevChoice | null) => void,
  ): Promise<string | null> {
    const answer = await this.choose(state, instruction, options, signal);
    report?.(answer);
    return answer &&
      answer.choice !== '__none__' &&
      (answer.probabilities[answer.choice] ?? 0) >= 0.85 &&
      answer.confidence >= 0.8
      ? answer.choice
      : null;
  }
}

export class JevDecision extends JevClient {
  async chooseAction(
    page: PageSnapshot,
    goal: string,
    signal: AbortSignal,
    context: SelectionContext = {},
  ): Promise<BrowserAction> {
    let diagnostic: SelectionDiagnostic = {
      stage: 'control_selection',
      outcome: 'no_suitable_choice',
      controlCount: page.controls.length,
    };
    const pause = () => {
      context.report?.(diagnostic);
      return actionSchema.parse({
        kind: 'ask',
        controlId: '',
        value: '',
        reason: `Jev control selection: ${diagnostic.outcome}`,
        evidence: '',
      });
    };
    const unfinished = new Set(
      unfinishedModelControls(page, context.answers ?? {}).map((c) => c.id),
    );
    const inventory = page.controls.map((control) => ({
      ...control,
      completedApproved: !unfinished.has(control.id),
      skipped: isSkippedQuestion(page, control, context.skippedQuestions ?? []),
    }));
    // A prepared document has a known value and a narrowly validated destination.
    // Ask about that concrete operation before ranking unrelated navigation/buttons.
    const uploads = inventory.filter(
      (control) =>
        control.required &&
        control.type === 'file' &&
        !control.disabled &&
        !control.skipped &&
        !control.completedApproved &&
        !control.files?.length &&
        ((context.documents?.resume &&
          /\bresume\b|résumé|\bcv\b/i.test(control.label) &&
          !/cover/i.test(control.label)) ||
          (context.documents?.cover &&
            /cover[\s_-]*letter/i.test(control.label) &&
            !/resume|résumé|\bcv\b/i.test(control.label))),
    );
    const state = {
      goal,
      controls: inventory,
      documents: context.documents ?? { resume: false, cover: false },
      page: {
        url: page.url,
        title: page.title,
        text: page.text,
        blocked: page.blocked,
        viewport: page.viewport,
        scrollBounds: page.scrollBounds,
        completeness: page.completeness,
      },
    };
    const questions = inventory
      .filter((control) => {
        const group = radioQuestionControls(page, control);
        return !group.length || group[0]?.id === control.id;
      })
      .map((control) => {
        const group = radioQuestionControls(page, control);
        return group.length
          ? {
              ...control,
              label: control.question,
              operation: 'resolve question only; do not choose an answer',
              answerOptions: group.map((option) => ({
                id: option.id,
                text: radioOptionText(option),
                disabled: option.disabled,
              })),
            }
          : control;
      });
    const unresolvedQuestions = questions.filter(
      (control) =>
        !control.completedApproved &&
        !control.skipped &&
        !control.disabled &&
        control.label?.trim() &&
        !isSensitive({ ...control, label: control.label ?? '' }) &&
        (control.type === 'radio' ||
          control.tag === 'select' ||
          control.tag === 'textarea' ||
          control.contentEditable ||
          (control.tag === 'input' &&
            ['text', 'email', 'url', 'tel', 'search', 'number', ''].includes(control.type))),
    );
    let proposed: JevChoice | null = null;
    const selected = await this.chooseConfident(
      state,
      uploads.length
        ? 'Choose the required document input matching an available prepared document. This uses direct file attachment, not clicking an Upload button or opening a file chooser. A clipped or covered native file input is supported. Do not attach to an autofill widget or a different document purpose. Choose none if uncertain.'
        : unresolvedQuestions.length
          ? 'Choose the next unfinished QUESTION to resolve. Selecting an empty field requests grounded answer resolution; it does not enter an answer. Radio groups represent a whole question, never their first answer. Candidate facts are intentionally resolved after this selection: the LLM generates knowledge-backed candidates and Jev ranks them separately. Prioritize required questions. This step never clicks, checks, fills or submits anything. Choose none only if no question can safely be resolved.'
          : 'Choose the single observed question or browser navigation that best advances the goal. Selecting an empty field requests grounded answer resolution; it does not enter an answer. Radio groups represent a QUESTION, not their first option: never choose a candidate answer at this stage. The LLM will propose answers from the knowledge base and Jev will validate and rank them separately. Do not choose none merely because candidate facts are absent here. Prioritize unfinished required fields. Do not select completedApproved or skipped fields, disabled controls, or already attached documents. Scroll when the target is outside the viewport. Choose none for verification challenges or uncertainty about which control to select.',
      selectionOptions(page, uploads, unresolvedQuestions, questions),
      signal,
      (answer) => {
        proposed = answer;
        const probability = answer?.probabilities[answer.choice];
        diagnostic = {
          ...diagnostic,
          outcome:
            !answer || answer.choice === '__none__'
              ? 'no_suitable_choice'
              : (probability ?? 0) < 0.85
                ? 'low_probability'
                : answer.confidence < 0.8
                  ? 'low_confidence'
                  : 'selected',
          probability,
          confidence: answer?.confidence,
        };
      },
    );
    if (!selected) {
      // Selecting a field for answer resolution is not permission to enter a value.
      // A radio option here identifies its question, not permission to select that answer.
      // The engine still requires source-backed, confidently ranked values before input.
      const proposal = proposed as JevChoice | null;
      const field = inventory.find((control) => control.id === proposal?.choice);
      if (canResolveProposedField(page, field, unresolvedQuestions)) {
        diagnostic.outcome = 'value_resolution';
        context.report?.(diagnostic);
        return actionSchema.parse({
          kind: 'ask',
          controlId: field.id,
          value: '',
          reason: 'A grounded field value is required',
          evidence: field.label,
        });
      }
      if (!page.controls.length) diagnostic.outcome = 'no_controls';
      return pause();
    }
    const selectedField = inventory.find((control) => control.id === selected);
    if (
      selectedField &&
      (selectedField.completedApproved ||
        selectedField.skipped ||
        selectedField.disabled ||
        (selectedField.type === 'file' && selectedField.files?.length))
    ) {
      diagnostic.outcome = 'no_suitable_choice';
      return pause();
    }
    context.report?.(diagnostic);
    return this.actionForSelection(page, selected, state, signal);
  }

  private async actionForSelection(
    page: PageSnapshot,
    selected: string,
    state: object,
    signal: AbortSignal,
  ): Promise<BrowserAction> {
    const navigation = navigationAction(selected);
    if (navigation) return navigation;
    const control = page.controls.find((item) => item.id === selected);
    if (!control) throw new Error('Selected control disappeared');
    if (control.type === 'file') {
      const resume = /\bresume\b|résumé|\bcv\b|curriculum vitae/i.test(control.label);
      const cover = /cover[\s_-]*letter/i.test(control.label);
      if (resume !== cover)
        return actionSchema.parse({
          kind: resume ? 'upload_resume' : 'upload_cover',
          controlId: selected,
          value: '',
          reason: 'Attach the prepared document to the observed file input',
          evidence: control.label,
        });
    }
    const requiresValue =
      control.contentEditable ||
      control.type === 'radio' ||
      control.tag === 'select' ||
      control.tag === 'textarea' ||
      (control.tag === 'input' &&
        !['button', 'submit', 'reset', 'image', 'checkbox', 'radio'].includes(control.type));
    if (requiresValue)
      return actionSchema.parse({
        kind: 'ask',
        controlId: selected,
        value: '',
        reason: 'A grounded field value is required',
        evidence: control.label,
      });
    const check = ['checkbox', 'radio'].includes(control.type);
    if (!check) {
      return this.interactWithControl(page, control, state, signal);
    }

    return actionSchema.parse({
      kind: 'check',
      controlId: selected,
      value: 'true',
      reason: 'Jev selected an observed control',
      evidence: control.label,
    });
  }
  private async interactWithControl(
    page: PageSnapshot,
    control: Control,
    state: object,
    signal: AbortSignal,
  ): Promise<BrowserAction> {
    const selected = control.id;
    const operations = [
      { id: 'click', description: 'Click once to activate this observed control' },
      { id: 'hover', description: 'Hover over this control to reveal a menu or tooltip' },
      { id: 'focus', description: 'Focus this control without activating it' },
      ...(control.draggable
        ? [{ id: 'drag', description: 'Drag this control onto another observed target' }]
        : []),
      ...(!['a', 'button', 'input'].includes(control.tag) &&
      control.formIndex === undefined &&
      !['button', 'link'].includes(control.role ?? '') &&
      control.type !== 'submit' &&
      !/submit|apply|register|sign up|create account|confirm|send|finish/i.test(control.label)
        ? [{ id: 'double_click', description: 'Double-click this non-submission control' }]
        : []),
    ];
    const operation = await this.chooseConfident(
      { ...state, selectedControl: control },
      'Choose the safest interaction that advances the goal. Use click for ordinary activation. Never double-click a submission or account-registration control. Choose none if uncertain.',
      operations,
      signal,
    );
    if (!operation)
      return actionSchema.parse({
        kind: 'ask',
        controlId: selected,
        value: '',
        reason: 'Jev could not confidently select an interaction',
        evidence: control.label,
      });
    if (operation === 'drag') {
      const destination = await this.chooseConfident(
        { ...state, dragSource: control },
        'Choose the observed destination for dragging this control. Choose none if no suitable drop target is present.',
        page.controls
          .filter(
            (item) =>
              item.id !== control.id &&
              item.frame === control.frame &&
              item.visible &&
              !item.disabled &&
              !item.occluded,
          )
          .map((item) => ({ id: item.id, description: item })),
        signal,
      );
      if (!destination)
        return actionSchema.parse({
          kind: 'ask',
          controlId: selected,
          value: '',
          reason: 'No safe observed drag destination',
          evidence: control.label,
        });
      return actionSchema.parse({
        kind: 'drag',
        controlId: selected,
        value: destination,
        reason: 'Drag between observed controls',
        evidence: control.label,
      });
    }
    return actionSchema.parse({
      kind: operation,
      controlId: selected,
      value: '',
      reason: 'Jev selected an observed interaction',
      evidence: control.label,
    });
  }
}

type InventoryControl = Control & { completedApproved: boolean; skipped: boolean };
type InventoryQuestion = Omit<InventoryControl, 'label'> & { label: string | undefined };
function selectionOptions(
  page: PageSnapshot,
  uploads: InventoryControl[],
  unresolvedQuestions: InventoryQuestion[],
  questions: InventoryQuestion[],
): { id: string; description: unknown }[] {
  return uploads.length
    ? uploads.map((control) => ({
        id: control.id,
        description: { ...control, operation: 'attach prepared document' },
      }))
    : unresolvedQuestions.length
      ? unresolvedQuestions.map((control) => ({ id: control.id, description: control }))
      : [
          ...questions
            .sort(
              (a, b) =>
                Number(b.required && !b.value && !b.completedApproved && !b.skipped) -
                Number(a.required && !a.value && !a.completedApproved && !a.skipped),
            )
            .map((control) => ({ id: control.id, description: control })),
          ...(page.scrollBounds?.canDown === false
            ? []
            : [
                {
                  id: '__scroll_down__',
                  description: 'Scroll down to discover more page content',
                },
              ]),
          ...(page.scrollBounds?.canUp === false
            ? []
            : [
                {
                  id: '__scroll_up__',
                  description: 'Scroll up to reveal earlier page content',
                },
              ]),
          { id: '__history_back__', description: 'Return to the previous browser page' },
          { id: '__history_forward__', description: 'Go forward in browser history' },
          { id: '__key_tab__', description: 'Press Tab to move keyboard focus' },
          {
            id: '__key_escape__',
            description: 'Press Escape to close the current menu or dialog',
          },
          ...(page.controls.some(
            (control) =>
              control.focused &&
              ['option', 'menuitem'].includes(control.role ?? '') &&
              !control.disabled,
          )
            ? [
                {
                  id: '__key_enter__',
                  description: 'Press Enter on the focused menu item or option',
                },
              ]
            : []),
          ...(page.tabs ?? [])
            .filter((tab) => !tab.active)
            .map((tab) => ({
              id: `__tab:${tab.id}`,
              description: `Switch to open tab: ${tab.title} ${tab.url}`,
            })),
        ];
}

function canResolveProposedField(
  page: PageSnapshot,
  field: InventoryControl | undefined,
  unresolvedQuestions: InventoryQuestion[],
): field is InventoryControl {
  return Boolean(
    field &&
      !isSensitive(field) &&
      !field.disabled &&
      !field.completedApproved &&
      !field.skipped &&
      ((unresolvedQuestions.some((question) => question.id === field.id) &&
        (field.tag === 'textarea' ||
          (field.tag === 'input' &&
            ['text', 'email', 'url', 'tel', 'search', 'number', ''].includes(field.type)))) ||
        field.tag === 'select' ||
        radioQuestionControls(page, field).length > 0),
  );
}

function navigationAction(selected: string): BrowserAction | undefined {
  if (selected === '__scroll_down__')
    return actionSchema.parse({
      kind: 'scroll',
      controlId: '',
      value: 'down:600',
      reason: 'Discover more page content',
      evidence: '',
    });
  if (selected === '__scroll_up__')
    return actionSchema.parse({
      kind: 'scroll',
      controlId: '',
      value: 'up:600',
      reason: 'Reveal earlier content',
      evidence: '',
    });
  if (selected === '__history_back__')
    return actionSchema.parse({
      kind: 'history_back',
      controlId: '',
      value: '',
      reason: 'Return to previous page',
      evidence: '',
    });
  if (selected === '__history_forward__')
    return actionSchema.parse({
      kind: 'history_forward',
      controlId: '',
      value: '',
      reason: 'Go forward in browser history',
      evidence: '',
    });
  if (selected.startsWith('__key_'))
    return actionSchema.parse({
      kind: 'key',
      controlId: '',
      value: selected === '__key_tab__' ? 'Tab' : selected === '__key_enter__' ? 'Enter' : 'Escape',
      reason: 'Keyboard navigation chosen by Jev',
      evidence: '',
    });
  if (selected.startsWith('__tab:'))
    return actionSchema.parse({
      kind: 'switch_tab',
      controlId: selected.slice('__tab:'.length),
      value: '',
      reason: 'Switch to an observed browser tab',
      evidence: '',
    });
  return undefined;
}
