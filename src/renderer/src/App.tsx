import { Badge, Button, Group, Loader, Text, Title, Tooltip } from '@mantine/core';
import {
  BookOpen,
  BriefcaseBusiness,
  ChevronRight,
  CircleHelp,
  Globe2,
  LayoutDashboard,
  LockKeyhole,
  Pause,
  Plus,
  Settings2,
  Sparkles,
} from 'lucide-react';
import { lazy, Suspense, useRef, useState } from 'react';
import { ErrorAlert } from './ui';
import { Applications } from './views/Applications';
import { attentionStatuses, useWorkspace, type View } from './workspace';

const AddJob = lazy(() =>
  import('./components/AddJob').then((module) => ({ default: module.AddJob })),
);
const JobDetail = lazy(() =>
  import('./components/JobDetail').then((module) => ({ default: module.JobDetail })),
);

const BrowserSessions = lazy(() =>
  import('./views/BrowserSessions').then((module) => ({ default: module.BrowserSessions })),
);
const Knowledge = lazy(() =>
  import('./views/Knowledge').then((module) => ({ default: module.Knowledge })),
);
const SettingsView = lazy(() =>
  import('./views/SettingsView').then((module) => ({ default: module.SettingsView })),
);

const navigation = [
  { id: 'workspace', label: 'Applications', icon: LayoutDashboard },
  { id: 'knowledge', label: 'Knowledge base', icon: BookOpen },
  { id: 'browsers', label: 'Browser sessions', icon: Globe2 },
  { id: 'settings', label: 'Settings', icon: Settings2 },
] as const;
const headings: Record<View, { title: string; description: string }> = {
  workspace: {
    title: 'Your application workspace',
    description: 'Find the right opportunities. Make every application count.',
  },
  knowledge: {
    title: 'Your experience. Your words.',
    description: 'A single source of truth for accurate, personal applications.',
  },
  browsers: {
    title: 'Stay close to the process',
    description: 'Inspect each session and take over whenever you need to.',
  },
  settings: {
    title: 'Set your preferences',
    description: 'Configure your search, local model, and application workflow.',
  },
};

