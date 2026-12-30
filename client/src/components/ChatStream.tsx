import { useEffect, useRef, useState } from 'react';
import { MessageList, useSmartScroll } from '@gravity-ui/aikit';
import type {
  BaseMessageAction,
  TAssistantMessageContent,
  TChatMessage,
  TSubmitData,
} from '@gravity-ui/aikit';
import { Globe, Magnifier } from '@gravity-ui/icons';
import { Icon } from '@gravity-ui/uikit';
import { useChatStore } from '../stores/chatStore';
import { useStreamStore } from '../stores/streamStore';
import type { Message, Part, SearchSource } from '../types';
import { ChatComposer } from './ChatComposer';

function hostOf(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return url;
  }
}

function SourcesList({ sources }: { sources: SearchSource[] }) {
  return (
    <ul className="dx-sources-list">
      {sources.map((s, i) => {
        const host = hostOf(s.url);
        return (
          <li key={`${s.url}-${i}`}>
            <a href={s.url} target="_blank" rel="noopener noreferrer">
              <img
                src={`https://www.google.com/s2/favicons?domain=${host}&sz=32`}
                alt=""
                width={16}
                height={16}
              />
              <span className="dx-sources-list__host">{host}</span>
              <span className="dx-sources-list__title">{s.title}</span>
            </a>
          </li>
        );
      })}
    </ul>
  );
}

// Длинный запрос обрезаем — плашка не должна растягиваться на весь экран.
const QUERY_MAX_LEN = 64;
function truncateQuery(query: string): string {
  return query.length > QUERY_MAX_LEN ? `${query.slice(0, QUERY_MAX_LEN).trimEnd()}…` : query;
}

function buildSearchPart(part: Extract<Part, { type: 'search' }>) {
  const base = {
    toolName: 'Поиск',
    toolIcon: <Icon data={Magnifier} size={16} />,
  };
  const queries = part.queries.join(' · ');
  const header = queries ? truncateQuery(queries) : null;

  if (part.status === 'loading') {
    return {
      type: 'tool' as const,
      data: { ...base, status: 'loading' as const, headerContent: header ?? 'Поиск…' },
    };
  }
  if (part.status === 'error') {
    return {
      type: 'tool' as const,
      data: { ...base, status: 'error' as const, headerContent: header ?? 'Поиск не сработал' },
    };
  }
  return {
    type: 'tool' as const,
    data: {
      ...base,
      status: 'success' as const,
      headerContent:
        header ?? (part.sources.length > 0 ? `${part.sources.length} источников` : 'Источники не найдены'),
      bodyContent: part.sources.length > 0 ? <SourcesList sources={part.sources} /> : null,
    },
  };
}

function buildReadPart(part: Extract<Part, { type: 'read' }>) {
  const host = hostOf(part.url);
  const link = (
    <a className="dx-fetch-link" href={part.url} target="_blank" rel="noopener noreferrer">
      {host}
    </a>
  );
  return {
    type: 'tool' as const,
    data: {
      toolName: 'Чтение',
      toolIcon: <Icon data={Globe} size={16} />,
      status: part.status,
      headerContent: link,
    },
  };
}

function buildThinkingPart(text: string, isLast: boolean) {
  return {
    type: 'thinking' as const,
    data: {
      content: text,
      status: isLast ? ('thinking' as const) : ('thought' as const),
      defaultExpanded: false,
      enabledCopy: true,
    },
  };
}

// Единый конвертер parts → AIKit: используется и для стрима, и для истории.
function partsToAikitContent(parts: Part[], streaming = false): TAssistantMessageContent {
  const list = parts.filter((p): p is Part => Boolean(p));
  const result: TAssistantMessageContent = [];
  for (let i = 0; i < list.length; i++) {
    const p = list[i];
    if (p.type === 'thinking') {
      result.push(buildThinkingPart(p.text, streaming && i === list.length - 1));
    } else if (p.type === 'search') {
      result.push(buildSearchPart(p));
    } else if (p.type === 'read') {
      result.push(buildReadPart(p));
    } else {
      result.push({ type: 'text', data: { text: p.text } });
    }
  }
  return result;
}

function messageText(parts: Part[]): string {
  return parts
    .filter((p): p is Extract<Part, { type: 'text' }> => p.type === 'text')
    .map((p) => p.text)
    .join('\n');
}

// Экшены ответа ассистента: только копирование.
function buildAssistantActions(text: string): BaseMessageAction[] {
  return [{ actionType: 'copy', onClick: () => navigator.clipboard.writeText(text) }];
}

