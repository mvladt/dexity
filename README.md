# Dexity — AI Chat

Открытый чат с ИИ: ищет в интернете, отвечает и показывает источники. Что умеет сервис — в [SPEC.md](SPEC.md).

## Стек

- **Frontend:** React, TypeScript, Vite, Zustand, GravityUI UIKit + AIKit
- **Backend:** Node.js, Fastify, SQLite (`node:sqlite`), Zod
- **LLM:** DeepSeek Responses API, модель `deepseek-flash`
- **Деплой:** Nginx + systemd на VPS

## Запуск

```bash
# Backend (порт по умолчанию 3000)
cd server && cp .env.example .env  # заполнить переменные
npm install && npm run dev

# Frontend
cd client && npm install && npm run dev
```

Клиент не требует `.env`: Vite проксирует `/api` на `http://localhost:3000`
(переопределяется переменной `API_PROXY_TARGET`). В development без `SMTP_USER` код для
входа пишется в лог сервера вместо отправки письма.

Переменные окружения и правила работы — в [AGENTS.md](AGENTS.md), деплой — в [deploy/README.md](deploy/README.md).
