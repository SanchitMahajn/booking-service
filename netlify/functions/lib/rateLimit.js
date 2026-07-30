// Best-effort rate limiting built on the same Netlify Blobs store already
// used for bookings — no extra service or dependency needed.
//
// Honest caveat: Blobs reads/writes here are a plain get-then-set, not an
// atomic increment. A determined attacker firing many requests in a tight
// burst could squeeze a few extra attempts past the limit before the
// counter catches up. That's a real gap — a proper atomic counter (e.g.
// Redis INCR) would close it. What this does buy you: it stops casual
// scripted abuse (a loop with no delay) cold, which is the overwhelmingly
// common case. Treat it as a speed bump, not a wall.
const { getStore } = require("@netlify/blobs");

function rateLimitStore() {
  const siteID = process.env.BLOBS_SITE_ID;
  const token = process.env.BLOBS_TOKEN;
  const opts = siteID && token ? { siteID, token } : {};
  return getStore("rate-limits", opts);
}

function clientIp(event) {
  const headers = event.headers || {};
  const forwarded = headers["x-forwarded-for"] || headers["X-Forwarded-For"] || "";
  return (
    headers["x-nf-client-connection-ip"] ||
    headers["X-NF-Client-Connection-IP"] ||
    forwarded.split(",")[0].trim() ||
    "unknown"
  );
}

// Returns { allowed, count } — increments on every call, so callers decide
// what to count (e.g. book.js counts every submission; bookings.js only
// counts failed auth attempts, so a legitimate admin typing correctly
// never gets throttled).
async function checkRateLimit(key, max, windowMs) {
  const store = rateLimitStore();
  const now = Date.now();
  let record = null;
  try {
    record = await store.get(key, { type: "json" });
  } catch (err) {
    return { allowed: true, count: 0 }; // storage hiccup — fail open, don't block real users
  }

  let windowStart = now;
  let count = 0;
  if (record && now - record.windowStart < windowMs) {
    windowStart = record.windowStart;
    count = record.count;
  }
  count += 1;

  try {
    await store.setJSON(key, { windowStart, count });
  } catch (err) {
    // Fail open here too — an unrecorded attempt is safer than blocking a real user.
  }

  return { allowed: count <= max, count };
}

module.exports = { clientIp, checkRateLimit };
