// One JSON line per event, always carrying request_id so a failure can be traced end to end.
const crypto = require('crypto');
function createLogger(write = line => console.log(line)) {
  const log = (level, fields) => write(JSON.stringify({ time: new Date().toISOString(), level, ...fields }));
  return { info: f => log('info', f), warn: f => log('warn', f), error: f => log('error', f) };
}
function requestLogging(logger) {
  return (req, res, next) => {
    const incoming = req.get('X-Request-Id');
    req.id = incoming && /^[A-Za-z0-9._-]{1,64}$/.test(incoming) ? incoming : crypto.randomUUID();
    res.set('X-Request-Id', req.id);
    const started = process.hrtime.bigint();
    res.on('finish', () => {
      const ms = Number(process.hrtime.bigint() - started) / 1e6;
      const level = res.statusCode >= 500 ? 'error' : res.statusCode >= 400 ? 'warn' : 'info';
      logger[level]({ request_id: req.id, method: req.method, path: req.originalUrl.split('?')[0], status: res.statusCode,
        duration_ms: Math.round(ms * 10) / 10, ip: req.ip, staff_id: req.staff ? req.staff.id : null,
        error_code: res.locals.errorCode || null });
    });
    next();
  };
}
module.exports = { createLogger, requestLogging };
