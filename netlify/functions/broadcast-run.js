// Scheduled every 5 minutes (see netlify.toml): sends broadcasts whose time has come.
const S = require('../lib/session');
const B = require('../lib/bcast');
exports.handler = async () => {
  if (!S.configured()) return { statusCode: 503, body: 'not configured' };
  try { return { statusCode: 200, body: JSON.stringify(await B.runDue(18000)) }; }
  catch (e) { return { statusCode: 500, body: e.message }; }
};
