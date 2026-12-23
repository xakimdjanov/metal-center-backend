const { asyncHandler } = require('../utils/helpers');

// Umumiy CRUD-uslubidagi operatsiya controlleri (kirim, sotuv, xarajat uchun)
module.exports = (service) => ({
  list: asyncHandler(async (req, res) => res.json(await service.list(req, req.query))),
  create: asyncHandler(async (req, res) => res.status(201).json(await service.create(req, req.body))),
  cancel: asyncHandler(async (req, res) => res.json(await service.cancel(req, req.params.id, req.body.reason))),
});
