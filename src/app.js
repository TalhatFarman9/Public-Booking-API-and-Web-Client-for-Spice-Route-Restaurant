const path = require('path');
const express = require('express');
const { ApiError } = require('./errors');
const { createLogger, requestLogging } = require('./logger');
const { limiter } = require('./ratelimit');
const publicRoutes = require('./routes/public');
const staffRoutes = require('./routes/staff');

function createApp(opts = {}) {
  const logger = opts.logger || createLogger();
  const lim = { general: { windowMs: 60e3, max: 60 }, createBooking: { windowMs: 3600e3, max: 10 }, login: { windowMs: 60e3, max: 5 }, ...opts.limits };
  const app = express();
  app.disable('x-powered-by');
  app.use(requestLogging(logger));
  app.use(express.json({ limit: '10kb' }));

  app.get('/health', (req, res) => res.json({ status: 'ok' }));
  // Every API response: never cached (login and booking responses carry secrets) and never content-sniffed.
  app.use('/api', (req, res, next) => { res.set('Cache-Control', 'no-store'); res.set('X-Content-Type-Options', 'nosniff'); next(); });
  const api = express.Router();
  api.use('/staff', staffRoutes({ loginLimit: limiter(lim.login) }));
  api.use('/', publicRoutes({ general: limiter(lim.general), createBookingLimit: limiter(lim.createBooking) }));
  app.use('/api/v1', api);

  // The web client (plain HTML/JS in /public) is served by the same server, so it calls the API on the same origin.
  app.use(express.static(path.join(__dirname, '..', 'public'), {
    extensions: ['html'],                                  // /staff -> staff.html
    setHeaders(res) {
      res.set('Content-Security-Policy', "default-src 'self'; img-src 'self' data:; base-uri 'none'; form-action 'self'; frame-ancestors 'none'");
      res.set('X-Content-Type-Options', 'nosniff');
      res.set('Cache-Control', 'no-cache');
    },
  }));

  app.use((req, res, next) => next(new ApiError(404, 'NOT_FOUND', `No route for ${req.method} ${req.path}`)));

  // One place that turns every failure into the documented JSON error body.
  app.use((err, req, res, next) => {
    let status = 500, code = 'INTERNAL_ERROR', message = 'Something went wrong on our side', details;
    if (err instanceof ApiError) ({ status, code, message, details } = err);
    else if (err.type === 'entity.parse.failed') { status = 400; code = 'INVALID_JSON'; message = 'Request body is not valid JSON'; }
    else if (err.type === 'entity.too.large') { status = 413; code = 'PAYLOAD_TOO_LARGE'; message = 'Request body is too large'; }
    else logger.error({ request_id: req.id, message: err.message, stack: err.stack });   // real details go to the log, never to the client
    res.locals.errorCode = code;
    res.status(status).json({ error: { code, message, ...(details ? { details } : {}), request_id: req.id } });
  });
  return app;
}
module.exports = { createApp };
