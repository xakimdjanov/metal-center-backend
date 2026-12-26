const bcrypt = require('bcrypt');
const jwt = require('jsonwebtoken');
const { Op, fn, col } = require('sequelize');
const { User, AuditLog, Purchase, Sale, Expense, OperationCancellation, TelegramSession, sequelize } = require('../models');
const { AppError, paginate, paged } = require('../utils/helpers');
const { money, kg } = require('../utils/money');
const audit = require('./auditService');
const tg = require('./telegramService');
const { salaryFields } = require('./salaryService');

const REOPEN_MS = 30 * 60 * 1000;
// 901234567, 998901234567 va +998 90 123-45-67 bir xil raqam
const normalizePhone = (p) => {
  const d = String(p || '').replace(/\D/g, '');
  if (!d) return '';
  return `+${d.length === 9 ? '998' : ''}${d}`;
};
const publicUser = (u) => { const o = u.toJSON(); delete o.password; delete o.lastName; delete o.deletedAt; delete o.salaryHistory; delete o.noLogin; delete o.contactPhone; return o; };
const issue = (user) => ({
  token: jwt.sign({ id: user.id, role: user.role }, process.env.JWT_SECRET, { expiresIn: process.env.JWT_EXPIRES_IN || '12h' }),
  user: publicUser(user),
});

// Parolni terib topishga qarshi: 10 daqiqada 10 ta xato
const tries = new Map(); // raqam+ip -> { count, until }
const MAX_TRIES = 10;
const TRY_MS = 10 * 60 * 1000;

const login = async (req, { phone, password, initData }) => {
  const key = `${normalizePhone(phone)}|${req.ip}`;
  if (tries.size > 5000) for (const [k, v] of tries) if (v.until < Date.now()) tries.delete(k);
  let t = tries.get(key);
  if (!t || t.until < Date.now()) t = { count: 0, until: Date.now() + TRY_MS };
  if (t.count >= MAX_TRIES) throw new AppError(`Juda ko'p urinish. ${Math.ceil((t.until - Date.now()) / 60000)} daqiqadan keyin urinib ko'ring`, 429);
  t.count += 1;
  tries.set(key, t);
  const user = await User.scope('withPassword').findOne({ where: { phone: normalizePhone(phone) } });
  if (!user || !(await bcrypt.compare(String(password), user.password))) throw new AppError('Telefon raqam yoki parol noto\'g\'ri', 401);
  if (user.status === 'BLOCKED') throw new AppError('Foydalanuvchi faol emas', 403);
  tries.delete(key);
  // Telegram ichida kirilsa, keyingi safar parol so'ralmaydi
  if (initData) await tg.link(tg.verifyInitData(initData), user.id);
  req.user = user;
  await audit.log(req, { action: 'LOGIN', module: 'AUTH', entityId: user.id, description: initData ? 'Tizimga Telegram ilovasida kirdi' : 'Tizimga kirdi' });
  return issue(user);
};

// Botda kirgan foydalanuvchi ilovani parolsiz ochadi
const telegramLogin = async (req, { initData }) => {
  const session = await tg.sessionOf(tg.verifyInitData(initData));
  if (!session) throw new AppError('Avval tizimga kiring', 401);
  const idle = Date.now() - new Date(session.lastSeenAt).getTime();
  await session.update({ lastSeenAt: new Date() });
  if (idle > REOPEN_MS) {
    req.user = session.User;
    await audit.log(req, { action: 'LOGIN', module: 'AUTH', entityId: session.userId, description: 'Ilovani Telegram orqali ochdi' });
  }
  return issue(session.User);
};

const logout = async (req, { initData } = {}) => {
  if (initData) { try { await tg.unlink(tg.verifyInitData(initData)); } catch { /* muddati o'tgan initData chiqishga xalaqit bermasin */ } }
  return audit.log(req, { action: 'LOGOUT', module: 'AUTH', entityId: req.user.id, description: 'Tizimdan chiqdi' });
};

