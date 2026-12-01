import {
  Accordion,
  Alert,
  Button,
  Group,
  PasswordInput,
  Select,
  Stack,
  Switch,
  Text,
  Textarea,
  TextInput,
  Title,
} from '@mantine/core';
import { Check, Cpu, Mail, RefreshCw, Search, ShieldCheck } from 'lucide-react';
import { useState } from 'react';
import { type Settings, settingsSchema } from '../../../shared/contracts';
import { settingLimits } from '../../../shared/setting-limits';
import { ErrorAlert, Panel } from '../ui';
import type { ViewProps } from '../workspace';

function preferencesAsText(preferences: Settings['applicationPreferences']): string {
  return Object.entries(preferences)
    .map(([question, answer]) => `${question} | ${answer}`)
    .join('\n');
}

function parsePreferences(text: string): Settings['applicationPreferences'] {
  const preferences: Settings['applicationPreferences'] = {};
  for (const line of text.split(/\r?\n/)) {
    if (!line.trim()) continue;
    const separator = line.indexOf('|');
    if (separator < 1 || separator === line.length - 1)
      throw new Error('Each preference needs an exact question, |, and approved answer');
    const question = line.slice(0, separator).trim();
    const answer = line.slice(separator + 1).trim();
    if (!question || !answer || Object.hasOwn(preferences, question))
      throw new Error('Each preference needs a unique question and approved answer');
    preferences[question] = answer;
  }
  return preferences;
}

