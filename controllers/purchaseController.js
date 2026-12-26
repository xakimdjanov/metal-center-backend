const { asyncHandler } = require('../utils/helpers');
const operationController = require('./operationController');
const purchaseService = require('../services/purchaseService');

module.exports = {
  ...operationController(purchaseService),
  update: asyncHandler(async (req, res) => res.json(await purchaseService.update(req, req.params.id, req.body))),
  suggestions: asyncHandler(async (req, res) => res.json(await purchaseService.suggestions())),
  applySuggestions: asyncHandler(async (req, res) => res.json(await purchaseService.applySuggestions(req, req.body))),
  split: asyncHandler(async (req, res) => res.json(await purchaseService.split(req, req.params.id, req.body))),
};
