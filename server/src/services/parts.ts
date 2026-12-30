import type { Part } from '../../../shared/types.js';

export interface DeepSeekItem {
  type: string;
  [key: string]: any;
}

/** DeepSeek добавляет к URL поисковых источников и цитат якорь вида #1. */
export function cleanUrl(url: string): string {
  return url.replace(/#\d+$/, '');
}

function itemStatus(item: DeepSeekItem): 'loading' | 'success' | 'error' {
  if (item.error || item.status === 'failed') return 'error';
  if (item.status === 'in_progress' || item.status === 'queued') return 'loading';
  return 'success';
}

export function reasoningText(item: DeepSeekItem): string {
  return (item.content ?? [])
    .filter((c: any) => c?.type === 'reasoning_text')
    .map((c: any) => c.text ?? '')
    .join('');
}

export function messageText(item: DeepSeekItem): string {
  return (item.content ?? [])
    .filter((c: any) => c?.type === 'output_text')
    .map((c: any) => c.text ?? '')
    .join('');
}

export function messageAnnotations(item: DeepSeekItem): any[] {
  return (item.content ?? [])
    .filter((c: any) => c?.type === 'output_text')
    .flatMap((c: any) => (Array.isArray(c.annotations) ? c.annotations : []));
}

/**
 * Единственный преобразователь элемента output DeepSeek в Part.
 * Используется и при стриминге, и при отдаче истории.
 */
export function itemToPart(item: DeepSeekItem): Part | null {
  if (item.type === 'reasoning') {
    return { type: 'thinking', text: reasoningText(item) };
  }

  if (item.type === 'message') {
    const citations = messageAnnotations(item)
      .filter((a) => a?.type === 'url_citation' && a.url)
      .map((a) => ({
        url: cleanUrl(String(a.url)),
        title: String(a.title ?? ''),
        // Индексы передаём как пришли — в Unicode code points.
        start: Number(a.start_index ?? 0),
        end: Number(a.end_index ?? 0),
      }));
    return { type: 'text', text: messageText(item), citations };
  }

  if (item.type === 'web_search_call') {
    const action = item.action ?? {};
    const status = itemStatus(item);

    if (action.type === 'search' || Array.isArray(action.queries)) {
      const sources = (Array.isArray(action.sources) ? action.sources : [])
        .filter((s: any) => s?.url)
        .map((s: any) => ({
          url: cleanUrl(String(s.url)),
          title: String(s.title ?? ''),
        }));
      return {
        type: 'search',
        status,
        queries: Array.isArray(action.queries) ? action.queries.map(String) : [],
        sources,
      };
    }

    const url = item.page?.url ?? action.url;
    if (url) {
      const part: Part = {
        type: 'read',
        status,
        url: cleanUrl(String(url)),
      };
      if (item.page?.title) part.title = String(item.page.title);
      return part;
    }
  }

  return null;
}

export function outputToParts(output: DeepSeekItem[]): Part[] {
  return output.map(itemToPart).filter((p): p is Part => p !== null);
}
