const { Expense, ExpenseCategory, User, OperationCancellation, sequelize } = require('../models');
const { Op } = require('sequelize');
const { AppError, paginate, paged, dateRange, today } = require('../utils/helpers');
const { money, D } = require('../utils/money');
const audit = require('./auditService');

const includes = [
  { model: ExpenseCategory, as: 'category', attributes: ['id', 'name'] },
  { model: User, as: 'creator', attributes: ['id', 'firstName', 'role'] },
];

const buildWhere = (req, q) => {
  const where = { workerId: null, ...dateRange('expenseDate', q.from, q.to) }; // oyliklar alohida: salaryService
  if (q.categoryId) where.categoryId = q.categoryId;
  if (q.status) where.status = q.status;
  if (q.userId) where.createdBy = q.userId;
  if (req.user.role === 'WORKER') where.createdBy = req.user.id;
  if (q.search) where.description = { [Op.iLike]: `%${q.search}%` };
  return where;
};

const list = async (req, q) => {
  const p = paginate(q);
  return paged(await Expense.findAndCountAll({
    where: buildWhere(req, q), include: includes,
    order: [['expenseDate', 'DESC'], ['id', 'DESC']], limit: p.limit, offset: p.offset,
  }), p);
};

const all = (req, q) => Expense.findAll({ where: buildWhere(req, q), include: includes, order: [['expenseDate', 'ASC'], ['id', 'ASC']] });

const create = (req, data) => sequelize.transaction(async (t) => {
  const category = await ExpenseCategory.findByPk(data.categoryId, { transaction: t });
  if (!category || category.status !== 'ACTIVE') throw new AppError('Xarajat kategoriyasi topilmadi');
  const amount = money(data.amount);
  if (D(amount).lte(0)) throw new AppError('Summa 0 dan katta bo\'lishi kerak');
  const expense = await Expense.create({
    categoryId: category.id, amount, description: data.description || null,
    expenseDate: data.expenseDate || today(), createdBy: req.user.id,
  }, { transaction: t });
  await audit.log(req, {
    action: 'EXPENSE_CREATE', module: 'EXPENSES', entityId: expense.id, newData: expense.toJSON(), amount,
    description: `Xarajat qo'shildi: ${category.name}`,
  }, t);
  return expense;
});

const cancel = (req, id, reason) => sequelize.transaction(async (t) => {
  const expense = await Expense.findByPk(id, { transaction: t, lock: t.LOCK.UPDATE });
  if (!expense) throw new AppError('Xarajat topilmadi', 404);
  if (expense.status === 'CANCELLED') throw new AppError('Xarajat allaqachon bekor qilingan');
  const old = expense.toJSON();
  await expense.update({ status: 'CANCELLED' }, { transaction: t });
  await OperationCancellation.create({ operationType: 'EXPENSE', operationId: id, reason, cancelledBy: req.user.id }, { transaction: t });
  await audit.log(req, {
    action: 'OPERATION_CANCEL', module: old.workerId ? 'SALARIES' : 'EXPENSES', entityId: id, oldData: old, newData: expense.toJSON(), amount: old.amount,
    description: `${old.workerId ? `Oylik bekor qilindi (${old.description})` : `Xarajat bekor qilindi (#${id})`}. Sabab: ${reason}`,
  }, t);
  return expense;
});

const categories = () => ExpenseCategory.findAll({ order: [['id', 'ASC']] });

const createCategory = (req, name) => sequelize.transaction(async (t) => {
  const c = await ExpenseCategory.create({ name: name.trim() }, { transaction: t });
  await audit.log(req, { action: 'CATEGORY_CREATE', module: 'EXPENSES', entityId: c.id, newData: c.toJSON(), description: `Xarajat kategoriyasi yaratildi: ${c.name}` }, t);
  return c;
});

const updateCategory = (req, id, data) => sequelize.transaction(async (t) => {
  const c = await ExpenseCategory.findByPk(id, { transaction: t });
  if (!c) throw new AppError('Kategoriya topilmadi', 404);
  const old = c.toJSON();
  await c.update({ name: data.name ?? c.name, status: data.status ?? c.status }, { transaction: t });
  await audit.log(req, { action: 'CATEGORY_UPDATE', module: 'EXPENSES', entityId: c.id, oldData: old, newData: c.toJSON(), description: `Xarajat kategoriyasi o'zgartirildi: ${c.name}` }, t);
  return c;
});

module.exports = { list, all, create, cancel, categories, createCategory, updateCategory };
