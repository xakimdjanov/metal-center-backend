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
    ];
  }
  return where;
};

const includes = [
  { model: Metal, attributes: ['id', 'name'] },
  creatorInclude,
];

const sanitize = (rows, role) => rows.map((s) => {
  const o = s.toJSON ? s.toJSON() : s;
  delete o.allocations;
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

// Kirimlar doim bir xil tartibda qulflanadi (eng eskisi birinchi)
const FIFO = [['purchaseDate', 'ASC'], ['id', 'ASC']];

const create = (req, data) => sequelize.transaction(async (t) => {
  const metal = await Metal.findByPk(data.metalId, { transaction: t });
  if (!metal) throw new AppError('Metall turi topilmadi');

  const quantity = D(kg(data.quantity));
  const salePrice = D(money(data.salePrice));
  if (quantity.lte(0)) throw new AppError('Miqdor 0 dan katta bo\'lishi kerak');
  if (salePrice.lte(0)) throw new AppError('Narx 0 dan katta bo\'lishi kerak');

  // Qulflash: parallel sotuvlarda qoldiq manfiy bo'lmaydi
  const purchases = await Purchase.findAll({
    where: { metalId: metal.id, status: 'ACTIVE', remainingQuantity: { [Op.gt]: 0 } },
    order: FIFO, transaction: t, lock: t.LOCK.UPDATE,
  });
  const stock = purchases.reduce((s, p) => s.plus(p.remainingQuantity), D(0));
  if (quantity.gt(stock)) throw new AppError(`Omborda yetarli metall yo'q. Mavjud: ${stock.toString()} kg`);

  // Umumiy qoldiqdan sotiladi: eng eski kirimdan boshlab yechiladi
  let need = quantity;
  let cost = D(0);
  const taken = [];
  for (const purchase of purchases) {
    if (need.lte(0)) break;
    const part = need.lt(purchase.remainingQuantity) ? need : D(purchase.remainingQuantity);
    taken.push({ purchase, part });
    cost = cost.plus(part.times(purchase.purchasePrice));
    need = need.minus(part);
  }

  const totalAmount = D(money(quantity.times(salePrice)));
  const costAmount = D(money(cost));
  const profit = totalAmount.minus(costAmount);
  if (profit.lt(0) && !data.confirmLoss) throw new AppError('Sotuv zarar bilan amalga oshmoqda. Tasdiqlash talab qilinadi', 409);

  for (const { purchase, part } of taken) {
    await purchase.update({ remainingQuantity: kg(D(purchase.remainingQuantity).minus(part)) }, { transaction: t });
  }

  const sale = await Sale.create({
    metalId: metal.id, allocations: taken.map(({ purchase, part }) => ({ purchaseId: purchase.id, quantity: kg(part) })),
    quantity: kg(quantity), purchasePrice: money(cost.div(quantity)), salePrice: money(salePrice),
    totalAmount: money(totalAmount), costAmount: money(costAmount), profit: money(profit),
    customer: data.customer || null, note: data.note || null,
    saleDate: data.saleDate || today(), createdBy: req.user.id,
  }, { transaction: t });

  await audit.log(req, {
    action: 'SALE_CREATE', module: 'SALES', entityId: sale.id, newData: sale.toJSON(), amount: sale.totalAmount,
    description: `${quantity.toString()} kg ${metal.name} sotildi`,
  }, t);
  return sanitize([sale], req.user.role)[0];
});

const cancel = (req, id, reason) => sequelize.transaction(async (t) => {
  const sale = await Sale.findByPk(id, { transaction: t, lock: t.LOCK.UPDATE });
  if (!sale) throw new AppError('Sotuv topilmadi', 404);
  if (sale.status === 'CANCELLED') throw new AppError('Sotuv allaqachon bekor qilingan');
  const old = sale.toJSON();
  // Metall aynan olingan kirimlariga qaytadi
  const parts = sale.allocations || [{ purchaseId: sale.purchaseId, quantity: sale.quantity }];
  const purchases = await Purchase.findAll({ where: { id: parts.map((a) => a.purchaseId) }, order: FIFO, transaction: t, lock: t.LOCK.UPDATE });
  if (purchases.length !== parts.length || purchases.some((p) => p.status === 'CANCELLED')) throw new AppError('Bog\'liq kirim bekor qilingan');
  for (const purchase of purchases) {
    const part = parts.find((a) => a.purchaseId === purchase.id);
    await purchase.update({ remainingQuantity: kg(D(purchase.remainingQuantity).plus(part.quantity)) }, { transaction: t });
  }
  // Metall turi o'chirilgan bo'lsa, qoldig'i qaytgani uchun ro'yxatga ham qaytadi
  await Metal.update({ deletedAt: null }, { where: { id: sale.metalId, deletedAt: { [Op.ne]: null } }, transaction: t });
  await sale.update({ status: 'CANCELLED' }, { transaction: t });
  await OperationCancellation.create({ operationType: 'SALE', operationId: id, reason, cancelledBy: req.user.id }, { transaction: t });
  await audit.log(req, {
    action: 'OPERATION_CANCEL', module: 'SALES', entityId: id, oldData: old, newData: sale.toJSON(), amount: old.totalAmount,
    description: `Sotuv bekor qilindi (#${id}, ${D(old.quantity).toString()} kg). Sabab: ${reason}`,
  }, t);
  return sale;
});

module.exports = { list, all, create, cancel };
