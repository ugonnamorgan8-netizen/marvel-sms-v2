// Vercel serverless entry: every /api/* request is routed here (see vercel.json).
// Static files in /public are served by Vercel's CDN directly. Migrations run at build time (npm run vercel-build).
module.exports = require('../server/app');
