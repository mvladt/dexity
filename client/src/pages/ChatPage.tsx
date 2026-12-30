import { useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import { useLocation, useMatch, useNavigate } from 'react-router-dom';
import { ChatContainer } from '@gravity-ui/aikit';
import type { ChatType, TChatMessage } from '@gravity-ui/aikit';
import '@gravity-ui/aikit/styles';
import './ChatPage.css';
import { ArrowRightFromSquare, ChartColumn, Person } from '@gravity-ui/icons';
import { Dialog, Icon, Text } from '@gravity-ui/uikit';
import { toaster } from '@gravity-ui/uikit/toaster-singleton';
import { Logo } from '../components/Logo';
import { RENDERERS, toAikitMessage, toReplyMessage } from '../components/messages';
import { useConversation } from '../hooks/useConversation';
import { api } from '../services/api';
import { formatResetTime, toIsoDate } from '../services/time';
import type { Chat, UsageInfo } from '../types';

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

function watchMobile(notify: () => void) {
  const media = window.matchMedia(MOBILE_QUERY);
  media.addEventListener('change', notify);
  return () => media.removeEventListener('change', notify);
}

function toast(title: string) {
  toaster.add({ name: title, title, theme: 'danger' });
}

// Отказ в приёме вопроса висит, пока его не закроют или не отправят следующий.
const REJECTED_TOAST = 'rejected';

function usageLabel({ plan, percent, resetAt }: UsageInfo): string {
  const label = `${plan === 'pro' ? 'Pro' : 'Free'} · использовано ${percent}%`;
  return resetAt ? `${label}, сброс ${formatResetTime(resetAt)}` : label;
}

// Пока идёт ответ, Enter не должен его останавливать: AIKit отправляет по нему «Стоп».
function holdEnter(event: React.KeyboardEvent) {
  if (event.key === 'Enter' && !event.shiftKey && !event.ctrlKey && !event.metaKey) {
    event.preventDefault();
  }
}

export default function ChatPage({ email }: { email: string }) {
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const chatParam = useMatch('/chat/:chatId')?.params.chatId;
  // null — новый чат, undefined — такого адреса нет.
  const routeId =
    pathname === '/' ? null : /^\d+$/.test(chatParam ?? '') ? Number(chatParam) : undefined;

  const isMobile = useSyncExternalStore(watchMobile, () => window.matchMedia(MOBILE_QUERY).matches);
  const [chats, setChats] = useState<Chat[]>([]);
  const [usage, setUsage] = useState<UsageInfo>();
  const [confirm, setConfirm] = useState<{
    open: boolean;
    name: string;
    answer: (ok: boolean) => void;
  }>({ open: false, name: '', answer: () => {} });

  const refresh = () => {
    api
      .get<Chat[]>('/api/chats')
      .then(setChats)
      .catch(() => toast('Не удалось загрузить историю'));
    // Расход — только строка в меню: ошибку не показываем.
    api
      .get<UsageInfo>('/api/usage')
      .then(setUsage)
      .catch(() => {});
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
    onReplyEnd: refresh,
    onNotFound: () => goHome('Чат не найден'),
    onRejected: (title, emptyChatId) => {
      toaster.add({ name: REJECTED_TOAST, title, theme: 'danger', autoHiding: false });
      if (emptyChatId === null) return refresh();
      // Пустой чат в истории не оставляем.
      setChats((list) => list.filter((c) => c.id !== emptyChatId));
      if (window.location.pathname === `/chat/${emptyChatId}`) {
        goHome();
        // Быстрый отказ приходит раньше, чем отрисуется /chat/:id: для эффекта адрес
        // не изменится, поэтому чат закрываем сами.
        open(null);
      }
      void api.delete(`/api/chats/${emptyChatId}`).finally(refresh);
    },
  });

  useEffect(() => {
    if (routeId === undefined) {
      goHome(chatParam ? 'Чат не найден' : undefined);
      return;
    }
    open(routeId);
    refresh();
  }, [pathname]);

  const history = useMemo(() => state.messages.map(toAikitMessage), [state.messages]);
  const messages: TChatMessage[] = state.reply?.parts.some(Boolean)
    ? [...history, toReplyMessage(state.reply.parts, state.reply.startedAt)]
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
    toaster.remove(REJECTED_TOAST);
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

  const confirmDelete = (name: string) =>
    new Promise<boolean>((resolve) => {
      const answer = (ok: boolean) => {
        setConfirm((c) => ({ ...c, open: false }));
        resolve(ok);
      };
      setConfirm({ open: true, name, answer });
    });

  const deleteChat = async (chat: ChatType) => {
    // На телефоне AIKit спрашивает подтверждение сам. Отказ — это исключение:
    // иначе список уберёт строку, как будто чат удалён.
    if (!isMobile && !(await confirmDelete(chat.name))) throw new Error('Удаление отменено');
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

  const logout = async () => {
    try {
      await api.post('/api/auth/logout', {});
      window.location.href = '/login';
    } catch {
      toast('Не удалось выйти, попробуйте ещё раз');
    }
  };

  const info = (id: string, label: string, icon: typeof Person) => ({
    id,
    label,
    icon: <Icon data={icon} />,
    disabled: true,
    onClick: () => {},
  });

  return (
    <>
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
            info('email', email, Person),
            ...(usage ? [info('usage', usageLabel(usage), ChartColumn)] : []),
            {
              id: 'logout',
              label: 'Выйти',
              icon: <Icon data={ArrowRightFromSquare} />,
              onClick: () => void logout(),
            },
          ],
        }}
        welcomeConfig={WELCOME}
        preserveDrafts
        showActionsOnHover={!isMobile}
        shouldParseIncompleteMarkdown={status === 'streaming'}
        openMarkdownLinksInNewTab
        messageListConfig={{ showTimestamp: true, messageRendererRegistry: RENDERERS }}
        promptInputProps={{
          bodyProps: {
            autoFocus: !isMobile,
            controlProps: { onKeyDownCapture: state.reply ? holdEnter : undefined },
          },
        }}
      />
      <Dialog
        open={confirm.open}
        onOpenChange={(open) => !open && confirm.answer(false)}
        maxWidth="s"
        fullWidth
        initialFocus="cancel"
      >
        <Dialog.Header caption="Удалить чат?" />
        <Dialog.Body>
          <Text variant="body-2" wordBreak="break-word">
            «{confirm.name}» и все сообщения в нём будут удалены без возможности восстановления.
          </Text>
        </Dialog.Body>
        <Dialog.Footer
          preset="danger"
          textButtonApply="Удалить"
          textButtonCancel="Отмена"
          onClickButtonApply={() => confirm.answer(true)}
          onClickButtonCancel={() => confirm.answer(false)}
        />
      </Dialog>
    </>
  );
}
