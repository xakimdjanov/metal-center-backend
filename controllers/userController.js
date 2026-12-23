const { asyncHandler } = require('../utils/helpers');
const tg = require('../services/telegramService');
const userService = require('../services/userService');

exports.list = asyncHandler(async (req, res) => res.json(await userService.list(req.query)));
exports.detail = asyncHandler(async (req, res) => res.json(await userService.detail(req.params.id)));
exports.remove = asyncHandler(async (req, res) => res.json(await userService.remove(req, req.params.id)));
exports.bot = asyncHandler(async (req, res) => res.json({ username: await tg.botUsername() }));
exports.create = asyncHandler(async (req, res) => res.status(201).json(await userService.create(req, req.body)));
exports.update = asyncHandler(async (req, res) => res.json(await userService.update(req, req.params.id, req.body)));
