# Metal Center — backend

Metall savdosi uchun hisob-kitob tizimi: ombor, kirim, sotuv, xarajat, hisobotlar va Telegram bot.

- **Sayt:** https://metal-center.vercel.app
- **Bot:** [@metal_center_bot](https://t.me/metal_center_bot)
- **Frontend kodi:** [metal-center](https://github.com/xakimdjanov/metal-center)

**Texnologiyalar:** Node.js 22, Express 4, Sequelize 6, PostgreSQL 17, JWT, PDFKit, ExcelJS, Docker.

## Imkoniyatlar

- **Kirim:** metall partiyalar bo'yicha qabul qilinadi (P-00001, P-00002 ...), har partiyaning narxi va qoldig'i alohida yuradi.
- **Sotuv:** metallning umumiy qoldig'idan sotiladi, partiya tanlanmaydi. Tannarx eng eski kirimdan boshlab (FIFO) hisoblanadi. Qoldiqdan ortiq sotib bo'lmaydi, zararli sotuv alohida tasdiq so'raydi.
- **Xarajat:** kategoriyalar bo'yicha yoziladi.
- **Ishchilar oyligi:** ishchi yoki boshliq tanlanadi, tizimga kirmaydigan oddiy ishchi (ismi, lavozimi) shu yerdan qo'shiladi, bo'lib berish mumkin, belgilangan oylik ixtiyoriy. Xarajatlardan alohida ko'rsatiladi, sof foydadan ayriladi. Bitta ishchi yoki hammasining tarixi PDF va Excel ga chiqadi.
- **Bekor qilish:** yozuvlar o'chirilmaydi, sababi bilan bekor qilinadi. Sotuv bekor bo'lsa, metall omborga qaytadi.
- **Hisobot:** davr, metall va foydalanuvchi bo'yicha, PDF va Excel. Telegram ichida fayl bot orqali yuboriladi.
- **Audit:** kim, qachon, nima qilgani yozib boriladi.

Hisob: `yalpi foyda = tushum − sotilgan metall tannarxi`, `sof foyda = yalpi foyda − xarajatlar − ishchilar oyligi`. Sanalar Toshkent vaqti bo'yicha.

## Rollar

| Amal | Boshliq (`ADMIN`) | Ishchi (`WORKER`) | Buxgalter (`ACCOUNTANT`) |
|---|:-:|:-:|:-:|
| Kirim, sotuv, xarajat qo'shish | ✅ | ✅ | — |
| Kirim, sotuv, xarajatlarni ko'rish | ✅ | faqat o'ziniki | ✅ |
| Ombor qoldig'i | ✅ | ✅ | ✅ |
| Foyda ko'rsatkichlari | ✅ | — | ✅ |
| Hisobot, PDF/Excel, audit | ✅ | — | ✅ |
| Ishchilar oyligi | ✅ | — | ✅ |
| Partiyani tahrirlash | ✅ | — | — |
| Bekor qilish | ✅ | — | — |
| Metall turlari, kategoriyalar, foydalanuvchilar | ✅ | — | — |

## Kirish tartibi

1. Boshliq foydalanuvchi qo'shadi va bir martalik parolni Telegram orqali yuboradi.
2. Xodim botda `/start` bosadi, raqamini ulashadi va parolni yozadi.
3. Ilovani ochganda yangi parol qo'yadi. Ungacha boshqa bo'limlar ochilmaydi.
4. Keyin bot kirishni eslab qoladi. Parol almashsa, hisob nofaol qilinsa yoki o'chirilsa, qayta kirish kerak.

Parol 5 marta (saytda 10 marta) xato kiritilsa, kirish 10 daqiqagacha yopiladi.

**Bot buyruqlari:** `/start`, `/ombor`, `/bugun`, `/ilova`, `/chiqish`, `/help`.

## Kompyuterda ishga tushirish

Node.js 22 va PostgreSQL kerak.

```bash
git clone https://github.com/xakimdjanov/metal-center-backend.git
cd metal-center-backend
npm ci
createdb metal_center      # bo'sh baza
cp .env.example .env       # qiymatlarni to'ldiring
npm run dev
```

Tekshirish: `curl http://localhost:5000/api/health` → `{"ok":true}`

Birinchi ishga tushganda jadvallar, birinchi boshliq (`ADMIN_PHONE`), metall turlari va xarajat kategoriyalari yaratiladi.

> Bitta bot tokeni bir vaqtda ikki joyda ishlamaydi. Kompyuterda prod tokenini ishlatmang: `BOT_TOKEN` ni bo'sh qoldiring yoki alohida test bot oching.

## Sozlamalar (`.env`)

| Nomi | Vazifasi |
|---|---|
| `PORT` | API porti, standart `5000` |
| `DB_HOST`, `DB_PORT`, `DB_NAME`, `DB_USER`, `DB_PASSWORD` | PostgreSQL ulanishi |
| `JWT_SECRET` | Token kaliti. Yaratish: `openssl rand -hex 48` |
| `JWT_EXPIRES_IN` | Token muddati, standart `12h` |
| `CORS_ORIGIN` | Ruxsat berilgan sayt manzillari, vergul bilan |
| `TRUST_PROXY` | Oldidagi proksilar soni, nginx uchun `1` |
| `BOT_TOKEN` | [@BotFather](https://t.me/BotFather) bergan token. Bo'sh bo'lsa bot ishlamaydi |
| `WEB_APP_URL` | Bot ochadigan sayt manzili (`https://`) |
| `ADMIN_NAME`, `ADMIN_PHONE`, `ADMIN_PASSWORD` | Birinchi boshliq. Parol bo'sh bo'lsa, tasodifiysi logda bir marta chiqadi |

`.env` faylini hech qachon GitHub'ga yuklamang.

## API

Barcha manzillar `/api` bilan boshlanadi. Kirishdan tashqari hammasiga `Authorization: Bearer <token>` kerak. Xato javobi: `{ "message": "..." }`.

| Manzil | Usul | Kimga |
|---|---|---|
| `/auth/login`, `/auth/telegram` | POST | hammaga |
| `/auth/me` | GET | kirganlarga |
| `/auth/password`, `/auth/logout` | POST | kirganlarga |
| `/users`, `/users/:id` | GET, POST, PATCH, DELETE | boshliq |
| `/metals`, `/metals/:id` | GET; POST, PATCH, DELETE | hamma; boshliq |
| `/purchases`, `/sales`, `/expenses` | GET; POST | hamma; boshliq va ishchi |
| `/purchases/:id/split` (saralash) | POST | boshliq |
| `/purchases/sorting` (narxiga qarab avtomatik saralash taklifi) | GET, POST | boshliq |
| `/purchases/:id` | PATCH | boshliq |
| `/employees`, `/employees/:id` | POST; PATCH, DELETE (boshliq) | boshliq va buxgalter |
| `/salaries/pdf`, `/salaries/excel` | GET | boshliq va buxgalter |
| `/salaries/workers/:id`, `/pdf`, `/excel` shu manzil ostida | GET | boshliq va buxgalter |
| `/salaries`, `/salaries/workers` | POST; GET | boshliq va buxgalter |
| `/purchases/:id/cancel`, `/sales/:id/cancel`, `/expenses/:id/cancel` | POST | boshliq |
| `/expense-categories`, `/expense-categories/:id` | GET; POST, PATCH | hamma; boshliq |
| `/dashboard` | GET | hamma |
| `/reports`, `/reports/pdf`, `/reports/excel` | GET | boshliq va buxgalter |
| `/reports/send` | POST | boshliq va buxgalter |
| `/audit` | GET | boshliq va buxgalter |

Ro'yxatlar `from`, `to`, `search`, `page`, `limit` kabi filtrlarni qabul qiladi.

## Serverga o'rnatish (Docker)

```bash
cp .env.example .env       # DB_NAME, DB_USER, DB_PASSWORD, JWT_SECRET, ADMIN_PHONE majburiy
docker compose up -d --build
docker compose logs -f api
```

`DB_HOST`, `DB_PORT` va `PORT` ni compose o'zi beradi. API faqat serverning o'zida, `127.0.0.1:5060` da ochiladi (`HOST_PORT` bilan o'zgaradi). Oldiga nginx va HTTPS qo'ying:

```nginx
location / {
    proxy_pass http://127.0.0.1:5060;
    proxy_set_header Host $host;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    proxy_set_header X-Forwarded-Proto $scheme;
}
```

**Yangilash**

```bash
git pull && docker compose up -d --build api
```

**Zaxira olish**

```bash
docker compose exec -T db sh -c 'pg_dump -U "$POSTGRES_USER" -Fc "$POSTGRES_DB"' > zaxira.dump
```

**Zaxiradan tiklash** (hozirgi ma'lumotlarni to'liq almashtiradi)

```bash
docker compose stop api
docker compose exec -T db sh -c 'dropdb --if-exists -f -U "$POSTGRES_USER" "$POSTGRES_DB" && createdb -U "$POSTGRES_USER" "$POSTGRES_DB" && pg_restore --no-owner -U "$POSTGRES_USER" -d "$POSTGRES_DB"' < zaxira.dump
docker compose up -d api
```

## Papkalar

```
app.js, server.js   Express ilovasi va ishga tushirish
bot.js              Telegram bot
config/             baza ulanishi
models/             jadvallar
routes/             manzillar, ruxsatlar va tekshiruvlar
controllers/        so'rovni xizmatga uzatish
services/           asosiy mantiq: ombor, sotuv, hisobot, eksport
middlewares/        kirish, rollar, xatolar
utils/              pul va kg hisobi, boshlang'ich ma'lumot
fonts/              PDF uchun shriftlar (kirill bilan)
```

Yangi jadval o'zi yaratiladi, lekin mavjud jadvalga yangi **ustun** o'zi qo'shilmaydi: uni `models/index.js` dagi `afterBulkSync` ichiga yozing.
