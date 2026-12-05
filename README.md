# Bellhouse Studio — booking page

![HTML](https://img.shields.io/badge/vanilla%20HTML%2FJS-E34F26?style=flat-square&logo=html5&logoColor=white)
![Netlify Functions](https://img.shields.io/badge/Netlify%20Functions-00C7B7?style=flat-square&logo=netlify&logoColor=white)
![Netlify Blobs](https://img.shields.io/badge/Netlify%20Blobs-00C7B7?style=flat-square&logo=netlify&logoColor=white)
![Resend](https://img.shields.io/badge/Resend-000?style=flat-square&logo=resend&logoColor=white)
![No build step](https://img.shields.io/badge/build%20step-none-success?style=flat-square)

<p align="center">
  <a href="docs/demo.mp4"><img src="docs/demo.gif" alt="Bellhouse Studio booking page demo: picking a session, a time, confirming, and the studio view" width="800"></a>
  <br><sub>▶ Click for the full video with sound</sub>
</p>

A booking flow for a (fictional) portrait and branding photography studio. One static
HTML file for the frontend, two Netlify Functions for the backend, no framework, no
build step, no database beyond Netlify's own key-value store. I built this as a
self-contained example of what a small booking product actually needs once you get
past the calendar widget: who's booking, where that goes, who gets told, and what
happens when the obvious stuff (auto-config, sandbox email limits) doesn't work the
way the docs imply it will.

It started as a private joke project for booking time with my girlfriend, of all
things — the booking mechanics turned out generic enough that I pulled them out and
rebuilt them around a plausible business instead.

## What it actually does

- Client picks a session type, a day the studio is open, and a time inside business
  hours (or types their own, if the presets don't fit).
- Confirming a booking stores it server-side — not in the browser — so it's the same
  list no matter what device anyone looks from.
- Two emails go out: one to the studio ("someone just booked"), one to the client
  ("you're booked, here's the reference").
- The studio can pull up every booking through a small admin view, gated by a key
  that never touches the URL.

```mermaid
flowchart TD
    A[Pick a session type] --> B[Pick a day + time<br/>inside studio hours]
    B --> C[Enter name + email]
    C --> D[POST /.netlify/functions/book]
    D --> E[(Netlify Blobs<br/>bookings store)]
    D --> F{RESEND_API_KEY set?}
    F -->|yes| G[Email the studio:<br/>new booking alert]
    F -->|yes| H[Email the client:<br/>confirmation]
    F -->|no| I[Skip email —<br/>booking is already saved]

    J[Studio clicks<br/>'Studio login'] --> K[GET/DELETE /.netlify/functions/bookings<br/>+ X-Admin-Key header]
    K --> E
```

### One booking, end to end

```mermaid
sequenceDiagram
    autonumber
    actor C as Client
    participant P as index.html
    participant B as book.js
    participant L as rateLimit.js
    participant S as Netlify Blobs
    participant R as Resend
    actor O as Studio owner

    C->>P: session type, day, time, name, email
    P->>B: POST /.netlify/functions/book
    B->>L: 5 per IP per 10 min?
    L-->>B: ok
    B->>B: honeypot, length caps, strip control chars
    B->>S: save booking
    Note over B,S: booking is safe before any email is tried
    par only if RESEND_API_KEY is set
        B->>R: "new booking" email
        R-->>O: 📧
    and
        B->>R: confirmation email
        R-->>C: 📧 (needs a verified domain)
    end
    B-->>P: 200 + booking reference
    P-->>C: confirmation, .ics download, share link
```

Storage and email are decoupled on purpose. If Resend isn't configured, or has an
outage, the booking is already sitting in Blobs before either email attempt happens —
losing the notification is annoying, losing the booking itself would be a real
problem, so only one of those is allowed to fail silently.

## Why no framework

Nothing here needed one. It's three screens of state (pick a session, pick a time,
confirm) and two API calls. React or a meta-framework would mean a build step, a
bundler config, and a bunch of files that don't do anything a plain `<script>` tag
and some `document.createElement` calls don't already do at this size. If this grew
— multiple studios, staff logins, payments — that calculation changes. It hasn't.

## Running it

There's nothing to install to look at the frontend:

```bash
python3 -m http.server 8000
```

and open `localhost:8000`. The booking form, calendar, validation, and honeypot all
work with zero setup. What you *won't* get locally is the backend — `/.netlify/functions/*`
only exists once deployed to Netlify, so submitting a booking will just fail to sync
(the page tells you so, it doesn't pretend it worked).

To actually deploy it:

```bash
npx netlify-cli login
npx netlify-cli init
```

`init` walks you through creating a site and linking this repo — from then on,
`git push` deploys it.

## The two things that don't just work out of the box

**Netlify Blobs.** It's supposed to auto-configure itself inside a deployed function
with zero setup. In practice I hit `MissingBlobsEnvironmentError` on a fresh site
with correct code, which turned out to be a known, currently open issue on Netlify's
side, not a bug in this code. `netlify/functions/lib/store.js` falls back to an
explicit `siteID`/`token` when two env vars are set:

| Variable | Where to get it |
|---|---|
| `BLOBS_SITE_ID` | Site configuration → General → Project information → **Project ID** |
| `BLOBS_TOKEN` | User settings → OAuth applications → Personal access tokens → **New access token** |

**Resend's sandbox sender.** `onboarding@resend.dev` can only deliver to the email
address the Resend account itself was created with. That's fine for the
studio-notification email (`NOTIFY_EMAIL` — set it to your own address and it works
immediately). The *client* confirmation email, by definition, goes to whatever
address a random visitor typed in — Resend will silently refuse to send that until
you verify a real domain at resend.com/domains and set `FROM_EMAIL` to something on
it. Until then, that half of the email pair just won't arrive, and nothing in the UI
will tell you why, because the frontend doesn't know or care whether the email side
succeeded — booking storage and email are intentionally decoupled (see above).

Full env var list: `RESEND_API_KEY`, `NOTIFY_EMAIL`, `FROM_EMAIL` (optional),
`STUDIO_NAME` (optional, defaults to "Bellhouse Studio", used in the client email's
sign-off), `ADMIN_KEY`, `BLOBS_SITE_ID`, `BLOBS_TOKEN`. All set in Netlify's dashboard
under Site configuration → Environment variables, never in the repo.

## Security, honestly

This isn't a bank, but it's public source with a form anyone can submit to, so it
gets real treatment, not security theater:

- **The admin key** is checked with `crypto.timingSafeEqual` over SHA-256 hashes
  (constant-time, so response timing can't leak how much of the key you got right),
  sent as an `X-Admin-Key` header rather than a `?key=` query parameter (query
  strings end up in server logs, browser history, and `Referer` headers — headers
  mostly don't), and has no default value — an unset `ADMIN_KEY` means the admin view
  is unreachable, not "reachable with a guessable default."
- **Rate limiting** on both the public booking endpoint (5 submissions per IP per 10
  minutes) and the admin key (10 wrong guesses per IP per 15 minutes — correct
  guesses never count against it) — using the same Blobs store, so no extra service
  needed. The honest caveat, in the code comment where it belongs too: this is a
  plain get-then-set counter, not an atomic increment, so a tight parallel burst
  could squeeze a couple of extra attempts through before the count catches up. It
  stops a simple scripted loop cold, which is the case that actually shows up. It
  isn't the atomic, distributed rate limiter you'd reach for at real scale.
  Deploying this for a business getting meaningful traffic would want Netlify's
  built-in rate limiting (paid tiers) or a CAPTCHA in front of the form.
- **A honeypot field** (`company`, visually and semantically hidden — off-screen,
  `aria-hidden`, `tabindex="-1"`) catches form-filling bots without a CAPTCHA. A
  filled honeypot gets a `200 OK` back and nothing is stored — a bot that gets an
  error learns to adapt; one that gets silence doesn't.
- **Every free-text field** is length-capped, and control characters are stripped
  before storage or email — `name` can never contain a newline, `note` can (people
  write multi-line notes) but nothing else in the control-character range. This is
  redundant with Resend's JSON API already preventing header injection by
  construction — it's there anyway, because "the API happens to prevent this" isn't
  a reason to skip validating at your own boundary.
- **The admin view itself is one shared secret, not real auth.** No per-user
  identity, no session expiry, no record of *who* cleared a booking — just whoever
  has the string. That's a reasonable trade for a solo operator and an honest
  limitation for anything bigger. `bookings.js` says so in its own comments; a real
  multi-person deployment wants actual authentication (Netlify Identity, or any
  OAuth/session provider) in front of it instead.

## Testing

There's no live Netlify environment to test against locally, so the two functions
are tested with a small Node harness that mocks `@netlify/blobs` (in-memory,
namespaced per store, so the bookings store and the rate-limit store don't collide)
and mocks `fetch` to capture what would've been sent to Resend without hitting the
network. It covers validation, the honeypot, the oversized-body cutoff, control
character stripping, the admin key's auth and rate-limit paths, and confirms a
correct key never gets throttled no matter how many times it's used. The frontend
was walked through in an actual browser — calendar month navigation, business-hours
filtering, Saturday-only session types, form validation, the `.ics` download, the
shareable-link round trip, and the admin panel's behavior both with and without the
backend reachable.

## What I'd change before this became a real product

- Real authentication for the admin view instead of a shared key.
- A verified sending domain so client confirmation emails aren't sandbox-limited.
- An atomic rate limiter, or Netlify's platform-level rate limiting, instead of the
  Blobs-based approximation here.
- A cancellation/reschedule flow — right now "reply to this email" is the whole
  story, which is fine for a solo studio and not fine much past that.
