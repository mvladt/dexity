# Dexity — AI Chat

Публичный AI-чат с поиском в интернете. Требования к сервису — в [SPEC.md](SPEC.md).

Если твой тред начался с задания от другого агента, ты исполнитель и делаешь всё сам, иначе ты оркестратор и поручаешь код агентам, если пользователь не попросил иначе.

## Стек

- **Frontend:** React 19, TypeScript, Vite, Zustand, `@gravity-ui/uikit` 8 + `@gravity-ui/aikit` 3 (версия AIKit зафиксирована точно)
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
- **Стриминг** — SSE: фронт читает поток через `fetch` + `ReadableStream` (не `EventSource` — не поддерживает POST и `Authorization`)
- **Контекст LLM** — DeepSeek не хранит диалог: сервер каждый раз шлёт всю историю из SQLite, а блоки прошлых ответов возвращает без изменений
- **`mdxOptions` в AIKit не включать** — MDX может выполнить код из ответа модели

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
cd server && npm run typecheck && npm run build && npm test   # test появится в #3
cd client && npm run typecheck && npm run build
```

## ENV

`server/.env`: `PORT`, `NODE_ENV`, `ACCESS_TOKEN` (до #7), `DEEPSEEK_API_KEY`, `DATABASE_PATH`, `CORS_ORIGIN`  
`client/.env`: `VITE_API_URL`

## Стенд

`dexity.mvladt.ru` — тестовый стенд, не продакшн. Деплой описан в `deploy/README.md`. Общее администрирование сервера (сервер целиком, фаервол, другие сервисы на нём) ведётся в соседнем проекте `server-management`, который лежит (скорее всего) в `~/Projects/MyOwn/`.

## Контекст сессий

- Делай коммиты после каждого завершённого логического шага, не копи изменения до конца сессии.
