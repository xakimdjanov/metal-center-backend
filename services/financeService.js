const { fn, col, Op } = require('sequelize');
const { Purchase, Sale, Expense, Metal, ExpenseCategory, AuditLog } = require('../models');
const { dateRange, today } = require('../utils/helpers');
const { D, money, kg } = require('../utils/money');
const salaryService = require('./salaryService');
const metalService = require('./metalService');

const sumOf = async (Model, field, dateField, q, extra = {}) => {
  const where = { status: 'ACTIVE', ...dateRange(dateField, q.from, q.to), ...extra };
  if (q.metalId && Model !== Expense) where.metalId = q.metalId;
  if (q.userId) where.createdBy = q.userId;
  const fields = Array.isArray(field) ? field : [field];
  const row = await Model.findOne({
    where, raw: true,
    attributes: [...fields.map((f) => [fn('COALESCE', fn('SUM', col(f)), 0), f]), [fn('COUNT', col('id')), 'count']],
  });
  return row;
};

// Asosiy moliyaviy ko'rsatkichlar: Sof foyda = Tushum − Tannarx − Xarajat − Ishchilar oyligi
const summary = async (q = {}) => {
  const [p, s, e, w] = await Promise.all([
    sumOf(Purchase, ['quantity', 'totalAmount'], 'purchaseDate', q),
    sumOf(Sale, ['quantity', 'totalAmount', 'costAmount', 'profit'], 'saleDate', q),
    q.metalId ? { amount: 0, count: 0 } : sumOf(Expense, 'amount', 'expenseDate', q, { workerId: null }),
    q.metalId ? { amount: 0, count: 0 } : salaryService.paidTotal(q),
  ]);
  const revenue = D(s.totalAmount);
  const cost = D(s.costAmount);
  const expenses = D(e.amount);
  const salaries = D(w.amount);
  const gross = revenue.minus(cost);
  return {
    purchaseKg: kg(p.quantity),
    purchaseAmount: money(p.totalAmount),
    purchaseCount: Number(p.count),
    saleKg: kg(s.quantity),
    revenue: money(revenue),
    cost: money(cost),
    grossProfit: money(gross),
    saleCount: Number(s.count),
    expenses: money(expenses),
    expenseCount: Number(e.count),
    salaryAmount: money(salaries),
    netProfit: money(gross.minus(expenses).minus(salaries)),
    operationCount: Number(p.count) + Number(s.count) + Number(e.count) + Number(w.count),
  };
};

const stockTotals = async (metalId) => {
  const stock = await metalService.stockByMetal();
  let remaining = D(0); let value = D(0);
  for (const [id, s] of Object.entries(stock)) {
    if (metalId && String(id) !== String(metalId)) continue;
    remaining = remaining.plus(s.remaining); value = value.plus(s.cost);
  }
  return { stockKg: kg(remaining), stockValue: money(value) };
};

// Davr oxiridagi qoldiq = (davr oxirigacha kirim) − (davr oxirigacha sotuv)
const stockAt = async (to, metalId) => {
  const extraP = to ? { purchaseDate: { [Op.lte]: to } } : {};
  const extraS = to ? { saleDate: { [Op.lte]: to } } : {};
  const q = { metalId };
  const [p, s] = await Promise.all([
    sumOf(Purchase, 'quantity', 'purchaseDate', q, extraP),
    sumOf(Sale, 'quantity', 'saleDate', q, extraS),
  ]);
  return kg(D(p.quantity).minus(s.quantity));
};

