// Long-running server: local development, Render, or any VPS. (On Vercel, api/index.js is used instead.)
const app = require('./app');
const { migrate } = require('./migrate');
const jobs = require('./jobs');

const PORT = Number(process.env.PORT) || 3000;
migrate()
  .then(() => {
    app.listen(PORT, () => console.log(`Marvel SMS running on http://localhost:${PORT}`));
    jobs.start();
  })
  .catch((e) => {
    console.error('Failed to start:', e);
    process.exit(1);
  });
