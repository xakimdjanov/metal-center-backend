const { Op } = require('sequelize');
const { Metal, Purchase, Sale, User, OperationCancellation, sequelize } = require('../models');
const { AppError, paginate, paged, dateRange, today } = require('../utils/helpers');
const { D, money, kg } = require('../utils/money');
const audit = require('./auditService');

const creatorInclude = { model: User, as: 'creator', attributes: ['id', 'firstName', 'role'] };

const batchStatus = (p) => {
  if (p.status === 'CANCELLED') return 'CANCELLED';
  const rem = D(p.remainingQuantity);
  if (rem.lte(0)) return 'SOLD_OUT';
  if (rem.lt(p.quantity)) return 'PARTIAL';
  return 'IN_STOCK';
};

const withComputed = (p) => {
  const o = p.toJSON ? p.toJSON() : p;
  return {
    ...o,
    soldQuantity: kg(D(o.quantity).minus(o.remainingQuantity)),
    remainingCost: money(D(o.remainingQuantity).times(o.purchasePrice)),
    batchStatus: batchStatus(o),
  };
};

const buildWhere = (req, q) => {
  const where = { ...dateRange('purchaseDate', q.from, q.to) };
  if (q.metalId) where.metalId = q.metalId;
  if (q.status) where.status = q.status;
  if (q.userId) where.createdBy = q.userId;
  if (req.user.role === 'WORKER' && q.scope !== 'inventory') where.createdBy = req.user.id;
  if (q.search) {
    where[Op.or] = [
      { batchNumber: { [Op.iLike]: `%${q.search}%` } },
      { supplier: { [Op.iLike]: `%${q.search}%` } },
      { '$Metal.name$': { [Op.iLike]: `%${q.search}%` } },
    ];
  }
  if (q.available === 'true') { where.status = 'ACTIVE'; where.remainingQuantity = { [Op.gt]: 0 }; }
  return where;
};

const list = async (req, q) => {
  const p = paginate(q);
  const result = await Purchase.findAndCountAll({
    where: buildWhere(req, q),
    include: [{ model: Metal, attributes: ['id', 'name', 'category'] }, creatorInclude],
    order: q.order === 'fifo' ? [['purchaseDate', 'ASC'], ['id', 'ASC']] : [['purchaseDate', 'DESC'], ['id', 'DESC']],
    limit: p.limit, offset: p.offset,
  });
  result.rows = result.rows.map(withComputed);
  return paged(result, p);
};

const all = (req, q) => Purchase.findAll({
  where: buildWhere(req, q),
  include: [{ model: Metal, attributes: ['id', 'name'] }, creatorInclude],
  order: [['purchaseDate', 'ASC'], ['id', 'ASC']],
}).then((r) => r.map(withComputed));

const nextBatchNumber = async (t) => {
  // Bir vaqtda qo'shilgan kirimlar bir xil raqam olmasin
  await sequelize.query('SELECT pg_advisory_xact_lock(7001)', { transaction: t });
  const last = await Purchase.findOne({ order: [['id', 'DESC']], transaction: t, attributes: ['id'] });
  const n = (last ? last.id : 0) + 1;
  return `P-${String(n).padStart(5, '0')}`;
};

const create = (req, data) => sequelize.transaction(async (t) => {
  // SHARE: kirim yozilayotganda metall o'chirilib ketmaydi
  const metal = await Metal.findByPk(data.metalId, { transaction: t, lock: t.LOCK.SHARE });
  if (!metal || metal.deletedAt || metal.status !== 'ACTIVE') throw new AppError('Metall turi topilmadi yoki faol emas');
  const quantity = kg(data.quantity);
  const purchasePrice = money(data.purchasePrice);
  if (D(quantity).lte(0) || D(purchasePrice).lte(0)) throw new AppError('Og\'irlik va narx 0 dan katta bo\'lishi kerak');

  const purchase = await Purchase.create({
    metalId: metal.id,
    batchNumber: await nextBatchNumber(t),
    quantity, remainingQuantity: quantity, purchasePrice,
    totalAmount: money(D(quantity).times(purchasePrice)),
    supplier: data.supplier || null, note: data.note || null,
    purchaseDate: data.purchaseDate || today(),
    createdBy: req.user.id,
  }, { transaction: t });

  await audit.log(req, {
    action: 'PURCHASE_CREATE', module: 'PURCHASES', entityId: purchase.id, newData: purchase.toJSON(),
    amount: purchase.totalAmount,
    description: `${D(quantity).toString()} kg ${metal.name} kirim qilindi (${purchase.batchNumber})`,
  }, t);
  return purchase;
});

const cancel = (req, id, reason) => sequelize.transaction(async (t) => {
  const purchase = await Purchase.findByPk(id, { transaction: t, lock: t.LOCK.UPDATE });
  if (!purchase) throw new AppError('Kirim topilmadi', 404);
  if (purchase.status === 'CANCELLED') throw new AppError('Kirim allaqachon bekor qilingan');
  const activeSales = await Sale.count({ where: { status: 'ACTIVE', [Op.or]: [{ purchaseId: id }, { allocations: { [Op.contains]: [{ purchaseId: purchase.id }] } }] }, transaction: t });
  if (activeSales > 0) throw new AppError(`Bu kirimdan ${activeSales} ta faol sotuv mavjud. Avval ularni bekor qiling`);
  const old = purchase.toJSON();
  await purchase.update({ status: 'CANCELLED', remainingQuantity: 0 }, { transaction: t });
  await OperationCancellation.create({ operationType: 'PURCHASE', operationId: id, reason, cancelledBy: req.user.id }, { transaction: t });
  await audit.log(req, {
    action: 'OPERATION_CANCEL', module: 'PURCHASES', entityId: id, oldData: old, newData: purchase.toJSON(),
    amount: old.totalAmount, description: `Kirim bekor qilindi (${old.batchNumber}). Sabab: ${reason}`,
  }, t);
  return purchase;
});

module.exports = { list, all, create, cancel, withComputed };
