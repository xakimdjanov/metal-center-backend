const { Op } = require('sequelize');
const { Metal, Purchase, Sale, User, OperationCancellation, sequelize } = require('../models');
const { AppError, paginate, paged, dateRange, today } = require('../utils/helpers');
const { D, money, kg } = require('../utils/money');
const audit = require('./auditService');

const creatorInclude = { model: User, as: 'creator', attributes: ['id', 'firstName', 'role'] };

const buildWhere = (req, q) => {
  const where = { ...dateRange('saleDate', q.from, q.to) };
  if (q.metalId) where.metalId = q.metalId;
  if (q.status) where.status = q.status;
  if (q.userId) where.createdBy = q.userId;
  if (req.user.role === 'WORKER') where.createdBy = req.user.id;
  if (q.search) {
    where[Op.or] = [
      { customer: { [Op.iLike]: `%${q.search}%` } },
      { '$Metal.name$': { [Op.iLike]: `%${q.search}%` } },
      { '$Purchase.batchNumber$': { [Op.iLike]: `%${q.search}%` } },
    ];
  }
  return where;
};

const includes = [
  { model: Metal, attributes: ['id', 'name'] },
  { model: Purchase, attributes: ['id', 'batchNumber'] },
  creatorInclude,
];

const sanitize = (rows, role) => rows.map((s) => {
  const o = s.toJSON ? s.toJSON() : s;
  if (role === 'WORKER') { delete o.profit; delete o.costAmount; }
  return o;
});

const list = async (req, q) => {
  const p = paginate(q);
  const result = await Sale.findAndCountAll({
    where: buildWhere(req, q), include: includes,
    order: [['saleDate', 'DESC'], ['id', 'DESC']], limit: p.limit, offset: p.offset,
  });
  return { ...paged(result, p), items: sanitize(result.rows, req.user.role) };
};

const all = async (req, q) => sanitize(await Sale.findAll({ where: buildWhere(req, q), include: includes, order: [['saleDate', 'ASC'], ['id', 'ASC']] }), req.user.role);

const create = (req, data) => sequelize.transaction(async (t) => {
  // Partiyani qulflash: parallel sotuvlarda qoldiq manfiy bo'lmaydi
  const purchase = await Purchase.findByPk(data.purchaseId, { transaction: t, lock: t.LOCK.UPDATE });
  if (!purchase || purchase.status !== 'ACTIVE') throw new AppError('Partiya topilmadi yoki bekor qilingan');
  const metal = await Metal.findByPk(purchase.metalId, { transaction: t });

  const quantity = D(kg(data.quantity));
  const salePrice = D(money(data.salePrice));
  if (quantity.lte(0)) throw new AppError('Miqdor 0 dan katta bo\'lishi kerak');
  if (salePrice.lte(0)) throw new AppError('Narx 0 dan katta bo\'lishi kerak');
  if (quantity.gt(purchase.remainingQuantity)) {
    throw new AppError(`Omborda yetarli metall yo'q. Mavjud: ${D(purchase.remainingQuantity).toString()} kg`);
  }

  const totalAmount = quantity.times(salePrice);
  const costAmount = quantity.times(purchase.purchasePrice);
  const profit = totalAmount.minus(costAmount);
  if (profit.lt(0) && !data.confirmLoss) throw new AppError('Sotuv zarar bilan amalga oshmoqda. Tasdiqlash talab qilinadi', 409);

  await purchase.update({ remainingQuantity: kg(D(purchase.remainingQuantity).minus(quantity)) }, { transaction: t });

  const sale = await Sale.create({
    purchaseId: purchase.id, metalId: purchase.metalId,
    quantity: kg(quantity), purchasePrice: purchase.purchasePrice, salePrice: money(salePrice),
    totalAmount: money(totalAmount), costAmount: money(costAmount), profit: money(profit),
    customer: data.customer || null, note: data.note || null,
    saleDate: data.saleDate || today(), createdBy: req.user.id,
  }, { transaction: t });

  await audit.log(req, {
    action: 'SALE_CREATE', module: 'SALES', entityId: sale.id, newData: sale.toJSON(), amount: sale.totalAmount,
    description: `${quantity.toString()} kg ${metal.name} sotildi (${purchase.batchNumber})`,
  }, t);
  return sanitize([sale], req.user.role)[0];
});

const cancel = (req, id, reason) => sequelize.transaction(async (t) => {
  const sale = await Sale.findByPk(id, { transaction: t, lock: t.LOCK.UPDATE });
  if (!sale) throw new AppError('Sotuv topilmadi', 404);
  if (sale.status === 'CANCELLED') throw new AppError('Sotuv allaqachon bekor qilingan');
  const purchase = await Purchase.findByPk(sale.purchaseId, { transaction: t, lock: t.LOCK.UPDATE });
  if (purchase.status === 'CANCELLED') throw new AppError('Bog\'liq kirim bekor qilingan');
  const old = sale.toJSON();
  await purchase.update({ remainingQuantity: kg(D(purchase.remainingQuantity).plus(sale.quantity)) }, { transaction: t });
  await sale.update({ status: 'CANCELLED' }, { transaction: t });
  await OperationCancellation.create({ operationType: 'SALE', operationId: id, reason, cancelledBy: req.user.id }, { transaction: t });
  await audit.log(req, {
    action: 'OPERATION_CANCEL', module: 'SALES', entityId: id, oldData: old, newData: sale.toJSON(), amount: old.totalAmount,
    description: `Sotuv bekor qilindi (#${id}, ${D(old.quantity).toString()} kg). Sabab: ${reason}`,
  }, t);
  return sale;
});

module.exports = { list, all, create, cancel };
