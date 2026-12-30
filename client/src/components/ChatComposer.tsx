import { PromptInput } from '@gravity-ui/aikit';
import type { TSubmitData } from '@gravity-ui/aikit';
import type { ChatStatus } from '@gravity-ui/aikit';

interface Props {
  onSend: (data: TSubmitData) => Promise<void>;
  onCancel?: () => Promise<void>;
  status?: ChatStatus;
  placeholder?: string;
  autoFocus?: boolean;
}

export function ChatComposer({ onSend, onCancel, status, placeholder, autoFocus }: Props) {
  return (
    <PromptInput
      view="full"
      onSend={onSend}
      onCancel={onCancel}
      status={status}
      bodyProps={{ placeholder: placeholder ?? 'Напишите сообщение…', autoFocus }}
    />
  );
}
