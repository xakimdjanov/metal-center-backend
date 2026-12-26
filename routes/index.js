const router = require('express').Router();
const { body, param, query } = require('express-validator');
const { auth, authorize, validate } = require('../middlewares');
const authC = require('../controllers/authController');
const userC = require('../controllers/userController');
const metalC = require('../controllers/metalController');
const purchaseC = require('../controllers/purchaseController');
const saleC = require('../controllers/saleController');
const expenseC = require('../controllers/expenseController');
const salaryC = require('../controllers/salaryController');
const reportC = require('../controllers/reportController');

const ADMIN = 'ADMIN'; const WORKER = 'WORKER'; const ACC = 'ACCOUNTANT';
const ALL = [ADMIN, WORKER, ACC];
const OPERATORS = [ADMIN, WORKER];
const FINANCE = [ADMIN, ACC];

const idParam = param('id').isInt({ min: 1 }).withMessage('ID noto\'g\'ri');
const positive = (f, label) => body(f).isFloat({ gt: 0 }).withMessage(`${label} 0 dan katta bo'lishi kerak`);
const optDate = (f) => body(f).optional({ values: 'falsy' }).isISO8601().withMessage('Sana noto\'g\'ri');
const reason = body('reason').trim().isLength({ min: 3 }).withMessage('Bekor qilish sababini kiriting (kamida 3 belgi)');
const dateQuery = [query('from').optional({ values: 'falsy' }).isISO8601(), query('to').optional({ values: 'falsy' }).isISO8601()];
const ROLES = ['ADMIN', 'WORKER', 'ACCOUNTANT'];
const phoneRule = (opt) => (opt ? body('phone').optional() : body('phone')).matches(/^\+?\d[\d\s()-]{8,18}$/).withMessage('Telefon raqam noto\'g\'ri');

const salaryRule = body('salary').optional({ values: 'falsy' }).isFloat({ gt: 0, lt: 1e16 }).withMessage('Oylik noto\'g\'ri');

// Auth
router.post('/auth/login', validate([
  body('phone').notEmpty().withMessage('Telefon raqamni kiriting'),
  body('password').notEmpty().withMessage('Parolni kiriting'),
]), authC.login);
router.post('/auth/telegram', authC.telegram);
router.post('/auth/logout', auth, authC.logout);
router.post('/auth/password', auth, validate([
  body('password').isString().isLength({ min: 6, max: 72 }).withMessage('Parol 6 tadan 72 tagacha belgi bo\'lsin'),
]), authC.password);
router.get('/auth/me', auth, authC.me);

// Users (faqat boshliq)
router.get('/users', auth, authorize(ADMIN), userC.list);
router.get('/users/bot', auth, authorize(ADMIN), userC.bot);
router.get('/users/:id', auth, authorize(ADMIN), validate([idParam]), userC.detail);
router.post('/users', auth, authorize(ADMIN), validate([
  body('firstName').trim().notEmpty().withMessage('Ismni kiriting').isLength({ max: 60 }).withMessage('Ism 60 belgidan oshmasin'),
  phoneRule(false),
  body('password').isLength({ min: 6 }).withMessage('Parol kamida 6 belgi'),
  body('role').isIn(ROLES).withMessage('Rol noto\'g\'ri'), salaryRule,
  body('status').optional().isIn(['ACTIVE', 'BLOCKED']),
]), userC.create);
router.delete('/users/:id', auth, authorize(ADMIN), validate([idParam]), userC.remove);
router.patch('/users/:id', auth, authorize(ADMIN), validate([
  idParam, phoneRule(true), salaryRule,
  body('firstName').optional().trim().notEmpty().withMessage('Ismni kiriting').isLength({ max: 60 }).withMessage('Ism 60 belgidan oshmasin'),
  body('password').optional({ values: 'falsy' }).isLength({ min: 6 }).withMessage('Parol kamida 6 belgi'),
  body('role').optional().isIn(ROLES), body('status').optional().isIn(['ACTIVE', 'BLOCKED']),
]), userC.update);

// Metals
const metalName = (chain) => chain.trim().notEmpty().withMessage('Metall nomini kiriting').bail().isLength({ max: 80 }).withMessage('Metall nomi 80 belgidan oshmasin');
const metalCategory = body('category').optional({ values: 'falsy' }).isLength({ max: 80 }).withMessage('Kategoriya 80 belgidan oshmasin');
// 0 yoki bo'sh = narx belgilanmagan
const metalPrice = body('salePrice').customSanitizer((v) => (v === '0' || v === '' ? null : v))
  .optional({ values: 'falsy' }).isFloat({ gt: 0, lt: 1e16 }).withMessage('Sotuv narxi noto\'g\'ri');
