const { PassThrough } = require('stream');
const path = require('path');
const PDFDocument = require('pdfkit');
const ExcelJS = require('exceljs');
const financeService = require('./financeService');
const purchaseService = require('./purchaseService');
const saleService = require('./saleService');
const expenseService = require('./expenseService');
const salaryService = require('./salaryService');
const { monthLabel } = salaryService;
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
  const types = q.operationType ? [q.operationType] : ['PURCHASE', 'SALE', 'EXPENSE', 'SALARY'];
  const [summary, purchases, sales, expenses, inventory, logs] = await Promise.all([
    financeService.report(filter),
    types.includes('PURCHASE') ? purchaseService.all(req, filter) : [],
    types.includes('SALE') ? saleService.all(req, filter) : [],
    types.includes('EXPENSE') && !q.metalId ? expenseService.all(req, filter) : [],
    metalService.list(),
    auditService.all({ from: q.from, to: q.to, userId: q.userId }),
  ]);
  const salaries = types.includes('SALARY') ? summary.salaries.rows : [];
  return { summary, salaries, purchases, sales, expenses, inventory, logs };
};

const logExport = (req, type, q) => audit.log(req, {
  action: 'REPORT_EXPORT', module: 'REPORTS', newData: { type, ...q },
  description: `${type} hisobot eksport qilindi (${fmtDate(q.from) || '...'} – ${fmtDate(q.to) || '...'})`,
});

// ---------------- PDF ----------------
// Sarlavha + logotip; lines: hujjat haqidagi qatorlar
const openPdf = (res, filename, title, lines) => {
  const doc = new PDFDocument({ size: 'A4', margin: 40, bufferPages: true });
  doc.registerFont('Regular', path.join(FONTS, 'NotoSans-Regular.ttf'));
  doc.registerFont('Bold', path.join(FONTS, 'NotoSans-Bold.ttf'));
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
  doc.pipe(res);
  doc.roundedRect(40, 40, 44, 44, 8).fill('#1e3a5f');
  doc.fillColor('#ffffff').font('Bold').fontSize(18).text('MC', 40, 53, { width: 44, align: 'center' });
  doc.fillColor('#1e3a5f').fontSize(20).text('Metal Center', 95, 42);
  doc.fillColor('#555').font('Regular').fontSize(10).text('Hisob-kitob va ombor boshqaruv tizimi', 95, 66);
  doc.moveDown(2);
  doc.fillColor('#111').font('Bold').fontSize(15).text(title, 40, 105);
  doc.font('Regular').fontSize(10).fillColor('#333');
  lines.forEach((l) => doc.text(l));
  doc.moveDown();
  return doc;
};
const createdLines = (req) => [`Yaratilgan: ${new Date().toLocaleString('ru-RU')}`, `Yaratgan: ${userName(req.user)} (${req.user.role})`];

