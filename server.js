const app = require('./app');
const { sequelize } = require('./models');
const { ensureSeed } = require('./utils/seed');
const { startBot } = require('./bot');

const PORT = process.env.PORT || 5000;

(async () => {
  try {
    await sequelize.authenticate();
    await sequelize.sync();
    await ensureSeed();
    app.listen(PORT, () => {
      console.log(`Metal Center API: http://localhost:${PORT}`);
      startBot();
    });
  } catch (err) {
    console.error('Server ishga tushmadi:', err.message);
    process.exit(1);
  }
})();