const dailySeries = async (q) => {
  const group = async (Model, dateField, fields, extra = {}) => {
    const where = { ...extra, status: 'ACTIVE', ...dateRange(dateField, q.from, q.to) };
    return Model.findAll({
      where, raw: true, group: [dateField],
      attributes: [[col(dateField), 'date'], ...fields.map((f) => [fn('SUM', col(f)), f])],
    });
  };
  const [p, s, e, w] = await Promise.all([
    group(Purchase, 'purchaseDate', ['totalAmount', 'quantity']),
    group(Sale, 'saleDate', ['totalAmount', 'costAmount', 'quantity']),
    group(Expense, 'expenseDate', ['amount'], { workerId: null }),
    group(Expense, 'expenseDate', ['amount'], { workerId: { [Op.ne]: null } }),
  ]);
  const map = {};
  const get = (d) => (map[d] ||= { date: d, purchase: D(0), sale: D(0), cost: D(0), expense: D(0), salary: D(0), purchaseKg: D(0), saleKg: D(0) });
  p.forEach((r) => { const x = get(r.date); x.purchase = D(r.totalAmount); x.purchaseKg = D(r.quantity); });
  s.forEach((r) => { const x = get(r.date); x.sale = D(r.totalAmount); x.cost = D(r.costAmount); x.saleKg = D(r.quantity); });
  e.forEach((r) => { get(r.date).expense = D(r.amount); });
  w.forEach((r) => { get(r.date).salary = D(r.amount); });

  // Bo'sh kunlarni to'ldirish (90 kungacha)
  if (q.from && q.to) {
    const start = new Date(q.from); const end = new Date(q.to);
    if ((end - start) / 86400000 <= 90) {
      for (let d = new Date(start); d <= end; d.setDate(d.getDate() + 1)) get(d.toISOString().slice(0, 10));
    }
  }
  return Object.values(map).sort((a, b) => a.date.localeCompare(b.date)).map((x) => ({
    date: x.date,
    purchase: Number(money(x.purchase)), sale: Number(money(x.sale)), expense: Number(money(x.expense)), salary: Number(money(x.salary)),
    purchaseKg: Number(kg(x.purchaseKg)), saleKg: Number(kg(x.saleKg)),
    profit: Number(money(x.sale.minus(x.cost).minus(x.expense).minus(x.salary))),
  }));
};

const topMetals = async (q) => {
  const rows = await Sale.findAll({
    where: { status: 'ACTIVE', ...dateRange('saleDate', q.from, q.to), ...(q.metalId ? { metalId: q.metalId } : {}), ...(q.userId ? { createdBy: q.userId } : {}) },
    include: [{ model: Metal, attributes: [] }],
    attributes: ['metalId', [col('Metal.name'), 'name'], [fn('SUM', col('Sale.quantity')), 'kg'], [fn('SUM', col('Sale.totalAmount')), 'amount']],
    group: ['Sale.metalId', 'Metal.id', 'Metal.name'],
    order: [[fn('SUM', col('Sale.quantity')), 'DESC']],
    limit: 6, raw: true,
  });
  return rows.map((r) => ({ name: r.name, kg: Number(kg(r.kg)), amount: Number(money(r.amount)) }));
};

const expensesByCategory = async (q) => {
  const rows = await Expense.findAll({
    where: { workerId: null, status: 'ACTIVE', ...dateRange('expenseDate', q.from, q.to), ...(q.userId ? { createdBy: q.userId } : {}) },
    include: [{ model: ExpenseCategory, as: 'category', attributes: [] }],
    attributes: [[col('category.name'), 'name'], [fn('SUM', col('Expense.amount')), 'amount']],
    group: ['category.id', 'category.name'], raw: true,
  });
  return rows.map((r) => ({ name: r.name, amount: Number(money(r.amount)) }));
};

const dashboard = async (req, q) => {
  const isWorker = req.user.role === 'WORKER';
  const t = today();
  const [period, todayS, stock, series, top, recent] = await Promise.all([
    summary(q), summary({ from: t, to: t }), stockTotals(), dailySeries(q), topMetals(q),
    AuditLog.findAll({
      where: { module: { [Op.in]: ['PURCHASES', 'SALES', 'EXPENSES', 'SALARIES'] }, ...(isWorker ? { userId: req.user.id } : {}) },
      attributes: ['id', 'action', 'createdAt', 'userName', 'description', 'amount'], // oldData/newData ichida foyda bor
      order: [['createdAt', 'DESC']], limit: 10,
    }),
  ]);
  const data = { period, today: todayS, stock, series, topMetals: top, recent };
  if (isWorker) {
    // Ishchi uchun foyda va oylik ko'rsatkichlari yashiriladi
    for (const s of [data.period, data.today]) { delete s.netProfit; delete s.grossProfit; delete s.cost; delete s.salaryAmount; }
    data.series = series.map(({ profit, salary, ...rest }) => rest);
    delete data.stock.stockValue;
  }
  return data;
};

const report = async (q) => {
  const [s, stockEnd, byMetal, byCategory, salaries] = await Promise.all([
    summary(q), stockAt(q.to, q.metalId), topMetals(q), q.metalId ? [] : expensesByCategory(q), salaryService.report(q),
  ]);
  return { ...s, stockEnd, byMetal, byCategory, salaries };
};

module.exports = { summary, dashboard, report, dailySeries, stockTotals };