router.get('/metals', auth, authorize(...ALL), metalC.list);
router.post('/metals', auth, authorize(ADMIN), validate([
  metalName(body('name')), metalCategory, metalPrice,
  body('status').optional().isIn(['ACTIVE', 'INACTIVE']).withMessage('Holat noto\'g\'ri'),
]), metalC.create);
router.patch('/metals/:id', auth, authorize(ADMIN), validate([
  idParam, metalName(body('name').optional()), metalCategory, metalPrice,
  body('status').optional().isIn(['ACTIVE', 'INACTIVE']).withMessage('Holat noto\'g\'ri'),
]), metalC.update);
router.delete('/metals/:id', auth, authorize(ADMIN), validate([idParam]), metalC.remove);

// Purchases (kirim). Ombor ko'rinishi uchun barcha rollar o'qiy oladi
router.get('/purchases', auth, authorize(...ALL), validate(dateQuery), purchaseC.list);
router.post('/purchases', auth, authorize(...OPERATORS), validate([
  body('metalId').isInt({ min: 1 }).withMessage('Metall turini tanlang'),
  positive('quantity', 'Og\'irlik'), positive('purchasePrice', 'Narx'), optDate('purchaseDate'),
]), purchaseC.create);
router.patch('/purchases/:id', auth, authorize(ADMIN), validate([idParam,
  body('metalId').optional().isInt({ min: 1 }).withMessage('Metall turini tanlang'),
  body('quantity').optional().isFloat({ gt: 0 }).withMessage('Og\'irlik 0 dan katta bo\'lishi kerak'),
  body('purchasePrice').optional().isFloat({ gt: 0 }).withMessage('Narx 0 dan katta bo\'lishi kerak'), optDate('purchaseDate'),
]), purchaseC.update);
router.get('/purchases/sorting', auth, authorize(ADMIN), purchaseC.suggestions);
router.post('/purchases/sorting', auth, authorize(ADMIN), validate([
  body('groups').isArray({ min: 1, max: 50 }).withMessage('Guruhlarni tanlang'),
  body('groups.*.purchaseIds').isArray({ min: 1, max: 500 }).withMessage('Partiyalarni tanlang'),
  body('groups.*.purchaseIds.*').isInt({ min: 1 }),
  body('groups').custom((groups) => Array.isArray(groups) && groups.every((g) => Number(g?.metalId) > 0 || (typeof g?.newName === 'string' && g.newName.trim() && g.newName.length <= 80))).withMessage('Metall turini tanlang'),
]), purchaseC.applySuggestions);
router.post('/purchases/:id/split', auth, authorize(ADMIN), validate([idParam,
  body('parts').isArray({ min: 1, max: 10 }).withMessage('Turlarni kiriting'),
  body('parts.*.metalId').isInt({ min: 1 }).withMessage('Metall turini tanlang'),
  body('parts.*.quantity').isFloat({ gt: 0 }).withMessage('Og\'irlik 0 dan katta bo\'lishi kerak'),
  body('parts').custom((parts) => parts.slice(0, -1).every((p) => Number(p?.purchasePrice) > 0)).withMessage('Narx 0 dan katta bo\'lishi kerak'),
]), purchaseC.split);
router.post('/purchases/:id/cancel', auth, authorize(ADMIN), validate([idParam, reason]), purchaseC.cancel);

// Sales
router.get('/sales', auth, authorize(...ALL), validate(dateQuery), saleC.list);
router.post('/sales', auth, authorize(...OPERATORS), validate([
  body('metalId').isInt({ min: 1 }).withMessage('Metall turini tanlang'),
  positive('quantity', 'Miqdor'), positive('salePrice', 'Narx'), optDate('saleDate'),
  body('confirmLoss').optional().isBoolean(),
]), saleC.create);
router.post('/sales/:id/cancel', auth, authorize(ADMIN), validate([idParam, reason]), saleC.cancel);

