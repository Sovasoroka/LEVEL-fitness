# LEVEL AI Gateway (starter)

Требуется Node.js 20+. Запуск: `cp .env.example .env`, заполнить переменные, затем `npm start`. В production используйте менеджер секретов хостинга и HTTPS.

- `OPENAI_API_KEY` хранится только на сервере.
- `ALLOWED_ORIGINS` — список разрешённых origin через запятую.
- `LEVEL_ACCESS_TOKEN` — дополнительный барьер для личного развёртывания. Если его включить, в `script.js` нужно задать `CONFIG.serverToken` и `CONFIG.serverUrl` (например, `https://api.example.com/api`).
- Endpoint: `POST /api/ai`; health: `GET /health`.

Важно: статический токен, встроенный в клиентский JavaScript, можно извлечь. Для публичного многопользовательского запуска замените его полноценной авторизацией пользователей, ограничениями доступа и хранением данных на сервере. Этот gateway — стартовая серверная интеграция, а не готовая production-система учётных записей.
