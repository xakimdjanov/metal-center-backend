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

const activeSalesOf = (purchaseId) => ({
  status: 'ACTIVE', [Op.or]: [{ purchaseId }, { allocations: { [Op.contains]: [{ purchaseId }] } }],
});

const update = (req, id, data) => sequelize.transaction(async (t) => {
  // Qulflash tartibi sotuvni bekor qilish bilan bir xil: avval sotuvlar, keyin kirim
  const lockSales = () => Sale.findAll({ where: activeSalesOf(Number(id)), order: [['id', 'ASC']], transaction: t, lock: t.LOCK.UPDATE });
  await lockSales();
  const purchase = await Purchase.findByPk(id, { transaction: t, lock: t.LOCK.UPDATE });
  if (!purchase) throw new AppError('Kirim topilmadi', 404);
  if (purchase.status === 'CANCELLED') throw new AppError('Bekor qilingan kirimni tahrirlab bo\'lmaydi');
  const old = purchase.toJSON();
  const sold = D(old.quantity).minus(old.remainingQuantity);

  const metalId = Number(data.metalId ?? old.metalId);
  const quantity = kg(data.quantity ?? old.quantity);
  const purchasePrice = money(data.purchasePrice ?? old.purchasePrice);
  if (D(quantity).lte(0) || D(purchasePrice).lte(0)) throw new AppError('Og\'irlik va narx 0 dan katta bo\'lishi kerak');
  if (D(quantity).lt(sold)) throw new AppError(`Bu partiyadan ${sold.toString()} kg sotilgan. Og'irlik bundan kam bo'lmaydi`);

  const metal = await Metal.findByPk(metalId, { transaction: t, lock: t.LOCK.UPDATE });
  if (metalId !== old.metalId) {
    if (sold.gt(0)) throw new AppError('Bu partiyadan sotuv bor, metall turini o\'zgartirib bo\'lmaydi');
    if (!metal || metal.deletedAt || metal.status !== 'ACTIVE') throw new AppError('Metall turi topilmadi yoki faol emas');
  }
  const remainingQuantity = kg(D(quantity).minus(sold));
  // O'chirilgan metallning qoldig'i paydo bo'lsa, u ro'yxatga ham qaytadi
  if (metal.deletedAt && D(remainingQuantity).gt(0)) await metal.update({ deletedAt: null }, { transaction: t });

  await purchase.update({
    metalId, quantity, remainingQuantity, purchasePrice, totalAmount: money(D(quantity).times(purchasePrice)),
    purchaseDate: data.purchaseDate || old.purchaseDate,
    ...(data.supplier !== undefined && { supplier: data.supplier || null }),
    ...(data.note !== undefined && { note: data.note || null }),
  }, { transaction: t });

  // Narx tuzatilsa, shu partiyadan qilingan sotuvlarning tannarxi va foydasi ham qayta hisoblanadi
  let recalculated = 0;
  if (!D(purchasePrice).eq(old.purchasePrice)) {
    for (const sale of await lockSales()) {
      const parts = sale.allocations || [{ purchaseId: sale.purchaseId, quantity: sale.quantity }];
      const rows = await Purchase.findAll({ where: { id: parts.map((a) => a.purchaseId) }, transaction: t });
      const cost = parts.reduce((s, a) => s.plus(D(a.quantity).times(rows.find((p) => p.id === a.purchaseId).purchasePrice)), D(0));
      const costAmount = money(cost);
      await sale.update({ purchasePrice: money(cost.div(sale.quantity)), costAmount, profit: money(D(sale.totalAmount).minus(costAmount)) }, { transaction: t });
      recalculated += 1;
    }
  }

  await audit.log(req, {
    action: 'PURCHASE_UPDATE', module: 'PURCHASES', entityId: purchase.id, oldData: old, newData: purchase.toJSON(), amount: purchase.totalAmount,
    description: `Kirim tahrirlandi (${purchase.batchNumber})${recalculated ? `. ${recalculated} ta sotuv tannarxi qayta hisoblandi` : ''}`,
  }, t);
  return withComputed(purchase);
});

const cancel = (req, id, reason) => sequelize.transaction(async (t) => {
  const purchase = await Purchase.findByPk(id, { transaction: t, lock: t.LOCK.UPDATE });
  if (!purchase) throw new AppError('Kirim topilmadi', 404);
  if (purchase.status === 'CANCELLED') throw new AppError('Kirim allaqachon bekor qilingan');
  const activeSales = await Sale.count({ where: activeSalesOf(purchase.id), transaction: t });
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

module.exports = { list, all, create, update, cancel, withComputed };
