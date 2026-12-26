const { asyncHandler } = require('../utils/helpers');
const salaryService = require('../services/salaryService');
const exportService = require('../services/exportService');
const tg = require('../services/telegramService');

exports.workers = asyncHandler(async (req, res) => res.json(await salaryService.workers(req.query)));
exports.history = asyncHandler(async (req, res) => res.json(await salaryService.history(req.params.id)));
exports.pay = asyncHandler(async (req, res) => res.status(201).json(await salaryService.pay(req, req.body)));
exports.pdf = asyncHandler(async (req, res) => exportService.salary.pdf(req, req.params.id, res));
exports.excel = asyncHandler(async (req, res) => exportService.salary.excel(req, req.params.id, res));
exports.allPdf = asyncHandler(async (req, res) => exportService.allSalary.pdf(req, req.query, res));
exports.allExcel = asyncHandler(async (req, res) => exportService.allSalary.excel(req, req.query, res));
// Telegram ichida fayl yuklab bo'lmaydi: bot orqali yuboriladi
exports.send = asyncHandler(async (req, res) => {
  const chatId = tg.verifyInitData(req.body.initData);
  const { type } = req.body;
  const file = await exportService.toBuffer(exportService.salary[type], req, req.params.id);
  await tg.sendDocument(chatId, file, `Ishchi_oyligi_${req.params.id}.${type === 'pdf' ? 'pdf' : 'xlsx'}`, 'Metal Center: ishchi oyligi');
  res.json({ message: 'OK' });
});
exports.sendAll = asyncHandler(async (req, res) => {
  const chatId = tg.verifyInitData(req.body.initData);
  const { type, month } = req.body;
  const file = await exportService.toBuffer(exportService.allSalary[type], req, { month });
  await tg.sendDocument(chatId, file, `Ishchilar_oyligi.${type === 'pdf' ? 'pdf' : 'xlsx'}`, 'Metal Center: ishchilar oyligi');
  res.json({ message: 'OK' });
});
exports.createEmployee = asyncHandler(async (req, res) => res.status(201).json(await salaryService.createEmployee(req, req.body)));
exports.updateEmployee = asyncHandler(async (req, res) => res.json(await salaryService.updateEmployee(req, req.params.id, req.body)));
exports.removeEmployee = asyncHandler(async (req, res) => { await salaryService.removeEmployee(req, req.params.id); res.json({ ok: true }); });
