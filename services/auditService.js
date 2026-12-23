const { Op } = require('sequelize');
const { AuditLog } = require('../models');
const { paginate, paged, dateRange } = require('../utils/helpers');

const log = (req, { action, module, entityId, oldData, newData, amount, description }, transaction) => {
  const u = req.user || {};
  return AuditLog.create({
    userId: u.id || null,
    userName: u.firstName || null,
    userRole: u.role || null,
    action, module, entityId, oldData, newData, amount, description,
    ipAddress: req.ip,
  }, { transaction });
};

const buildWhere = (q) => {
  const where = {};
  if (q.userId) where.userId = q.userId;
  if (q.role) where.userRole = q.role;
  if (q.action) where.action = q.action;
  if (q.module) where.module = q.module;
  if (q.search) where.description = { [Op.iLike]: `%${q.search}%` };
  if (q.from || q.to) {
    where.createdAt = {};
    if (q.from) where.createdAt[Op.gte] = new Date(`${q.from}T00:00:00`);
    if (q.to) where.createdAt[Op.lte] = new Date(`${q.to}T23:59:59.999`);
  }
  return where;
};

const list = async (q) => {
  const p = paginate(q);
  const result = await AuditLog.findAndCountAll({
    where: buildWhere(q), order: [['createdAt', 'DESC']], limit: p.limit, offset: p.offset,
  });
  return paged(result, p);
};

const all = (q) => AuditLog.findAll({ where: buildWhere(q), order: [['createdAt', 'DESC']], limit: 5000 });

module.exports = { log, list, all, dateRange };
