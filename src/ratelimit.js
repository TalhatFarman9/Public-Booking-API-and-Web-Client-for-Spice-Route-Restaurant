const { ApiError } = require('./errors');
// Simple in-memory fixed-window limiter per IP. Fine for one server process.
function limiter({ windowMs, max }) {
  const hits = new Map();
  return (req, res, next) => {
    const now = Date.now();
    if (hits.size > 5000) for (const [k, v] of hits) if (v.reset <= now) hits.delete(k);
    let h = hits.get(req.ip);
    if (!h || h.reset <= now) { h = { count: 0, reset: now + windowMs }; hits.set(req.ip, h); }
    if (++h.count > max) {
      res.set('Retry-After', String(Math.ceil((h.reset - now) / 1000)));
      return next(new ApiError(429, 'RATE_LIMITED', 'Too many requests, please try again later'));
    }
    next();
  };
}
module.exports = { limiter };
