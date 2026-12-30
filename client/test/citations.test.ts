import test from 'node:test';
import assert from 'node:assert/strict';
import { citedSources, insertCitations } from '../src/services/citations.ts';
import type { Citation, Part } from '../../shared/types.ts';

const A = 'https://a.example/page';
const B = 'https://b.example/page';

const cite = (url: string, end: number, title = ''): Citation => ({ url, title, start: 0, end });

// Конец цитаты задаём текстом, перед которым он стоит: `^` в образце.
function run(marked: string, ...urls: string[]): string {
  const end = Array.from(marked.slice(0, marked.indexOf('^'))).length;
  const text = marked.replace('^', '');
  const citations = (urls.length ? urls : [A]).map((url) => cite(url, end));
  const sources = citedSources([{ type: 'text', text, citations }]);
  return insertCitations(text, citations, sources, (s) => `[${s.n}]`);
}

test('номера идут по порядку появления в ответе, один URL — один номер', () => {
  const parts: Part[] = [
    { type: 'search', status: 'success', queries: ['q'], sources: [{ url: B, title: 'Из поиска' }] },
    { type: 'text', text: 'Раз. Два.', citations: [cite(B, 8, B), cite(A, 3, 'А')] },
    { type: 'text', text: 'Три.', citations: [cite(A, 3)] },
  ];
  assert.deepEqual(citedSources(parts), [
    { n: 1, url: A, title: 'А' },
    { n: 2, url: B, title: 'Из поиска' },
  ]);
});

test('берутся только http и https', () => {
  const text = 'Текст.';
  const citations = [cite('javascript:alert(1)', 5), cite('не адрес', 5), cite('ftp://a.example', 5)];
  assert.deepEqual(citedSources([{ type: 'text', text, citations }]), []);
  assert.equal(insertCitations(text, citations, [], () => '!'), text);
});

test('скобки, пробелы и вертикальная черта в URL не ломают ссылку', () => {
  const url = 'https://a.example/a (b)|c?q=`d`';
  const [source] = citedSources([{ type: 'text', text: 'x', citations: [cite(url, 1)] }]);
  assert.equal(source.url, 'https://a.example/a%20%28b%29%7Cc?q=%60d%60');
});

test('номер встаёт после end, несколько цитат в одной точке — подряд без повторов', () => {
  assert.equal(run('Первое^. Второе.'), 'Первое[1]. Второе.');
  assert.equal(run('Факт^.', A, B, A), 'Факт[1][2].');
});

test('end считается в code points: эмодзи перед цитатой не сдвигают номер', () => {
  assert.equal(run('🚀👨‍👩‍👧 Быстро^. Да.'), '🚀👨‍👩‍👧 Быстро[1]. Да.');
});

test('аннотация, опережающая текст, ждёт его', () => {
  const citations = [cite(A, 100)];
  const sources = citedSources([{ type: 'text', text: 'Кор', citations }]);
  assert.equal(insertCitations('Кор', citations, sources, () => '[1]'), 'Кор');
});

test('пробелы и переносы в конце фрагмента не уносят номер в новый абзац', () => {
  assert.equal(run('Абзац.\n\n^Следующий.'), 'Абзац.[1]\n\nСледующий.');
  // Маркер списка или заголовка номер не разрывает: он уходит за первое слово.
  assert.equal(run('- пункт\n- ^другой'), '- пункт\n- другой[1]');
  assert.equal(run('Текст\n\n## ^Заголовок'), 'Текст\n\n## Заголовок[1]');
  assert.equal(run('1. ^Первый пункт'), '1. Первый[1] пункт');
  assert.equal(run('^Начало.'), 'Начало.');
});

test('слово, число и жирный не разрываются', () => {
  assert.equal(run('Про^токол QUIC.'), 'Протокол[1] QUIC.');
  assert.equal(run('Версия 3^.5 вышла.'), 'Версия 3.5[1] вышла.');
  assert.equal(run('Это **важно^**, да.'), 'Это **важно**[1], да.');
  assert.equal(run('Это **важно.^** Да.'), 'Это **важно.**[1] Да.');
  assert.equal(run('Это *^*важно** да.'), 'Это **важно**[1] да.');
  assert.equal(run('Это **^важно** да.'), 'Это **важно**[1] да.');
});

