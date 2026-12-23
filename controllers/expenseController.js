const { asyncHandler } = require('../utils/helpers');
const operationController = require('./operationController');
const expenseService = require('../services/expenseService');

module.exports = {
  ...operationController(expenseService),
  categories: asyncHandler(async (req, res) => res.json(await expenseService.categories())),
  createCategory: asyncHandler(async (req, res) => res.status(201).json(await expenseService.createCategory(req, req.body.name))),
  updateCategory: asyncHandler(async (req, res) => res.json(await expenseService.updateCategory(req, req.params.id, req.body))),
};
