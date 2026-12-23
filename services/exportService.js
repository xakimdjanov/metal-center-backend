const { PassThrough } = require('stream');
const path = require('path');
const PDFDocument = require('pdfkit');
const ExcelJS = require('exceljs');
const financeService = require('./financeService');
const purchaseService = require('./purchaseService');
const saleService = require('./saleService');
const expenseService = require('./expenseService');
const metalService = require('./metalService');
const auditService = require('./auditService');
const audit = auditService;

const fmt = (v) => Number(v || 0).toLocaleString('ru-RU', { minimumFractionDigits: 0, maximumFractionDigits: 2 }).replace(/\u00a0/g, ' ');
const fmtDate = (d) => (d ? String(d).slice(0, 10).split('-').reverse().join('.') : '');
const userName = (u) => u?.firstName || '';
const FONTS = path.join(__dirname, '../fonts');
const STATUS_UZ = { ACTIVE: 'Faol', CANCELLED: 'Bekor qilingan' };

const collect = async (req, q) => {
  const filter = { ...q };
  const types = q.operationType ? [q.operationType] : ['PURCHASE', 'SALE', 'EXPENSE'];
  const [summary, purchases, sales, expenses, inventory, logs] = await Promise.all([
    financeService.report(filter),
    types.includes('PURCHASE') ? purchaseService.all(req, filter) : [],
    types.includes('SALE') ? saleService.all(req, filter) : [],
    types.includes('EXPENSE') && !q.metalId ? expenseService.all(req, filter) : [],
    metalService.list(),
    auditService.all({ from: q.from, to: q.to, userId: q.userId }),
  ]);
  return { summary, purchases, sales, expenses, inventory, logs };
};

const logExport = (req, type, q) => audit.log(req, {
  action: 'REPORT_EXPORT', module: 'REPORTS', newData: { type, ...q },
  description: `${type} hisobot eksport qilindi (${fmtDate(q.from) || '...'} – ${fmtDate(q.to) || '...'})`,
});