export function App() {
  const { state, error, busy, send, refresh, clearError } = useWorkspace();
  const [view, updateView] = useState<View>('workspace');
  const [visited, setVisited] = useState<Set<View>>(() => new Set(['workspace']));
  const setView = (next: View) => {
    setVisited((current) => new Set([...current, next]));
    updateView(next);
    window.scrollTo({ top: 0, behavior: 'instant' });
  };
  const [selected, setSelected] = useState<string>();
  const [addOpen, setAddOpen] = useState(false);
  const opener = useRef<HTMLElement | null>(null);
  const rememberFocus = () => {
    opener.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  };
  const restoreFocus = () => {
    requestAnimationFrame(() => opener.current?.focus());
  };
  if (!state)
    return (
      <main className="loading-screen">
        <Sparkles size={32} />
        <Title order={1} size="h2">
          Opening your workspace
        </Title>
        {error ? (
          <>
            <ErrorAlert error={error} />
            <Button onClick={() => void refresh()}>Try again</Button>
          </>
        ) : (
          <Loader aria-label="Loading workspace" />
        )}
      </main>
    );
  const attention = state.jobs.filter((job) => attentionStatuses.includes(job.status)).length;
  const job = state.jobs.find((item) => item.id === selected);
  const viewProps = { state, busy, send };
  return (
    <div className="app-shell">
      <a className="skip-link" href="#main-content">
        Skip to content
      </a>
      <aside className="sidebar">
        <div className="brand">
          <span className="brand-icon">
            <BriefcaseBusiness size={23} />
          </span>
          <span>
            JobApplyer<span className="brand-period">.</span>
          </span>
        </div>
        <div className="workspace-switch">
          <span className="workspace-avatar">P</span>
          <div>
            <strong>Personal workspace</strong>
            <span>Your next chapter</span>
          </div>
          <LockKeyhole size={14} />
        </div>
        <Text className="nav-caption" size="xs" fw={600}>
          WORKSPACE
        </Text>
        <nav aria-label="Main navigation">
          {navigation.map(({ id, label, icon: Icon }) => (
            <button
              type="button"
              key={id}
              className={`nav-item ${view === id ? 'active' : ''}`}
              aria-current={view === id ? 'page' : undefined}
              onClick={() => setView(id)}
            >
              <Icon size={19} />
              <span>{label}</span>
              {id === 'workspace' && attention > 0 && (
                <span className="nav-count" title={`${attention} need attention`}>
                  {attention}
                </span>
              )}
            </button>
          ))}
        </nav>
        <div className="sidebar-bottom">
          <div className="sidebar-tip">
            <CircleHelp size={19} />
            <strong>You’re in control</strong>
            <p>Review every resume. Step in for questions. Verify every submission.</p>
            <button type="button" onClick={() => setView('settings')}>
              Review preferences <ChevronRight size={14} />
            </button>
          </div>
          <div className="local-footer">
            <LockKeyhole size={16} />
            <div>
              <strong>Local by design</strong>
              <span>Model & documents on this device</span>
            </div>
          </div>
        </div>
      </aside>
      <div className="main-shell">
        <header className="topbar">
          <Group gap={8}>
            <Text size="sm" c="dimmed">
              Workspace
            </Text>
            <ChevronRight size={13} />
            <Text size="sm" fw={600}>
              {navigation.find((item) => item.id === view)?.label}
            </Text>
          </Group>
          <Group gap="sm">
            <Badge variant="dot" color={state.running ? 'violet' : 'gray'} className="run-status">
              {state.running ? 'Workflow running' : 'Workflow idle'}
            </Badge>
            <Tooltip label="Configured model. Run diagnostics in Settings to check availability.">
              <span className="model-chip">
                <Sparkles size={13} />
                {state.settings.model}
              </span>
            </Tooltip>
          </Group>
        </header>
        <main id="main-content" className="main-content" tabIndex={-1}>
          <div className="page-heading">
            <div>
              <div className="eyebrow">
                {view === 'workspace' ? 'A LITTLE FOCUS. A BIG NEXT STEP.' : 'PERSONAL WORKSPACE'}
              </div>
              <Title order={1}>{headings[view].title}</Title>
              <Text c="dimmed" mt={8}>
                {headings[view].description}
              </Text>
            </div>
            {view === 'workspace' && (
              <Button
                leftSection={<Plus size={16} />}
                onClick={() => {
                  clearError();
                  rememberFocus();
                  setAddOpen(true);
                }}
              >
                Add a job
              </Button>
            )}
          </div>
          {state.running && (
            <div className="running-banner">
              <Group gap="sm">
                <Loader size="xs" />
                <Text size="sm" role="status">
                  {state.phase}
                </Text>
              </Group>
              <Button
                size="xs"
                variant="white"
                leftSection={<Pause size={14} />}
                onClick={() => void send({ type: 'stop' })}
              >
                Pause workflow
              </Button>
            </div>
          )}
          {!job && !addOpen && <ErrorAlert error={error} dismiss={clearError} />}
          {view === 'workspace' && (
            <Applications
              {...viewProps}
              select={(id) => {
                clearError();
                rememberFocus();
                setSelected(id);
              }}
              settings={() => setView('settings')}
            />
          )}
          <div hidden={view !== 'knowledge'}>
            <Suspense fallback={<Loader aria-label="Loading knowledge editor" />}>
              {visited.has('knowledge') && <Knowledge {...viewProps} />}
            </Suspense>
          </div>
          <div hidden={view !== 'settings'}>
            <Suspense fallback={<Loader aria-label="Loading settings" />}>
              {visited.has('settings') && <SettingsView {...viewProps} />}
            </Suspense>
          </div>
          <Suspense fallback={<Loader aria-label="Loading browser sessions" />}>
            {view === 'browsers' && <BrowserSessions {...viewProps} />}
          </Suspense>
          <footer className="page-footer">
            <LockKeyhole size={12} />
            Your workspace stays on this device. Applications are sent to employers.
          </footer>
        </main>
      </div>
      <Suspense
        fallback={
          <div role="status" className="overlay-loading">
            Opening details…
          </div>
        }
      >
        {addOpen && (
          <AddJob
            send={send}
            busy={busy}
            error={error}
            close={() => {
              setAddOpen(false);
              restoreFocus();
              clearError();
            }}
          />
        )}
        {job && (
          <JobDetail
            key={job.id}
            {...viewProps}
            job={job}
            error={error}
            close={() => {
              setSelected(undefined);
              restoreFocus();
              clearError();
            }}
          />
        )}
      </Suspense>
    </div>
  );
}
