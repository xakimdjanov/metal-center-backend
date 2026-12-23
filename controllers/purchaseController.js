const operationController = require('./operationController');
module.exports = operationController(require('../services/purchaseService'));
