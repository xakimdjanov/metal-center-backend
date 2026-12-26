const crypto = require('crypto');
const bcrypt = require('bcrypt');
const { sequelize, User, Metal, ExpenseCategory } = require('../models');

const METALS = [
  ['Temir', 'Qora metall'], ['Mis', 'Rangli metall'], ['Alyuminiy', 'Rangli metall'], ['Latun', 'Rangli metall'],
  ['Zanglamaydigan po\'lat', 'Qora metall'], ['Cho\'yan', 'Qora metall'], ['Qo\'rg\'oshin', 'Rangli metall'], ['Boshqa metall', 'Boshqa'],
];
const CATEGORIES = ['Transport', 'Ishchilar maoshi', 'Ijara', 'Elektr energiyasi', 'Yuklash va tushirish', 'Ta\'mirlash', 'Soliq', 'Boshqa xarajatlar'];

const ensureSeed = async () => {
  let admin = await User.findOne({ where: { role: 'ADMIN', noLogin: false, deletedAt: null } });
  if (!admin) {
    // Birinchi boshliq: ma'lumoti .env dan olinadi, parol bir martalik
    const phone = `+${String(process.env.ADMIN_PHONE || '').replace(/\D/g, '')}`;
    if (!/^\+\d{9,15}$/.test(phone)) throw new Error('.env da ADMIN_PHONE kiritilmagan (masalan +998901234567)');
    const password = process.env.ADMIN_PASSWORD || crypto.randomBytes(5).toString('hex');
    admin = await User.create({
      firstName: process.env.ADMIN_NAME || 'Admin', phone,
      password: await bcrypt.hash(password, 10), role: 'ADMIN', status: 'ACTIVE', mustChangePassword: true,
    });
    console.log(`Boshliq yaratildi: ${phone}${process.env.ADMIN_PASSWORD ? '' : `, bir martalik parol: ${password}`}`);
    // Boshlang'ich ro'yxatlar faqat birinchi o'rnatishda; keyin o'chirilsa qaytib paydo bo'lmaydi
    if (!(await Metal.count())) await Metal.bulkCreate(METALS.map(([name, category]) => ({ name, category, createdBy: admin.id })));
    if (!(await ExpenseCategory.count())) await ExpenseCategory.bulkCreate(CATEGORIES.map((name) => ({ name })));
  }
};

if (require.main === module) {
  (async () => {
    await sequelize.sync();
    await ensureSeed();
    await sequelize.close();
  })();
}

module.exports = { ensureSeed };