// Bir martalik parolni egasi o'z paroliga almashtiradi
const setPassword = (req, password) => sequelize.transaction(async (t) => {
  const user = await User.scope('withPassword').findByPk(req.user.id, { transaction: t, lock: t.LOCK.UPDATE });
  if (!user.mustChangePassword) throw new AppError('Parol allaqachon almashtirilgan', 409);
  if (await bcrypt.compare(password, user.password)) throw new AppError('Yangi parol bir martalik paroldan farq qilsin', 422);
  await user.update({ password: await bcrypt.hash(password, 10), mustChangePassword: false }, { transaction: t });
  await audit.log(req, { action: 'PASSWORD_CHANGE', module: 'AUTH', entityId: user.id, description: 'Bir martalik parolni almashtirdi' }, t);
  return publicUser(user);
});

const lastLogins = async (ids) => {
  const rows = await AuditLog.findAll({
    where: { userId: { [Op.in]: ids }, action: 'LOGIN' }, raw: true, group: ['userId'],
    attributes: ['userId', [fn('MAX', col('createdAt')), 'at'], [fn('COUNT', col('id')), 'count']],
  });
  return Object.fromEntries(rows.map((r) => [r.userId, r]));
};

const list = async (q) => {
  const p = paginate(q);
  const where = { deletedAt: null, noLogin: false };
  if (q.role) where.role = q.role;
  if (q.status) where.status = q.status;
  if (q.search) where[Op.or] = ['firstName', 'phone'].map((f) => ({ [f]: { [Op.iLike]: `%${q.search}%` } }));
  const result = await User.findAndCountAll({ where, order: [['id', 'ASC']], limit: p.limit, offset: p.offset });
  const logins = await lastLogins(result.rows.map((u) => u.id));
  result.rows = result.rows.map((u) => ({ ...publicUser(u), lastLoginAt: logins[u.id]?.at || null }));
  return paged(result, p);
};

const detail = async (id) => {
  const user = await User.findOne({ where: { id, deletedAt: null, noLogin: false } });
  if (!user) throw new AppError('Foydalanuvchi topilmadi', 404);
  const totals = async (Model, sums, extra = {}) => {
    const r = await Model.findOne({
      where: { createdBy: id, status: 'ACTIVE', ...extra }, raw: true,
      attributes: [[fn('COUNT', col('id')), 'count'], ...sums.map((f) => [fn('COALESCE', fn('SUM', col(f)), 0), f])],
    });
    return { count: Number(r.count), amount: money(r.totalAmount ?? r.amount), ...(r.quantity !== undefined ? { kg: kg(r.quantity) } : {}) };
  };
  const [logins, last, purchases, sales, expenses, cancellations, telegram, salaryPaid] = await Promise.all([
    lastLogins([user.id]),
    AuditLog.findOne({ where: { userId: id }, order: [['createdAt', 'DESC']], attributes: ['createdAt'] }),
    totals(Purchase, ['totalAmount', 'quantity']), totals(Sale, ['totalAmount', 'quantity']), totals(Expense, ['amount'], { workerId: null }),
    OperationCancellation.count({ where: { cancelledBy: id } }),
    TelegramSession.count({ where: { userId: id } }),
    Expense.sum('amount', { where: { workerId: id, status: 'ACTIVE' } }),
  ]);
  return {
    ...publicUser(user),
    stats: {
      lastLoginAt: logins[user.id]?.at || null, loginCount: Number(logins[user.id]?.count || 0),
      lastActivityAt: last?.createdAt || null, purchases, sales, expenses, cancellations, telegram: telegram > 0, salaryPaid: money(salaryPaid),
    },
  };
};

