// Цитаты ответа: нумерация источников и вставка номеров в markdown.
// Без зависимостей и без React, чтобы проверяться тестами `node --test`.
import type { Citation, Part } from '../types';

export interface Source {
  n: number;
  url: string;
  title: string;
}

// Кусок markdown, внутрь которого вставлять нельзя. drop — и вынести цитату некуда.
interface Range {
  start: number;
  end: number;
  drop?: boolean;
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

function findAll(text: string, pattern: RegExp, drop?: boolean): Range[] {
  return [...text.matchAll(pattern)].map((m) => ({
    start: m.index,
    end: m.index + m[0].length,
    drop,
  }));
}

function blank(text: string, ranges: Range[]): string {
  return ranges.reduce(
    (result, { start, end }) =>
      result.slice(0, start) + result.slice(start, end).replace(/[^\n]/g, ' ') + result.slice(end),
    text,
  );
}

function protectedRanges(text: string): Range[] {
  // Блоки кода, в том числе ещё не закрытый во время потока.
  const blocks = findAll(
    text,
    /^[ \t]*(`{3,}|~{3,})[^\n]*(?:\n(?![ \t]*\1)[^\n]*)*(?:\n[ \t]*\1[`~]*)?/gm,
    true,
  );
  const outside = blank(text, blocks);
  const code = findAll(outside, /(`+)[^\n]*?[^`\n]\1(?!`)/g);
  const prose = blank(outside, code);
  return [
    ...blocks,
    ...code,
    // Незакрытые код и ссылка — так выглядит конец потока.
    ...findAll(prose, /`[^\n]*/g, true),
    ...findAll(prose, /\[[^[\]\n]*(?:\]\([^)\n]*)?$/gm, true),
    ...findAll(prose, /!?\[(?:[^[\]\n]|\[[^[\]\n]*\])*\]\((?:[^()\n]|\([^()\n]*\))*\)/g),
    ...findAll(prose, /<https?:[^>\s]*>/g),
    ...findAll(prose, /https?:\/\/[^\s<>"'`|\]]*[^\s<>"'`|\].,;:!?)*_~]/g),
  ];
}

// Можно ли вставить цитату здесь, не разорвав слово, число или пару ** и __.
function isBoundary(text: string, pos: number): boolean {
  const punctuation = /[.,;:!?…»")\]]+(?=$|[\s*_~|<])/y;
  punctuation.lastIndex = pos;
  return pos >= text.length || /[\s|]/.test(text[pos]) || punctuation.test(text);
}

// Ближайшее к концу цитаты место, где номер не ломает разметку; null — такого нет.
function markerPosition(text: string, end: number, ranges: Range[]): number | null {
  let pos = end;
  for (;;) {
    while (pos > 0 && /\s/.test(text[pos - 1])) pos--;
    if (pos === 0) return null;

    const inside = ranges.filter((r) => r.start < pos && (pos < r.end || (r.drop && pos === r.end)));
    if (inside.some((r) => r.drop)) return null;
    if (inside.length > 0) {
      pos = Math.max(...inside.map((r) => r.end));
      continue;
    }

    // Сразу после открывающих ** — встаём перед ними.
    const opening = /(?:^|[\s(«"])([*_~]+)$/.exec(text.slice(0, pos));
    if (opening && pos < text.length && !/\s/.test(text[pos])) {
      pos -= opening[1].length;
      continue;
    }
    if (!isBoundary(text, pos)) {
      pos++;
      continue;
    }

    const lineStart = text.lastIndexOf('\n', pos - 1) + 1;
    const line = text.slice(lineStart).split('\n', 1)[0];
    const head = text.slice(lineStart, pos);
    // После голого маркера списка, цитаты или заголовка и в разделителе таблицы
    // номер сломал бы разметку — переносим на конец предыдущей строки.
    if (/^\s*(?:(?:[-*+>|]|\d+[.)]|#{1,6})\s*)*$/.test(head) || /^[\s|:]*-[\s|:-]*$/.test(line)) {
      if (lineStart === 0) return null;
      pos = lineStart - 1;
      continue;
    }
    // Конец строки таблицы: номер остаётся в последней ячейке.
    if (line.trimStart().startsWith('|') && text[pos - 1] === '|' && text[pos - 2] !== '\\') {
      pos--;
      continue;
    }
    return pos;
  }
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
  const ranges = protectedRanges(text);
  const places = new Map<number, Set<Source>>();

  for (const citation of citations) {
    const source = byUrl.get(safeUrl(citation.url) ?? '');
    // Во время потока аннотация может опережать текст.
    if (!source || citation.end > chars.length) continue;
    const pos = markerPosition(text, chars.slice(0, citation.end).join('').length, ranges);
    if (pos === null) continue;
    places.set(pos, (places.get(pos) ?? new Set()).add(source));
  }

  let result = text;
  for (const [pos, group] of [...places].sort(([a], [b]) => b - a)) {
    const numbers = [...group].sort((a, b) => a.n - b.n).map(marker).join('');
    // Номер не должен приклеиться к голому адресу или превратиться в картинку.
    const glued = text[pos - 1] === '!' || ranges.some((r) => r.end === pos && text.startsWith('http', r.start));
    result = result.slice(0, pos) + (glued ? ' ' : '') + numbers + result.slice(pos);
  }
  return result;
}