// Expenses
router.get('/expense-categories', auth, authorize(...ALL), expenseC.categories);
router.post('/expense-categories', auth, authorize(ADMIN), validate([body('name').trim().notEmpty().withMessage('Nomini kiriting')]), expenseC.createCategory);
router.patch('/expense-categories/:id', auth, authorize(ADMIN), validate([idParam,
  body('name').optional().trim().notEmpty().withMessage('Nomini kiriting').isLength({ max: 80 }).withMessage('Nom 80 belgidan oshmasin'),
  body('status').optional().isIn(['ACTIVE', 'INACTIVE'])]), expenseC.updateCategory);
router.get('/expenses', auth, authorize(...ALL), validate(dateQuery), expenseC.list);
router.post('/expenses', auth, authorize(...OPERATORS), validate([
  body('categoryId').isInt({ min: 1 }).withMessage('Kategoriyani tanlang'),
  positive('amount', 'Summa'), optDate('expenseDate'),
]), expenseC.create);
router.post('/expenses/:id/cancel', auth, authorize(ADMIN), validate([idParam, reason]), expenseC.cancel);

// Ishchilar oyligi (boshliq va buxgalter). Bekor qilish: /expenses/:id/cancel
const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;
const monthQuery = query('month').optional({ values: 'falsy' }).matches(MONTH).withMessage('Oy noto\'g\'ri');
router.get('/salaries/workers', auth, authorize(...FINANCE), validate([monthQuery]), salaryC.workers);
router.get('/salaries/pdf', auth, authorize(...FINANCE), validate([monthQuery]), salaryC.allPdf);
router.get('/salaries/excel', auth, authorize(...FINANCE), validate([monthQuery]), salaryC.allExcel);
router.post('/salaries/send', auth, authorize(...FINANCE), validate([body('type').isIn(['pdf', 'excel']), body('month').optional({ values: 'falsy' }).matches(MONTH)]), salaryC.sendAll);
router.get('/salaries/workers/:id', auth, authorize(...FINANCE), validate([idParam]), salaryC.history);
router.get('/salaries/workers/:id/pdf', auth, authorize(...FINANCE), validate([idParam]), salaryC.pdf);
router.get('/salaries/workers/:id/excel', auth, authorize(...FINANCE), validate([idParam]), salaryC.excel);
router.post('/salaries/workers/:id/send', auth, authorize(...FINANCE), validate([idParam, body('type').isIn(['pdf', 'excel'])]), salaryC.send);
router.post('/salaries', auth, authorize(...FINANCE), validate([
  body('workerId').isInt({ min: 1 }).withMessage('Ishchini tanlang'), body('month').matches(MONTH).withMessage('Oy noto\'g\'ri'),
  positive('amount', 'Summa'), salaryRule, optDate('date'),
]), salaryC.pay);

// Oddiy ishchilar (tizimga kirmaydi, faqat oylik oladi)
const employeeRules = (name) => [
  name.trim().notEmpty().withMessage('Ismni kiriting').isLength({ max: 60 }).withMessage('Ism 60 belgidan oshmasin'),
  body('role').optional().isIn(ROLES).withMessage('Lavozim noto\'g\'ri'),
  body('phone').optional({ values: 'falsy' }).trim().matches(/^\+?[\d\s()-]{7,20}$/).withMessage('Telefon raqam noto\'g\'ri'), salaryRule,
];
router.post('/employees', auth, authorize(...FINANCE), validate(employeeRules(body('name'))), salaryC.createEmployee);
router.patch('/employees/:id', auth, authorize(...FINANCE), validate([idParam, ...employeeRules(body('name').optional())]), salaryC.updateEmployee);
router.delete('/employees/:id', auth, authorize(ADMIN), validate([idParam]), salaryC.removeEmployee);

// Dashboard, hisobot, eksport, audit
router.get('/dashboard', auth, authorize(...ALL), validate(dateQuery), reportC.dashboard);
router.get('/reports', auth, authorize(...FINANCE), validate(dateQuery), reportC.report);
router.get('/reports/pdf', auth, authorize(...FINANCE), validate(dateQuery), reportC.pdf);
router.get('/reports/excel', auth, authorize(...FINANCE), validate(dateQuery), reportC.excel);
router.post('/reports/send', auth, authorize(...FINANCE), validate([
  body('type').isIn(['pdf', 'excel']), body(['filters.from', 'filters.to']).optional({ values: 'falsy' }).isISO8601(),
]), reportC.send);
router.get('/audit', auth, authorize(...FINANCE), validate(dateQuery), reportC.audit);

module.exports = router;
