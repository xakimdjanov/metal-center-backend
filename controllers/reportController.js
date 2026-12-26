const { asyncHandler } = require('../utils/helpers');
const financeService = require('../services/financeService');
const exportService = require('../services/exportService');
const tg = require('../services/telegramService');
const auditService = require('../services/auditService');

exports.dashboard = asyncHandler(async (req, res) => res.json(await financeService.dashboard(req, req.query)));
exports.report = asyncHandler(async (req, res) => res.json(await financeService.report(req.query)));
exports.pdf = asyncHandler(async (req, res) => exportService.pdf(req, req.query, res));
exports.excel = asyncHandler(async (req, res) => exportService.excel(req, req.query, res));
// Telegram ichida fayl yuklab bo'lmaydi: hisobot bot orqali yuboriladi
exports.send = asyncHandler(async (req, res) => {
  const chatId = tg.verifyInitData(req.body.initData);
  const { type, filters } = req.body;
  const file = await exportService.toBuffer(type === 'pdf' ? exportService.pdf : exportService.excel, req, filters || {});
  await tg.sendDocument(chatId, file, `Metal_Center_Report.${type === 'pdf' ? 'pdf' : 'xlsx'}`, 'Metal Center: moliyaviy hisobot');
  res.json({ message: 'OK' });
});
exports.audit = asyncHandler(async (req, res) => res.json(await auditService.list(req.query)));