export function SettingsView({ state, send, busy }: ViewProps) {
  // Store only edited fields so live updates cannot silently overwrite unrelated preferences.
  const [edits, setEdits] = useState<Partial<Settings>>({});
  const [saved, setSaved] = useState(false);
  const [validation, setValidation] = useState('');
  const [providerKey, setProviderKey] = useState('');
  const [jevKey, setJevKey] = useState('');
  const [gmailClientSecret, setGmailClientSecret] = useState('');
  const [preferencesText, setPreferencesText] = useState<string | null>(null);
  const settings = { ...state.settings, ...edits };
  const providerSecret =
    settings.generationProvider === 'ollama' ? 'openai' : settings.generationProvider;
  const dirty =
    JSON.stringify(settings) !== JSON.stringify(state.settings) ||
    (preferencesText !== null &&
      preferencesText !== preferencesAsText(state.settings.applicationPreferences));
  function update<K extends keyof Settings>(key: K, value: Settings[K]) {
    setEdits((current) => ({ ...current, [key]: value }));
    setSaved(false);
    setValidation('');
  }
  const numeric = (
    key: 'batchSize' | 'dailyLimit' | 'navigationDelayMs' | 'actionDelayMs',
    label: string,
    scale = 1,
    step = 1,
  ) => (
    <TextInput
      label={label}
      type="number"
      required
      min={settingLimits[key].min / scale}
      max={settingLimits[key].max / scale}
      step={step}
      value={Number.isNaN(settings[key]) ? '' : settings[key] / scale}
      disabled={busy}
      onChange={(event) =>
        update(
          key,
          event.currentTarget.value === '' ? Number.NaN : Number(event.currentTarget.value) * scale,
        )
      }
    />
  );
  function renderMailboxSettings() {
    return (
      <Panel>
        <div className="section-heading">
          <div>
            <Title order={2} size="h3">
              Email verification
            </Title>
            <Text size="sm" c="dimmed" mt={4}>
              Connect the mailbox used for employer signups. JobApplyer reads matching verification
              messages and handles codes locally.
            </Text>
          </div>
          <Mail size={20} />
        </div>
        <Stack>
          <Select
            label="Mailbox used for employer verification"
            description="Choose the account that receives signup messages, including custom-domain addresses."
            data={[
              { value: 'none', label: 'None' },
              { value: 'gmail', label: 'Gmail or Google Workspace' },
              { value: 'outlook', label: 'Outlook or Microsoft 365' },
            ]}
            value={settings.verificationMailbox}
            disabled={busy}
            onChange={(value) => {
              if (value) update('verificationMailbox', value as Settings['verificationMailbox']);
            }}
          />
          <TextInput
            label="Gmail OAuth client ID"
            description="Desktop client ID from Google Cloud. Save settings before connecting."
            value={settings.gmailClientId}
            maxLength={300}
            disabled={busy}
            onChange={(event) => update('gmailClientId', event.currentTarget.value)}
          />
          <PasswordInput
            label="Gmail OAuth client secret"
            description="Only needed for a Google Web application client. A Desktop app client is recommended and does not need one."
            value={gmailClientSecret}
            maxLength={1000}
            disabled={busy}
            onChange={(event) => setGmailClientSecret(event.currentTarget.value)}
          />
          <Group>
            <Button
              type="button"
              variant="subtle"
              disabled={busy || !gmailClientSecret}
              onClick={() =>
                void send({
                  type: 'secret',
                  name: 'gmail_client_secret',
                  value: gmailClientSecret,
                }).then((success) => {
                  if (success) setGmailClientSecret('');
                })
              }
            >
              Save Gmail client secret
            </Button>
            <Button
              type="button"
              variant="subtle"
              disabled={busy || !state.configuredSecrets?.includes('gmail_client_secret')}
              onClick={() => void send({ type: 'secret', name: 'gmail_client_secret', value: '' })}
            >
              Clear Gmail client secret
            </Button>
          </Group>
          <Group>
            <Button
              type="button"
              variant="light"
              disabled={busy || dirty || !settings.gmailClientId}
              onClick={() => void send({ type: 'mailbox', provider: 'gmail', action: 'connect' })}
            >
              Connect Gmail
            </Button>
            <Button
              type="button"
              variant="subtle"
              disabled={busy || !state.configuredSecrets?.includes('gmail_oauth')}
              onClick={() =>
                void send({ type: 'mailbox', provider: 'gmail', action: 'disconnect' })
              }
            >
              Disconnect Gmail
            </Button>
            <Text size="sm" c="dimmed">
              {state.configuredSecrets?.includes('gmail_oauth') ? 'Connected' : 'Not connected'}
            </Text>
          </Group>
          <TextInput
            label="Outlook OAuth client ID"
            description="Public desktop client ID from Microsoft Entra. Save settings before connecting."
            value={settings.outlookClientId}
            maxLength={300}
            disabled={busy}
            onChange={(event) => update('outlookClientId', event.currentTarget.value)}
          />
          <Group>
            <Button
              type="button"
              variant="light"
              disabled={busy || dirty || !settings.outlookClientId}
              onClick={() => void send({ type: 'mailbox', provider: 'outlook', action: 'connect' })}
            >
              Connect Outlook
            </Button>
            <Button
              type="button"
              variant="subtle"
              disabled={busy || !state.configuredSecrets?.includes('outlook_oauth')}
              onClick={() =>
                void send({ type: 'mailbox', provider: 'outlook', action: 'disconnect' })
              }
            >
              Disconnect Outlook
            </Button>
            <Text size="sm" c="dimmed">
              {state.configuredSecrets?.includes('outlook_oauth') ? 'Connected' : 'Not connected'}
            </Text>
          </Group>
          <Textarea
            label="Saved declarations and consent choices"
            description="One exact question and approved answer per line, separated by |. Unlisted questions pause for you."
            minRows={3}
            value={preferencesText ?? preferencesAsText(settings.applicationPreferences)}
            disabled={busy}
            onChange={(event) => {
              setPreferencesText(event.currentTarget.value);
              setSaved(false);
              setValidation('');
            }}
          />
        </Stack>
      </Panel>
    );
  }
  function renderInferenceSettings() {
    return (
      <Panel>
        <div className="section-heading">
          <div>
            <Title order={2} size="h3">
              Inference
            </Title>
            <Text size="sm" c="dimmed" mt={4}>
              Choose a model for writing. Jev makes browser decisions through TypeSafe, even when
              writing runs locally.
            </Text>
          </div>
          <Cpu size={20} />
        </div>
        <Stack>
          <Select
            label="Writing provider"
            data={[
              { value: 'ollama', label: 'Ollama (local)' },
              { value: 'openai', label: 'OpenAI' },
              { value: 'anthropic', label: 'Anthropic' },
              { value: 'gemini', label: 'Google Gemini' },
              { value: 'openrouter', label: 'OpenRouter' },
              { value: 'compatible', label: 'OpenAI-compatible endpoint' },
            ]}
            value={settings.generationProvider}
            disabled={busy}
            onChange={(value) => {
              if (value) update('generationProvider', value as Settings['generationProvider']);
            }}
          />
          <TextInput
            label="Model name"
            description="Enter an exact model ID or choose one returned by the provider."
            required
            maxLength={120}
            value={settings.model}
            disabled={busy}
            onChange={(event) => update('model', event.currentTarget.value)}
          />
          <Group gap="sm">
            <Button
              type="button"
              variant="light"
              disabled={busy || dirty}
              onClick={() => void send({ type: 'models' })}
            >
              Refresh models
            </Button>
            {state.availableModels && (
              <Select
                placeholder="Choose available model"
                searchable
                data={state.availableModels}
                value={state.availableModels.includes(settings.model) ? settings.model : null}
                onChange={(value) => {
                  if (value) update('model', value);
                }}
              />
            )}
          </Group>
          {settings.generationProvider === 'ollama' && (
            <TextInput
              label="Ollama address"
              description="A local HTTP address, such as http://127.0.0.1:11434."
              required
              type="url"
              value={settings.ollamaHost}
              disabled={busy}
              onChange={(event) => update('ollamaHost', event.currentTarget.value)}
            />
          )}
          {settings.generationProvider === 'compatible' && (
            <TextInput
              label="Inference endpoint"
              description="HTTPS base URL, or local HTTP for a private server."
              type="url"
              value={settings.inferenceEndpoint}
              disabled={busy}
              onChange={(event) => update('inferenceEndpoint', event.currentTarget.value)}
            />
          )}
          {settings.generationProvider !== 'ollama' && (
            <Group align="end">
              <PasswordInput
                label={`${settings.generationProvider} API key`}
                description={
                  state.configuredSecrets?.includes(settings.generationProvider)
                    ? 'Key stored securely'
                    : 'No key stored'
                }
                value={providerKey}
                onChange={(event) => setProviderKey(event.currentTarget.value)}
              />
              <Button
                type="button"
                disabled={!providerKey || busy}
                onClick={() => {
                  void send({ type: 'secret', name: providerSecret, value: providerKey }).then(
                    (ok) => {
                      if (ok) setProviderKey('');
                    },
                  );
                }}
              >
                Save key
              </Button>
              <Button
                type="button"
                variant="subtle"
                disabled={busy}
                onClick={() => void send({ type: 'secret', name: providerSecret, value: '' })}
              >
                Remove
              </Button>
            </Group>
          )}
          <TextInput
            label="Jev model"
            value={settings.jevModel}
            onChange={(event) => update('jevModel', event.currentTarget.value)}
          />
          <Group align="end">
            <PasswordInput
              label="TypeSafe Jev API key"
              description={
                state.configuredSecrets?.includes('jev') ? 'Key stored securely' : 'No key stored'
              }
              value={jevKey}
              onChange={(event) => setJevKey(event.currentTarget.value)}
            />
            <Button
              type="button"
              disabled={!jevKey || busy}
              onClick={() => {
                void send({ type: 'secret', name: 'jev', value: jevKey }).then((ok) => {
                  if (ok) setJevKey('');
                });
              }}
            >
              Save key
            </Button>
            <Button
              type="button"
              variant="subtle"
              disabled={busy}
              onClick={() => void send({ type: 'secret', name: 'jev', value: '' })}
            >
              Remove
            </Button>
          </Group>
        </Stack>
      </Panel>
    );
  }
  return (
    <div className="settings-layout">
      <form
        onSubmit={(event) => {
          event.preventDefault();
          let preferences = settings.applicationPreferences;
          try {
            if (preferencesText !== null) preferences = parsePreferences(preferencesText);
          } catch (error) {
            setValidation(error instanceof Error ? error.message : 'Invalid preferences');
            return;
          }
          const parsed = settingsSchema.safeParse({
            ...settings,
            applicationPreferences: preferences,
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
          const submitted = edits;
          const submittedPreferencesText = preferencesText;
          void send({ type: 'settings', settings: parsed.data }).then((success) => {
            setSaved(success);
            if (success) {
              setEdits((current) => (current === submitted ? {} : current));
              setPreferencesText((current) =>
                current === submittedPreferencesText ? null : current,
              );
            }
          });
        }}
      >
        <Stack gap="lg">
          <Panel>
            <div className="section-heading">
              <div>
                <Title order={2} size="h3">
                  Search preferences
                </Title>
                <Text size="sm" c="dimmed" mt={4}>
                  Find the roles you want to spend time on.
                </Text>
              </div>
              <Search size={20} />
            </div>
            <Stack>
              <TextInput
                label="Job titles / keywords"
                maxLength={200}
                value={settings.search}
                disabled={busy}
                onChange={(event) => update('search', event.currentTarget.value)}
              />
              <TextInput
                label="Preferred location"
                maxLength={200}
                value={settings.location}
                disabled={busy}
                onChange={(event) => update('location', event.currentTarget.value)}
              />
              <div className="two-fields">
                {numeric('batchSize', 'Jobs per batch')}
                {numeric('dailyLimit', 'Daily submission limit')}
              </div>
            </Stack>
          </Panel>
          {renderMailboxSettings()}
          {renderInferenceSettings()}
          <Panel>
            <div className="section-heading">
              <div>
                <Title order={2} size="h3">
                  Pacing & submission
                </Title>
                <Text size="sm" c="dimmed" mt={4}>
                  Keep a deliberate pace and clear review points.
                </Text>
              </div>
              <ShieldCheck size={20} />
            </div>
            <div className="two-fields">
              {numeric('navigationDelayMs', 'Navigation delay (seconds)', 1000)}
              {numeric('actionDelayMs', 'Action delay (seconds)', 1000, 0.5)}
            </div>
            <Switch
              mt="xl"
              label="Submit approved applications automatically"
              description="Missing facts and unlisted declarations pause. Connected mailboxes can handle matching verification messages."
              checked={settings.autoSubmit}
              disabled={busy}
              onChange={(event) => update('autoSubmit', event.currentTarget.checked)}
            />
            <Alert
              mt="lg"
              color={settings.autoSubmit ? 'orange' : 'gray'}
              title={
                settings.autoSubmit ? 'Automatic submission enabled' : 'Manual submission review'
              }
            >
              {settings.autoSubmit
                ? 'Approved applications may be submitted without another confirmation. Enable this only when you are ready.'
                : 'The workflow pauses before actions that may submit an application.'}
            </Alert>
          </Panel>
          <Panel>
            <Accordion variant="default">
              <Accordion.Item value="runtime">
                <Accordion.Control>Document runtime paths</Accordion.Control>
                <Accordion.Panel>
                  <Stack>
                    <TextInput
                      label="Python executable (blank = automatic)"
                      description="The desktop release includes Python and its document libraries. Leave blank unless you need a custom environment."
                      maxLength={1000}
                      value={settings.pythonPath}
                      disabled={busy}
                      onChange={(event) => update('pythonPath', event.currentTarget.value)}
                    />
                    <TextInput
                      label="Tectonic executable (blank = bundled)"
                      maxLength={1000}
                      value={settings.tectonicPath}
                      disabled={busy}
                      onChange={(event) => update('tectonicPath', event.currentTarget.value)}
                    />
                  </Stack>
                </Accordion.Panel>
              </Accordion.Item>
            </Accordion>
          </Panel>
          <ErrorAlert error={validation} />
          <div className="save-bar">
            <Text size="sm" c="dimmed" role="status">
              {settingsSaveStatus(state.running, saved, dirty)}
            </Text>
            <Group gap="xs">
              <Button
                variant="subtle"
                color="gray"
                disabled={!dirty || busy}
                onClick={() => {
                  setEdits({});
                  setPreferencesText(null);
                  setSaved(false);
                  setValidation('');
                }}
              >
                Discard changes
              </Button>
              <Button
                type="submit"
                disabled={state.running || busy || !dirty}
                leftSection={<Check size={16} />}
              >
                Save settings
              </Button>
            </Group>
          </div>
        </Stack>
      </form>
      <Stack>
        <Panel>
          <Title order={2} size="h4" mb="sm">
            Setup health
          </Title>
          <Text size="sm" c="dimmed" mb="md">
            Check model availability and document tools using your saved settings.
          </Text>
          <Button
            variant="light"
            fullWidth
            disabled={busy || dirty}
            leftSection={<RefreshCw size={15} />}
            onClick={() => void send({ type: 'diagnostics' })}
          >
            Run diagnostics
          </Button>
          {dirty && (
            <Text size="xs" c="dimmed" mt="sm">
              Save your changes before checking setup.
            </Text>
          )}
          <div aria-live="polite" className="diagnostic-results">
            {state.diagnostics.length === 0 ? (
              <Text size="xs" c="dimmed">
                No checks run in this session.
              </Text>
            ) : (
              [...new Set(state.diagnostics)].map((line) => (
                <Text key={line} size="sm" className="wrap-anywhere">
                  {line}
                </Text>
              ))
            )}
          </div>
        </Panel>
        <Panel>
          <Title order={2} size="h4" mb="sm">
            A pause is a useful step
          </Title>
          <Text size="sm" c="dimmed">
            Login prompts, verification challenges, rate limits, and unknown answers need your
            input.
          </Text>
          <Text size="sm" c="dimmed" mt="sm">
            A missing confirmation is never marked as success or automatically retried.
          </Text>
        </Panel>
      </Stack>
    </div>
  );
}

function settingsSaveStatus(running: boolean, saved: boolean, dirty: boolean): string {
  if (running) return 'Pause the workflow to save changes.';
  if (saved && !dirty) return 'Settings saved.';
  return dirty ? 'Unsaved changes' : 'All changes saved';
}