const create = (req, data) => sequelize.transaction(async (t) => {
  const user = await User.create({
    firstName: data.firstName, phone: normalizePhone(data.phone),
    password: await bcrypt.hash(data.password, 10), role: data.role, status: data.status || 'ACTIVE', mustChangePassword: true,
    ...(data.salary && data.role !== 'ACCOUNTANT' && salaryFields(null, data.salary)),
  }, { transaction: t });
  const out = publicUser(user);
  await audit.log(req, { action: 'USER_CREATE', module: 'USERS', entityId: user.id, newData: out, description: `Foydalanuvchi yaratildi: ${user.firstName} (${user.role})` }, t);
  return out;
});

const update = (req, id, data) => sequelize.transaction(async (t) => {
  const user = await User.findOne({ where: { id, deletedAt: null, noLogin: false }, transaction: t, lock: t.LOCK.UPDATE });
  if (!user) throw new AppError('Foydalanuvchi topilmadi', 404);
  if (user.id === req.user.id && (data.status === 'BLOCKED' || (data.role && data.role !== 'ADMIN'))) {
    throw new AppError('O\'zingizni bloklay yoki rolingizni o\'zgartira olmaysiz');
  }
  const old = publicUser(user);
  const fields = {};
  for (const f of ['firstName', 'role', 'status']) if (data[f] !== undefined) fields[f] = data[f];
  if (data.salary !== undefined && Number(data.salary || 0) !== Number(user.salary || 0)) Object.assign(fields, salaryFields(user, data.salary));
  if (data.phone) fields.phone = normalizePhone(data.phone);
  if (data.password) {
    fields.password = await bcrypt.hash(data.password, 10);
    // Boshliq boshqa odamga bergan parol bir martalik, o'ziniki esa doimiy
    fields.mustChangePassword = user.id !== req.user.id;
  }
  await user.update(fields, { transaction: t });
  // Parol almashsa yoki hisob o'chirilsa, botdagi saqlangan kirish bekor bo'ladi
  if (data.password || data.status === 'BLOCKED') await tg.unlinkUser(user.id, t);
  const out = publicUser(user);

  let action = 'USER_UPDATE';
  let description = `Foydalanuvchi ma'lumoti o'zgartirildi: ${user.firstName}${data.password ? ' (parol yangilandi)' : ''}`;
  if (data.role && data.role !== old.role) { action = 'USER_ROLE_CHANGE'; description = `${user.firstName}: rol o'zgartirildi, ${old.role} → ${data.role}`; }
  if (data.status && data.status !== old.status) {
    action = data.status === 'BLOCKED' ? 'USER_BLOCK' : 'USER_ACTIVATE';
    description = `${user.firstName} ${data.status === 'BLOCKED' ? 'bloklandi' : 'faollashtirildi'}`;
  }
  await audit.log(req, { action, module: 'USERS', entityId: user.id, oldData: old, newData: out, description }, t);
  return out;
});

// Yozuv bazada qoladi (hisobotlarda kim qilgani ko'rinsin), lekin raqami bo'shaydi va kirish yopiladi
const remove = (req, id) => sequelize.transaction(async (t) => {
  if (Number(id) === req.user.id) throw new AppError('O\'zingizni o\'chira olmaysiz');
  const user = await User.findOne({ where: { id, deletedAt: null, noLogin: false }, transaction: t, lock: t.LOCK.UPDATE });
  if (!user) throw new AppError('Foydalanuvchi topilmadi', 404);
  const old = publicUser(user);
  await user.update({ status: 'BLOCKED', phone: `del${user.id}`, password: '!', deletedAt: new Date() }, { transaction: t });
  await tg.unlinkUser(user.id, t);
  await audit.log(req, { action: 'USER_DELETE', module: 'USERS', entityId: user.id, oldData: old, description: `Foydalanuvchi o'chirildi: ${user.firstName} (${old.phone})` }, t);
  return { message: 'OK' };
});

module.exports = { remove, setPassword, login, telegramLogin, logout, list, detail, create, update, normalizePhone };
