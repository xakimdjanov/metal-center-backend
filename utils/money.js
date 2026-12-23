const Decimal = require('decimal.js');

const D = (v) => new Decimal(v == null || v === '' ? 0 : v);
const money = (v) => D(v).toDecimalPlaces(2).toFixed(2);
const kg = (v) => D(v).toDecimalPlaces(3).toFixed(3);

module.exports = { D, money, kg, Decimal };
