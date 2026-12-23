const { Op } = require('sequelize');

class AppError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.status = status;
  }
}

const asyncHandler = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

const paginate = (query) => {
  const page = Math.max(1, parseInt(query.page, 10) || 1);
  const limit = Math.min(200, Math.max(1, parseInt(query.limit, 10) || 20));
  return { page, limit, offset: (page - 1) * limit };
};

const paged = (result, { page, limit }) => ({
  items: result.rows,
  total: result.count,
  page,
  pages: Math.ceil(result.count / limit) || 1,
});

const dateRange = (field, from, to) => {
  if (!from && !to) return {};
  const cond = {};
  if (from) cond[Op.gte] = from;
  if (to) cond[Op.lte] = to;
  return { [field]: cond };
};

const today = () => {
  const d = new Date();
  const tz = new Date(d.getTime() - d.getTimezoneOffset() * 60000);
  return tz.toISOString().slice(0, 10);
};

module.exports = { AppError, asyncHandler, paginate, paged, dateRange, today };