// ---------------- PDF ----------------
const pdf = async (req, q, res) => {
  const data = await collect(req, q);
  const doc = new PDFDocument({ size: 'A4', margin: 40, bufferPages: true });
  doc.registerFont('Regular', path.join(FONTS, 'NotoSans-Regular.ttf'));
  doc.registerFont('Bold', path.join(FONTS, 'NotoSans-Bold.ttf'));
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', 'attachment; filename="Metal_Center_Report.pdf"');
  doc.pipe(res);

  const W = doc.page.width - 80;
  // Sarlavha + logotip
  doc.roundedRect(40, 40, 44, 44, 8).fill('#1e3a5f');
  doc.fillColor('#ffffff').font('Bold').fontSize(18).text('MC', 40, 53, { width: 44, align: 'center' });
  doc.fillColor('#1e3a5f').fontSize(20).text('Metal Center', 95, 42);
  doc.fillColor('#555').font('Regular').fontSize(10).text('Hisob-kitob va ombor boshqaruv tizimi', 95, 66);
  doc.moveDown(2);
  doc.fillColor('#111').font('Bold').fontSize(15).text('Moliyaviy hisobot', 40, 105);
  doc.font('Regular').fontSize(10).fillColor('#333')
    .text(`Davr: ${fmtDate(q.from) || 'boshidan'} – ${fmtDate(q.to) || 'hozirgacha'}`)
    .text(`Yaratilgan: ${new Date().toLocaleString('ru-RU')}`)
    .text(`Yaratgan: ${userName(req.user)} (${req.user.role})`);
  doc.moveDown();

  const s = data.summary;
  const stats = [
    ['Metall kirimi', `${fmt(s.purchaseKg)} kg`], ['Metall sotilishi', `${fmt(s.saleKg)} kg`],
    ['Davr oxiridagi qoldiq', `${fmt(s.stockEnd)} kg`], ['Jami kirim summasi', `${fmt(s.purchaseAmount)} so'm`],
    ['Jami sotuv (tushum)', `${fmt(s.revenue)} so'm`], ['Sotilgan metall tannarxi', `${fmt(s.cost)} so'm`],
    ['Yalpi foyda', `${fmt(s.grossProfit)} so'm`], ['Jami xarajatlar', `${fmt(s.expenses)} so'm`],
    ['Operatsiyalar soni', String(s.operationCount)],
  ];
  let y = doc.y;
  const colW = W / 3;
  stats.forEach(([label, value], i) => {
    const x = 40 + (i % 3) * colW;
    if (i % 3 === 0 && i > 0) y += 46;
    doc.roundedRect(x + 2, y, colW - 4, 40, 4).fillAndStroke('#f3f6fa', '#d9e1ec');
    doc.fillColor('#666').font('Regular').fontSize(8).text(label, x + 8, y + 6, { width: colW - 16 });
    doc.fillColor('#111').font('Bold').fontSize(11).text(value, x + 8, y + 20, { width: colW - 16 });
  });
  y += 52;
  doc.roundedRect(40, y, W, 34, 4).fill(Number(s.netProfit) >= 0 ? '#166534' : '#991b1b');
  doc.fillColor('#fff').font('Bold').fontSize(13).text(`Sof foyda: ${fmt(s.netProfit)} so'm`, 50, y + 10);
  doc.y = y + 50;

  const table = (title, headers, widths, rows, totals) => {
    if (doc.y > doc.page.height - 140) doc.addPage();
    doc.fillColor('#1e3a5f').font('Bold').fontSize(12).text(title, 40, doc.y);
    doc.moveDown(0.4);
    const drawRow = (cells, opts = {}) => {
      if (doc.y > doc.page.height - 70) { doc.addPage(); drawRow(headers, { header: true }); }
      const ry = doc.y;
      if (opts.header) doc.rect(40, ry, W, 18).fill('#1e3a5f');
      else if (opts.total) doc.rect(40, ry, W, 18).fill('#e5e7eb');
      else if (opts.odd) doc.rect(40, ry, W, 18).fill('#f9fafb');
      let x = 40;
      cells.forEach((c, i) => {
        doc.fillColor(opts.header ? '#fff' : '#111').font(opts.header || opts.total ? 'Bold' : 'Regular').fontSize(8)
          .text(String(c ?? ''), x + 3, ry + 5, { width: widths[i] * W - 6, height: 10, ellipsis: true, lineBreak: false });
        x += widths[i] * W;
      });
      doc.y = ry + 18;
    };
    drawRow(headers, { header: true });
    if (!rows.length) drawRow(['Ma\'lumot yo\'q']);
    rows.forEach((r, i) => drawRow(r, { odd: i % 2 }));
    if (totals) drawRow(totals, { total: true });
    doc.moveDown(1);
  };

  const active = (arr) => arr.filter((x) => x.status === 'ACTIVE');
  const sum = (arr, f) => active(arr).reduce((a, x) => a + Number(x[f]), 0);

  table('Kirimlar', ['Partiya', 'Sana', 'Metall', 'Kg', 'Narx/kg', 'Jami', 'Holat'], [0.12, 0.12, 0.18, 0.12, 0.14, 0.18, 0.14],
    data.purchases.map((p) => [p.batchNumber, fmtDate(p.purchaseDate), p.Metal?.name, fmt(p.quantity), fmt(p.purchasePrice), fmt(p.totalAmount), STATUS_UZ[p.status]]),
    ['Jami', '', '', fmt(sum(data.purchases, 'quantity')), '', fmt(sum(data.purchases, 'totalAmount')), '']);
  table('Sotuvlar', ['ID', 'Sana', 'Metall', 'Kg', 'Narx/kg', 'Jami', 'Tannarx', 'Foyda'], [0.07, 0.11, 0.15, 0.1, 0.12, 0.16, 0.15, 0.14],
    data.sales.map((x) => [x.id, fmtDate(x.saleDate), x.Metal?.name, fmt(x.quantity), fmt(x.salePrice), fmt(x.totalAmount), fmt(x.costAmount), x.status === 'ACTIVE' ? fmt(x.profit) : 'Bekor']),
    ['Jami', '', '', fmt(sum(data.sales, 'quantity')), '', fmt(sum(data.sales, 'totalAmount')), fmt(sum(data.sales, 'costAmount')), fmt(sum(data.sales, 'profit'))]);
  table('Xarajatlar', ['ID', 'Sana', 'Kategoriya', 'Summa', 'Izoh', 'Holat'], [0.08, 0.12, 0.2, 0.16, 0.3, 0.14],
    data.expenses.map((e) => [e.id, fmtDate(e.expenseDate), e.category?.name, fmt(e.amount), e.description, STATUS_UZ[e.status]]),
    ['Jami', '', '', fmt(sum(data.expenses, 'amount')), '', '']);

  // Sahifa raqamlari
  const range = doc.bufferedPageRange();
  for (let i = 0; i < range.count; i++) {
    doc.switchToPage(i);
    doc.page.margins.bottom = 0; // aks holda pastki yozuv yangi bo'sh sahifa ochadi
    doc.fillColor('#888').font('Regular').fontSize(8)
      .text(`Metal Center · Sahifa ${i + 1} / ${range.count}`, 40, doc.page.height - 30, { width: W, align: 'center', lineBreak: false });
  }
  await logExport(req, 'PDF', q);
  doc.end();
};

// ---------------- Excel ----------------
const MONEY_FMT = '#,##0.00 "so\'m"';
const KG_FMT = '#,##0.000 "kg"';

