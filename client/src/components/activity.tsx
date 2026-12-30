import { ActivityList, type ActivityStep } from '@gravity-ui/aikit';
import { Globe, Magnifier } from '@gravity-ui/icons';
import { Disclosure, Flex, Icon, Link, Text } from '@gravity-ui/uikit';
import type { Part } from '../types';

export type StepPart = Exclude<Part, { type: 'text' }>;

const TITLES = { thinking: 'Размышление', search: 'Поиск в интернете', read: 'Чтение страницы' };

const STEP_TYPES = {
  search: { icon: <Icon data={Magnifier} size={16} /> },
  read: { icon: <Icon data={Globe} size={16} /> },
};

function hostOf(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return url;
  }
}

function ExternalLink({ href, children }: { href: string; children: React.ReactNode }) {
  return (
    <Link href={href} target="_blank" rel="noopener noreferrer">
      {children}
    </Link>
  );
}

function PageLink({ url, title }: { url: string; title: string }) {
  return (
    <Text ellipsis title={title || url}>
      <ExternalLink href={url}>{title ? `${hostOf(url)} — ${title}` : hostOf(url)}</ExternalLink>
    </Text>
  );
}

function isLoading(part: StepPart): boolean {
  return part.type !== 'thinking' && part.status === 'loading';
}

// Что происходит прямо сейчас: вызовы могут идти параллельно, берём незаконченный.
function currentAction(parts: StepPart[]): string {
  const part = [...parts].reverse().find(isLoading) ?? parts[parts.length - 1];
  if (part.type === 'search') return `Ищет: ${part.queries.join(', ') || '…'}`;
  if (part.type === 'read') return `Читает: ${hostOf(part.url)}`;
  return 'Думает';
}

function summary(parts: StepPart[]): string {
  const searches = parts.filter((p) => p.type === 'search').length;
  const pages = parts.filter((p) => p.type === 'read' && p.status === 'success').length;
  return [searches && `Поисков: ${searches}`, pages && `страниц прочитано: ${pages}`]
    .filter(Boolean)
    .join(' · ');
}

function StepContent({ part }: { part: StepPart }) {
  if (part.type === 'thinking') {
    return (
      <Text color="secondary" whiteSpace="break-spaces">
        {part.text}
      </Text>
    );
  }
  if (part.type === 'read') {
    return (
      <Text ellipsis>
        <ExternalLink href={part.url}>{part.title || part.url}</ExternalLink>
      </Text>
    );
  }
  return (
    <Flex direction="column" gap="spacing-1" minWidth="0">
      {part.queries.map((query, i) => (
        <Text key={i} color="secondary">
          «{query}»
        </Text>
      ))}
      {part.sources.length > 0 && (
        <Disclosure summary={`Найдено: ${part.sources.length}`}>
          <Flex direction="column" gap="spacing-1" paddingBlockStart="spacing-1">
            {part.sources.map((source, i) => (
              <PageLink key={i} url={source.url} title={source.title} />
            ))}
          </Flex>
        </Disclosure>
      )}
    </Flex>
  );
}

function stepStatus(part: StepPart, running: boolean): ActivityStep['status'] {
  if (part.type === 'thinking') return running ? 'thinking' : 'thought';
  if (part.status === 'error') return 'error';
  if (part.status === 'loading') return running ? 'thinking' : 'cancelled';
  return 'thought';
}

// Подряд идущие размышления, поиски и чтения — один свёрнутый список.
export function Activity({ parts, running }: { parts: StepPart[]; running: boolean }) {
  const steps: ActivityStep[] = parts.map((part, i) => ({
    id: String(i),
    type: part.type,
    title: TITLES[part.type],
    // Размышление идёт, только пока за ним ничего не появилось.
    status: stepStatus(part, running && (part.type !== 'thinking' || i === parts.length - 1)),
  }));
  const counts = summary(parts);

  return (
    <ActivityList
      steps={steps}
      stepTypes={STEP_TYPES}
      status={running ? 'thinking' : 'thought'}
      activeStepLabel={running ? currentAction(parts) : undefined}
      renderSummary={() => counts || (running ? '' : 'Размышления')}
      renderStepContent={(step) => <StepContent part={parts[Number(step.id)]} />}
    />
  );
}
