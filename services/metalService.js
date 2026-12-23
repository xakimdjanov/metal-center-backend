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
  const where = {};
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

const create = (req, data) => sequelize.transaction(async (t) => {
  const metal = await Metal.create({
    name: data.name.trim(), category: data.category, unit: 'kg',
    salePrice: data.salePrice || null, status: data.status || 'ACTIVE', createdBy: req.user.id,
  }, { transaction: t });
  await audit.log(req, { action: 'METAL_CREATE', module: 'METALS', entityId: metal.id, newData: metal.toJSON(), description: `Metall turi yaratildi: ${metal.name}` }, t);
  return metal;
});

const update = (req, id, data) => sequelize.transaction(async (t) => {
  const metal = await Metal.findByPk(id, { transaction: t });
  if (!metal) throw new AppError('Metall topilmadi', 404);
  const old = metal.toJSON();
  const fields = {};
  for (const f of ['name', 'category', 'status']) if (data[f] !== undefined) fields[f] = data[f];
  if (data.salePrice !== undefined) fields.salePrice = data.salePrice || null;
  await metal.update(fields, { transaction: t });
  await audit.log(req, { action: 'METAL_UPDATE', module: 'METALS', entityId: metal.id, oldData: old, newData: metal.toJSON(), description: `Metall ma'lumoti o'zgartirildi: ${metal.name}` }, t);
  return metal;
});

module.exports = { list, create, update, stockByMetal, fn, col };
