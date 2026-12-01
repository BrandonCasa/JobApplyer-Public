import {
  Accordion,
  Alert,
  Button,
  Divider,
  Drawer,
  Group,
  Stack,
  Text,
  Textarea,
  TextInput,
  Title,
} from '@mantine/core';
import { Check, FileText, FolderOpen, Globe2, RefreshCw, ShieldCheck } from 'lucide-react';
import { useEffect, useState } from 'react';
import type { Job } from '../../../shared/contracts';
import { descriptionIssue } from '../../../shared/descriptions';
import { jobDecision } from '../../../shared/job-policy';
import { profileLinkIssue } from '../../../shared/profile-links';
import { ErrorAlert, Panel, StatusBadge } from '../ui';
import { statusInfo, type ViewProps } from '../workspace';

export function JobDetail({
  job,
  state,
  send,
  busy,
  close,
  error,
}: ViewProps & { job: Job; close: () => void; error: string }) {
  const question = job.pendingAnswer?.question ?? '';
  const [answer, setAnswer] = useState(job.pendingAnswer?.value ?? '');
  const [saved, setSaved] = useState(false);
  const answerIssue =
    answer.trim() && (!job.pendingAnswer?.kind || job.pendingAnswer.kind === 'fill')
      ? profileLinkIssue(question, answer)
      : null;
  const blocked = state.running || busy;
  const descriptionProblem = descriptionIssue(job.description);
  const pendingQuestion = job.pendingAnswer?.question;
  const pendingValue = job.pendingAnswer?.value;
  const pendingScope = job.pendingAnswer?.scope;
  useEffect(() => {
    // An approved answer clears pendingAnswer. Keep the user's text visible after saving.
    if (pendingQuestion !== undefined && pendingScope) {
      setAnswer(pendingValue ?? '');
      setSaved(false);
    }
  }, [pendingQuestion, pendingValue, pendingScope]);
  const act = (
    action:
      | 'approve'
      | 'apply'
      | 'retry'
      | 'skip'
      | 'resume_and_apply'
      | 'inspect'
      | 'refresh_description'
      | 'confirm_submitted'
      | 'confirm_not_submitted_and_resume',
  ) => void send({ type: 'job', id: job.id, action });
  function renderAnswerForm() {
    return (
      job.status === 'needs_input' &&
      job.pendingAnswer?.scope && (
        <form
          onSubmit={(event) => {
            event.preventDefault();
            void send({
              type: 'answer',
              id: job.id,
              question,
              answer: answer.trim(),
              resume: true,
            }).then(setSaved);
          }}
        >
          <Stack gap="sm">
            <TextInput
              label="Observed question"
              description="This answer applies only to the captured question and page."
              required
              maxLength={1000}
              value={question}
              readOnly
              disabled={blocked}
            />
            <Textarea
              label="Your answer (use true / false for checkboxes)"
              required
              maxLength={3000}
              rows={3}
              value={answer}
              error={answerIssue}
              onChange={(event) => {
                setAnswer(event.currentTarget.value);
                setSaved(false);
              }}
              disabled={blocked}
            />
            <Button
              variant="light"
              type="submit"
              disabled={blocked || !question.trim() || !answer.trim() || Boolean(answerIssue)}
            >
              Approve answer and continue
            </Button>
            {saved && (
              <Text role="status" size="sm" c="teal.8">
                Answer saved for this job.
              </Text>
            )}
            {job.pendingAnswer.skippable && (
              <Button
                variant="default"
                disabled={blocked || !job.approved}
                onClick={() => void send({ type: 'skip_answer', id: job.id, question })}
              >
                Leave optional question blank and continue
              </Button>
            )}
            <Accordion variant="separated">
              <Accordion.Item value="context">
                <Accordion.Control>Captured question context</Accordion.Control>
                <Accordion.Panel>
                  <Text size="sm" className="preserve-text">
                    {job.pendingAnswer.context}
                  </Text>
                </Accordion.Panel>
              </Accordion.Item>
            </Accordion>
          </Stack>
        </form>
      )
    );
  }
  function renderDocuments() {
    return (
      <>
        {job.artifactDir && (
          <section>
            <Title order={3} size="h4" mb="sm">
              Application documents
            </Title>
            <Panel className="document-card">
              <Group wrap="nowrap">
                <FileText size={28} />
                <div>
                  <Text fw={600} size="sm">
                    Your tailored resume
                  </Text>
                  <Text size="xs" c="dimmed">
                    Review the wording and PDF layout
                  </Text>
                </div>
                <Button
                  size="xs"
                  variant="light"
                  ml="auto"
                  disabled={busy}
                  onClick={() => void send({ type: 'artifact', id: job.id, kind: 'resume' })}
                >
                  Open PDF
                </Button>
              </Group>
            </Panel>
            <Group gap="xs" mt="sm">
              {(
                [
                  { kind: 'cover', label: 'Cover letter' },
                  { kind: 'tex', label: 'TeX source' },
                  { kind: 'folder', label: 'All files' },
                ] as const
              ).map(({ kind, label }) => (
                <Button
                  key={kind}
                  variant="default"
                  size="xs"
                  disabled={busy}
                  leftSection={kind === 'folder' ? <FolderOpen size={13} /> : undefined}
                  onClick={() => void send({ type: 'artifact', id: job.id, kind })}
                >
                  {label}
                </Button>
              ))}
            </Group>
          </section>
        )}
        {job.status === 'review' && (
          <Panel className="approval-panel">
            <Title order={3} size="h4">
              Ready for your review
            </Title>
            <Text size="sm" c="dimmed" mt="xs" mb="md">
              Open the PDF and check every claim before approving. Evidence checks reduce errors but
              cannot verify every rewrite.
            </Text>
            <Button
              fullWidth
              disabled={blocked || Boolean(descriptionProblem)}
              leftSection={<Check size={16} />}
              onClick={() => act('approve')}
            >
              Approve resume
            </Button>
          </Panel>
        )}
        {job.revisions.length > 0 && (
          <section>
            <Title order={3} size="h4" mb="sm">
              Tailored wording & evidence
            </Title>
            <Accordion variant="separated">
              {job.revisions.map((revision) => (
                <Accordion.Item key={revision.id} value={revision.id}>
                  <Accordion.Control>
                    {revision.id === 'summary'
                      ? 'Professional summary'
                      : revision.id.replaceAll('_', ' ')}
                  </Accordion.Control>
                  <Accordion.Panel>
                    <Text size="sm" className="preserve-text">
                      {revision.value}
                    </Text>
                    <blockquote>{revision.evidence}</blockquote>
                    <Text size="xs" c="dimmed">
                      {revision.reason}
                    </Text>
                  </Accordion.Panel>
                </Accordion.Item>
              ))}
            </Accordion>
          </section>
        )}
      </>
    );
  }
  function renderApplicationActions() {
    return (
      <>
        {jobDecision(job, 'inspect').allowed && (
          <section>
            <Title order={3} size="h4" mb="sm">
              Continue this application
            </Title>
            <Button
              variant="default"
              leftSection={<Globe2 size={16} />}
              disabled={blocked}
              onClick={() => act('inspect')}
            >
              Refresh headless preview
            </Button>
            <Text size="xs" c="dimmed" mt="sm">
              Inspect the saved employer page before continuing. Unsaved form fields may need to be
              entered again.
            </Text>
          </section>
        )}
        {jobDecision(job, 'apply').allowed && (
          <Button disabled={blocked || Boolean(descriptionProblem)} onClick={() => act('apply')}>
            Apply to this job
          </Button>
        )}
        {renderAnswerForm()}
        {job.status === 'needs_input' && (
          <div>
            <Button
              disabled={blocked || !jobDecision(job, 'resume_and_apply').allowed}
              onClick={() => act('resume_and_apply')}
            >
              Continue application
            </Button>
            {!job.approved && (
              <Text size="xs" c="dimmed" mt="sm">
                A reviewed, approved resume is required before resuming.
              </Text>
            )}
          </div>
        )}
        {jobDecision(job, 'confirm_submitted').allowed && (
          <Panel className="verification-panel">
            <Title order={3} size="h4">
              Verify submission
            </Title>
            <Text size="sm" c="dimmed" mt="xs" mb="md">
              Check the employer’s confirmation or application history first. An uncertain
              submission is never retried automatically.
            </Text>
            <Stack gap="sm">
              <Button
                color="teal"
                c="#076149"
                variant="light"
                disabled={blocked}
                onClick={() => act('confirm_submitted')}
              >
                I verified the application was submitted
              </Button>
              {job.status === 'uncertain' && (
                <Button
                  variant="default"
                  disabled={blocked}
                  onClick={() => act('confirm_not_submitted_and_resume')}
                >
                  Verified not submitted — continue
                </Button>
              )}
            </Stack>
          </Panel>
        )}
      </>
    );
  }
  return (
    <Drawer
      opened
      returnFocus={false}
      onClose={close}
      position="right"
      size={610}
      title="Opportunity details"
      closeButtonProps={{ 'aria-label': 'Close job details' }}
      closeOnClickOutside={false}
    >
      <Stack gap="lg">
        <div>
          <StatusBadge status={job.status} />
          <Title order={2} mt="md" className="wrap-anywhere">
            {job.title}
          </Title>
          <Text mt={4} fw={500}>
            {job.company}
          </Text>
          <Text size="xs" c="dimmed" mt={8} className="wrap-anywhere">
            {job.url}
          </Text>
        </div>
        <ErrorAlert error={error} />
        {descriptionProblem && (
          <Alert color="orange" title="Job description needs attention">
            {descriptionProblem} Refresh the description before preparing or approving documents.
          </Alert>
        )}
        {jobDecision(job, 'refresh_description').allowed && (
          <Button
            variant="default"
            disabled={blocked}
            leftSection={<RefreshCw size={16} />}
            onClick={() => act('refresh_description')}
          >
            Refresh employer description
          </Button>
        )}
        {job.descriptionSource && (
          <Text size="xs" c="dimmed" className="wrap-anywhere">
            Captured from {job.descriptionSource.url} · {job.descriptionSource.method} ·{' '}
            {new Date(job.descriptionSource.capturedAt).toLocaleString()}
          </Text>
        )}
        {state.running && (
          <Alert color="violet">Pause the workflow before changing this application.</Alert>
        )}
        <Alert
          color={statusInfo[job.status].color}
          title={job.status === 'needs_input' ? 'Application paused' : statusInfo[job.status].next}
          icon={<ShieldCheck size={18} />}
        >
          <Text size="sm">
            {job.note || 'Your progress is saved automatically on this device.'}
          </Text>
        </Alert>
        {renderApplicationActions()}
        {renderDocuments()}
        <Accordion variant="separated">
          <Accordion.Item value="description">
            <Accordion.Control>Full job description</Accordion.Control>
            <Accordion.Panel>
              <Text size="sm" className="preserve-text">
                {job.description}
              </Text>
            </Accordion.Panel>
          </Accordion.Item>
        </Accordion>
        <Divider />
        <Group>
          {job.status !== 'discovered' && jobDecision(job, 'retry').allowed && (
            <Button
              variant="default"
              disabled={blocked}
              leftSection={<RefreshCw size={15} />}
              onClick={() => act('retry')}
            >
              Regenerate
            </Button>
          )}
          {job.status !== 'skipped' && jobDecision(job, 'skip').allowed && (
            <Button variant="subtle" color="gray" disabled={blocked} onClick={() => act('skip')}>
              Skip opportunity
            </Button>
          )}
        </Group>
      </Stack>
    </Drawer>
  );
}
