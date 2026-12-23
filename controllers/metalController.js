const { asyncHandler } = require('../utils/helpers');
const metalService = require('../services/metalService');

exports.list = asyncHandler(async (req, res) => res.json(await metalService.list(req.query)));
exports.create = asyncHandler(async (req, res) => res.status(201).json(await metalService.create(req, req.body)));
exports.update = asyncHandler(async (req, res) => res.json(await metalService.update(req, req.params.id, req.body)));
exports.remove = asyncHandler(async (req, res) => { await metalService.remove(req, req.params.id); res.json({ ok: true }); });
