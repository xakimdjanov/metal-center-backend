const { Op, fn, col } = require('sequelize');
const { Metal, Purchase, sequelize } = require('../models');
const { AppError } = require('../utils/helpers');
const { D, money, kg } = require('../utils/money');
const audit = require('./auditService');

// Har bir metall uchun joriy qoldiq va o'rtacha kirim narxi (faqat faol partiyalar)
const stockByMetal = async () => {
  const rows = await Purchase.findAll({
    attributes: ['metalId', 'remainingQuantity', 'purchasePrice'],
    where: { status: 'ACTIVE' },
    raw: true,
  });
  const map = {};
  for (const r of rows) {
    const m = (map[r.metalId] ||= { remaining: D(0), cost: D(0) });
    m.remaining = m.remaining.plus(r.remainingQuantity);
    m.cost = m.cost.plus(D(r.remainingQuantity).times(r.purchasePrice));
  }
  return map;
};

const list = async (q = {}) => {
  const where = { deletedAt: null };
  if (q.status) where.status = q.status;
  if (q.search) where.name = { [Op.iLike]: `%${q.search}%` };
  const metals = await Metal.findAll({ where, order: [['name', 'ASC']] });
  const stock = await stockByMetal();
  return metals.map((m) => {
    const s = stock[m.id] || { remaining: D(0), cost: D(0) };
    return {
      ...m.toJSON(),
      currentStock: kg(s.remaining),
      stockValue: money(s.cost),
      avgPurchasePrice: s.remaining.gt(0) ? money(s.cost.div(s.remaining)) : '0.00',
    };
  });
};

const createIn = async (t, req, data) => {
  const name = data.name.trim();
  const fields = { name, category: data.category, unit: 'kg', salePrice: data.salePrice || null, status: data.status || 'ACTIVE', createdBy: req.user.id };
  // Avval o'chirilgan metall shu nom bilan qayta qo'shilsa, eski yozuv (tarixi bilan) tiklanadi
  const deleted = await Metal.findOne({ where: { name, deletedAt: { [Op.ne]: null } }, transaction: t });
  const metal = deleted ? await deleted.update({ ...fields, deletedAt: null }, { transaction: t }) : await Metal.create(fields, { transaction: t });
  await audit.log(req, { action: 'METAL_CREATE', module: 'METALS', entityId: metal.id, newData: metal.toJSON(), description: `Metall turi yaratildi: ${metal.name}` }, t);
  return metal;
};
const create = (req, data) => sequelize.transaction((t) => createIn(t, req, data));

const update = (req, id, data) => sequelize.transaction(async (t) => {
  const metal = await Metal.findByPk(id, { transaction: t });
  if (!metal || metal.deletedAt) throw new AppError('Metall topilmadi', 404);
  const old = metal.toJSON();
  const fields = {};
  for (const f of ['name', 'category', 'status']) if (data[f] !== undefined) fields[f] = data[f];
  if (data.salePrice !== undefined) fields.salePrice = data.salePrice || null;
  if (fields.name && await Metal.count({ where: { name: fields.name, deletedAt: { [Op.ne]: null } }, transaction: t })) {
    throw new AppError('Bu nomdagi metall avval o\'chirilgan. "Yangi metall" orqali qo\'shsangiz, tiklanadi');
  }
  await metal.update(fields, { transaction: t });
  await audit.log(req, { action: 'METAL_UPDATE', module: 'METALS', entityId: metal.id, oldData: old, newData: metal.toJSON(), description: `Metall ma'lumoti o'zgartirildi: ${metal.name}` }, t);
  return metal;
});

const remove = (req, id) => sequelize.transaction(async (t) => {
  const metal = await Metal.findByPk(id, { transaction: t, lock: t.LOCK.UPDATE });
  if (!metal || metal.deletedAt) throw new AppError('Metall topilmadi', 404);
  const stock = D(await Purchase.sum('remainingQuantity', { where: { metalId: id, status: 'ACTIVE' }, transaction: t }));
  if (stock.gt(0)) throw new AppError(`Omborda ${stock.toString()} kg ${metal.name} bor. Avval uni soting yoki kirimini bekor qiling`);
  const old = metal.toJSON();
  await metal.update({ deletedAt: new Date() }, { transaction: t });
  await audit.log(req, { action: 'METAL_DELETE', module: 'METALS', entityId: metal.id, oldData: old, description: `Metall turi o'chirildi: ${metal.name}` }, t);
});

module.exports = { list, create, createIn, update, remove, stockByMetal, fn, col };
