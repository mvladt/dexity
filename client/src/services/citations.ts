// Цитаты ответа: нумерация источников и вставка номеров в markdown.
// Без зависимостей и без React, чтобы проверяться тестами `node --test`.
import type { Citation, Part } from '../types';

export interface Source {
  n: number;
  url: string;
  title: string;
}

// Только http(s); то, что сломало бы markdown-ссылку или таблицу, кодируем.
function safeUrl(url: string): string | null {
  try {
    const { protocol, href } = new URL(url);
    if (protocol !== 'http:' && protocol !== 'https:') return null;
    return href.replace(/[()|`\\]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
  } catch {
    return null;
  }
}

// Процитированные страницы. Номер — по порядку первого появления URL в ответе.
export function citedSources(parts: Part[]): Source[] {
  // DeepSeek не всегда знает заголовок цитаты — берём из поиска или чтения.
  const titles = new Map<string, string>();
  for (const part of parts) {
    const pages = part.type === 'search' ? part.sources : part.type === 'read' ? [part] : [];
    for (const { url, title } of pages) {
      const key = safeUrl(url);
      if (key && title) titles.set(key, title);
    }
  }

  const found = new Map<string, Source>();
  for (const part of parts) {
    if (part.type !== 'text') continue;
    for (const citation of [...part.citations].sort((a, b) => a.end - b.end)) {
      const url = safeUrl(citation.url);
      if (!url || found.has(url)) continue;
      const own = citation.title === citation.url ? '' : citation.title;
      found.set(url, { n: found.size + 1, url, title: own || titles.get(url) || '' });
    }
  }
  return [...found.values()];
}

// Куски markdown, внутрь которых номер ставить нельзя. block и open (блок кода
// и оборванные потоком код или ссылка) не годятся и в качестве соседа справа.
const PROTECTED = new RegExp(
  [
    /(?<block>^[ \t]*(?<fence>```+|~~~+).*(?:\n(?![ \t]*\k<fence>).*)*(?:\n[ \t]*\k<fence>[`~]*)?)/,
    /(?<tick>`+).*?[^`\n]\k<tick>(?!`)/,
    /!?\[(?:[^[\]\n]|\[[^[\]\n]*\])*\]\((?:[^()\n]|\([^()\n]*\))*\)/,
    /<https?:[^>\s]*>/,
    /(?<url>https?:\/\/[^\s<>"'`|\]]*[^\s<>"'`|\].,;:!?)*_~])/,
    /(?<open>`.*|\[[^[\]\n]*(?:\]\([^)\n]*)?$)/,
  ]
    .map((pattern) => pattern.source)
    .join('|'),
  'gm',
);
// Пробелы, цитата, край таблицы и маркер списка или заголовка в начале строки.
const LINE_PREFIX = /^[\s>|]*(?:(?:[-*+]|\d+[.)]|#{1,6})\s)?/;
// Номер не разрывает слово, число и пару ** или __: дальше пробел, край ячейки или конец фразы.
const BOUNDARY = /$|[\s|]|[.,;:!?…»")\]](?=$|[\s|.,;:!?…»")\]*_~<])/y;

// Место для номера: один раз отступаем назад через пробелы и край ячейки, дальше
// идём только вперёд до конца строки. Не нашлось — номера в тексте не будет.
function markerPosition(text: string, end: number, blocked: Set<number>): number | null {
  let from = end;
  while (from > 0 && /[\s|]/.test(text[from - 1])) from--;
  if (from === 0) return null;

  const lineStart = text.lastIndexOf('\n', from - 1) + 1;
  const lineEnd = `${text}\n`.indexOf('\n', from);
  const line = text.slice(lineStart, lineEnd);
  // Перед номером в строке нужен текст: иначе сломаются список, заголовок, разделитель таблицы.
  const prefix = LINE_PREFIX.exec(line)![0].length;
  const word = line.slice(prefix).search(/[\p{L}\p{N}]/u);
  if (word < 0) return null;

  for (let pos = Math.max(from, lineStart + prefix + word + 1); pos <= lineEnd; pos++) {
    BOUNDARY.lastIndex = pos;
    if (!blocked.has(pos) && text[pos - 1] !== '\\' && BOUNDARY.test(text)) return pos;
  }
  return null;
}

// Вставляет номера после процитированных фрагментов. start и end приходят
// в Unicode code points, end не включается.
export function insertCitations(
  text: string,
  citations: Citation[],
  sources: Source[],
  marker: (source: Source) => string,
): string {
  if (citations.length === 0) return text;
  const byUrl = new Map(sources.map((s) => [s.url, s]));
  const chars = Array.from(text);
  const blocked = new Set<number>();
  const urlEnds = new Set<number>();
  for (const match of text.matchAll(PROTECTED)) {
    const { block, open, url } = match.groups!;
    const end = match.index + match[0].length;
    for (let pos = match.index + 1; pos < end; pos++) blocked.add(pos);
    if (block || open) blocked.add(end);
    if (url) urlEnds.add(end);
  }

  const places = new Map<number, Set<Source>>();
  for (const citation of citations) {
    const source = byUrl.get(safeUrl(citation.url) ?? '');
    // Во время потока аннотация может опережать текст.
    if (!source || citation.end > chars.length) continue;
    const pos = markerPosition(text, chars.slice(0, citation.end).join('').length, blocked);
    if (pos === null) continue;
    places.set(pos, (places.get(pos) ?? new Set()).add(source));
  }

  let result = text;
  for (const [pos, group] of [...places].sort(([a], [b]) => b - a)) {
    const numbers = [...group].sort((a, b) => a.n - b.n).map(marker).join('');
    // Номер не должен приклеиться к голому адресу или превратиться в картинку.
    const glued = text[pos - 1] === '!' || urlEnds.has(pos);
    result = result.slice(0, pos) + (glued ? ' ' : '') + numbers + result.slice(pos);
  }
  return result;
}
