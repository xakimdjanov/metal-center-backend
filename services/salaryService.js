const { Op } = require('sequelize');
const { User, Expense, ExpenseCategory, sequelize } = require('../models');
const { AppError, today, dateRange } = require('../utils/helpers');
const { D, money } = require('../utils/money');
const audit = require('./auditService');

const CATEGORY = 'Ishchilar maoshi';
const PAID_ROLES = ['WORKER', 'ADMIN']; // oylik beriladigan rollar
const pad = (n) => String(n).padStart(2, '0');
const monthOf = (d) => (d instanceof Date ? `${d.getFullYear()}-${pad(d.getMonth() + 1)}` : String(d).slice(0, 7));
const monthLabel = (m) => m.split('-').reverse().join('.');

// Belgilangan oylik ixtiyoriy (null). O'zgarsa eski oylar hisobi buzilmasin: o'sha oyda amal qilgani olinadi
const salaryFor = (user, month) => {
  const history = user.salaryHistory || [];
  return (history.filter((h) => h.from <= month).pop() || history[0])?.amount ?? null;
};
const salaryFields = (user, value, month = monthOf(today())) => {
  const salary = value ? money(value) : null;
  return { salary, salaryHistory: [...(user?.salaryHistory || []).filter((h) => h.from < month), { from: month, amount: salary }] };
};
const employedIn = (u, month) => PAID_ROLES.includes(u.role) && monthOf(u.createdAt) <= month && (!u.deletedAt || monthOf(u.deletedAt) >= month);

const allUsers = () => User.unscoped().findAll({ attributes: ['id', 'firstName', 'role', 'salaryHistory', 'createdAt', 'deletedAt'], order: [['firstName', 'ASC'], ['id', 'ASC']] });
const sum = (rows) => rows.reduce((s, r) => s.plus(r.amount), D(0));
const line = (user, month, paid, monthPaid) => {
  const salary = salaryFor(user, month);
  const left = salary === null ? null : D(salary).minus(monthPaid);
  return { workerId: user.id, name: user.firstName, month, salary, paid: money(paid), remaining: left && money(left.gt(0) ? left : 0) };
};

// Tanlangan oyda har bir ishchi qancha olgani
const workers = async ({ month = monthOf(today()) }) => {
  const [users, payments] = await Promise.all([
    allUsers(),
    Expense.findAll({ where: { workerId: { [Op.ne]: null }, salaryMonth: month, status: 'ACTIVE' }, raw: true }),
  ]);
  return users.map((u) => ({ u, own: payments.filter((p) => p.workerId === u.id) }))
    // Hozirgi ishchilar har doim chiqadi: dasturga qo'shilishidan oldingi oy uchun ham oylik berish mumkin
    .filter(({ u, own }) => own.length || employedIn(u, month) || (PAID_ROLES.includes(u.role) && !u.deletedAt))
    .map(({ u, own }) => ({ ...line(u, month, sum(own), sum(own)), role: u.role, active: PAID_ROLES.includes(u.role) && !u.deletedAt }));
};

// Davrda berilgan oyliklar (to'lov sanasi bo'yicha). Foydalanuvchi tanlansa: u olgan yoki u bergan
const paidWhere = (q) => ({
  workerId: { [Op.ne]: null }, status: 'ACTIVE', ...dateRange('expenseDate', q.from, q.to),
  ...(q.userId ? { [Op.or]: [{ workerId: q.userId }, { createdBy: q.userId }] } : {}),
});

const paidTotal = async (q) => { const rows = await Expense.findAll({ where: paidWhere(q), attributes: ['amount'], raw: true }); return { amount: sum(rows), count: rows.length }; };

// Bitta ishchining butun tarixi: oylar bo'yicha qachon, qancha berilgani
const history = async (id) => {
  const user = await User.unscoped().findByPk(id, { attributes: ['id', 'firstName', 'role', 'salary', 'salaryHistory'] });
  const payments = user ? await Expense.findAll({
    where: { workerId: id }, include: [{ model: User, as: 'creator', attributes: ['id', 'firstName', 'role'] }],
    order: [['salaryMonth', 'DESC'], ['expenseDate', 'DESC'], ['id', 'DESC']],
  }) : [];
  if (!user || (!PAID_ROLES.includes(user.role) && !payments.length)) throw new AppError('Ishchi topilmadi', 404);
  const active = payments.filter((p) => p.status === 'ACTIVE');
  const months = [...new Set(payments.map((p) => p.salaryMonth))].map((month) => {
    const paid = sum(active.filter((p) => p.salaryMonth === month));
    return { ...line(user, month, paid, paid), payments: payments.filter((p) => p.salaryMonth === month) };
  });
  return { id: user.id, name: user.firstName, salary: user.salary, total: money(sum(active)), count: active.length, months };
};