const pdfTable = (doc, W = doc.page.width - 80) => (title, headers, widths, rows, totals) => {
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

const pdfFooter = (doc, W = doc.page.width - 80) => {
  // Sahifa raqamlari
  const range = doc.bufferedPageRange();
  for (let i = 0; i < range.count; i++) {
    doc.switchToPage(i);
    doc.page.margins.bottom = 0; // aks holda pastki yozuv yangi bo'sh sahifa ochadi
    doc.fillColor('#888').font('Regular').fontSize(8)
      .text(`Metal Center · Sahifa ${i + 1} / ${range.count}`, 40, doc.page.height - 30, { width: W, align: 'center', lineBreak: false });
  }
};

const pdf = async (req, q, res) => {
  const data = await collect(req, q);
  const doc = openPdf(res, 'Metal_Center_Report.pdf', 'Moliyaviy hisobot', [`Davr: ${fmtDate(q.from) || 'boshidan'} – ${fmtDate(q.to) || 'hozirgacha'}`, ...createdLines(req)]);
  const W = doc.page.width - 80;
  const s = data.summary;
  const stats = [
    ['Metall kirimi', `${fmt(s.purchaseKg)} kg`], ['Metall sotilishi', `${fmt(s.saleKg)} kg`],
    ['Davr oxiridagi qoldiq', `${fmt(s.stockEnd)} kg`], ['Jami kirim summasi', `${fmt(s.purchaseAmount)} so'm`],
    ['Jami sotuv (tushum)', `${fmt(s.revenue)} so'm`], ['Sotilgan metall tannarxi', `${fmt(s.cost)} so'm`],
    ['Yalpi foyda', `${fmt(s.grossProfit)} so'm`], ['Jami xarajatlar', `${fmt(s.expenses)} so'm`],
    ['Ishchilar oyligi', `${fmt(s.salaryAmount)} so'm`], ['Operatsiyalar soni', String(s.operationCount)],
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

  const table = pdfTable(doc);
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

  const total = (f) => data.salaries.reduce((a, r) => a + Number(r[f] || 0), 0);
  table('Ishchilar oyligi', ['Ishchi', 'Qaysi oy uchun', 'Belgilangan oylik', 'Olgan', 'Qolgan'], [0.28, 0.15, 0.2, 0.19, 0.18],
    data.salaries.map((r) => [r.name, monthLabel(r.month), r.salary === null ? '—' : fmt(r.salary), fmt(r.paid), r.remaining === null ? '—' : fmt(r.remaining)]),
    ['Jami', '', fmt(total('salary')), fmt(total('paid')), fmt(total('remaining'))]);

  pdfFooter(doc);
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
    ['Ishchilar oyligi', num(s.salaryAmount), MONEY_FMT],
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
    { header: 'Metall', key: 'm', width: 18 },
    { header: 'Miqdor', key: 'q', width: 16, fmt: KG_FMT, total: true }, { header: 'Kirim narxi', key: 'pp', width: 16, fmt: MONEY_FMT },
    { header: 'Sotuv narxi', key: 'sp', width: 16, fmt: MONEY_FMT }, { header: 'Jami', key: 't', width: 20, fmt: MONEY_FMT, total: true },
    { header: 'Tannarx', key: 'c', width: 20, fmt: MONEY_FMT, total: true }, { header: 'Foyda', key: 'pr', width: 18, fmt: MONEY_FMT, total: true },
    { header: 'Mijoz', key: 'cu', width: 18 }, { header: 'Sotuvchi', key: 'u', width: 20 }, { header: 'Holat', key: 'st', width: 14 },
  ], data.sales.map((x) => ({ id: x.id, d: toDate(x.saleDate), m: x.Metal?.name, q: num(x.quantity), pp: num(x.purchasePrice), sp: num(x.salePrice), t: num(x.totalAmount), c: num(x.costAmount), pr: num(x.profit), cu: x.customer, u: userName(x.creator), st: STATUS_UZ[x.status] })), true);

  addSheet(wb, 'Expenses', [
    { header: 'ID', key: 'id', width: 8 }, { header: 'Sana', key: 'd', width: 12, fmt: 'dd.mm.yyyy' },
    { header: 'Kategoriya', key: 'c', width: 20 }, { header: 'Summa', key: 'a', width: 20, fmt: MONEY_FMT, total: true },
    { header: 'Izoh', key: 'n', width: 34 }, { header: 'Kiritgan', key: 'u', width: 20 }, { header: 'Holat', key: 'st', width: 14 },
  ], data.expenses.map((e) => ({ id: e.id, d: toDate(e.expenseDate), c: e.category?.name, a: num(e.amount), n: e.description, u: userName(e.creator), st: STATUS_UZ[e.status] })), true);

  addSheet(wb, 'Salaries', [
    { header: 'Ishchi', key: 'n', width: 24 }, { header: 'Qaysi oy uchun', key: 'm', width: 16 },
    { header: 'Belgilangan oylik', key: 's', width: 20, fmt: MONEY_FMT, total: true }, { header: 'Olgan', key: 'p', width: 20, fmt: MONEY_FMT, total: true },
    { header: 'Qolgan', key: 'r', width: 20, fmt: MONEY_FMT, total: true },
  ], data.salaries.map((r) => ({ n: r.name, m: monthLabel(r.month), s: num(r.salary), p: num(r.paid), r: num(r.remaining) })), true);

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

// ---------------- Bitta ishchining oylik tarixi ----------------
const salaryRows = (h) => h.months.flatMap((m) => m.payments.map((p) => ({ ...p.toJSON(), month: m.month })));
const logSalaryExport = (req, type, h) => audit.log(req, {
  action: 'REPORT_EXPORT', module: 'SALARIES', entityId: h.id, newData: { type }, description: `${type}: ${h.name} oyliklari eksport qilindi`,
});

const salaryPdf = async (req, id, res) => {
  const h = await salaryService.history(id);
  const doc = openPdf(res, `Ishchi_oyligi_${h.id}.pdf`, `Ishchi oyligi: ${h.name}`, [
    `Lavozim: ${h.position}`,
    `Belgilangan oylik: ${h.salary === null ? 'belgilanmagan' : `${fmt(h.salary)} so'm`}`, `Jami olgan: ${fmt(h.total)} so'm`, ...createdLines(req),
  ]);
  const table = pdfTable(doc);
  table('Oylar bo\'yicha', ['Qaysi oy uchun', 'Belgilangan oylik', 'Olgan', 'Qolgan'], [0.25, 0.25, 0.25, 0.25],
    h.months.map((m) => [monthLabel(m.month), m.salary === null ? '—' : fmt(m.salary), fmt(m.paid), m.remaining === null ? '—' : fmt(m.remaining)]),
    ['Jami', '', fmt(h.total), '']);
  table('Berilgan oyliklar', ['Berilgan sana', 'Qaysi oy uchun', 'Summa', 'Izoh', 'Kiritgan', 'Holat'], [0.14, 0.14, 0.17, 0.27, 0.14, 0.14],
    salaryRows(h).map((p) => [fmtDate(p.expenseDate), monthLabel(p.month), fmt(p.amount), p.description, userName(p.creator), STATUS_UZ[p.status]]),
    ['Jami', '', fmt(h.total), '', '', '']);
  pdfFooter(doc);
  await logSalaryExport(req, 'PDF', h);
  doc.end();
};

const salaryExcel = async (req, id, res) => {
  const h = await salaryService.history(id);
  const wb = new ExcelJS.Workbook();
  wb.creator = 'Metal Center';
  addSheet(wb, 'Oylar', [
    { header: 'Ishchi', key: 'n', width: 24 }, { header: 'Qaysi oy uchun', key: 'm', width: 16 }, { header: 'Belgilangan oylik', key: 's', width: 20, fmt: MONEY_FMT, total: true },
    { header: 'Olgan', key: 'p', width: 20, fmt: MONEY_FMT, total: true }, { header: 'Qolgan', key: 'r', width: 20, fmt: MONEY_FMT, total: true },
  ], h.months.map((m) => ({ n: h.name, m: monthLabel(m.month), s: num(m.salary), p: num(m.paid), r: num(m.remaining) })), true);
  // Bekor qilinganlar jamiga qo'shilmasin: summasi alohida ustunda
  addSheet(wb, 'Berilgan oyliklar', [
    { header: 'Berilgan sana', key: 'd', width: 15, fmt: 'dd.mm.yyyy' }, { header: 'Qaysi oy uchun', key: 'm', width: 16 }, { header: 'Berilgan', key: 'a', width: 20, fmt: MONEY_FMT, total: true },
    { header: 'Bekor qilingan', key: 'c', width: 20, fmt: MONEY_FMT, total: true }, { header: 'Izoh', key: 'i', width: 36 }, { header: 'Kiritgan', key: 'u', width: 20 }, { header: 'Holat', key: 'st', width: 15 },
  ], salaryRows(h).map((p) => ({ d: toDate(p.expenseDate), m: monthLabel(p.month), [p.status === 'ACTIVE' ? 'a' : 'c']: num(p.amount), i: p.description, u: userName(p.creator), st: STATUS_UZ[p.status] })), true);
  res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  res.setHeader('Content-Disposition', `attachment; filename="Ishchi_oyligi_${h.id}.xlsx"`);
  await logSalaryExport(req, 'Excel', h);
  await wb.xlsx.write(res);
  res.end();
};

// ---------------- Hamma ishchilar oyligi ----------------
const scopeOf = (d) => (d.month ? monthLabel(d.month) : 'barcha oylar');
const logAllExport = (req, type, d) => audit.log(req, {
  action: 'REPORT_EXPORT', module: 'SALARIES', newData: { type, month: d.month || null }, description: `${type}: hamma ishchilar oyligi eksport qilindi (${scopeOf(d)})`,
});

const allSalaryPdf = async (req, { month }, res) => {
  const d = await salaryService.exportAll({ month });
  const doc = openPdf(res, 'Ishchilar_oyligi.pdf', 'Ishchilar oyligi', [`Davr: ${scopeOf(d)}`, `Jami berilgan: ${fmt(d.total)} so'm`, ...createdLines(req)]);
  const table = pdfTable(doc);
  if (!d.month) {
    table('Jami', ['Ishchi', 'Lavozim', 'Necha marta', 'Jami olgan'], [0.32, 0.25, 0.15, 0.28], d.people.map((p) => [p.name, p.position, p.count, fmt(p.total)]), ['Jami', '', '', fmt(d.total)]);
  }
  const total = (f) => fmt(d.rows.reduce((a, r) => a + Number(r[f] || 0), 0));
  table('Oylar bo\'yicha', ['Ishchi', 'Lavozim', 'Qaysi oy uchun', 'Belgilangan oylik', 'Olgan', 'Qolgan'], [0.2, 0.16, 0.14, 0.18, 0.16, 0.16],
    d.rows.map((r) => [r.name, r.position, monthLabel(r.month), r.salary === null ? '—' : fmt(r.salary), fmt(r.paid), r.remaining === null ? '—' : fmt(r.remaining)]),
    ['Jami', '', '', total('salary'), total('paid'), total('remaining')]);
  table('Berilgan oyliklar', ['Ishchi', 'Berilgan sana', 'Qaysi oy', 'Summa', 'Izoh', 'Kiritgan', 'Holat'], [0.16, 0.13, 0.1, 0.15, 0.2, 0.13, 0.13],
    d.payments.map((p) => [p.name, fmtDate(p.expenseDate), monthLabel(p.salaryMonth), fmt(p.amount), p.description, userName(p.creator), STATUS_UZ[p.status]]),
    ['Jami', '', '', fmt(d.total), '', '', '']);
  pdfFooter(doc);
  await logAllExport(req, 'PDF', d);
  doc.end();
};

const allSalaryExcel = async (req, { month }, res) => {
  const d = await salaryService.exportAll({ month });
  const wb = new ExcelJS.Workbook();
  wb.creator = 'Metal Center';
  addSheet(wb, 'Jami', [
    { header: 'Ishchi', key: 'name', width: 24 }, { header: 'Lavozim', key: 'position', width: 20 }, { header: 'Necha marta', key: 'count', width: 14, total: true }, { header: 'Jami olgan', key: 'total', width: 20, fmt: MONEY_FMT, total: true },
  ], d.people.map((p) => ({ ...p, total: num(p.total) })), true);
  addSheet(wb, 'Oylar', [
    { header: 'Ishchi', key: 'n', width: 24 }, { header: 'Qaysi oy uchun', key: 'm', width: 16 }, { header: 'Belgilangan oylik', key: 's', width: 20, fmt: MONEY_FMT, total: true },
    { header: 'Olgan', key: 'p', width: 20, fmt: MONEY_FMT, total: true }, { header: 'Qolgan', key: 'r', width: 20, fmt: MONEY_FMT, total: true },
  ], d.rows.map((r) => ({ n: r.name, m: monthLabel(r.month), s: num(r.salary), p: num(r.paid), r: num(r.remaining) })), true);
  addSheet(wb, 'Berilgan oyliklar', [
    { header: 'Ishchi', key: 'n', width: 24 }, { header: 'Berilgan sana', key: 'd', width: 15, fmt: 'dd.mm.yyyy' }, { header: 'Qaysi oy uchun', key: 'm', width: 16 },
    { header: 'Berilgan', key: 'a', width: 20, fmt: MONEY_FMT, total: true }, { header: 'Bekor qilingan', key: 'c', width: 20, fmt: MONEY_FMT, total: true },
    { header: 'Izoh', key: 'i', width: 36 }, { header: 'Kiritgan', key: 'u', width: 20 }, { header: 'Holat', key: 'st', width: 15 },
  ], d.payments.map((p) => ({ n: p.name, d: toDate(p.expenseDate), m: monthLabel(p.salaryMonth), [p.status === 'ACTIVE' ? 'a' : 'c']: num(p.amount), i: p.description, u: userName(p.creator), st: STATUS_UZ[p.status] })), true);
  res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  res.setHeader('Content-Disposition', 'attachment; filename="Ishchilar_oyligi.xlsx"');
  await logAllExport(req, 'Excel', d);
  await wb.xlsx.write(res);
  res.end();
};

// Javobga yozish o'rniga xotiraga yig'adi (Telegramga yuborish uchun)
const toBuffer = (make, req, q) => new Promise((resolve, reject) => {
  const out = new PassThrough();
  const chunks = [];
  out.setHeader = () => {};
  out.on('data', (c) => chunks.push(c)).on('end', () => resolve(Buffer.concat(chunks))).on('error', reject);
  make(req, q, out).catch(reject);
});

module.exports = { pdf, excel, toBuffer, salary: { pdf: salaryPdf, excel: salaryExcel }, allSalary: { pdf: allSalaryPdf, excel: allSalaryExcel } };
