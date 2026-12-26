const { asyncHandler } = require('../utils/helpers');
const operationController = require('./operationController');
const purchaseService = require('../services/purchaseService');

module.exports = {
  ...operationController(purchaseService),
  update: asyncHandler(async (req, res) => res.json(await purchaseService.update(req, req.params.id, req.body))),
};