// Hamma ishchilar bitta faylda: bitta oy yoki butun tarix
const exportAll = async ({ month }) => {
  const [users, payments] = await Promise.all([
    month ? workers({ month }) : allUsers().then((all) => all.map((u) => ({ workerId: u.id, name: u.firstName, active: PAID_ROLES.includes(u.role) && !u.deletedAt }))),
    Expense.findAll({
      where: { workerId: { [Op.ne]: null }, ...(month ? { salaryMonth: month } : {}) }, include: [{ model: User, as: 'creator', attributes: ['id', 'firstName', 'role'] }],
      order: [['salaryMonth', 'DESC'], ['expenseDate', 'DESC'], ['id', 'DESC']],
    }),
  ]);
  const people = (await allUsers()).filter((u) => users.some((x) => x.workerId === u.id && (x.active || payments.some((p) => p.workerId === u.id))));
  const active = payments.filter((p) => p.status === 'ACTIVE');
  const months = month ? [month] : [...new Set(active.map((p) => p.salaryMonth))];
  const rows = months.flatMap((m) => people.flatMap((u) => {
    const own = active.filter((p) => p.workerId === u.id && p.salaryMonth === m);
    if (!own.length && !(month || (employedIn(u, m) && salaryFor(u, m) !== null))) return [];
    return [line(u, m, sum(own), sum(own))];
  }));
  const names = Object.fromEntries(people.map((u) => [u.id, u.firstName]));
  return {
    month, total: money(sum(active)), rows,
    people: people.map((u) => { const own = active.filter((p) => p.workerId === u.id); return { name: u.firstName, count: own.length, total: money(sum(own)) }; }),
    payments: payments.map((p) => ({ ...p.toJSON(), name: names[p.workerId] })),
  };
};

// Hisobot uchun: davrda berilgan oyliklar (to'lov sanasi bo'yicha) va shu davrda hali olmaganlar
const report = async (q) => {
  if (q.metalId) return { rows: [], total: '0.00' };
  const [users, inPeriod, all] = await Promise.all([
    allUsers(),
    Expense.findAll({ where: paidWhere(q), raw: true }),
    Expense.findAll({ where: { workerId: { [Op.ne]: null }, status: 'ACTIVE', ...dateRange('expenseDate', null, q.to) }, raw: true }),
  ]);
  const months = new Set(inPeriod.map((p) => p.salaryMonth));
  const own = new Set();
  if (q.from) {
    const end = monthOf(q.to && q.to < today() ? q.to : today());
    for (let [y, m] = q.from.split('-').map(Number); `${y}-${pad(m)}` <= end && own.size < 120; m === 12 ? (y += 1, m = 1) : (m += 1)) {
      own.add(`${y}-${pad(m)}`); months.add(`${y}-${pad(m)}`);
    }
  }
  const rows = [];
  for (const month of [...months].sort()) {
    for (const u of users) {
      const of = (list) => list.filter((p) => p.workerId === u.id && p.salaryMonth === month);
      const paid = of(inPeriod);
      const expected = own.has(month) && employedIn(u, month) && salaryFor(u, month) !== null && (!q.userId || String(q.userId) === String(u.id));
      if (paid.length || expected) rows.push(line(u, month, sum(paid), sum(of(all))));
    }
  }
  return { rows, total: money(sum(inPeriod)) };
};

// Oylik Expense jadvalida workerId bilan yoziladi: sof foydadan ayriladi, lekin xarajatlardan alohida ko'rsatiladi
const pay = (req, data) => sequelize.transaction(async (t) => {
  const worker = await User.findOne({ where: { id: data.workerId, role: PAID_ROLES, deletedAt: null }, transaction: t, lock: t.LOCK.UPDATE });
  if (!worker) throw new AppError('Ishchi topilmadi', 404);
  const amount = money(data.amount);
  if (D(amount).lte(0)) throw new AppError('Summa 0 dan katta bo\'lishi kerak');
  let extra = '';
  if (data.salary !== undefined && !D(data.salary).eq(D(salaryFor(worker, data.month)))) {
    await worker.update(salaryFields(worker, data.salary, data.month), { transaction: t });
    extra = `. Belgilangan oylik: ${worker.salary ? Number(worker.salary) : 'yo\'q'}`;
  }
  const [category] = await ExpenseCategory.findOrCreate({ where: { name: CATEGORY }, transaction: t });
  const label = `${worker.firstName}: ${monthLabel(data.month)} oyligi`;
  const expense = await Expense.create({
    categoryId: category.id, workerId: worker.id, salaryMonth: data.month, amount,
    description: data.note ? `${label}. ${data.note}` : label,
    expenseDate: data.date || today(), createdBy: req.user.id,
  }, { transaction: t });
  await audit.log(req, { action: 'SALARY_PAY', module: 'SALARIES', entityId: expense.id, newData: expense.toJSON(), amount, description: `Oylik berildi. ${label}${extra}` }, t);
  return expense;
});

module.exports = { workers, history, exportAll, report, paidTotal, pay, salaryFields, monthLabel };
