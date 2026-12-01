import { useCallback, useEffect, useRef, useState } from 'react';
import type { Command, Job, Snapshot } from '../../shared/contracts';

export type Send = (command: Command) => Promise<boolean>;
export interface ViewProps {
  state: Snapshot;
  send: Send;
  busy: boolean;
}
export type View = 'workspace' | 'knowledge' | 'browsers' | 'settings';
export const statusInfo: Record<Job['status'], { label: string; color: string; next: string }> = {
  discovered: { label: 'Collected', color: 'gray', next: 'Prepare a tailored resume' },
  generating: { label: 'Preparing', color: 'violet', next: 'Creating application documents' },
  review: { label: 'Review resume', color: 'orange', next: 'Review the PDF and approve' },
  ready: { label: 'Ready to apply', color: 'teal', next: 'Apply to approved jobs' },
  applying: { label: 'Applying', color: 'violet', next: 'Application in progress' },
  needs_input: { label: 'Needs your input', color: 'orange', next: 'Open details to continue' },
  submission_pending: { label: 'Submitting', color: 'orange', next: 'Waiting for confirmation' },
  submitted: { label: 'Submitted', color: 'teal', next: 'Submission confirmed' },
  uncertain: { label: 'Verify submission', color: 'red', next: 'Inspect the employer page' },
  failed: { label: 'Needs attention', color: 'red', next: 'Review the error before retrying' },
  skipped: { label: 'Skipped', color: 'gray', next: 'Removed from the active queue' },
};
export const attentionStatuses: Job['status'][] = ['review', 'needs_input', 'uncertain', 'failed'];
export function messageOf(error: unknown) {
  return (error instanceof Error ? error.message : String(error)).replace(
    /^Error invoking remote method '[^']+': Error: /,
    '',
  );
}

/** Only the validated preload API crosses the renderer boundary. */
export function useWorkspace() {
  const [state, setState] = useState<Snapshot>();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const pending = useRef(false);
  const mounted = useRef(false);
  const revision = useRef(0);
  const refresh = useCallback(async () => {
    const before = revision.current;
    setError('');
    try {
      const snapshot = await window.jobapplyer.snapshot();
      if (mounted.current && before === revision.current) setState(snapshot);
    } catch (err) {
      if (mounted.current) setError(messageOf(err));
    }
  }, []);
  useEffect(() => {
    mounted.current = true;
    const unsubscribe = window.jobapplyer.subscribe((snapshot) => {
      revision.current++;
      setState(snapshot);
    });
    void refresh();
    return () => {
      mounted.current = false;
      revision.current++;
      unsubscribe();
    };
  }, [refresh]);
  function finishCommand(interrupt: boolean) {
    if (interrupt) return;
    pending.current = false;
    if (mounted.current) setBusy(false);
  }
  const send: Send = async (command) => {
    // Stop remains available while another request (for example diagnostics) is pending.
    const interrupt = command.type === 'stop';
    if (pending.current && !interrupt) return false;
    if (!interrupt) {
      pending.current = true;
      setBusy(true);
    }
    setError('');
    const before = revision.current;
    try {
      const snapshot = await window.jobapplyer.command(command);
      if (mounted.current && before === revision.current) setState(snapshot);
      return true;
    } catch (err) {
      if (mounted.current) setError(messageOf(err));
      return false;
    } finally {
      finishCommand(interrupt);
    }
  };
  return { state, error, busy, send, refresh, clearError: () => setError('') };
}
