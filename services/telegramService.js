const crypto = require('crypto');
const net = require('net');
const { TelegramSession, User } = require('../models');
const { AppError } = require('../utils/helpers');

// Node standart holatda ulanishni 250 ms da uzadi; Telegramgacha ~200 ms, shuning uchun "fetch failed" chiqardi
net.setDefaultAutoSelectFamilyAttemptTimeout(5000);

const TOKEN = () => process.env.BOT_TOKEN;
const MAX_AGE = 24 * 60 * 60; // initData amal qilish muddati (soniya)

const call = async (method, body, { timeout = 20000 } = {}) => {
  const form = body instanceof FormData;
  const res = await fetch(`https://api.telegram.org/bot${TOKEN()}/${method}`, {
    method: 'POST',
    ...(form ? {} : { headers: { 'Content-Type': 'application/json' } }),
    body: form ? body : JSON.stringify(body || {}),
    signal: AbortSignal.timeout(timeout),
  });
  const data = await res.json().catch(() => ({ ok: false, description: `HTTP ${res.status}` }));
  if (!data.ok) console.error('TG API xato:', method, data.description);
  return data;
};

// Telegram ilovasi yuborgan initData imzosini tekshiradi va foydalanuvchi ID sini qaytaradi
const verifyInitData = (initData) => {
  const bad = () => new AppError('Telegram ma\'lumoti yaroqsiz. Ilovani bot orqali qayta oching', 401);
  if (!TOKEN() || typeof initData !== 'string' || !initData) throw bad();
  const params = new URLSearchParams(initData);
  const hash = Buffer.from(params.get('hash') || '', 'hex');
  params.delete('hash');
  const check = [...params].map(([k, v]) => `${k}=${v}`).sort().join('\n');
  const secret = crypto.createHmac('sha256', 'WebAppData').update(TOKEN()).digest();
  const own = crypto.createHmac('sha256', secret).update(check).digest();
  if (hash.length !== own.length || !crypto.timingSafeEqual(hash, own)) throw bad();
  if (Date.now() / 1000 - Number(params.get('auth_date')) > MAX_AGE) throw bad();
  let id;
  try { id = JSON.parse(params.get('user')).id; } catch { throw bad(); }
  if (!id) throw bad();
  return String(id);
};

// Bot nomi tokendan olinadi va eslab qolinadi
let username;
const botUsername = async () => {
  if (!username) username = (await call('getMe').catch(() => null))?.result?.username;
  if (!username) throw new AppError('Bot nomini olib bo\'lmadi. Internetni tekshirib, qayta urining', 502);
  return username;
};

// Bog'langan hisob: bloklangan yoki o'chirilgan bo'lsa null
const sessionOf = async (telegramId) => {
  const session = await TelegramSession.findByPk(String(telegramId), { include: [User] });
  return session?.User?.status === 'ACTIVE' ? session : null;
};
const link = (telegramId, userId) => TelegramSession.upsert({ telegramId: String(telegramId), userId, lastSeenAt: new Date() });
const unlink = (telegramId) => TelegramSession.destroy({ where: { telegramId: String(telegramId) } });
const unlinkUser = (userId, transaction) => TelegramSession.destroy({ where: { userId }, transaction });

const sendDocument = async (chatId, buffer, filename, caption) => {
  const form = new FormData();
  form.append('chat_id', String(chatId));
  form.append('caption', caption);
  form.append('document', new Blob([buffer]), filename);
  const r = await call('sendDocument', form, { timeout: 60000 });
  if (!r.ok) throw new AppError('Faylni Telegramga yuborib bo\'lmadi. Botda /start bosib, qayta urining', 502);
};

module.exports = { call, botUsername, verifyInitData, sessionOf, link, unlink, unlinkUser, sendDocument };
