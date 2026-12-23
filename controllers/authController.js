const { asyncHandler } = require('../utils/helpers');
const userService = require('../services/userService');

exports.login = asyncHandler(async (req, res) => res.json(await userService.login(req, req.body)));
exports.telegram = asyncHandler(async (req, res) => res.json(await userService.telegramLogin(req, req.body)));
exports.logout = asyncHandler(async (req, res) => { await userService.logout(req, req.body); res.json({ message: 'OK' }); });
exports.password = asyncHandler(async (req, res) => res.json(await userService.setPassword(req, req.body.password)));
exports.me = asyncHandler(async (req, res) => res.json(req.user));
