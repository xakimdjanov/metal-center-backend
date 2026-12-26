const { DataTypes } = require('sequelize');
const sequelize = require('../config/database');

const MONEY = DataTypes.DECIMAL(18, 2);
const KG = DataTypes.DECIMAL(14, 3);
const STATUS = (values, def) => ({ type: DataTypes.ENUM(...values), allowNull: false, defaultValue: def });

const User = sequelize.define('User', {
  firstName: { type: DataTypes.STRING(60), allowNull: false },
  lastName: { type: DataTypes.STRING(60), allowNull: false, defaultValue: '' }, // endi ishlatilmaydi, eski yozuvlar uchun qoldirilgan
  phone: { type: DataTypes.STRING(20), allowNull: false, unique: true },
  password: { type: DataTypes.STRING, allowNull: false },
  role: STATUS(['ADMIN', 'WORKER', 'ACCOUNTANT'], 'WORKER'),
  status: STATUS(['ACTIVE', 'BLOCKED'], 'ACTIVE'),
  mustChangePassword: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false }, // bir martalik parol berilgan
  // Tizimga kirmaydigan oddiy ishchi: faqat oylik uchun, foydalanuvchilar ro'yxatida chiqmaydi
  noLogin: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false },
  contactPhone: { type: DataTypes.STRING(30) }, // oddiy ishchining raqami (login emas)
  salary: { type: MONEY }, // belgilangan oylik (ixtiyoriy)
  salaryHistory: { type: DataTypes.JSONB }, // [{ from: 'YYYY-MM', amount }], eskisi birinchi
  deletedAt: { type: DataTypes.DATE }, // o'chirilgan: yozuv tarix va hisobotlar uchun qoladi
}, {
  defaultScope: { attributes: { exclude: ['password', 'lastName', 'deletedAt'] } },
  scopes: { withPassword: { attributes: { include: ['password'] } } },
});

const Metal = sequelize.define('Metal', {
  name: { type: DataTypes.STRING(80), allowNull: false, unique: true },
  category: { type: DataTypes.STRING(80) },
  unit: { type: DataTypes.STRING(10), allowNull: false, defaultValue: 'kg' },
  salePrice: { type: MONEY },
  status: STATUS(['ACTIVE', 'INACTIVE'], 'ACTIVE'),
  createdBy: { type: DataTypes.INTEGER },
  deletedAt: { type: DataTypes.DATE }, // o'chirilgan: eski kirim va sotuvlar uchun yozuv qoladi
});

const Purchase = sequelize.define('Purchase', {
  metalId: { type: DataTypes.INTEGER, allowNull: false },
  batchNumber: { type: DataTypes.STRING(30), allowNull: false, unique: true },
  quantity: { type: KG, allowNull: false },
  remainingQuantity: { type: KG, allowNull: false },
  purchasePrice: { type: MONEY, allowNull: false },
  totalAmount: { type: MONEY, allowNull: false },
  supplier: { type: DataTypes.STRING(120) },
  note: { type: DataTypes.TEXT },
  purchaseDate: { type: DataTypes.DATEONLY, allowNull: false },
  status: STATUS(['ACTIVE', 'CANCELLED'], 'ACTIVE'),
  createdBy: { type: DataTypes.INTEGER, allowNull: false },
});

const Sale = sequelize.define('Sale', {
  purchaseId: { type: DataTypes.INTEGER }, // eski sotuvlar: bitta partiyadan sotilgan
  allocations: { type: DataTypes.JSONB }, // qaysi kirimdan necha kg yechilgani: [{ purchaseId, quantity }]
  metalId: { type: DataTypes.INTEGER, allowNull: false },
  quantity: { type: KG, allowNull: false },
  purchasePrice: { type: MONEY, allowNull: false },
  salePrice: { type: MONEY, allowNull: false },
  totalAmount: { type: MONEY, allowNull: false },
  costAmount: { type: MONEY, allowNull: false },
  profit: { type: MONEY, allowNull: false },
  customer: { type: DataTypes.STRING(120) },
  saleDate: { type: DataTypes.DATEONLY, allowNull: false },
  note: { type: DataTypes.TEXT },
  status: STATUS(['ACTIVE', 'CANCELLED'], 'ACTIVE'),
  createdBy: { type: DataTypes.INTEGER, allowNull: false },
});

const ExpenseCategory = sequelize.define('ExpenseCategory', {
  name: { type: DataTypes.STRING(80), allowNull: false, unique: true },
  status: STATUS(['ACTIVE', 'INACTIVE'], 'ACTIVE'),
});

const Expense = sequelize.define('Expense', {
  categoryId: { type: DataTypes.INTEGER, allowNull: false },
  amount: { type: MONEY, allowNull: false },
  description: { type: DataTypes.TEXT },
  expenseDate: { type: DataTypes.DATEONLY, allowNull: false },
  workerId: { type: DataTypes.INTEGER }, // oylik bo'lsa: qaysi ishchiga
  salaryMonth: { type: DataTypes.STRING(7) }, // va qaysi oy uchun (YYYY-MM)
  status: STATUS(['ACTIVE', 'CANCELLED'], 'ACTIVE'),
  createdBy: { type: DataTypes.INTEGER, allowNull: false },
});