const addSheet = (wb, name, columns, rows, totalRow) => {
  const ws = wb.addWorksheet(name, { views: [{ state: 'frozen', ySplit: 1 }] });
  ws.columns = columns.map((c) => ({ header: c.header, key: c.key, width: c.width || 15, style: c.fmt ? { numFmt: c.fmt } : {} }));
  const head = ws.getRow(1);
  head.font = { bold: true, color: { argb: 'FFFFFFFF' } };
  head.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1E3A5F' } };
  head.alignment = { vertical: 'middle' };
  head.height = 20;
  rows.forEach((r) => ws.addRow(r));
  if (rows.length) ws.autoFilter = { from: { row: 1, column: 1 }, to: { row: rows.length + 1, column: columns.length } };
  if (totalRow && rows.length) {
    const r = ws.addRow({});
    r.getCell(1).value = 'JAMI';
    columns.forEach((c, i) => {
      if (c.total) {
        const L = ws.getColumn(i + 1).letter;
        r.getCell(i + 1).value = { formula: `SUBTOTAL(9,${L}2:${L}${rows.length + 1})` };
      }
    });
    r.font = { bold: true };
    r.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFE5E7EB' } };
  }
  return ws;
};

const toDate = (d) => (d ? new Date(`${String(d).slice(0, 10)}T00:00:00Z`) : null);
const num = (v) => (v == null ? null : Number(v));

