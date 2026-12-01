import { Button, Group, Modal, Stack, Text, Textarea, TextInput } from '@mantine/core';
import { Plus } from 'lucide-react';
import { useState } from 'react';
import { type JobInput, jobInputSchema } from '../../../shared/contracts';
import { ErrorAlert } from '../ui';
import type { Send } from '../workspace';

export function AddJob({
  send,
  busy,
  close,
  error,
}: {
  send: Send;
  busy: boolean;
  close: () => void;
  error: string;
}) {
  const [job, setJob] = useState<JobInput>({ title: '', company: '', url: '', description: '' });
  const [validation, setValidation] = useState('');
  return (
    <Modal
      opened
      returnFocus={false}
      onClose={close}
      title="Add an opportunity"
      size="lg"
      centered
      closeOnClickOutside={false}
      closeButtonProps={{ 'aria-label': 'Close' }}
    >
      <form
        onSubmit={(event) => {
          event.preventDefault();
          const parsed = jobInputSchema.safeParse({
            title: job.title.trim(),
            company: job.company.trim(),
            url: job.url.trim(),
            description: job.description.trim(),
          });
          if (!parsed.success) {
            setValidation(
              parsed.error.issues
                .map((issue) => `${issue.path.join('.')}: ${issue.message}`)
                .join('. '),
            );
            return;
          }
          setValidation('');
          void send({ type: 'add', job: parsed.data }).then((success) => {
            if (success) close();
          });
        }}
      >
        <Stack gap="md">
          <Text size="sm" c="dimmed">
            Start with the employer’s listing. Include the full description so your resume can be
            tailored to the role.
          </Text>
          <ErrorAlert error={validation || error} />
          <div className="two-fields">
            <TextInput
              label="Job title"
              aria-label="Job title"
              required
              maxLength={300}
              value={job.title}
              onChange={(event) => setJob({ ...job, title: event.currentTarget.value })}
              placeholder="Software Engineer"
              data-autofocus
              disabled={busy}
            />
            <TextInput
              label="Company"
              aria-label="Company"
              required
              maxLength={300}
              value={job.company}
              onChange={(event) => setJob({ ...job, company: event.currentTarget.value })}
              placeholder="Company name"
              disabled={busy}
            />
          </div>
          <TextInput
            label="Employer application URL"
            description="Use the direct link to the employer’s job listing."
            required
            type="url"
            maxLength={2000}
            value={job.url}
            onChange={(event) => setJob({ ...job, url: event.currentTarget.value })}
            placeholder="https://careers.company.com/jobs/…"
            disabled={busy}
          />
          <Textarea
            label="Job description"
            aria-label="Job description"
            description="Responsibilities, requirements, and details about the team."
            required
            minLength={40}
            maxLength={40000}
            rows={8}
            value={job.description}
            onChange={(event) => setJob({ ...job, description: event.currentTarget.value })}
            disabled={busy}
          />
          <Group justify="space-between" className="form-footer">
            <Button variant="default" onClick={close}>
              Cancel
            </Button>
            <Button type="submit" loading={busy} leftSection={<Plus size={16} />}>
              Add to workspace
            </Button>
          </Group>
        </Stack>
      </form>
    </Modal>
  );
}