const AuditLog = sequelize.define('AuditLog', {
  userId: { type: DataTypes.INTEGER },
  userName: { type: DataTypes.STRING(130) },
  userRole: { type: DataTypes.STRING(20) },
  action: { type: DataTypes.STRING(40), allowNull: false },
  module: { type: DataTypes.STRING(40), allowNull: false },
  entityId: { type: DataTypes.INTEGER },
  oldData: { type: DataTypes.JSONB },
  newData: { type: DataTypes.JSONB },
  amount: { type: MONEY },
  description: { type: DataTypes.TEXT },
  ipAddress: { type: DataTypes.STRING(64) },
}, { updatedAt: false });

// Audit yozuvlari o'zgarmas
const immutable = () => { throw new Error('Audit yozuvlarini o\'zgartirish yoki o\'chirish mumkin emas'); };
AuditLog.addHook('beforeUpdate', immutable);
AuditLog.addHook('beforeDestroy', immutable);
AuditLog.addHook('beforeBulkUpdate', immutable);
AuditLog.addHook('beforeBulkDestroy', immutable);

const OperationCancellation = sequelize.define('OperationCancellation', {
  operationType: { type: DataTypes.ENUM('PURCHASE', 'SALE', 'EXPENSE'), allowNull: false },
  operationId: { type: DataTypes.INTEGER, allowNull: false },
  reason: { type: DataTypes.TEXT, allowNull: false },
  cancelledBy: { type: DataTypes.INTEGER, allowNull: false },
}, { updatedAt: false });

// Botda saqlangan kirish: telegramId shaxsiy chat ID si bilan bir xil
const TelegramSession = sequelize.define('TelegramSession', {
  telegramId: { type: DataTypes.STRING(32), primaryKey: true },
  userId: { type: DataTypes.INTEGER, allowNull: false },
  lastSeenAt: { type: DataTypes.DATE, allowNull: false, defaultValue: DataTypes.NOW },
});

// Bog'lanishlar
TelegramSession.belongsTo(User, { foreignKey: 'userId', onDelete: 'CASCADE' });
Metal.hasMany(Purchase, { foreignKey: 'metalId' });
Purchase.belongsTo(Metal, { foreignKey: 'metalId' });
Metal.hasMany(Sale, { foreignKey: 'metalId' });
Sale.belongsTo(Metal, { foreignKey: 'metalId' });
Purchase.hasMany(Sale, { foreignKey: 'purchaseId' });
Sale.belongsTo(Purchase, { foreignKey: 'purchaseId' });
ExpenseCategory.hasMany(Expense, { foreignKey: 'categoryId' });
Expense.belongsTo(ExpenseCategory, { foreignKey: 'categoryId', as: 'category' });
User.hasMany(AuditLog, { foreignKey: 'userId' });
AuditLog.belongsTo(User, { foreignKey: 'userId' });
for (const M of [Purchase, Sale, Expense]) M.belongsTo(User, { foreignKey: 'createdBy', as: 'creator' });
OperationCancellation.belongsTo(User, { foreignKey: 'cancelledBy', as: 'canceller' });

// sync() mavjud jadvalga ustun qo'shmaydi: yangi ustunlar shu yerda qo'shiladi
sequelize.addHook('afterBulkSync', async () => {
  await sequelize.query('ALTER TABLE "Users" ADD COLUMN IF NOT EXISTS "mustChangePassword" BOOLEAN NOT NULL DEFAULT false, ADD COLUMN IF NOT EXISTS "deletedAt" TIMESTAMPTZ, ADD COLUMN IF NOT EXISTS "salary" DECIMAL(18,2), ADD COLUMN IF NOT EXISTS "salaryHistory" JSONB, ADD COLUMN IF NOT EXISTS "noLogin" BOOLEAN NOT NULL DEFAULT false, ADD COLUMN IF NOT EXISTS "contactPhone" VARCHAR(30)');
  await sequelize.query('ALTER TABLE "Metals" ADD COLUMN IF NOT EXISTS "deletedAt" TIMESTAMPTZ');
  await sequelize.query('ALTER TABLE "Sales" ADD COLUMN IF NOT EXISTS "allocations" JSONB, ALTER COLUMN "purchaseId" DROP NOT NULL');
  await sequelize.query('ALTER TABLE "Expenses" ADD COLUMN IF NOT EXISTS "workerId" INTEGER, ADD COLUMN IF NOT EXISTS "salaryMonth" VARCHAR(7)');
});

module.exports = { sequelize, User, Metal, Purchase, Sale, ExpenseCategory, Expense, AuditLog, OperationCancellation, TelegramSession };