const excel = async (req, q, res) => {
  const data = await collect(req, q);
  const wb = new ExcelJS.Workbook();
  wb.creator = 'Metal Center';
  wb.created = new Date();
  const s = data.summary;

  const sum = wb.addWorksheet('Summary');
  sum.columns = [{ width: 34 }, { width: 26 }];
  sum.mergeCells('A1:B1');
  sum.getCell('A1').value = 'Metal Center — Moliyaviy hisobot';
  sum.getCell('A1').font = { bold: true, size: 16, color: { argb: 'FF1E3A5F' } };
  const info = [
    ['Davr', `${fmtDate(q.from) || 'boshidan'} – ${fmtDate(q.to) || 'hozirgacha'}`],
    ['Yaratilgan', new Date().toLocaleString('ru-RU')],
    ['Yaratgan', `${userName(req.user)} (${req.user.role})`],
    [],
    ['Metall kirimi', num(s.purchaseKg), KG_FMT], ['Metall sotilishi', num(s.saleKg), KG_FMT],
    ['Davr oxiridagi qoldiq', num(s.stockEnd), KG_FMT], ['Jami kirim summasi', num(s.purchaseAmount), MONEY_FMT],
    ['Jami sotuv (tushum)', num(s.revenue), MONEY_FMT], ['Sotilgan metall tannarxi', num(s.cost), MONEY_FMT],
    ['Yalpi foyda', num(s.grossProfit), MONEY_FMT], ['Jami xarajatlar', num(s.expenses), MONEY_FMT],
    ['Sof foyda', num(s.netProfit), MONEY_FMT], ['Operatsiyalar soni', s.operationCount],
  ];
  info.forEach((r, i) => {
    const row = sum.getRow(i + 3);
    row.getCell(1).value = r[0]; row.getCell(2).value = r[1];
    if (r[2]) row.getCell(2).numFmt = r[2];
    row.getCell(1).font = { bold: true };
    if (r[0] === 'Sof foyda') row.font = { bold: true, color: { argb: Number(s.netProfit) >= 0 ? 'FF166534' : 'FF991B1B' } };
  });

  addSheet(wb, 'Purchases', [
    { header: 'Partiya', key: 'b', width: 12 }, { header: 'Sana', key: 'd', width: 12, fmt: 'dd.mm.yyyy' },
    { header: 'Metall', key: 'm', width: 18 }, { header: 'Miqdor', key: 'q', width: 16, fmt: KG_FMT, total: true },
    { header: 'Qoldiq', key: 'r', width: 16, fmt: KG_FMT, total: true }, { header: 'Narx/kg', key: 'p', width: 16, fmt: MONEY_FMT },
    { header: 'Jami', key: 't', width: 20, fmt: MONEY_FMT, total: true }, { header: 'Yetkazib beruvchi', key: 's', width: 20 },
    { header: 'Kiritgan', key: 'u', width: 20 }, { header: 'Holat', key: 'st', width: 14 },
  ], data.purchases.map((p) => ({ b: p.batchNumber, d: toDate(p.purchaseDate), m: p.Metal?.name, q: num(p.quantity), r: num(p.remainingQuantity), p: num(p.purchasePrice), t: num(p.totalAmount), s: p.supplier, u: userName(p.creator), st: STATUS_UZ[p.status] })), true);

  addSheet(wb, 'Sales', [
    { header: 'ID', key: 'id', width: 8 }, { header: 'Sana', key: 'd', width: 12, fmt: 'dd.mm.yyyy' },
    { header: 'Metall', key: 'm', width: 18 }, { header: 'Partiya', key: 'b', width: 12 },
    { header: 'Miqdor', key: 'q', width: 16, fmt: KG_FMT, total: true }, { header: 'Kirim narxi', key: 'pp', width: 16, fmt: MONEY_FMT },
    { header: 'Sotuv narxi', key: 'sp', width: 16, fmt: MONEY_FMT }, { header: 'Jami', key: 't', width: 20, fmt: MONEY_FMT, total: true },
    { header: 'Tannarx', key: 'c', width: 20, fmt: MONEY_FMT, total: true }, { header: 'Foyda', key: 'pr', width: 18, fmt: MONEY_FMT, total: true },
    { header: 'Mijoz', key: 'cu', width: 18 }, { header: 'Sotuvchi', key: 'u', width: 20 }, { header: 'Holat', key: 'st', width: 14 },
  ], data.sales.map((x) => ({ id: x.id, d: toDate(x.saleDate), m: x.Metal?.name, b: x.Purchase?.batchNumber, q: num(x.quantity), pp: num(x.purchasePrice), sp: num(x.salePrice), t: num(x.totalAmount), c: num(x.costAmount), pr: num(x.profit), cu: x.customer, u: userName(x.creator), st: STATUS_UZ[x.status] })), true);

  addSheet(wb, 'Expenses', [
    { header: 'ID', key: 'id', width: 8 }, { header: 'Sana', key: 'd', width: 12, fmt: 'dd.mm.yyyy' },
    { header: 'Kategoriya', key: 'c', width: 20 }, { header: 'Summa', key: 'a', width: 20, fmt: MONEY_FMT, total: true },
    { header: 'Izoh', key: 'n', width: 34 }, { header: 'Kiritgan', key: 'u', width: 20 }, { header: 'Holat', key: 'st', width: 14 },
  ], data.expenses.map((e) => ({ id: e.id, d: toDate(e.expenseDate), c: e.category?.name, a: num(e.amount), n: e.description, u: userName(e.creator), st: STATUS_UZ[e.status] })), true);

  addSheet(wb, 'Inventory', [
    { header: 'Metall', key: 'n', width: 20 }, { header: 'Kategoriya', key: 'c', width: 18 },
    { header: 'Joriy qoldiq', key: 's', width: 18, fmt: KG_FMT, total: true }, { header: "O'rtacha kirim narxi", key: 'a', width: 20, fmt: MONEY_FMT },
    { header: 'Qoldiq tannarxi', key: 'v', width: 20, fmt: MONEY_FMT, total: true }, { header: 'Holat', key: 'st', width: 12 },
  ], data.inventory.map((m) => ({ n: m.name, c: m.category, s: num(m.currentStock), a: num(m.avgPurchasePrice), v: num(m.stockValue), st: m.status })), true);

  addSheet(wb, 'Audit', [
    { header: 'ID', key: 'id', width: 8 }, { header: 'Sana va vaqt', key: 'd', width: 20, fmt: 'dd.mm.yyyy hh:mm:ss' },
    { header: 'Foydalanuvchi', key: 'u', width: 20 }, { header: 'Rol', key: 'r', width: 12 },
    { header: 'Amal', key: 'a', width: 18 }, { header: 'Modul', key: 'm', width: 12 },
    { header: 'Obyekt ID', key: 'e', width: 10 }, { header: 'Summa', key: 's', width: 18, fmt: MONEY_FMT },
    { header: 'Izoh', key: 'n', width: 50 }, { header: 'IP', key: 'ip', width: 16 },
  ], data.logs.map((l) => ({ id: l.id, d: l.createdAt, u: l.userName, r: l.userRole, a: l.action, m: l.module, e: l.entityId, s: num(l.amount), n: l.description, ip: l.ipAddress })));

  res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  res.setHeader('Content-Disposition', 'attachment; filename="Metal_Center_Report.xlsx"');
  await logExport(req, 'Excel', q);
  await wb.xlsx.write(res);
  res.end();
};

// Javobga yozish o'rniga xotiraga yig'adi (Telegramga yuborish uchun)
const toBuffer = (type, req, q) => new Promise((resolve, reject) => {
  const out = new PassThrough();
  const chunks = [];
  out.setHeader = () => {};
  out.on('data', (c) => chunks.push(c)).on('end', () => resolve(Buffer.concat(chunks))).on('error', reject);
  (type === 'pdf' ? pdf : excel)(req, q, out).catch(reject);
});

module.exports = { pdf, excel, toBuffer };
