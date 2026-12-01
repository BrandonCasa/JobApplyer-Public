import { Alert, Button, Group, Loader, SegmentedControl, Text, Title } from '@mantine/core';

import { Globe2, LockKeyhole } from 'lucide-react';

import { useEffect, useState } from 'react';

import { type SessionName, sessionSchema } from '../../../shared/contracts';

import { EmptyState, ErrorAlert } from '../ui';

import { messageOf, type ViewProps } from '../workspace';

const sessions = {
  discovery: { title: 'Job discovery', description: 'Your LinkedIn discovery session' },

  application: { title: 'Applications', description: 'The current employer application' },

  mail: { title: 'Gmail verification', description: 'A separate session for manual verification' },
};

export function BrowserSessions({ state, busy, send }: ViewProps) {
  const [session, setSession] = useState<SessionName>('discovery');

  const [preview, setPreview] = useState<string | null>(null);

  const [loading, setLoading] = useState(true);

  const [error, setError] = useState('');

  useEffect(() => {
    let active = true;

    let timer: ReturnType<typeof setTimeout> | undefined;

    setPreview(null);

    setLoading(true);

    setError('');

    const refresh = async () => {
      try {
        const image = await window.jobapplyer.preview(session);

        if (active) {
          setPreview(image);

          setError('');
        }
      } catch (err) {
        if (active) setError(messageOf(err));
      } finally {
        if (active) {
          setLoading(false);

          timer = setTimeout(() => void refresh(), 3000);
        }
      }
    };

    void refresh();

    return () => {
      active = false;

      clearTimeout(timer);
    };
  }, [session]);

  return (
    <section className="browser-panel">
      {state.pendingDiscoveryEffects?.map((effect) => (
        <Alert key={effect.id} color="orange" title="Interrupted discovery action">
          <Text>
            Inspect {effect.url} and verify its outcome before allowing another discovery action.
          </Text>
          <Button
            disabled={busy || state.running}
            onClick={() => void send({ type: 'resolve_discovery', id: effect.id })}
          >
            I inspected the outcome — allow discovery to continue
          </Button>
        </Alert>
      ))}
      <div className="browser-header">
        <SegmentedControl
          aria-label="Browser session"
          value={session}
          onChange={(value) => setSession(sessionSchema.parse(value))}
          data={Object.entries(sessions).map(([value, info]) => ({ value, label: info.title }))}
        />
        <Text size="xs" c="dimmed">
          Preview refreshes every 3 seconds
        </Text>
      </div>
      <div className="browser-toolbar">
        <div>
          <Title order={2} size="h4">
            {sessions[session].title}
          </Title>
          <Text size="xs" c="dimmed" mt={3}>
            {sessions[session].description}
          </Text>
        </div>
        <Group gap="xs">
          {session === 'mail' && (
            <Button
              size="xs"
              variant="default"
              disabled={busy}
              onClick={() =>
                void send({ type: 'browser', session: 'mail', action: 'external_mail' })
              }
            >
              Open Gmail in default browser
            </Button>
          )}
        </Group>
      </div>
      {state.running && (
        <Alert color="violet" radius={0}>
          Pause the workflow before interacting with the browser.
        </Alert>
      )}
      <div className="browser-canvas">
        {error ? (
          <ErrorAlert error={error} />
        ) : loading ? (
          <div className="empty-state">
            <Loader aria-label="Loading browser preview" />
            <Text c="dimmed" size="sm">
              Loading session preview…
            </Text>
          </div>
        ) : preview ? (
          <img src={preview} alt={`${sessions[session].title} browser preview`} />
        ) : (
          <EmptyState icon={<Globe2 size={27} />} title="A clear view of the work">
            {session === 'application'
              ? 'Open an application from its opportunity details to inspect the correct employer page.'
              : 'The session preview appears here after automation starts.'}
          </EmptyState>
        )}
      </div>
      <div className="browser-caption">
        <LockKeyhole size={16} />
        <Text size="sm" c="dimmed">
          {session === 'mail'
            ? 'Connected Gmail or Outlook verification is handled through OAuth. This preview is headless and cannot accept manual input.'
            : 'This browser runs headlessly. The preview is read-only; challenges requiring manual interaction pause the job.'}
        </Text>
      </div>
    </section>
  );
}
