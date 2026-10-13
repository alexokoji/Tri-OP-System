// Vercel function entry. The TypeScript is compiled first (`npm run build`) because NestJS needs decorator metadata.
const { handler } = require('../dist/src/serverless.js');
module.exports = handler;
