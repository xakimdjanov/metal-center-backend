# metal-center-backend

Metal Center: ombor, sotuv va xarajatlar hisobi uchun API va Telegram bot (Node.js, Express, Sequelize, PostgreSQL).

## Ishga tushirish

```bash
npm ci
cp .env.example .env   # qiymatlarni to'ldiring
npm start
```

Jadvallar, birinchi boshliq, metall turlari va xarajat kategoriyalari birinchi ishga tushganda yaratiladi.
Holatni tekshirish: `GET /api/health`.

## Docker

`.env` ni to'ldiring (DB_HOST va PORT ni compose o'zi beradi), so'ng:

```bash
docker compose up -d --build
```

API `127.0.0.1:5060` da ochiladi, oldiga nginx (HTTPS) qo'yiladi.
