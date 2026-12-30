# Деплой Dexity на VPS

Immutable-артефакт: сборка происходит в CI, на сервере — только распаковка и рестарт.
На сервере нужен только Node 24: нативных зависимостей нет, ничего не собирается.

## Как задеплоить

Вкладка **Actions** репозитория → workflow **Deploy** → **Run workflow** (`workflow_dispatch`,
без параметров). `.github/workflows/deploy.yml` делает всё сам: собирает `server`+`client`,
синкает артефакты в новый `releases/<sha>`, атомарно переключает симлинк `current`, перезапускает
`dexity-server`, чистит старые релизы (оставляет последние 5) и проверяет стенд
(`GET /` → `200`, `GET /api/auth/me` → `401`).

CI (`ci.yml`) прогоняется отдельно на каждый push/PR в `main` — деплой от него не зависит
и запускается вручную кнопкой.

Конфиги `nginx/dexity.conf` и `deploy/dexity-server.service` workflow на сервер не копирует:
после их изменения скопируйте вручную (команды — в «Первичной настройке») и выполните
`nginx -t && systemctl reload nginx` или `systemctl daemon-reload`.

## Структура на сервере

```
/srv/dexity/
├── releases/
│   └── <git-sha>/
│       ├── server/   # dist/ + node_modules (prod) + package.json
│       └── client/dist/
├── data/              # db.sqlite3 (+ -wal, -shm) — вне релизов, деплой её не трогает
├── .env               # общий для всех релизов, вне releases/
└── current -> releases/<git-sha>
```

Каждый релиз содержит симлинк `server/data -> /srv/dexity/data`, поэтому
`DATABASE_PATH=./data/db.sqlite3` в `.env` остаётся неизменным между релизами.

## Переменные окружения

Файл `/srv/dexity/.env` (права 600, владелец `dexity`, вне релизов):

- `PORT` — порт сервера (на стенде `3001`, nginx проксирует на него)
- `NODE_ENV=production`
- `DEEPSEEK_API_KEY` — ключ DeepSeek
- `DATABASE_PATH=./data/db.sqlite3`
- `SMTP_USER`, `SMTP_PASSWORD` — обязательны в production (отправитель `Dexity <SMTP_USER>`)
- `SMTP_HOST` — необязателен, по умолчанию `smtp.yandex.ru` (порт 465, TLS)
- `LIMIT_FREE_USD` — лимит Free за 5 часов в долларах (по умолчанию `0.05`)
- `LIMIT_PRO_USD` — лимит Pro за 5 часов в долларах (по умолчанию `0.5`)
- `LIMIT_TOTAL_USD` — общий предохранитель сервиса за 5 часов в долларах (по умолчанию `1`)

В production без SMTP-настроек сервер не стартует. Схема БД не мигрирует: при её изменении
на стенде базу удаляют (`/srv/dexity/data/db.sqlite3*`).

## Первичная настройка сервера (один раз)

Нужна только при поднятии с нуля (или переносе на другой сервер) — обычный деплой её не требует.

```bash
# Node 24 LTS (NodeSource)
curl -fsSL https://deb.nodesource.com/setup_24.x | bash -
apt install nodejs -y

# каталоги + системный пользователь
mkdir -p /srv/dexity/releases /srv/dexity/data
useradd --system --home /srv/dexity --shell /bin/bash dexity
chown -R dexity:dexity /srv/dexity

# .env — вручную, см. server/.env.example (права 600, владелец dexity)

# systemd
cp deploy/dexity-server.service /etc/systemd/system/
systemctl daemon-reload
systemctl enable dexity-server

# nginx: сначала только :80-блок (ACME), выпустить сертификат, потом полный конфиг
certbot certonly --webroot -w /var/www/html -d dexity.mvladt.ru
cp nginx/dexity.conf /etc/nginx/conf.d/dexity.conf
nginx -t && systemctl reload nginx

# деплой-ключ для CI: отдельный ed25519 (не тот же, что личные ключи!)
# публичный -> /srv/dexity/.ssh/authorized_keys (владелец dexity, права 700/600)
# приватный -> GitHub Secret DEPLOY_SSH_KEY
# host key -> `ssh-keyscan -t ed25519 dexity.mvladt.ru` -> GitHub Secret DEPLOY_HOST_KEY
#   (имя должно совпадать с DEPLOY_HOST в deploy.yml)
# узкий sudo — только рестарт сервиса:
echo 'dexity ALL=(root) NOPASSWD: /usr/bin/systemctl restart dexity-server' \
  > /etc/sudoers.d/dexity-deploy
chmod 440 /etc/sudoers.d/dexity-deploy
```

Первый релиз в `releases/` и симлинк `current` создаёт сам workflow при первом запуске —
вручную ничего катить не нужно.

## Ручной деплой (fallback, если CI/CD недоступен)

```bash
cd server && npm ci && npm run build && npm prune --omit=dev
cd ../client && npm ci && npm run build

SHA=$(git rev-parse --short=12 HEAD)
ssh dexity@dexity.mvladt.ru "mkdir -p /srv/dexity/releases/$SHA/server /srv/dexity/releases/$SHA/client"
rsync -az server/dist server/node_modules server/package.json dexity@dexity.mvladt.ru:/srv/dexity/releases/$SHA/server/
rsync -az client/dist dexity@dexity.mvladt.ru:/srv/dexity/releases/$SHA/client/
ssh dexity@dexity.mvladt.ru "
  ln -sfn /srv/dexity/data /srv/dexity/releases/$SHA/server/data &&
  ln -sfn /srv/dexity/releases/$SHA /srv/dexity/current &&
  sudo systemctl restart dexity-server
"
```

## Тариф пользователя

Переключение происходит сразу, без перезапуска сервиса. Запускать строго от пользователя `dexity`:
от `root` SQLite создаст файлы WAL с чужим владельцем и сломает сервис.

```bash
sudo -u dexity sh -c 'cd /srv/dexity/current/server && npm run plan -- user@example.com pro'
```

Вместо `pro` можно указать `free`. Локально: `cd server && npm run build && npm run plan -- user@example.com pro`.

## Логи

```bash
sudo journalctl -u dexity-server -f
```

## Сертификат Let's Encrypt

```bash
sudo certbot certonly --webroot -w /var/www/html -d dexity.mvladt.ru
```

Метод `webroot` — как для `mvladt.ru` (см. `/etc/letsencrypt/renewal/mvladt.ru.conf`), не `--nginx`
плагин: домен терминирует TLS на `127.0.0.1:8443` за Xray Reality fallback, а конфиг лежит в
`/etc/nginx/conf.d/` (не в `sites-enabled/`), поэтому `--nginx` плагин может отредактировать не тот
файл. `:80`-блок в `nginx/dexity.conf` отдаёт `/.well-known/acme-challenge/` из `/var/www/html` —
общий webroot для всех доменов на сервере. Продлевает сертификат сам certbot.
