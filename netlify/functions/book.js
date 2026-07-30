// Receives a confirmed booking, stores it in the shared "bookings" blob
// store, and best-effort sends two emails via Resend: one to the studio
// (a new-booking alert) and one to the client (their confirmation). Email
// delivery never blocks a successful save — the booking is already the
// source of truth once it's in Blobs.
const { bookingsStore } = require("./lib/store");
const { clientIp, checkRateLimit } = require("./lib/rateLimit");

const MAX_NOTE_LEN = 500;
const MAX_NAME_LEN = 100;
const MAX_BOOKINGS = 1000; // keep the log from growing without bound
const MAX_BODY_BYTES = 5000; // every real field maxes out well under 1KB — this just blocks abuse
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const RATE_LIMIT_MAX = 5;              // submissions
const RATE_LIMIT_WINDOW_MS = 10 * 60 * 1000; // per 10 minutes, per IP

// Strips control characters before values are stored or dropped into an
// email body. Resend's JSON API already prevents these from being used
// to inject extra email headers — this is defense in depth on top of
// that, not a substitute for it.
//
// Single-line fields (name, ref, session type) should never legitimately
// contain a newline, so those are stripped entirely, including \r and \n.
function cleanLine(s) {
  return String(s).replace(/[\x00-\x1F\x7F]/g, " ");
}
// Notes are genuinely multi-line free text — keep \n, normalise \r\n/\r
// to \n, and only strip the other control characters.
function cleanNote(s) {
  return String(s).replace(/\r\n?/g, "\n").replace(/[\x00-\x09\x0B\x0C\x0E-\x1F\x7F]/g, " ");
}

exports.handler = async (event) => {
  if (event.httpMethod !== "POST") {
    return { statusCode: 405, body: "Method not allowed" };
  }

  if ((event.body || "").length > MAX_BODY_BYTES) {
    return { statusCode: 413, body: JSON.stringify({ error: "Request too large" }) };
  }

  const rl = await checkRateLimit(`book:${clientIp(event)}`, RATE_LIMIT_MAX, RATE_LIMIT_WINDOW_MS);
  if (!rl.allowed) {
    return { statusCode: 429, body: JSON.stringify({ error: "Too many requests. Please try again later." }) };
  }

  let body;
  try {
    body = JSON.parse(event.body || "{}");
  } catch (err) {
    return { statusCode: 400, body: JSON.stringify({ error: "Invalid JSON" }) };
  }

  // Honeypot: a field named "company" that stays hidden and empty for a
  // real visitor. Most simple bots fill in every field they can find, so
  // anything in here is a strong signal this isn't a genuine submission.
  // Respond as if it worked — don't tip off the bot that it was caught.
  if (String(body.company || "").trim() !== "") {
    return { statusCode: 200, headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ok: true }) };
  }

  const ref = cleanLine(body.ref || "").slice(0, 40);
  const typeName = cleanLine(body.typeName || "").slice(0, 80);
  const date = String(body.date || "").slice(0, 10);
  const allDay = !!body.allDay;
  const slot = allDay ? null : String(body.slot || "").slice(0, 8);
  const name = cleanLine(body.name || "").trim().slice(0, MAX_NAME_LEN);
  const email = String(body.email || "").trim().slice(0, 254);

  if (
    !ref || !typeName || !name ||
    !/^\d{4}-\d{2}-\d{2}$/.test(date) ||
    !EMAIL_RE.test(email) ||
    (!allDay && !slot)
  ) {
    return { statusCode: 400, body: JSON.stringify({ error: "Missing or invalid fields" }) };
  }

  const entry = {
    ref,
    typeName,
    date,
    slot,
    allDay,
    dur: Number(body.dur) || 0,
    name,
    email,
    note: cleanNote(body.note || "").slice(0, MAX_NOTE_LEN),
    loggedAt: new Date().toISOString()
  };

  const store = bookingsStore();
  const list = (await store.get("all", { type: "json" })) || [];
  list.unshift(entry);
  if (list.length > MAX_BOOKINGS) list.length = MAX_BOOKINGS;
  await store.setJSON("all", list);

  await Promise.all([notifyStudio(entry), confirmClient(entry)]);

  return {
    statusCode: 200,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ ok: true })
  };
};

function timeLabel(entry) {
  return entry.allDay ? "All day" : entry.slot;
}

async function notifyStudio(entry) {
  const apiKey = process.env.RESEND_API_KEY;
  const to = process.env.NOTIFY_EMAIL;
  if (!apiKey || !to) return; // not configured — booking is still saved

  const lines = [
    `New booking: ${entry.typeName}`,
    "",
    `Reference: ${entry.ref}`,
    `Date: ${entry.date}`,
    `Time: ${timeLabel(entry)}`,
    `Client: ${entry.name} <${entry.email}>`
  ];
  if (entry.note) lines.push(`Notes: ${entry.note}`);

  await sendEmail({
    to,
    subject: `New booking — ${entry.typeName} (${entry.ref})`,
    text: lines.join("\n")
  });
}

async function confirmClient(entry) {
  // NOTE: Resend's free sandbox sender (onboarding@resend.dev) can only
  // deliver to the address the Resend account itself was created with.
  // Emailing arbitrary clients — what this function is for — needs a
  // verified sending domain (resend.com/domains). Without one, this call
  // will fail silently (by design — see sendEmail) and only the studio
  // notification above will actually land.
  const apiKey = process.env.RESEND_API_KEY;
  if (!apiKey) return;

  const studioName = process.env.STUDIO_NAME || "Bellhouse Studio";
  const lines = [
    `Hi ${entry.name},`,
    "",
    `You're booked in for a ${entry.typeName.toLowerCase()} on ${entry.date} at ${timeLabel(entry)}.`,
    `Reference: ${entry.ref}`,
    ""
  ];
  if (entry.note) lines.push(`Your note: ${entry.note}`, "");
  lines.push(`Need to change anything? Just reply to this email.`, "", `— ${studioName}`);

  await sendEmail({
    to: entry.email,
    subject: `You're booked — ${entry.typeName}`,
    text: lines.join("\n")
  });
}

async function sendEmail({ to, subject, text }) {
  const apiKey = process.env.RESEND_API_KEY;
  const from = process.env.FROM_EMAIL || "Bellhouse Studio <onboarding@resend.dev>";
  try {
    await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json"
      },
      body: JSON.stringify({ from, to: [to], subject, text })
    });
  } catch (err) {
    // Swallow. The booking is already stored regardless of email delivery.
  }
}
