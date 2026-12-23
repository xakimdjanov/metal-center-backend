const jwt = require('jsonwebtoken');
const { validationResult } = require('express-validator');
const { User } = require('../models');
const { AppError, asyncHandler } = require('../utils/helpers');

const auth = asyncHandler(async (req, res, next) => {
  const header = req.headers.authorization || '';
  const token = header.startsWith('Bearer ') ? header.slice(7) : null;
  if (!token) throw new AppError('Avtorizatsiya talab qilinadi', 401);
  let payload;
  try {
    payload = jwt.verify(token, process.env.JWT_SECRET);
  } catch {
    throw new AppError('Token yaroqsiz yoki muddati tugagan', 401);
  }
  const user = await User.findByPk(payload.id);
  if (!user) throw new AppError('Foydalanuvchi topilmadi', 401);
  if (user.status === 'BLOCKED') throw new AppError('Foydalanuvchi faol emas', 401);
  // Bir martalik parol almashtirilmaguncha boshqa hech narsa ochilmaydi
  if (user.mustChangePassword && !['/auth/me', '/auth/password', '/auth/logout'].includes(req.path)) {
    throw new AppError('Avval bir martalik parolni almashtiring', 403);
  }
  req.user = user;
  next();
});

const authorize = (...roles) => (req, res, next) => {
  if (!roles.includes(req.user.role)) return next(new AppError('Bu amal uchun ruxsat yo\'q', 403));
  next();
};

const validate = (rules) => [
  ...rules,
  (req, res, next) => {
    const errors = validationResult(req);
    if (!errors.isEmpty()) return next(new AppError(errors.array()[0].msg.replace('Invalid value', 'Noto\'g\'ri qiymat kiritildi'), 422));
    next();
  },
];

// eslint-disable-next-line no-unused-vars
const errorHandler = (err, req, res, next) => {
  let status = err.status || 500;
  let message = err.message || 'Server xatosi';
  if (err.name === 'SequelizeUniqueConstraintError') { status = 409; message = 'Bunday qiymat allaqachon mavjud'; }
  if (err.name === 'SequelizeValidationError') { status = 422; message = err.errors[0].message; }
  if (['22003', '22001'].includes(err.original?.code)) { status = 422; message = 'Kiritilgan qiymat juda katta yoki uzun'; }
  if (err.original?.code === '22P02') { status = 422; message = 'Noto\'g\'ri qiymat kiritildi'; }
  if (status === 500) { console.error(err); message = 'Server xatosi. Qayta urinib ko\'ring'; }
  res.status(status).json({ message });
};

const notFound = (req, res) => res.status(404).json({ message: 'Yo\'l topilmadi' });

module.exports = { auth, authorize, validate, errorHandler, notFound };
