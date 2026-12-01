import { Alert, Badge, Paper, Text, ThemeIcon, Title } from '@mantine/core';
import { CircleAlert } from 'lucide-react';
import type { ReactNode } from 'react';
import type { Job } from '../../shared/contracts';
import { statusInfo } from './workspace';

export function StatusBadge({ status }: { status: Job['status'] }) {
  const info = statusInfo[status];
  return (
    <Badge
      color={info.color}
      c={
        { orange: '#853e08', teal: '#076149', red: '#ab233b', gray: '#455269', violet: '#5134a3' }[
          info.color
        ]
      }
      variant="light"
      radius="sm"
      className="status-badge"
    >
      {info.label}
    </Badge>
  );
}
export function ErrorAlert({ error, dismiss }: { error: string; dismiss?: () => void }) {
  if (!error) return null;
  return (
    <Alert
      color="red"
      icon={<CircleAlert size={18} />}
      title="We couldn’t complete that action"
      role="alert"
      withCloseButton={Boolean(dismiss)}
      onClose={dismiss}
      closeButtonLabel="Dismiss error"
    >
      {error}
    </Alert>
  );
}
export function EmptyState({
  icon,
  title,
  children,
  action,
}: {
  icon: ReactNode;
  title: string;
  children: ReactNode;
  action?: ReactNode;
}) {
  return (
    <div className="empty-state">
      <ThemeIcon size={54} radius="xl" variant="light" color="violet">
        {icon}
      </ThemeIcon>
      <Title order={3} size="lg">
        {title}
      </Title>
      <Text c="dimmed" size="sm" maw={440}>
        {children}
      </Text>
      {action}
    </div>
  );
}
export function Panel({ children, className = '' }: { children: ReactNode; className?: string }) {
  return (
    <Paper withBorder radius="lg" className={`panel ${className}`}>
      {children}
    </Paper>
  );
}
