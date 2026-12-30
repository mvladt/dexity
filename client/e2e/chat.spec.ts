import { randomUUID } from 'node:crypto';
import { expect, test as base, type Page } from '@playwright/test';

// Любой тест падает, если клиент нарушил CSP стенда.
const test = base.extend<{ cspGuard: void }>({
  cspGuard: [
    async ({ page }, use) => {
      const violations: string[] = [];
      page.on('console', (message) => {
        if (message.text().includes('Content Security Policy')) violations.push(message.text());
      });
      await use();
      expect(violations).toEqual([]);
    },
    { auto: true },
  ],
});

// Своя почта у каждого теста: чаты и лимит писем не пересекаются.
const newEmail = () => `e2e-${randomUUID()}@example.com`;

async function readCode(email: string): Promise<string> {
  const res = await fetch(`http://127.0.0.1:4311/code?email=${encodeURIComponent(email)}`);
  return res.text();
}

// Вход без формы: она проверяется отдельным тестом.
async function signIn(page: Page) {
  const email = newEmail();
  await page.request.post('/api/auth/code', { data: { email } });
  await page.request.post('/api/auth/login', { data: { code: await readCode(email) } });
  await page.goto('/');
}

// Вопросы длиннее названия чата, поэтому точный текст находится только в ленте.
const question = (start: string) => `${start} и что об этом пишут в разных источниках? ${randomUUID()}`;

async function ask(page: Page, text: string) {
  const input = page.getByPlaceholder('Введите ваше сообщение...');
  await input.fill(text);
  await input.press('Enter');
}

const reply = (page: Page, text: string) => page.getByText(`Ответ на вопрос: ${text}`, { exact: true });

test('гость входит по коду из письма и попадает в чат', async ({ page }) => {
  const email = newEmail();
  await page.goto('/');
  await expect(page).toHaveURL('/login');
  await expect(page.getByRole('heading', { name: 'Войти в Dexity' })).toBeVisible();

  await page.getByRole('textbox', { name: 'Почта' }).fill(email);
  await page.getByRole('button', { name: 'Получить код' }).click();
  const codeInput = page.getByRole('textbox', { name: 'Код из письма' });
  await expect(codeInput).toBeVisible();
  await codeInput.fill(await readCode(email));
  await page.getByRole('button', { name: 'Войти' }).click();

  await expect(page.getByText('Чем могу помочь?')).toBeVisible();
  await expect(page).toHaveURL('/');
  await page.getByRole('button', { name: 'Дополнительные действия' }).click();
  await expect(page.getByRole('menuitem', { name: email })).toBeVisible();
});

test('ответ показывает шаги поиска без номеров и списка источников', async ({ page }) => {
  await signIn(page);
  const text = question('Почему небо голубое');
  await ask(page, text);

  const check = async () => {
    await expect(reply(page, text)).toBeVisible();
    await expect(page.getByRole('cell', { name: '470 нм' })).toBeVisible();
    await expect(page.getByRole('code')).toHaveText("const sky = 'blue';");
    await expect(page.getByText('[1]')).toHaveCount(0);
    await expect(page.getByText('Источники', { exact: true })).toHaveCount(0);

    await page.getByRole('button', { name: 'Поисков: 1' }).click();
    await expect(page.getByText('Поиск в интернете', { exact: true })).toBeVisible();
    await expect(page.getByText('«почему небо голубое»')).toBeVisible();
    await page.getByRole('button', { name: 'Найдено: 1' }).click();
    await expect(page.getByRole('link', { name: 'example.org — Цвет неба' })).toHaveAttribute(
      'href',
      'https://example.org/sky',
    );
  };

  await check();
  await page.reload();
  await check();
});

test('история: переключение между чатами и удаление', async ({ page }) => {
  await signIn(page);
  const first = question('Почему небо голубое');
  const second = question('Почему закат красный');
  await ask(page, first);
  await expect(reply(page, first)).toBeVisible();
  await page.getByRole('button', { name: 'Новый чат' }).click();
  await expect(page.getByText('Чем могу помочь?')).toBeVisible();
  await ask(page, second);
  await expect(reply(page, second)).toBeVisible();

  const history = page.getByRole('grid', { name: 'История чатов' });
  const firstChat = history.getByRole('row', { name: /Почему небо голубое/ });
  const secondChat = history.getByRole('row', { name: /Почему закат красный/ });

  await firstChat.click();
  await expect(reply(page, first)).toBeVisible();
  await expect(reply(page, second)).toBeHidden();
  await secondChat.click();
  await expect(reply(page, second)).toBeVisible();
  await expect(reply(page, first)).toBeHidden();

  await secondChat.hover();
  await secondChat.getByRole('button', { name: 'Действия с чатом' }).click();
  await page.getByRole('menuitem', { name: 'Удалить' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Удалить' }).click();
  await expect(secondChat).toBeHidden();
  await expect(page).toHaveURL('/');

  await page.reload();
  await expect(firstChat).toBeVisible();
  await expect(secondChat).toBeHidden();
});

test('после ошибки «Повторить» даёт ответ, а вопрос не задваивается', async ({ page }) => {
  await signIn(page);
  const text = question('Сбой: почему небо голубое');
  await ask(page, text);

  await expect(page.getByText('Сервис временно недоступен, попробуйте позже')).toBeVisible();
  await page.getByRole('button', { name: 'Повторить' }).click();

  await expect(reply(page, text)).toBeVisible();
  await expect(page.getByText(text, { exact: true })).toHaveCount(1);
  await page.reload();
  await expect(reply(page, text)).toBeVisible();
  await expect(page.getByText(text, { exact: true })).toHaveCount(1);
});
