# Relaybox — email automation for businesses (subscription SaaS)

Businesses sign up, pick a monthly plan and switch on email automations:

| Automation | What it does |
|---|---|
| **Inbox auto-reply** | Watches the business's own mailbox (Gmail, Outlook, Zoho or any IMAP/SMTP) and answers new emails instantly: every email, only outside business hours, or only when keywords like “price” appear. Replies are personalised (`{{first_name}}`, `{{subject}}`…), sent from the business's own address and threaded with the original. |
| **Form auto-responder** | Each one gets a unique URL. A website contact/quote form posts to it (HTML form or JSON), the customer gets an instant confirmation and the team gets a copy of every field. Includes a honeypot field and rate limit. |
| **Scheduled email** | Recurring reminders, invoices and check-ins: daily, on weekdays, weekly or monthly, in the business's timezone (DST-safe). |

Also included: marketing site with pricing and FAQ, sign-up with a 14-day free trial, plans with limits (active automations + emails per month), Stripe subscriptions, a dashboard with usage meters and an activity log, a “try it with a sample email” preview, and ready-made templates.

## Run it

Requires Node.js 22.13 or newer (it uses the built-in SQLite, so there's nothing native to compile).

```bash
npm install
```

```bash
cp .env.example .env
```

```bash
npm start
```

Open http://localhost:3000. With no configuration at all, everything works in **demo mode**:
- choosing a plan activates it without payment;
- emails from accounts with no connected mailbox are **simulated** (logged in the activity feed, not sent).

## Taking real payments (Stripe)

1. In Stripe, create a product with three monthly prices (Starter $19, Growth $49, Scale $149) and put their IDs in `STRIPE_PRICE_STARTER`, `STRIPE_PRICE_GROWTH` and `STRIPE_PRICE_SCALE`.
2. Set `STRIPE_SECRET_KEY`.
3. Add a webhook endpoint `https://YOUR_DOMAIN/billing/webhook` for `checkout.session.completed` and `customer.subscription.created/updated/deleted`, and put its signing secret in `STRIPE_WEBHOOK_SECRET`. Locally you can run `stripe listen --forward-to localhost:3000/billing/webhook`.
4. Turn on the Customer Portal in Stripe (used for invoices, card changes, plan changes and cancellation).

Plan names, prices and limits are in `src/plans.js`.

## Sending email

- **Business mailbox (recommended):** each customer connects their mailbox on the *Mailbox* page. The connection is tested before it's saved and the password is stored encrypted (AES-256-GCM, key derived from `APP_SECRET`). Gmail and Microsoft 365 need an app password.
- **Platform relay (optional):** set `SMTP_*` to send for customers who haven't connected a mailbox (e.g. via Postmark, SendGrid or SES). Replies go to the customer's account email.

Loop protection: the auto-reply never answers mail that was in the inbox before connecting, its own address, no-reply/mailer-daemon senders, mailing lists or bulk mail, or other auto-replies, and it can limit replies to once per sender per period. Outgoing replies carry `Auto-Submitted: auto-replied`.

## Deploying

### On Render (recommended)

`render.yaml` sets everything up. In Render: **New > Blueprint**, choose this GitHub repository, click **Apply**. Render creates the web service with a 1 GB disk for the database and a generated `APP_SECRET`, and redeploys automatically on every push. The disk needs a paid instance (Render's smallest paid size, about $7/month, plus $0.25/month for the disk); on the free plan every update would erase all accounts.

### Anywhere else

Any host that runs a long-lived Node process works (Render, Railway, Fly.io, a VPS). Set `NODE_ENV=production`, a long random `APP_SECRET`, `PUBLIC_URL`, and keep the `data/` folder on a persistent disk (it holds the SQLite database). Run a single instance: the inbox watcher and scheduler run inside the web process. Optionally set `SUPPORT_EMAIL` to show a "Support" link in the footer.

## Project layout

```
src/server.js            Express app, sessions, CSRF, security headers, starts workers
src/plans.js             Plans, trial, entitlement and usage limits
src/automationTypes.js   Automation types, templates, form validation
src/routes/              auth, app (dashboard/automations/mailbox/settings), billing (+ Stripe webhook), hooks (public form endpoint)
src/engine/autoReply.js  IMAP inbox watcher, rule matching, loop protection
src/engine/scheduler.js  Scheduled emails
src/engine/formResponder.js
src/engine/mailer.js     Sends via the business mailbox, the platform relay, or simulates
src/engine/time.js       Timezone-aware schedules and business hours
views/, public/          Pages (EJS) and styles
```

## Product video (HyperFrames)

The homepage film (`public/media/relaybox-film.mp4`, 16 s, 1920×1080, with a male voiceover) is made with [HyperFrames](https://github.com/heygen-com/hyperframes), which turns HTML into video. Its source is in `video/`: `index.html` lines up four scenes from `video/compositions/` (inbox, relay, proof, endcard), using the site's own colours and fonts. The business name and button text are variables.

To change and re-render it (needs Node 22.19+ and FFmpeg):

```bash
cd video
```

```bash
DO_NOT_TRACK=1 node ../.claude/skills/hyperframes/scripts/plugin-cli.mjs preview
```

```bash
DO_NOT_TRACK=1 node ../.claude/skills/hyperframes/scripts/plugin-cli.mjs render -o renders/relaybox-film.mp4
```

Then copy the render to `public/media/relaybox-film.mp4`, raising the sound to normal web loudness on the way:

```bash
ffmpeg -i video/renders/relaybox-film.mp4 -c:v copy -af loudnorm=I=-16:TP=-1.5:LRA=11 -ar 48000 -c:a aac -b:a 160k -movflags +faststart public/media/relaybox-film.mp4
```

### Sound

The film has three audio layers, all in `video/index.html`:

- **Voiceover**: four conversational lines in `video/assets/voice/` (`vo1.wav` to `vo4.wav`), made with [Chatterbox](https://github.com/resemble-ai/chatterbox) (MIT licence), an open-source voice model that sounds human rather than robotic. The voice is cloned from speaker p360 of the [CSTR VCTK Corpus](https://datashare.ed.ac.uk/handle/10283/3443) (University of Edinburgh; CC BY 4.0), a young American male voice, delivered in a relaxed, conversational style like most product videos. Chatterbox adds an inaudible watermark to its audio.
- **Music**: `video/assets/music/bed.wav`, an original 16-second track composed in code for this film (120 BPM, A minor to C major), so there are no licence restrictions. It is already lowered under the voice.
- **Sound effects**: `video/assets/sfx/`, from Pixabay under the Pixabay Content License (free for commercial use, see `CREDITS.md` there), timed to the animation: message ping, rule ticks, reply pop, sent chime, scene whooshes and a logo sparkle.

To change a voice line, on a computer with Python 3.11 or later:

```bash
pip install chatterbox-tts
```

```python
import torchaudio as ta
from chatterbox.tts import ChatterboxTTS
m = ChatterboxTTS.from_pretrained(device="cpu")  # or "cuda"
wav = m.generate("Your new line.", audio_prompt_path="reference.wav", exaggeration=0.7, cfg_weight=0.4)
ta.save("video/assets/voice/vo1.wav", wav, m.sr)
```

`reference.wav` is about 12 seconds of the voice you want. Trim the silence from the new file, set the clip's `data-duration` in `video/index.html` to the new length, and re-render. For a paid studio voice, ElevenLabs is the most widely used option. `DO_NOT_TRACK=1` turns off HyperFrames' usage reporting.

## Claude Code skills in this project

`.claude/skills/` holds skills Claude Code loads automatically when working on this project: the HyperFrames video skills, the Frontend Design skill, and Emil Kowalski's design and animation skills (licences included alongside).

## Good next steps

- Password reset and email verification (needs the platform SMTP relay).
- “Sign in with Google/Microsoft” (OAuth) instead of app passwords.
- AI-written replies, e.g. drafting answers from the business's FAQ.
- Postgres and a separate worker process if you need more than one server.
