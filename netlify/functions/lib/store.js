// Netlify Blobs is meant to auto-configure inside a deployed Function, but
// automatic environment injection has been unreliable on Netlify's side
// (MissingBlobsEnvironmentError even with correct code — see the Netlify
// Support forum threads on "MissingBlobsEnvironmentError on fresh sites").
// Falling back to an explicit siteID/token, set via BLOBS_SITE_ID and
// BLOBS_TOKEN env vars, sidesteps that rather than waiting on a platform fix.
const { getStore } = require("@netlify/blobs");

function bookingsStore() {
  const siteID = process.env.BLOBS_SITE_ID;
  const token = process.env.BLOBS_TOKEN;
  const opts = siteID && token ? { siteID, token } : {};
  return getStore("bookings", opts);
}

module.exports = { bookingsStore };
