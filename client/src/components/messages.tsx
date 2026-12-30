import type {
  DefaultMessageAction,
  TAssistantMessage,
  TAssistantMessageContent,
  TChatMessage,
  TMessageContentUnion,
} from '@gravity-ui/aikit';
import { Globe, Magnifier } from '@gravity-ui/icons';
import { Flex, Icon, Link } from '@gravity-ui/uikit';
import type { Message, Part, SearchSource } from '../types';

// Сервер отдаёт время из SQLite — это UTC без пометки о поясе.
export function toIsoDate(date: string): string {
  return date.includes('T') ? date : `${date.replace(' ', 'T')}Z`;
}

export function messageText(parts: Part[]): string {
  return parts.flatMap((p) => (p.type === 'text' ? [p.text] : [])).join('\n');
}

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

function SourcesList({ sources }: { sources: SearchSource[] }) {
  return (
    <Flex direction="column" gap="spacing-1">
      {sources.map((s, i) => (
        <ExternalLink key={`${s.url}-${i}`} href={s.url}>
          {hostOf(s.url)} — {s.title}
        </ExternalLink>
      ))}
    </Flex>
  );
}

// Длинный запрос обрезаем: шапка инструмента в AIKit не умеет многоточие.
const QUERY_MAX_LEN = 48;

function searchHeader({ status, queries, sources }: Extract<Part, { type: 'search' }>): string {
  const query = queries.join(' · ');
  if (query.length > QUERY_MAX_LEN) return `${query.slice(0, QUERY_MAX_LEN).trimEnd()}…`;
  if (query) return query;
  if (status === 'loading') return 'Поиск…';
  if (status === 'error') return 'Поиск не сработал';
  return sources.length > 0 ? `Источников: ${sources.length}` : 'Источники не найдены';
}

function toContent(part: Part, thinkingNow: boolean): TMessageContentUnion {
  switch (part.type) {
    case 'thinking':
      return {
        type: 'thinking',
        data: {
          content: part.text,
          status: thinkingNow ? 'thinking' : 'thought',
          defaultExpanded: false,
          enabledCopy: true,
        },
      };
    case 'search':
      return {
        type: 'tool',
        data: {
          toolName: 'Поиск',
          toolIcon: <Icon data={Magnifier} />,
          status: part.status,
          headerContent: searchHeader(part),
          bodyContent: part.sources.length > 0 ? <SourcesList sources={part.sources} /> : null,
        },
      };
    case 'read':
      return {
        type: 'tool',
        data: {
          toolName: 'Чтение',
          toolIcon: <Icon data={Globe} />,
          status: part.status,
          headerContent: <ExternalLink href={part.url}>{hostOf(part.url)}</ExternalLink>,
        },
      };
    case 'text':
      return { type: 'text', data: { text: part.text } };
  }
}

// Единый конвертер parts → AIKit: используется и для потока, и для истории.
// Во время потока массив может быть с дырами.
export function toAssistantContent(parts: Part[], streaming = false): TAssistantMessageContent {
  const list = parts.filter(Boolean);
  return list.map((part, i) => toContent(part, streaming && i === list.length - 1));
}

export function toAikitMessage(msg: Message): TChatMessage {
  const base = { id: String(msg.id), timestamp: toIsoDate(msg.createdAt) };
  return msg.role === 'assistant'
    ? { ...base, role: 'assistant', content: toAssistantContent(msg.parts) }
    : { ...base, role: 'user', content: messageText(msg.parts) };
}

function contentText(content: TAssistantMessage['content']): string {
  if (typeof content === 'string') return content;
  return [content]
    .flat()
    .flatMap((c) => (c.type === 'text' ? [c.data.text] : []))
    .join('\n');
}

export const ASSISTANT_ACTIONS: DefaultMessageAction<TAssistantMessage>[] = [
  { type: 'copy', onClick: (m) => void navigator.clipboard.writeText(contentText(m.content)) },
];
