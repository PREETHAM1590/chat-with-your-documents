/**
 * Preloaded into the Next standalone server (`node --require ./forward-client-ip.cjs server.js`).
 *
 * Next's `/api/*` rewrite forwards the client's own X-Forwarded-For untouched and never adds the
 * peer address, so behind it the API would see either the web container's IP for everyone (one
 * global per-IP rate-limit bucket) or whatever a client chose to claim (spoofable). This sets
 * X-Forwarded-For from the real TCP peer before Next handles the request, so the rewrite carries a
 * trustworthy value and the API (TRUST_PROXY=1) keys its per-IP limiter on the real client.
 *
 * The web container is the edge, so a client-supplied value is discarded. If it sits behind a
 * trusted load balancer instead, set WEB_BEHIND_PROXY=1 to append the peer to the incoming chain.
 */
const http = require('node:http');

const emit = http.Server.prototype.emit;
http.Server.prototype.emit = function patchedEmit(event, req, ...rest) {
  if (event === 'request' && req && req.socket) {
    const peer = req.socket.remoteAddress ?? '';
    const existing = req.headers['x-forwarded-for'];
    req.headers['x-forwarded-for'] =
      process.env.WEB_BEHIND_PROXY === '1' && existing ? `${existing}, ${peer}` : peer;
  }
  return emit.call(this, event, req, ...rest);
};