function toAikitMessage(msg: Message): TChatMessage {
  if (msg.role === 'assistant') {
    return {
      role: 'assistant',
      id: String(msg.id),
      timestamp: msg.createdAt,
      content: partsToAikitContent(msg.parts),
      actions: buildAssistantActions(messageText(msg.parts)),
    };
  }
  return {
    role: 'user',
    content: messageText(msg.parts),
    id: String(msg.id),
    timestamp: msg.createdAt,
  };
}

interface Props {
  chatId: number;
  onUserMessage: (content: string) => void;
}

export function ChatStream({ chatId, onUserMessage }: Props) {
  const messages = useChatStore((s) => s.messages);
  const streaming = useStreamStore((s) => s.streaming);
  const parts = useStreamStore((s) => s.parts);
  const startStream = useStreamStore((s) => s.startStream);
  const cancel = useStreamStore((s) => s.cancel);
  const error = useStreamStore((s) => s.error);

  const hasParts = parts.some(Boolean);
  const streamingParts = partsToAikitContent(parts, true);

  // Пока стрим запущен, но ни одного парта ещё нет — не показываем пустой
  // assistant-пузырь. Вместо него aikit нарисует Loader (status='submitted').
  const displayMessages: TChatMessage[] = [
    ...messages.map((m) => toAikitMessage(m)),
    ...(streaming && hasParts
      ? [
          {
            role: 'assistant' as const,
            content: streamingParts,
            id: '__streaming__',
            // Валидный timestamp, иначе aikit (showTimestamp) рендерит
            // «Input date is invalid». Футер всё равно скрыт до hover.
            timestamp: new Date().toISOString(),
          },
        ]
      : []),
  ];

  // Debounce лоадера: показываем 'submitted' только если стрим висит без
  // контента дольше LOADER_DELAY_MS. Ответ обычно приходит быстро, и
  // без задержки лоадер мелькал бы на долю секунды.
  const isWaitingFirstToken = streaming && !hasParts;
  const [showSubmittedLoader, setShowSubmittedLoader] = useState(false);
  useEffect(() => {
    if (!isWaitingFirstToken) {
      setShowSubmittedLoader(false);
      return;
    }
    const t = setTimeout(() => setShowSubmittedLoader(true), 300);
    return () => clearTimeout(t);
  }, [isWaitingFirstToken]);

  // MessageList рисует errorMessage только при status==='error' — иначе ошибка
  // стрима молча теряется (стрим обрывается, а в UI ни лоадера, ни текста).
  const chatStatus = error
    ? 'error'
    : streaming
      ? hasParts
        ? 'streaming'
        : showSubmittedLoader
          ? 'submitted'
          : 'ready'
      : 'ready';

  const handleSend = async (data: TSubmitData) => {
    if (!data.content.trim() || streaming) return;
    onUserMessage(data.content);
    await startStream(chatId, data.content);
  };

  // Повтор после ошибки. User-вопрос уже в истории (и локально, и в БД) —
  // не добавляем его заново, лишь перезапускаем стрим. Бэк распознаёт висячий
  // вопрос и не дублирует его (см. messages.ts, isRetry).
  const handleRetry = async () => {
    if (streaming) return;
    const lastUser = [...messages].reverse().find((m) => m.role === 'user');
    if (!lastUser) return;
    await startStream(chatId, messageText(lastUser.parts));
  };

  const { containerRef } = useSmartScroll<HTMLDivElement>({
    isStreaming: streaming,
    messagesCount: messages.length,
    status: chatStatus,
  });

  // Композер «плавает» над лентой (position: absolute) — его высота меняется,
  // когда textarea растёт под длинный ввод. Снимаем реальную высоту через
  // ResizeObserver и резервируем ровно столько padding-bottom у ленты, чтобы
  // последнее сообщение не уезжало под поле даже на большой простыне.
  const inputRef = useRef<HTMLDivElement>(null);
  const [composerH, setComposerH] = useState(0);
  useEffect(() => {
    const el = inputRef.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setComposerH(el.offsetHeight));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  return (
    <div className="chat-content">
      <div className="chat-messages" ref={containerRef} style={{ paddingBottom: composerH + 8 }}>
        <MessageList
          messages={displayMessages}
          status={chatStatus}
          shouldParseIncompleteMarkdown={streaming}
          showActionsOnHover
          showTimestamp
          errorMessage={
            error ? { text: error.message, variant: 'error' as const } : undefined
          }
          onRetry={error ? handleRetry : undefined}
        />
      </div>
      <div className="chat-fade" style={{ height: composerH + 16 }} />
      <div className="chat-input" ref={inputRef}>
        <ChatComposer
          autoFocus
          onSend={handleSend}
          onCancel={async () => cancel()}
          status={streaming ? 'streaming' : 'ready'}
        />
      </div>
    </div>
  );
}
