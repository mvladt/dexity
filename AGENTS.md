# Dexity — AI Chat

Публичный AI-чат с поиском в интернете. Требования к сервису — в [SPEC.md](SPEC.md).

Если твой тред начался с задания от другого агента, ты исполнитель и делаешь всё сам, иначе ты оркестратор и поручаешь код агентам, если пользователь не попросил иначе.

## Стек

- **Frontend:** React 19, TypeScript, Vite, `@gravity-ui/uikit` 8 + `@gravity-ui/aikit` 3 (версия AIKit зафиксирована точно)
- **Backend:** Node.js 24, Fastify 5, SQLite (`node:sqlite`, без ORM), Zod
- **LLM:** DeepSeek Responses API, только модель `deepseek-flash`; поиск и чтение страниц выполняет сам DeepSeek

## Структура

```
dexity/
├── client/   # React + Vite (FSD-архитектура)
├── server/   # Fastify + SQLite (feature-modules)
├── shared/   # Общие TypeScript-типы
├── nginx/
└── deploy/
```

Монорепо **без workspaces** — два независимых `package.json`.

## Критичные решения

- **SQLite** — без ORM, напрямую через `node:sqlite` (`DatabaseSync`). Запросы — prepared statements в `server/src/db/queries.ts`. Миграция — один `db.exec(...)` при старте (`server/src/db/migrate.ts`)
- **Вход по коду из письма** — почта → 6-значный код → сессия, без паролей и SSO. Код живёт 10 минут, одноразовый, до 5 попыток; в БД только SHA-256 хэши кода и токена сессии. В production без SMTP сервер не стартует, в development без `SMTP_USER` код пишется в лог
- **Сессия** — случайный токен 32 байта в cookie `HttpOnly; SameSite=Lax; Path=/` (в production `Secure`), срок 14 дней с продлением не чаще раза в сутки; просроченные сессии удаляются при старте и входе. Клиент не хранит токен
- **Доступ к данным** — `user_id` берётся только из сессии; все запросы к чатам и сообщениям фильтруются по владельцу прямо в SQL в `queries.ts`, чужой чат отвечает 404
- **Лимиты писем** — на адрес не чаще раза в 60 секунд и не больше 5 в час, на сервис не больше 100 в час. Лимита по IP нет: на стенде nginx стоит за Xray и видит всех клиентов как 127.0.0.1
- **Один origin** — клиент ходит на `/api`; в dev проксирует Vite (`API_PROXY_TARGET`, по умолчанию `http://localhost:3000`), CORS не нужен
- **Стриминг** — SSE: фронт читает поток через `fetch` + `ReadableStream` (не `EventSource` — не поддерживает POST)
- **Контекст LLM** — DeepSeek не хранит диалог: сервер каждый раз шлёт всю историю из SQLite, а блоки прошлых ответов возвращает без изменений
- **`mdxOptions` в AIKit не включать** — MDX может выполнить код из ответа модели
- **Лимиты** — расход в долларах по `usage` DeepSeek (цены DeepSeek Responses API в `server/src/services/usage.ts`), окно 5 часов, тарифы Free/Pro в `users.plan`, общий предохранитель и не больше 2 ответов на пользователя; проверка до сохранения вопроса

## Ограничения (не нарушать)

- **Здоровый минимализм** — минимум кода, минимум зависимостей. Не добавлять библиотеку, если задача решается нативными средствами. Не усложнять там, где достаточно простого решения. Но не в ущерб читаемости и корректности.
- Не предлагать Docker / Docker Compose
- Не использовать npm workspaces
- UI-компоненты — только из `@gravity-ui/uikit` / `@gravity-ui/aikit`. Кастомный компонент — только если аналога нет, с явным обоснованием. Исходники с примерами/Storybook — в `~/Projects/ThirdParty/gravity-ui`

## Процесс

- Одна задача = один issue = одна ветка = один PR; в описании PR строка `Closes #N`.
- Код пишут агенты, оркестратор ставит задачи и проверяет, результат принимает владелец.
- PR вливается через squash после зелёного CI, ветка удаляется сама.
- Мелкие правки документов можно коммитить сразу в `main`.
- Деплой — кнопкой в GitHub Actions (workflow **Deploy**).
- Репозиторий публичный: секреты и токены никуда не писать.

## Команды

```bash
cd server && npm run dev
cd client && npm run dev
cd server && npm run typecheck && npm run build && npm test
cd client && npm run typecheck && npm run build && npm test
cd client && npm run e2e   # нужны npm ci в обеих частях и npx playwright install chromium
```

## ENV

`server/.env`: `PORT` (по умолчанию 3000), `NODE_ENV`, `DEEPSEEK_API_KEY`, `DATABASE_PATH`, `SMTP_USER`, `SMTP_PASSWORD`, `SMTP_HOST` (необязателен, по умолчанию `smtp.yandex.ru`), `LIMIT_FREE_USD` (0.05), `LIMIT_PRO_USD` (0.5), `LIMIT_TOTAL_USD` (1)  
`client/.env`: не используется; прокси Vite настраивается переменной `API_PROXY_TARGET` (по умолчанию `http://localhost:3000`)

## Стенд

`dexity.mvladt.ru` — тестовый стенд, не продакшн. Деплой описан в `deploy/README.md`. Общее администрирование сервера (сервер целиком, фаервол, другие сервисы на нём) ведётся в соседнем проекте `server-management`, который лежит (скорее всего) в `~/Projects/MyOwn/`.

## Контекст сессий

- Делай коммиты после каждого завершённого логического шага, не копи изменения до конца сессии.
