const { User } = require('./models');
const bcrypt = require('bcrypt');
const { normalizePhone } = require('./services/userService');
const audit = require('./services/auditService');
const metalService = require('./services/metalService');
const financeService = require('./services/financeService');
const { today } = require('./utils/helpers');
const tg = require('./services/telegramService');

const WEB_APP_URL = process.env.WEB_APP_URL || '';
const ROLE = { ADMIN: 'Boshliq', WORKER: 'Ishchi', ACCOUNTANT: 'Buxgalter' };
const MAX_TRIES = 5;
const LOCK_MS = 10 * 60 * 1000;
const BTN = { app: '🌐 Ilovani ochish', stock: '📦 Ombor', today: '📊 Bugun', logout: '🚪 Chiqish' };

// Faqat kirish jarayoni xotirada turadi; kirgan hisob bazada saqlanadi (TelegramSession)
const pending = new Map(); // chatId -> { step, userId }
const fails = new Map(); // chatId -> { count, until }

const esc = (s) => String(s ?? '').replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]));
const nf = (v) => Number(v || 0).toLocaleString('ru-RU', { maximumFractionDigits: 3 }).replace(/\u00a0/g, ' ');
const som = (v) => `${nf(v)} so'm`;
const send = (chat_id, text, reply_markup) => tg.call('sendMessage', { chat_id, text, parse_mode: 'HTML', ...(reply_markup ? { reply_markup } : {}) });

const phoneKeyboard = { keyboard: [[{ text: '📱 Telefon raqamni yuborish', request_contact: true }]], resize_keyboard: true, one_time_keyboard: true };
const menuKeyboard = { keyboard: [[{ text: BTN.app }], [{ text: BTN.stock }, { text: BTN.today }], [{ text: BTN.logout }]], resize_keyboard: true, is_persistent: true };
// Pastki klaviaturadagi web_app tugmasi foydalanuvchini tanitmaydi (initData bo'sh), shuning uchun ilova inline tugmada
const appButton = () => {
  if (!WEB_APP_URL) return undefined;
  const button = WEB_APP_URL.startsWith('https://') ? { web_app: { url: WEB_APP_URL } } : { url: WEB_APP_URL };
  return { inline_keyboard: [[{ text: BTN.app, ...button }]] };
};

// Matn maydoni yonidagi "Ilova" tugmasi: faqat kirgan foydalanuvchining chatida
const setMenuButton = async (chatId, on = true) => {
  if (!WEB_APP_URL.startsWith('https://')) return;
  await tg.call('setChatMenuButton', { chat_id: chatId, menu_button: on ? { type: 'web_app', text: 'Ilova', web_app: { url: WEB_APP_URL } } : { type: 'commands' } });
};

const NEW_PASS = '🔐 Sizda bir martalik parol. Ilovani oching va o\'zingizning yangi parolingizni o\'rnating.';

const askPhone = (chatId, text) => { pending.set(chatId, { step: 'phone' }); return send(chatId, text, phoneKeyboard); };

async function welcome(chatId, user) {
  await send(chatId, `Assalomu alaykum, <b>${esc(user.firstName)}</b>! 👋\n${user.mustChangePassword ? NEW_PASS : 'Siz tizimdasiz, qayta kirish shart emas.'}`, menuKeyboard);
  await send(chatId, 'Ilovani quyidagi tugma orqali oching:', appButton());
  await setMenuButton(chatId);
}

async function handlePhone(chatId, raw) {
  const phone = normalizePhone(raw);
  if (!/^\+\d{9,15}$/.test(phone)) return askPhone(chatId, "Raqam noto'g'ri. Masalan: +998901234567");
  const user = await User.findOne({ where: { phone } });
  if (!user) return askPhone(chatId, "Bu raqam tizimda topilmadi. Boshliqqa murojaat qiling yoki boshqa raqam yuboring.");
  if (user.status === 'BLOCKED') { pending.delete(chatId); return send(chatId, "Hisobingiz faol emas. Boshliqqa murojaat qiling.", { remove_keyboard: true }); }
  pending.set(chatId, { step: 'password', userId: user.id });
  return send(chatId, `✅ Raqam: ${esc(phone)}\n\n🔑 Endi parolingizni yozing${user.mustChangePassword ? ' (boshliq bergan bir martalik parol)' : ''}. Xavfsizlik uchun xabaringiz darhol o'chiriladi.`, { remove_keyboard: true });
}