test('из ссылки и строчного кода номер выносится за них', () => {
  assert.equal(run('См. [доку^ментацию](https://x.example/a) тут.'), 'См. [документацию](https://x.example/a)[1] тут.');
  assert.equal(run('Вызовите `app.lis^ten()` потом.'), 'Вызовите `app.listen()`[1] потом.');
  assert.equal(run('Адрес https://x.example/pa^th и всё.'), 'Адрес https://x.example/path [1] и всё.');
  assert.equal(run('Ура!^'), 'Ура! [1]');
});

test('в блоке кода и сразу после него номера нет', () => {
  const code = 'Код:\n\n```ts\nconst a = 1;\n```';
  assert.equal(run('Код:\n\n```ts\nconst a^ = 1;\n```'), code);
  assert.equal(run(`${code}^\n\nДальше.`), `${code}\n\nДальше.`);
  assert.equal(run('~~~\nx^\n~~~'), '~~~\nx\n~~~');
  // Во время потока блок ещё не закрыт.
  assert.equal(run('```\nconst a^ = 1;'), '```\nconst a = 1;');
  assert.equal(run('Вызов `app.lis^'), 'Вызов `app.lis');
  assert.equal(run('См. [док^'), 'См. [док');
});

test('таблица не ломается', () => {
  const table = '| СУБД | Год |\n|---|---|\n| SQLite | 2000 |';
  assert.equal(run('| СУБД | Год |\n|---|---|\n| SQLite | 2000^ |'), '| СУБД | Год |\n|---|---|\n| SQLite | 2000[1] |');
  assert.equal(run(`${table}^`), '| СУБД | Год |\n|---|---|\n| SQLite | 2000[1] |');
  // Из разделителя номер вынести некуда.
  assert.equal(run('| СУБД | Год |\n|---|---|^\n| SQLite | 2000 |'), table);
  assert.equal(run('| СУБД |^ Год |'), '| СУБД[1] | Год |');
});

// Здесь поиск места когда-то ходил по кругу и вешал вкладку.
test('открывающие ** после скобки и кавычки не зацикливают поиск', () => {
  assert.equal(run('Быстрее всех (^**Bun** 1.3) в тестах'), 'Быстрее всех (**Bun**[1] 1.3) в тестах');
  assert.equal(run('Быстрее всех (*^*Bun** 1.3) в тестах'), 'Быстрее всех (**Bun**[1] 1.3) в тестах');
  assert.equal(run('Проект «^**Bun**» вышел'), 'Проект «**Bun**[1]» вышел');
});

test('на случайной разметке функция завершается и меняет текст только номерами', () => {
  const tokens = [
    'a', 'слово', '5', '😀', '👨‍👩‍👧', ' ', ' ', '\n', '\n\n', '- ', '* ', '1. ', '> ', '# ', '| ', '|',
    '|---|', '\n|---|---|\n', '**', '__', '*', '_', '~~', '`', '```\n', '~~~', '[', '](', ')', '(', '!',
    '.', ',', '\\', '\\|', 'https://a.b/c', 'http://x.y', '<https://z.z>', '«', '»', '---', '\t', ':',
  ];
  // Линейный конгруэнтный генератор: один и тот же набор строк при каждом запуске.
  let seed = 1;
  const random = (n: number) => {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff;
    return (seed >> 8) % n;
  };
  const source = { n: 1, url: A, title: '' };

  for (let i = 0; i < 5000; i++) {
    let text = '';
    for (let k = 1 + random(14); k > 0; k--) text += tokens[random(tokens.length)];
    const length = Array.from(text).length;
    const citations = Array.from({ length: 1 + random(3) }, () => cite(A, random(length + 1)));

    const result = insertCitations(text, citations, [source], () => '\u0001');
    // Кроме номеров добавиться мог только пробел между ними и адресом или «!».
    const restored = result.replace(/(?<=\S) (?=\u0001)/g, '').replaceAll('\u0001', '');
    assert.equal(restored, text, JSON.stringify({ text, ends: citations.map((c) => c.end) }));
  }
});
