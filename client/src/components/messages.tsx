import {
  createMessageRendererRegistry,
  registerMessageRenderer,
  type TChatMessage,
  type TMessageContent,
  type TMessageContentUnion,
} from '@gravity-ui/aikit';
import { citedSources, insertCitations, type Source } from '../services/citations';
import { toIsoDate } from '../services/time';
import type { Message, Part } from '../types';
import { Activity, type StepPart } from './activity';
import { Sources } from './sources';

type ActivityContent = TMessageContent<'activity', { parts: StepPart[]; running: boolean }>;
type SourcesContent = TMessageContent<'sources', { sources: Source[] }>;
type Content = TMessageContentUnion<ActivityContent | SourcesContent>;

// Свои блоки ответа в дополнение к штатным.
export const RENDERERS = createMessageRendererRegistry();
registerMessageRenderer<ActivityContent>(RENDERERS, 'activity', {
  component: ({ part }) => <Activity {...part.data} />,
});
registerMessageRenderer<SourcesContent>(RENDERERS, 'sources', {
  component: ({ part }) => <Sources sources={part.data.sources} />,
});

export function messageText(parts: Part[]): string {
  return parts.flatMap((p) => (p.type === 'text' ? [p.text] : [])).join('\n');
}

// Единый конвертер parts → AIKit: используется и для потока, и для истории.
// Во время потока массив может быть с дырами.
function toAssistantContent(parts: Part[], streaming: boolean): Content[] {
  const list = parts.filter(Boolean);
  const sources = citedSources(list);
  const content: Content[] = [];
  let steps: StepPart[] = [];
  const flush = (running: boolean) => {
    if (steps.length > 0) content.push({ type: 'activity', data: { parts: steps, running } });
    steps = [];
  };

  list.forEach((part, i) => {
    if (part.type === 'text') {
      if (!part.text) return;
      flush(false);
      const text = insertCitations(
        part.text,
        part.citations,
        sources,
        ({ n, url }) => `[\\[${n}\\]](${url})`,
      );
      content.push({ type: 'text', data: { text } });
    } else if (part.type !== 'thinking' || part.text || (streaming && i === list.length - 1)) {
      steps.push(part);
    }
  });
  flush(streaming);

  if (!streaming && sources.length > 0) content.push({ type: 'sources', data: { sources } });
  return content;
}

// Для буфера обмена: текст с номерами и список источников.
function copyText(parts: Part[]): string {
  const sources = citedSources(parts);
  const text = parts
    .flatMap((p) =>
      p.type === 'text' && p.text
        ? [insertCitations(p.text, p.citations, sources, ({ n }) => `[${n}]`)]
        : [],
    )
    .join('\n\n');
  if (sources.length === 0) return text;
  const list = sources.map((s) => `[${s.n}] ${s.title ? `${s.title} — ` : ''}${s.url}`);
  return `${text}\n\nИсточники:\n${list.join('\n')}`;
}

export function toReplyMessage(parts: Part[], startedAt: string): TChatMessage {
  return {
    id: 'reply',
    role: 'assistant',
    content: toAssistantContent(parts, true),
    timestamp: startedAt,
  } as TChatMessage;
}

export function toAikitMessage(msg: Message): TChatMessage {
  const base = { id: String(msg.id), timestamp: toIsoDate(msg.createdAt) };
  if (msg.role === 'user') return { ...base, role: 'user', content: messageText(msg.parts) };
  return {
    ...base,
    role: 'assistant',
    content: toAssistantContent(msg.parts, false),
    // Без текста копировать нечего — кнопки нет.
    actions: messageText(msg.parts)
      ? [{ actionType: 'copy', onClick: () => void navigator.clipboard.writeText(copyText(msg.parts)) }]
      : [],
  } as TChatMessage;
}