async function handlePassword(chatId, msg) {
  tg.call('deleteMessage', { chat_id: chatId, message_id: msg.message_id }).catch(() => {});
  const { userId } = pending.get(chatId);
  const user = await User.scope('withPassword').findByPk(userId);
  if (!user || user.status === 'BLOCKED') return askPhone(chatId, 'Hisob topilmadi yoki faol emas. Raqamni qayta yuboring.');
  if (!(await bcrypt.compare(String(msg.text || ''), user.password))) {
    const count = (fails.get(chatId)?.count || 0) + 1;
    if (count >= MAX_TRIES) {
      fails.set(chatId, { count: 0, until: Date.now() + LOCK_MS });
      pending.delete(chatId);
      return send(chatId, "⛔ Parol 5 marta noto'g'ri kiritildi. 10 daqiqadan keyin /start bosing.");
    }
    fails.set(chatId, { count, until: 0 });
    return send(chatId, `❌ Parol noto'g'ri. Yana ${MAX_TRIES - count} ta urinish qoldi.`);
  }
  pending.delete(chatId);
  fails.delete(chatId);
  await tg.link(chatId, user.id);
  await audit.log({ user, ip: 'telegram-bot' }, { action: 'LOGIN', module: 'AUTH', entityId: user.id, description: 'Tizimga Telegram bot orqali kirdi' });
  await send(chatId, `✅ Xush kelibsiz, <b>${esc(user.firstName)}</b>!\nRol: ${ROLE[user.role]}\n\n${user.mustChangePassword ? NEW_PASS : 'Endi har safar parol kiritish shart emas.'}`, menuKeyboard);
  await send(chatId, 'Ilovani quyidagi tugma orqali oching:', appButton());
  await setMenuButton(chatId);
}

async function showStock(chatId) {
  const metals = (await metalService.list()).filter((m) => Number(m.currentStock) > 0);
  if (!metals.length) return send(chatId, "📦 Ombor bo'sh.", appButton());
  const total = metals.reduce((a, m) => a + Number(m.currentStock), 0);
  return send(chatId, `📦 <b>Ombor qoldig'i</b>\n\n${metals.map((m) => `• ${esc(m.name)}: <b>${nf(m.currentStock)} kg</b>`).join('\n')}\n\nJami: <b>${nf(total)} kg</b>`, appButton());
}

async function showToday(chatId, user) {
  const t = today();
  const { today: d } = await financeService.dashboard({ user }, { from: t, to: t });
  const lines = [
    `📊 <b>Bugun, ${t.split('-').reverse().join('.')}</b>`, '',
    `📥 Kirim: <b>${nf(d.purchaseKg)} kg</b> · ${som(d.purchaseAmount)}`,
    `📤 Sotuv: <b>${nf(d.saleKg)} kg</b> · ${som(d.revenue)}`,
    `🧾 Xarajat: ${som(d.expenses)}`,
  ];
  if (d.netProfit !== undefined) lines.push(`💰 Sof foyda: <b>${som(d.netProfit)}</b>`);
  return send(chatId, lines.join('\n'), appButton());
}

const askLogout = (chatId) => send(chatId, '🚪 Hisobdan chiqmoqchimisiz?\nQayta kirish uchun telefon raqam va parol kerak bo\'ladi.', {
  inline_keyboard: [[{ text: '✅ Ha, chiqish', callback_data: 'logout:yes' }, { text: "↩️ Yo'q, qolish", callback_data: 'logout:no' }]],
});

async function logout(chatId, session) {
  pending.delete(chatId);
  await tg.unlink(chatId);
  await setMenuButton(chatId, false);
  await audit.log({ user: session.User, ip: 'telegram-bot' }, { action: 'LOGOUT', module: 'AUTH', entityId: session.userId, description: 'Telegram botdan chiqdi' });
  return send(chatId, 'Hisobdan chiqdingiz. Qayta kirish uchun /start bosing.', { remove_keyboard: true });
}

async function handleCallback(cb) {
  await tg.call('answerCallbackQuery', { callback_query_id: cb.id });
  const chatId = cb.message?.chat.id;
  if (cb.message?.chat.type !== 'private' || !['logout:yes', 'logout:no'].includes(cb.data)) return;
  // Savol javob berilgach yo'qoladi, ikki marta bosib bo'lmaydi
  await tg.call('deleteMessage', { chat_id: chatId, message_id: cb.message.message_id });
  const session = await tg.sessionOf(chatId);
  if (!session) { await send(chatId, 'Siz tizimdan chiqqansiz. Kirish uchun /start bosing.', { remove_keyboard: true }); return; }
  if (cb.data === 'logout:yes') await logout(chatId, session);
  else await send(chatId, '👍 Siz tizimda qoldingiz.', appButton());
}

const HELP = 'Buyruqlar:\n/start — bosh menyu\n/ilova — ilovani ochish\n/ombor — ombor qoldig\'i\n/bugun — bugungi natija\n/chiqish — hisobdan chiqish';

