import {
  copyToClipboard,
  createMessageRendererRegistry,
  registerMessageRenderer,
  type TChatMessage,
  type TMessageContent,
  type TMessageContentUnion,
} from '@gravity-ui/aikit';
import { toIsoDate } from '../services/time';
import type { Message, Part } from '../types';
import { Activity, type StepPart } from './activity';

type ActivityContent = TMessageContent<'activity', { parts: StepPart[]; running: boolean }>;
type Content = TMessageContentUnion<ActivityContent>;

// Свой блок ответа в дополнение к штатным.
export const RENDERERS = createMessageRendererRegistry();
registerMessageRenderer<ActivityContent>(RENDERERS, 'activity', {
  component: ({ part }) => <Activity {...part.data} />,
});

function texts(parts: Part[]): string[] {
  return parts.flatMap((p) => (p.type === 'text' && p.text ? [p.text] : []));
}

// Единый конвертер parts → AIKit: используется и для потока, и для истории.
// Во время потока массив может быть с дырами.
function toAssistantContent(parts: Part[], streaming: boolean): Content[] {
  const list = parts.filter(Boolean);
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
      content.push({ type: 'text', data: { text: part.text } });
    } else if (part.type !== 'thinking' || part.text || (streaming && i === list.length - 1)) {
      steps.push(part);
    }
  });
  flush(streaming);
  return content;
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
  if (msg.role === 'user') return { ...base, role: 'user', content: texts(msg.parts).join('\n') };
  const text = texts(msg.parts);
  return {
    ...base,
    role: 'assistant',
    content: toAssistantContent(msg.parts, false),
    // Без текста копировать нечего — кнопки нет.
    actions: text.length > 0 ? [{ actionType: 'copy', onClick: () => void copyToClipboard(text) }] : [],
  } as TChatMessage;
}
