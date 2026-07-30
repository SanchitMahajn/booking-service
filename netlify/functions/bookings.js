// Serves the full booking log for the studio-admin view, and lets an
// entry (or everything) be cleared.
//
// Auth model, plainly stated: this is a single shared secret (ADMIN_KEY),
// checked with a constant-time comparison and sent via a request header
// rather than a URL query string — so it doesn't end up in server access
// logs, browser history, or Referer headers the way a "?key=..." would.
// That closes the obvious leaks, but it is still one static secret, not
// a real auth system: there's no per-user identity, no session
// expiry, and no audit trail of who used it. Good enough for a solo
// operator; not what you'd build for a team or a business that needs
// to know *who* deleted a booking. A real deployment should sit this
// behind proper authentication (Netlify Identity, or any OAuth/session
// provider) instead.
const crypto = require("crypto");
const { bookingsStore } = require("./lib/store");
const { clientIp, checkRateLimit } = require("./lib/rateLimit");

const FAIL_LIMIT_MAX = 10;               // wrong-key attempts
const FAIL_LIMIT_WINDOW_MS = 15 * 60 * 1000; // per 15 minutes, per IP

function constantTimeEqual(a, b) {
  const ha = crypto.createHash("sha256").update(String(a)).digest();
  const hb = crypto.createHash("sha256").update(String(b)).digest();
  return crypto.timingSafeEqual(ha, hb);
}

function authorised(event) {
  const expected = process.env.ADMIN_KEY;
  if (!expected) return false; // never fall back to a default — must be set explicitly
  const headers = event.headers || {};
  const provided = headers["x-admin-key"] || headers["X-Admin-Key"] || "";
  return provided.length > 0 && constantTimeEqual(provided, expected);
}

exports.handler = async (event) => {
  if (!authorised(event)) {
    // Only failed attempts count against the limit — typing the right
    // key never throttles the actual admin.
    const rl = await checkRateLimit(`admin-fail:${clientIp(event)}`, FAIL_LIMIT_MAX, FAIL_LIMIT_WINDOW_MS);
    if (!rl.allowed) {
      return { statusCode: 429, body: JSON.stringify({ error: "Too many attempts. Try again later." }) };
    }
    return { statusCode: 401, body: JSON.stringify({ error: "Unauthorized" }) };
  }

  const store = bookingsStore();
  const params = event.queryStringParameters || {};

  if (event.httpMethod === "GET") {
    const list = (await store.get("all", { type: "json" })) || [];
    return {
      statusCode: 200,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ bookings: list })
    };
  }

  if (event.httpMethod === "DELETE") {
    let list = (await store.get("all", { type: "json" })) || [];
    if (params.all === "1") {
      list = [];
    } else if (params.loggedAt) {
      list = list.filter((b) => b.loggedAt !== params.loggedAt);
    }
    await store.setJSON("all", list);
    return {
      statusCode: 200,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ bookings: list })
    };
  }

  return { statusCode: 405, body: "Method not allowed" };
};
