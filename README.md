# Dexity — AI Chat

Открытый чат с ИИ: ищет в интернете, отвечает и показывает источники. Что умеет сервис — в [SPEC.md](SPEC.md).

## Стек

- **Frontend:** React, TypeScript, Vite, Zustand, GravityUI UIKit + AIKit
- **Backend:** Node.js, Fastify, SQLite (`node:sqlite`), Zod
- **LLM:** DeepSeek Responses API, модель `deepseek-flash`
- **Деплой:** Nginx + systemd на VPS

## Запуск

```bash
# Backend
cd server && cp .env.example .env  # заполнить переменные
npm install && npm run dev

# Frontend
cd client && cp .env.example .env  # задать VITE_API_URL
npm install && npm run dev
```

Переменные окружения и правила работы — в [AGENTS.md](AGENTS.md), деплой — в [deploy/README.md](deploy/README.md).
