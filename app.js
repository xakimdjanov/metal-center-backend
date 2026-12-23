require('dotenv').config();
process.env.TZ = 'Asia/Tashkent'; // server qayerda bo'lmasin, "bugun" va hisobot vaqti Toshkent bo'yicha
const express = require('express');
const cors = require('cors');
const routes = require('./routes');
const { errorHandler, notFound } = require('./middlewares');

const app = express();
app.set('trust proxy', Number(process.env.TRUST_PROXY || 1)); // oldimizdagi bitta proksi yozgan IP ga ishonamiz
app.use(cors({ origin: (process.env.CORS_ORIGIN || '*').split(','), credentials: true }));
app.use(express.json({ limit: '1mb' }));

app.get('/api/health', (req, res) => res.json({ ok: true }));
app.use('/api', routes);
app.use(notFound);
app.use(errorHandler);

module.exports = app;
