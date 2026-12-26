const { Op } = require('sequelize');
const { Metal, Purchase, Sale, User, OperationCancellation, sequelize } = require('../models');
const { AppError, paginate, paged, dateRange, today } = require('../utils/helpers');
const { D, money, kg } = require('../utils/money');
const audit = require('./auditService');
const metalService = require('./metalService');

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

// Saralash: aralash partiyaning qolgan qismi turlarga bo'linadi. Jami kg ham, jami pul ham o'zgarmaydi:
// oxirgi turning narxi qolgan puldan hisoblanadi. Sotilgan qismi eski partiyada eski narxida qoladi.
const splitIn = async (t, req, id, parts) => {
  const purchase = await Purchase.findByPk(id, { transaction: t, lock: t.LOCK.UPDATE });
  if (!purchase) throw new AppError('Kirim topilmadi', 404);
  if (purchase.status === 'CANCELLED') throw new AppError('Bekor qilingan kirimni saralab bo\'lmaydi');
  const old = purchase.toJSON();
  const remaining = D(old.remainingQuantity);
  if (remaining.lte(0)) throw new AppError('Bu partiyada qoldiq yo\'q, saralab bo\'lmaydi');

  const quantities = parts.map((p) => D(kg(p.quantity)));
  if (quantities.some((q) => q.lte(0))) throw new AppError('Har bir turning og\'irligi 0 dan katta bo\'lishi kerak');
  const totalKg = quantities.reduce((s, q) => s.plus(q), D(0));
  if (!totalKg.eq(remaining)) throw new AppError(`Turlar og'irligi jami ${remaining.toString()} kg bo'lishi kerak, hozir ${totalKg.toString()} kg`);

  const metals = await Metal.findAll({ where: { id: parts.map((p) => p.metalId), deletedAt: null, status: 'ACTIVE' }, order: [['id', 'ASC']], transaction: t, lock: t.LOCK.SHARE });
  const metalOf = (p) => metals.find((m) => m.id === Number(p.metalId));
  if (!parts.every(metalOf)) throw new AppError('Metall turi topilmadi yoki faol emas');

  const sold = D(old.quantity).minus(remaining);
  const soldTotal = sold.gt(0) ? D(money(sold.times(old.purchasePrice))) : D(0);
  let left = D(old.totalAmount).minus(soldTotal); // saralanayotgan qismning puli
  const last = parts.length - 1;
  const rows = parts.map((p, i) => {
    const total = i === last ? left : D(money(quantities[i].times(money(p.purchasePrice))));
    left = left.minus(total);
    const purchasePrice = i === last ? money(total.div(quantities[i])) : money(p.purchasePrice);
    if (total.lte(0) || D(purchasePrice).lte(0)) throw new AppError('Kiritilgan narxlar partiya pulidan oshib ketdi. Narx yoki og\'irlikni kamaytiring');
    return { metalId: metalOf(p).id, quantity: kg(quantities[i]), remainingQuantity: kg(quantities[i]), purchasePrice, totalAmount: money(total) };
  });

  // Sotuvi bo'lsa eski partiya faqat sotilgan qismi bilan qoladi, bo'lmasa birinchi turga aylanadi
  const created = [];
  const fresh = [...rows];
  if (sold.gt(0)) await purchase.update({ quantity: kg(sold), remainingQuantity: 0, totalAmount: money(soldTotal) }, { transaction: t });
  else await purchase.update(fresh.shift(), { transaction: t });
  for (const row of fresh) {
    created.push(await Purchase.create({
      ...row, batchNumber: await nextBatchNumber(t), supplier: old.supplier, purchaseDate: old.purchaseDate, createdBy: old.createdBy,
      note: [`${old.batchNumber} dan saralandi`, old.note].filter(Boolean).join('. '),
    }, { transaction: t }));
  }

  const result = sold.gt(0) ? created : [purchase, ...created];
  const text = result.map((r, i) => `${D(r.quantity).toString()} kg ${metalOf(parts[i]).name}`).join(', ');
  await audit.log(req, {
    action: 'PURCHASE_SPLIT', module: 'PURCHASES', entityId: purchase.id, oldData: old, newData: { batches: result.map((r) => r.batchNumber).join(', ') },
    amount: money(D(old.totalAmount).minus(soldTotal)), description: `Partiya saralandi (${old.batchNumber}): ${text}`,
  }, t);
  return result.map(withComputed);
};
const split = (req, id, { parts }) => sequelize.transaction((t) => splitIn(t, req, id, parts));

// ---- Avtomatik saralash: bitta tur ichida narxi keskin farq qiladigan partiyalarni topadi ----
const CHEAP = 0.85; // odatdagi narxdan 15% va undan arzon
const EXPENSIVE = 1.25; // 25% va undan qimmat
const OTHER = 3; // 3 barobar qimmat: boshqa metall adashib yozilgan bo'lishi mumkin