async function handleUpdate(update) {
  if (update.callback_query) return handleCallback(update.callback_query);
  const msg = update.message;
  if (!msg || msg.chat.type !== 'private') return undefined; // guruhda moliyaviy ma'lumot berilmaydi
  const chatId = msg.chat.id;
  const text = (msg.text || '').trim();
  const cmd = text.split(/[\s@]/)[0].toLowerCase();
  const session = await tg.sessionOf(chatId);

  if (cmd === '/chiqish' || cmd === '/logout' || text === BTN.logout) {
    return session ? askLogout(chatId) : send(chatId, 'Siz tizimga kirmagansiz. Kirish uchun /start bosing.', { remove_keyboard: true });
  }
  if (cmd === '/help' || cmd === '/yordam') return send(chatId, HELP);

  if (session) {
    pending.delete(chatId);
    if (session.User.mustChangePassword && (['/ombor', '/bugun'].includes(cmd) || [BTN.stock, BTN.today].includes(text))) return send(chatId, NEW_PASS, appButton());
    if (cmd === '/ombor' || text === BTN.stock) return showStock(chatId);
    if (cmd === '/bugun' || text === BTN.today) return showToday(chatId, session.User);
    if (cmd === '/ilova' || text === BTN.app) return send(chatId, 'Ilovani quyidagi tugma orqali oching:', appButton());
    if (cmd === '/start' || cmd === '/login') return welcome(chatId, session.User);
    return send(chatId, `Buyruqni tushunmadim.\n\n${HELP}`, menuKeyboard);
  }

  const lock = (fails.get(chatId)?.until || 0) - Date.now();
  if (lock > 0) return send(chatId, `⛔ Juda ko'p urinish. ${Math.ceil(lock / 60000)} daqiqadan keyin urinib ko'ring.`);
  const step = pending.get(chatId)?.step;
  if (msg.contact) {
    if (msg.contact.user_id !== msg.from.id) return askPhone(chatId, "Iltimos, o'zingizning raqamingizni tugma orqali yuboring.");
    return handlePhone(chatId, msg.contact.phone_number);
  }
  if (step === 'phone' && text && !text.startsWith('/')) return handlePhone(chatId, text);
  if (step === 'password' && text && !text.startsWith('/')) return handlePassword(chatId, msg);
  await setMenuButton(chatId, false);
  return askPhone(chatId, `Assalomu alaykum, ${esc(msg.from?.first_name || 'hurmatli foydalanuvchi')}! 👋\n\n<b>Metal Center</b> tizimiga kirish uchun telefon raqamingizni yuboring. Bu faqat bir marta kerak.`);
}

let offset = 0;
let running = false;
const sleep = (ms) => new Promise((r) => { setTimeout(r, ms); });

async function poll() {
  while (running) {
    try {
      const data = await tg.call('getUpdates', { timeout: 25, offset, allowed_updates: ['message', 'callback_query'] }, { timeout: 40000 });
      if (!data.ok) await sleep(5000);
      for (const upd of data.result || []) {
        offset = upd.update_id + 1;
        try { await handleUpdate(upd); } catch (e) {
          console.error('Bot update xato:', e.message);
          if (upd.message) send(upd.message.chat.id, "Xatolik yuz berdi. Birozdan keyin qayta urinib ko'ring.").catch(() => {});
        }
      }
    } catch (e) {
      console.error('Bot poll xato:', e.message);
      await sleep(3000);
    }
  }
}

async function setup() {
  await tg.call('deleteWebhook');
  await tg.call('setMyCommands', { commands: [
    { command: 'start', description: 'Bosh menyu' }, { command: 'ombor', description: "Ombor qoldig'i" },
    { command: 'bugun', description: 'Bugungi natija' }, { command: 'ilova', description: 'Ilovani ochish' },
    { command: 'chiqish', description: 'Hisobdan chiqish' },
  ] });
  await tg.call('setChatMenuButton', { menu_button: { type: 'commands' } }); // kirmaganlarda ilova tugmasi yo'q
}

function startBot() {
  if (!process.env.BOT_TOKEN) { console.log('BOT_TOKEN topilmadi, Telegram bot ishga tushmadi.'); return; }
  if (running) return;
  running = true;
  console.log('Telegram bot ishga tushdi (polling).');
  poll();
  (async () => {
    for (let i = 0; i < 5; i++) {
      try { await setup(); return; } catch (e) { console.error('Bot sozlash xato:', e.message); await sleep(10000); }
    }
  })();
}

function stopBot() { running = false; }

module.exports = { startBot, stopBot, handleUpdate };
