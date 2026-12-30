import { useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import { useLocation, useMatch, useNavigate } from 'react-router-dom';
import { ChatContainer } from '@gravity-ui/aikit';
import type { ChatType, TChatMessage } from '@gravity-ui/aikit';
import { ArrowRightFromSquare, Person } from '@gravity-ui/icons';
import { Icon } from '@gravity-ui/uikit';
import { toaster } from '@gravity-ui/uikit/toaster-singleton';
import { Logo } from '../components/Logo';
import {
  ASSISTANT_ACTIONS,
  toAikitMessage,
  toAssistantContent,
  toIsoDate,
} from '../components/messages';
import { useConversation } from '../hooks/useConversation';
import { api } from '../services/api';
import { useAuthStore } from '../stores/authStore';
import type { Chat } from '../types';

const WELCOME = {
  image: <Logo size="xl" />,
  title: 'Чем могу помочь?',
  description: 'Ищу в интернете, отвечаю и показываю источники',
  suggestions: [
    { id: 'news', title: 'Что нового в мире ИИ за неделю?' },
    { id: 'weather', title: 'Какая погода в Казани на выходных?' },
    { id: 'compare', title: 'Сравни Node.js и Bun по свежим тестам' },
    { id: 'release', title: 'Что вышло в последней версии React?' },
  ],
  layout: 'list' as const,
  wrapText: true,
  alignment: { image: 'center' as const, title: 'center' as const, description: 'center' as const },
};

// Порог, с которого ChatContainer показывает историю боковой панелью.
const MOBILE_QUERY = '(max-width: 719px)';

function useIsMobile(): boolean {
  return useSyncExternalStore(
    (notify) => {
      const media = window.matchMedia(MOBILE_QUERY);
      media.addEventListener('change', notify);
      return () => media.removeEventListener('change', notify);
    },
    () => window.matchMedia(MOBILE_QUERY).matches,
  );
}

function toast(title: string) {
  toaster.add({ name: title, title, theme: 'danger' });
}

export function ChatPage() {
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const chatParam = useMatch('/chat/:chatId')?.params.chatId;
  // null — новый чат, undefined — такого адреса нет.
  const routeId =
    pathname === '/' ? null : /^\d+$/.test(chatParam ?? '') ? Number(chatParam) : undefined;

  const email = useAuthStore((s) => s.user?.email ?? '');
  const logout = useAuthStore((s) => s.logout);
  const isMobile = useIsMobile();
  const [chats, setChats] = useState<Chat[]>([]);

  const refreshChats = () => {
    api
      .get<Chat[]>('/api/chats')
      .then(setChats)
      .catch(() => toast('Не удалось загрузить историю'));
  };

  const goHome = (message?: string) => {
    if (message) toast(message);
    navigate('/', { replace: true });
  };

  const { state, open, send, stop } = useConversation({
    onCreated: (chat) => {
      setChats((list) => [chat, ...list]);
      navigate(`/chat/${chat.id}`);
    },
    onReplyEnd: refreshChats,
    onNotFound: () => goHome('Чат не найден'),
  });

  useEffect(() => {
    if (routeId === undefined) {
      goHome(chatParam ? 'Чат не найден' : undefined);
      return;
    }
    open(routeId);
    refreshChats();
  }, [pathname]);

  const history = useMemo(() => state.messages.map(toAikitMessage), [state.messages]);
  const messages: TChatMessage[] = state.reply?.parts.some(Boolean)
    ? [
        ...history,
        {
          id: 'reply',
          role: 'assistant',
          content: toAssistantContent(state.reply.parts, true),
          timestamp: state.reply.startedAt,
        },
      ]
    : history;

  const status = state.reply
    ? state.reply.parts.some(Boolean)
      ? 'streaming'
      : 'streaming_loading'
    : state.error
      ? 'error'
      : 'ready';

  // История группируется по дню последнего сообщения.
  const historyChats: ChatType[] = chats.map((c) => ({
    id: String(c.id),
    name: c.title,
    createTime: toIsoDate(c.updatedAt),
  }));
  const title = chats.find((c) => c.id === state.chatId)?.title;
  const activeChat: ChatType | null =
    state.chatId === null
      ? null
      : { id: String(state.chatId), name: title ?? '', createTime: null };

  const sendMessage = async (content: string) => {
    try {
      return (await send(content)) ? undefined : false;
    } catch (err) {
      toast('Не удалось создать чат');
      throw err;
    }
  };

  const renameChat = async (chatId: string, name: string) => {
    const updated = await api.patch<Chat>(`/api/chats/${chatId}`, { title: name });
    setChats((list) => list.map((c) => (c.id === updated.id ? updated : c)));
  };

  const deleteChat = async (chat: ChatType) => {
    const id = Number(chat.id);
    if (id === state.chatId) stop();
    try {
      await api.delete(`/api/chats/${id}`);
    } catch (err) {
      toast('Не удалось удалить чат');
      throw err;
    }
    setChats((list) => list.filter((c) => c.id !== id));
    if (id === routeId) goHome();
  };

  return (
    <ChatContainer
      className="dx-chat"
      isMobile={isMobile}
      chats={historyChats}
      activeChat={activeChat}
      messages={messages}
      status={status}
      error={state.error ? new Error(state.error.text) : null}
      onRetry={state.error?.retry}
      onSendMessage={(data) => sendMessage(data.content)}
      onCancel={async () => stop()}
      onSelectChat={(chat) => {
        if (Number(chat.id) !== routeId) navigate(`/chat/${chat.id}`);
      }}
      onCreateChat={() => {
        if (routeId !== null) navigate('/');
      }}
      onDeleteChat={deleteChat}
      historyLayout="adaptive"
      historySidebarResize
      historyProps={{
        confirmDeleteOnMobile: true,
        rename: {
          validateName: (name) => (name.length > 200 ? 'Не длиннее 200 символов' : undefined),
          onRename: renameChat,
        },
      }}
      headerProps={{
        title: title ?? 'Dexity',
        icon: <Logo size="s" />,
        menuItems: [
          {
            id: 'email',
            label: email,
            icon: <Icon data={Person} />,
            disabled: true,
            onClick: () => {},
          },
          {
            id: 'logout',
            label: 'Выйти',
            icon: <Icon data={ArrowRightFromSquare} />,
            onClick: () => void logout().catch(() => toast('Не удалось выйти, попробуйте ещё раз')),
          },
        ],
      }}
      welcomeConfig={WELCOME}
      preserveDrafts
      showActionsOnHover={!isMobile}
      shouldParseIncompleteMarkdown={status === 'streaming'}
      openMarkdownLinksInNewTab
      messageListConfig={{ showTimestamp: true, assistantActions: ASSISTANT_ACTIONS }}
      promptInputProps={{ bodyProps: { autoFocus: !isMobile } }}
    />
  );
}