// Ikki so'z bir harfga farq qilsa ham bir xil deb olinadi (Latin → Latun)
const similar = (a, b) => {
  if (a === b) return true;
  if (Math.min(a.length, b.length) < 4 || Math.abs(a.length - b.length) > 1) return false;
  let i = 0;
  while (i < a.length && a[i] === b[i]) i += 1;
  return a.slice(i + 1) === b.slice(i + 1) || a.slice(i) === b.slice(i + 1) || a.slice(i + 1) === b.slice(i);
};
const words = (s) => String(s || '').toLowerCase().split(/[^\p{L}']+/u).filter(Boolean);

const average = (rows) => {
  const total = rows.reduce((s, p) => s.plus(p.remainingQuantity), D(0));
  const cost = rows.reduce((s, p) => s.plus(D(p.remainingQuantity).times(p.purchasePrice)), D(0));
  return { quantity: kg(total), avgPrice: total.gt(0) ? money(cost.div(total)) : '0.00' };
};

const suggestions = async () => {
  const [metals, purchases] = await Promise.all([
    Metal.findAll({ where: { deletedAt: null, status: 'ACTIVE' }, order: [['id', 'ASC']] }),
    Purchase.findAll({ where: { status: 'ACTIVE', remainingQuantity: { [Op.gt]: 0 } }, order: [['id', 'ASC']] }),
  ]);
  const result = [];
  for (const metal of metals) {
    const rows = purchases.filter((p) => p.metalId === metal.id);
    if (rows.length < 2) continue;
    // Odatdagi narx: qoldiqning yarmi shu narxdan arzon, yarmi qimmat
    const sorted = [...rows].sort((a, b) => D(a.purchasePrice).cmp(b.purchasePrice));
    const half = D(average(rows).quantity).div(2);
    let acc = D(0);
    const usual = D(sorted.find((p) => { acc = acc.plus(p.remainingQuantity); return acc.gte(half); }).purchasePrice);
    const kindOf = (p) => {
      const ratio = D(p.purchasePrice).div(usual);
      if (ratio.lte(CHEAP)) return 'cheap';
      if (ratio.gte(OTHER)) return 'other';
      return ratio.gte(EXPENSIVE) ? 'expensive' : 'usual';
    };
    const prefixed = /^(arzon|qimmat)\s/i.test(metal.name);
    const groups = [];
    const push = (kind, list, target) => list.length && groups.push({
      kind, ...average(list), ...target,
      purchases: list.map((p) => ({ id: p.id, batchNumber: p.batchNumber, quantity: p.remainingQuantity, price: p.purchasePrice, supplier: p.supplier, note: p.note, date: p.purchaseDate })),
    });
    const named = (prefix) => {
      if (prefixed) return { metalId: null, newName: null };
      const name = `${prefix} ${metal.name.toLowerCase()}`.slice(0, 80);
      const found = metals.find((m) => m.name.toLowerCase() === name.toLowerCase());
      return { metalId: found?.id || null, newName: found ? null : name };
    };
    push('cheap', rows.filter((p) => kindOf(p) === 'cheap'), named('Arzon'));
    push('expensive', rows.filter((p) => kindOf(p) === 'expensive'), named('Qimmat'));
    // Boshqa metall: izohidagi nomga qarab taxmin qilinadi, topilmasa boshliq tanlaydi
    const guess = (p) => metals.find((m) => m.id !== metal.id && words(m.name).some((w) => w !== 'metall' && words(`${p.note} ${p.supplier}`).some((n) => similar(n, w))))?.id || null;
    const others = rows.filter((p) => kindOf(p) === 'other');
    for (const id of new Set(others.map(guess))) push('other', others.filter((p) => guess(p) === id), { metalId: id, newName: null });
    if (groups.length) result.push({ metalId: metal.id, name: metal.name, usualPrice: money(usual), before: average(rows), after: average(rows.filter((p) => kindOf(p) === 'usual')), groups });
  }
  return result;
};

// Tasdiqlangan taklif: kerakli tur ochiladi va partiyalar qoldig'i o'sha turga o'tadi. Narx va kg o'zgarmaydi
const applySuggestions = (req, { groups }) => sequelize.transaction(async (t) => {
  let moved = 0;
  for (const g of groups) {
    let metalId = Number(g.metalId) || null;
    if (!metalId) {
      const name = g.newName.trim();
      const found = await Metal.findOne({ where: { name, deletedAt: null }, transaction: t });
      const source = await Purchase.findByPk(g.purchaseIds[0], { include: [Metal], transaction: t });
      metalId = (found || await metalService.createIn(t, req, { name, category: source?.Metal?.category })).id;
    }
    for (const id of [...new Set(g.purchaseIds.map(Number))].sort((a, b) => a - b)) {
      const purchase = await Purchase.findByPk(id, { transaction: t, lock: t.LOCK.UPDATE });
      if (!purchase) throw new AppError('Kirim topilmadi', 404);
      if (purchase.metalId === metalId) throw new AppError(`${purchase.batchNumber} allaqachon shu turda`);
      await splitIn(t, req, id, [{ metalId, quantity: purchase.remainingQuantity }]);
      moved += 1;
    }
  }
  return { moved };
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

module.exports = { list, all, create, update, split, suggestions, applySuggestions, cancel, withComputed };
