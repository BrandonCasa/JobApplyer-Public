import { Alert, Button, Group, Stack, Text, Textarea, Title } from '@mantine/core';
import { BookOpen, Check, RotateCcw, ShieldCheck } from 'lucide-react';
import { useState } from 'react';
import { Panel } from '../ui';
import type { ViewProps } from '../workspace';

export function Knowledge({ state, send, busy }: ViewProps) {
  const [draft, setDraft] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const text = draft ?? state.knowledge;
  const dirty = text !== state.knowledge;
  const valid = text.trim().length >= 20 && text.length <= 40000;
  return (
    <div className="editor-layout">
      <Panel>
        <div className="section-heading">
          <div>
            <Title order={2} size="h3">
              Candidate knowledge
            </Title>
            <Text size="sm" c="dimmed" mt={4}>
              The facts behind every answer and application.
            </Text>
          </div>
          <BookOpen size={21} />
        </div>
        <Alert color="violet" icon={<ShieldCheck size={18} />} mb="lg">
          Use verified facts and examples. When an answer is missing, the workflow pauses for you.
        </Alert>
        <Textarea
          label="Personal knowledge base in Markdown"
          description="Experience, skills, preferences, and guidance for application questions."
          className="knowledge-editor"
          value={text}
          rows={22}
          maxLength={40000}
          spellCheck={false}
          disabled={busy}
          onChange={(event) => {
            setDraft(event.currentTarget.value);
            setSaved(false);
          }}
          error={!valid ? 'Enter between 20 and 40,000 characters of candidate facts.' : undefined}
        />
        <div className="save-bar">
          <Text size="xs" c="dimmed" role="status">
            {saved && !dirty ? 'Knowledge saved.' : dirty ? 'Unsaved changes' : 'All changes saved'}{' '}
            · {text.length.toLocaleString()} / 40,000 characters
          </Text>
          <Group gap="xs">
            <Button
              size="sm"
              variant="subtle"
              color="gray"
              disabled={!dirty || busy}
              leftSection={<RotateCcw size={14} />}
              onClick={() => {
                setDraft(null);
                setSaved(false);
              }}
            >
              Discard changes
            </Button>
            <Button
              leftSection={<Check size={16} />}
              disabled={state.running || busy || !dirty || !valid}
              onClick={() => {
                const submitted = text;
                void send({ type: 'knowledge', text: submitted }).then((success) => {
                  if (success) {
                    setDraft((current) => (current === submitted ? null : current));
                    setSaved(true);
                  }
                });
              }}
            >
              Save knowledge
            </Button>
          </Group>
        </div>
        {state.running && (
          <Text size="sm" c="dimmed" mt="sm">
            Pause the workflow to save your changes.
          </Text>
        )}
      </Panel>
      <Stack>
        <Panel>
          <Title order={2} size="h4" mb="sm">
            Make it useful
          </Title>
          <ul className="guidance-list">
            <li>Describe your experience in your own words.</li>
            <li>Include concrete examples and accurate dates.</li>
            <li>Keep preferred roles and locations current.</li>
            <li>Leave unknown answers for manual review.</li>
          </ul>
        </Panel>
        <Panel>
          <Title order={2} size="h4" mb="sm">
            Saved on this device
          </Title>
          <Text size="sm" c="dimmed">
            Relevant sections inform your applications. Changes here don’t rewrite documents you’ve
            already prepared.
          </Text>
          <Text size="sm" c="dimmed" mt="sm">
            Drafts stay in this view when you switch pages. Save before closing the app.
          </Text>
        </Panel>
      </Stack>
    </div>
  );
}
