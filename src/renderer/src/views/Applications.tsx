import {
  Badge,
  Button,
  Group,
  Progress,
  SegmentedControl,
  Select,
  Text,
  TextInput,
  Title,
} from '@mantine/core';
import {
  ArrowRight,
  BriefcaseBusiness,
  CheckCheck,
  ChevronRight,
  CircleHelp,
  FileCheck2,
  Globe2,
  ListFilter,
  Play,
  Search,
  ShieldCheck,
  Sparkles,
  X,
} from 'lucide-react';
import { useState } from 'react';
import { canRefreshDescription, descriptionIssue } from '../../../shared/descriptions';
import { EmptyState, Panel, StatusBadge } from '../ui';
import { attentionStatuses, statusInfo, type ViewProps } from '../workspace';

export function Applications({
  state,
  send,
  busy,
  select,
  settings,
}: ViewProps & { select: (id: string) => void; settings: () => void }) {
  const [filter, setFilter] = useState('all');
  const [search, setSearch] = useState('');
  const [sort, setSort] = useState<string | null>('newest');
  const counts = {
    review: state.jobs.filter((job) => job.status === 'review').length,
    attention: state.jobs.filter((job) =>
      ['needs_input', 'uncertain', 'failed'].includes(job.status),
    ).length,
    submitted: state.jobs.filter((job) => job.status === 'submitted').length,
  };
  const filtered = state.jobs
    .filter(
      (job) =>
        (filter === 'all' ||
          job.status === filter ||
          (filter === 'attention' &&
            attentionStatuses.includes(job.status) &&
            job.status !== 'review')) &&
        `${job.title} ${job.company}`.toLowerCase().includes(search.trim().toLowerCase()),
    )
    .sort((a, b) =>
      sort === 'company'
        ? a.company.localeCompare(b.company)
        : sort === 'oldest'
          ? a.createdAt.localeCompare(b.createdAt)
          : b.createdAt.localeCompare(a.createdAt),
    );
  const blocked = state.running || busy;
  const used = state.submissionUsage.confirmed + state.submissionUsage.reserved;
  return (
    <div className="applications-view">
      <div className="metrics-grid">
        {[
          {
            label: 'In your workspace',
            value: state.jobs.length,
            hint: 'Collected opportunities',
            icon: BriefcaseBusiness,
            color: 'neutral',
          },
          {
            label: 'Ready for review',
            value: counts.review,
            hint: 'Resumes awaiting approval',
            icon: FileCheck2,
            color: 'purple',
          },
          {
            label: 'Need your input',
            value: counts.attention,
            hint: 'Questions or verification',
            icon: CircleHelp,
            color: 'amber',
          },
          {
            label: 'Submitted',
            value: counts.submitted,
            hint: 'Confirmed applications',
            icon: CheckCheck,
            color: 'green',
          },
        ].map(({ label, value, hint, icon: Icon, color }) => (
          <Panel key={label} className={`metric ${color}`}>
            <div className="metric-top">
              <Text size="sm" fw={500}>
                {label}
              </Text>
              <span className="metric-icon">
                <Icon size={18} />
              </span>
            </div>
            <strong className="metric-value">{value.toString().padStart(2, '0')}</strong>
            <Text size="xs" c="dimmed">
              {hint}
            </Text>
          </Panel>
        ))}
      </div>
      <section
        className={`workflow-card ${state.jobs.length ? 'compact' : ''}`}
        aria-label="Application workflow"
      >
        <div className="workflow-intro">
          <div className="eyebrow">YOUR NEXT BATCH</div>
          <Title order={2} size="h3">
            Good opportunities deserve
            <br className="wide-only" /> a thoughtful application.
          </Title>
          <Text size="sm" c="dimmed" mt={8}>
            Discover up to {state.settings.batchSize} roles, prepare your documents,
            <br className="wide-only" /> and review before applying.
          </Text>
          <Button
            className="start-batch"
            disabled={blocked}
            leftSection={<Play size={15} />}
            rightSection={<ArrowRight size={15} />}
            onClick={() => void send({ type: 'run', mode: 'batch' })}
          >
            Start batch
          </Button>
        </div>
        <div className="workflow-stages">
          {[
            { n: '01', title: 'Discover', detail: 'Find roles on employer websites', icon: Search },
            {
              n: '02',
              title: 'Tailor & review',
              detail: 'Approve your role-specific resume',
              icon: FileCheck2,
            },
            {
              n: '03',
              title: 'Apply',
              detail: state.settings.autoSubmit
                ? 'Submit approved applications'
                : 'Review before the final submission',
              icon: ArrowRight,
            },
          ].map(({ n, title, detail, icon: Icon }) => (
            <div className="workflow-stage" key={n}>
              <span className="stage-icon">
                <Icon size={18} />
              </span>
              <div>
                <strong>{title}</strong>
                <span>{detail}</span>
              </div>
              <span className="stage-number">{n}</span>
            </div>
          ))}
        </div>
        <div className="workflow-footnote">
          <ShieldCheck size={14} />
          Resume approval required · Pauses for missing facts and verification
        </div>
      </section>
      <div className="workspace-columns">
        <section className="opportunities" aria-labelledby="opportunities-title">
          <div className="section-heading">
            <div>
              <Group gap={9}>
                <Title id="opportunities-title" order={2} size="h3">
                  Opportunities
                </Title>
                <Badge color="gray" variant="light">
                  {state.jobs.length}
                </Badge>
              </Group>
              <Text size="sm" c="dimmed" mt={4}>
                A clear next step for every application.
              </Text>
            </div>
          </div>
          <div className="list-controls">
            <SegmentedControl
              aria-label="Filter opportunities"
              value={filter}
              onChange={setFilter}
              data={[
                { label: 'All jobs', value: 'all' },
                { label: 'To review', value: 'review' },
                { label: 'Needs input', value: 'attention' },
                { label: 'Submitted', value: 'submitted' },
              ]}
            />
            <div className="list-search">
              <TextInput
                aria-label="Search jobs"
                placeholder="Search role or company"
                leftSection={<Search size={15} />}
                value={search}
                onChange={(event) => setSearch(event.currentTarget.value)}
                rightSection={
                  search ? (
                    <button
                      type="button"
                      className="clear-search"
                      aria-label="Clear search"
                      onClick={() => setSearch('')}
                    >
                      <X size={14} />
                    </button>
                  ) : undefined
                }
              />
              <Select
                aria-label="Sort opportunities"
                value={sort}
                onChange={setSort}
                allowDeselect={false}
                data={[
                  { value: 'newest', label: 'Newest first' },
                  { value: 'oldest', label: 'Oldest first' },
                  { value: 'company', label: 'Company A–Z' },
                ]}
              />
            </div>
          </div>
          {state.jobs.length === 0 ? (
            <EmptyState
              icon={<BriefcaseBusiness size={25} />}
              title="Make room for your next opportunity"
              action={
                <Group justify="center">
                  <Button
                    variant="default"
                    disabled={blocked}
                    leftSection={<Globe2 size={15} />}
                    onClick={() =>
                      void send({ type: 'browser', session: 'discovery', action: 'login' })
                    }
                  >
                    {state.linkedInSession ? 'Open LinkedIn' : 'Sign in to LinkedIn'}
                  </Button>
                  <Button variant="subtle" onClick={settings}>
                    Check setup <ArrowRight size={14} />
                  </Button>
                </Group>
              }
            >
              {state.linkedInSession
                ? 'Your LinkedIn session is saved. Add a job directly or start a batch.'
                : 'Add a job directly, or sign in and start a batch.'}{' '}
              Your applications and their next steps will appear here.
            </EmptyState>
          ) : filtered.length === 0 ? (
            <EmptyState
              icon={<ListFilter size={24} />}
              title="No matching opportunities"
              action={
                <Button
                  variant="subtle"
                  onClick={() => {
                    setFilter('all');
                    setSearch('');
                  }}
                >
                  Clear filters
                </Button>
              }
            >
              Try another role or company, or clear your filters to see all jobs.
            </EmptyState>
          ) : (
            <>
              <div className="job-list-head" aria-hidden="true">
                <span>ROLE & COMPANY</span>
                <span>STATUS / NEXT STEP</span>
                <span>ADDED</span>
                <span />
              </div>
              <ul className="job-list" aria-label="Opportunities">
                {filtered.map((job) => (
                  <li key={job.id}>
                    <button
                      type="button"
                      className="job-row"
                      onClick={() => select(job.id)}
                      aria-label={`${job.title}, ${job.company}, ${statusInfo[job.status].label}`}
                    >
                      <div className="job-identity">
                        <span className="company-avatar">
                          {job.company.slice(0, 2).toUpperCase()}
                        </span>
                        <div>
                          <strong>{job.title}</strong>
                          <span>{job.company}</span>
                        </div>
                      </div>
                      <div className="job-next">
                        <StatusBadge status={job.status} />
                        <small>{statusInfo[job.status].next}</small>
                      </div>
                      <time dateTime={job.createdAt}>
                        {new Date(job.createdAt).toLocaleDateString(undefined, {
                          month: 'short',
                          day: 'numeric',
                        })}
                      </time>
                      <ChevronRight size={16} />
                    </button>
                  </li>
                ))}
              </ul>
              <Text size="xs" c="dimmed" className="list-count" role="status">
                Showing {filtered.length} of {state.jobs.length} opportunities
              </Text>
            </>
          )}
          <div className="queue-actions">
            <Button
              size="xs"
              variant="default"
              disabled={
                blocked ||
                !state.jobs.some(
                  (job) => canRefreshDescription(job) && descriptionIssue(job.description),
                )
              }
              onClick={() => void send({ type: 'run', mode: 'refresh' })}
            >
              Refresh missing descriptions
            </Button>
            <Button
              size="xs"
              variant="default"
              leftSection={<Search size={14} />}
              disabled={blocked}
              onClick={() => void send({ type: 'run', mode: 'discover' })}
            >
              Discover jobs
            </Button>
            <Button
              size="xs"
              variant="default"
              leftSection={<Sparkles size={14} />}
              disabled={blocked || !state.jobs.some((job) => job.status === 'discovered')}
              onClick={() => void send({ type: 'run', mode: 'prepare' })}
            >
              Prepare resumes
            </Button>
            <Button
              size="xs"
              variant="light"
              leftSection={<Play size={14} />}
              disabled={blocked || !state.jobs.some((job) => job.status === 'ready')}
              onClick={() => void send({ type: 'run', mode: 'apply' })}
            >
              Apply to approved jobs
            </Button>
          </div>
        </section>
        <aside className="activity-column">
          <Panel>
            <div className="section-heading">
              <Title order={2} size="h4">
                Today’s pace
              </Title>
              <ShieldCheck size={17} />
            </div>
            <div className="daily-value">
              {used}
              <span> / {state.settings.dailyLimit}</span>
            </div>
            <Progress
              aria-label="Daily submission usage"
              value={Math.min(100, (used / state.settings.dailyLimit) * 100)}
              size={6}
              radius="xl"
            />
            <Text size="xs" c="dimmed" mt="sm">
              {state.submissionUsage.confirmed} confirmed · {state.submissionUsage.reserved}{' '}
              reserved
            </Text>
            <Text size="xs" c="dimmed" mt="md">
              Reservations include submissions awaiting confirmation.
            </Text>
          </Panel>
          <Panel>
            <Title order={2} size="h4" mb="lg">
              Recent activity
            </Title>
            {state.events.length === 0 ? (
              <div className="activity-empty">
                <span className="event-dot" />
                <Text size="sm" c="dimmed">
                  You’re all caught up. Your workflow history will appear here.
                </Text>
              </div>
            ) : (
              <ol className="activity-list">
                {state.events.slice(0, 6).map((event) => (
                  <li key={event.id}>
                    <span className={`event-dot ${event.level}`} />
                    <div>
                      <Text size="sm">{event.message}</Text>
                      <time dateTime={event.at}>
                        {new Date(event.at).toLocaleString(undefined, {
                          month: 'short',
                          day: 'numeric',
                          hour: '2-digit',
                          minute: '2-digit',
                        })}
                      </time>
                    </div>
                  </li>
                ))}
              </ol>
            )}
          </Panel>
        </aside>
      </div>
    </div>
  );
}
