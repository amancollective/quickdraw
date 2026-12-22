<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/brand/quickdraw-logo-on-dark.svg">
    <img src="assets/brand/quickdraw-logo.svg" alt="Quickdraw" width="280">
  </picture>
</p>

<p align="center"><b>Every new lead gets a reply in seconds, and a booking.</b><br>Quickdraw texts back new enquiries and missed calls straight away, answers from your own services, prices and saved answers, and books people into free times. For salons, clinics, studios and home services. It uses your own Twilio number. You host it.</p>

<p align="center">
  <a href="https://amancollective.github.io/quickdraw/app/"><b>Try the demo</b></a> ·
  <a href="#install-it">Install it</a> ·
  <a href="#missed-calls">Missed calls</a> ·
  <a href="#lead-sources">Lead sources</a>
</p>

![Quickdraw's page for Dana Reid, who asked on Tuesday at 8:04 PM for a cut and colour on Saturday: Quickdraw replied in the same minute with two Saturday times, and she booked 3 PM two minutes later.](docs/example.png)

## What it does

Someone fills in your form at 8 PM, or calls while you're with a client. You see it the next morning, and by then they've booked with whoever answered first. Quickdraw answers for you:

1. **Texts back in seconds.** From your own number, as soon as an enquiry arrives from your form, your ads or your booking widget, or a call goes unanswered.
2. **Answers from your information.** You list your services (with how long they take and what you charge) and your answers to common questions, such as parking, gift cards or kids' cuts. Quickdraw replies from those and nothing else. Ask "how much is a balayage?" and it gives your price; ask "anything Saturday for a cut and colour?" and it offers two free Saturday times.
3. **Books into free times.** From your opening hours, minus bookings and the busy times in your own calendar (Google Calendar, Outlook or any calendar with a private iCal address). A reminder goes the evening before and on the day. Subscribe to Quickdraw's calendar feed to see bookings next to everything else.
4. **Hands you the tricky ones.** A question your answers don't cover, words such as "allergy" or "refund", or anything after booking goes to you under **Needs you**, with a text to your phone. Text them yourself from the dashboard and Quickdraw steps back until you hand over.
5. **Sends you a summary.** One text each evening: new leads, bookings, and who's waiting for you.

**Honest about what it is.** Quickdraw doesn't use a language model and doesn't write its own replies. Every text comes from your services, your answers or the texts you can edit. If someone asks whether they're talking to a bot, it says it's automated.

**Tested how.** Reading replies, offering times on the day asked, booking, prices, saved answers, reminders, quiet hours, the daily summary, missed calls, the enquiry page, the webhook and Twilio's signature check are tested in [test/](test/), with texts captured instead of sent. The Twilio requests and replies follow Twilio's documentation. **It hasn't been run against a real Twilio account or phone line yet.** Send yourself an enquiry and call your own number first, and please [open an issue](https://github.com/amancollective/quickdraw/issues) with what you find.

[Try the demo](https://amancollective.github.io/quickdraw/app/). It runs the real code in your browser, with a made-up hair studio. Send the enquiry form or miss a call, answer the texts yourself, ask about parking or prices and book. Nothing is sent.

## Install it

You need [Node.js](https://nodejs.org) 22 or newer. Quickdraw has no other dependencies.

**To try it on your own computer:**

```bash
git clone https://github.com/amancollective/quickdraw.git
cd quickdraw
npm start
```

Open [http://localhost:8080](http://localhost:8080). Without a password, the dashboard only answers on that computer.

**On Render:** fork this repository, then in [Render](https://render.com) choose **New**, then **Blueprint**, and pick your fork. Set `QUICKDRAW_PUBLIC_URL` to the address Render gives you (or your own domain). Your leads are kept on a disk, which needs one of Render's paid plans. Sign in with the `QUICKDRAW_PASSWORD` that Render made for you, under **Environment**.

**With Docker:**

```bash
docker build -t quickdraw .
docker run -d -p 8080:8080 -v quickdraw-data:/data \
  -e QUICKDRAW_PASSWORD='choose-a-long-password' \
  -e QUICKDRAW_PUBLIC_URL='https://leads.yourbusiness.com' \
  quickdraw
```

Put it on `https` behind your usual proxy (set `QUICKDRAW_TRUST_PROXY=1` if the proxy is on another machine). Twilio and your lead sources need to reach it from the internet; the dashboard is behind your password.

## Texting

Enter your [Twilio](https://www.twilio.com) account SID, auth token and number (or messaging service SID) under **Settings**, then set the number's **A message comes in** webhook to `https://<your Quickdraw>/twilio/sms` (HTTP POST). Quickdraw checks Twilio's signature on every request and turns away anything unsigned, so `QUICKDRAW_PUBLIC_URL` must match the address Twilio calls.

In the US and Canada, register your number for business texting (A2P 10DLC, or verify a toll-free number) first, or carriers may block your texts. **Check the rules where you are.** Laws on business texting (such as the TCPA in the US and CASL in Canada) depend on who you text and what consent you have. Quickdraw texts only people who agreed or called you, and STOP ends all texts, but that doesn't make every text allowed.

Quiet hours (9 PM to 8 AM by default) hold nudges and reminders. Only the first reply to a brand-new enquiry goes at night, because they're waiting for it, and you can turn that off.

## Missed calls

Point your Twilio number's **A call comes in** webhook at `https://<your Quickdraw>/twilio/voice`, and either give out that number or forward your business line to it. Calls then ring the phone you choose under **Settings** for up to 20 seconds (you choose). If nobody picks up, the caller hears a short message, and, when you've turned on **Text missed callers back**, gets a text that starts the same conversation. It's off until you turn it on. A second missed call from the same number doesn't send a second text.

## Lead sources

| Source | How it connects |
| --- | --- |
| **Your enquiry page** | `https://<your Quickdraw>/enquire`. A plain form with name, mobile, what they'd like, and an unticked box to agree to texts. Link to it from your site, Instagram and Google profile; add `?source=instagram` to see which bring leads. |
| **Anything that can send a webhook** | Your own website forms, booking widgets or ad lead forms, directly or through [Zapier](https://zapier.com) or [Make](https://www.make.com). POST JSON to the address under **Settings** with `name`, `phone`, and optionally `message` and `source`. Send `"sms_consent": true` only when that form asked people to agree to texts. Without it, the lead is listed for you to call. |
| **Missed calls** | See above. |
| **Phone calls you take** | Add them under **Leads**, and tick the box if they agreed to texts. |

## Settings

| Setting | What it does |
| --- | --- |
| `QUICKDRAW_PASSWORD` | Your dashboard password. Needed on any server. Without it, the dashboard only answers on the computer Quickdraw runs on. |
| `QUICKDRAW_PUBLIC_URL` | The `https` address of Quickdraw, exactly as Twilio calls it. Needed to accept texts and calls. |
| `QUICKDRAW_SECRET` | Optional. Encrypts the Twilio token and your calendar address, and signs sign-ins. Set a long random value; without it Quickdraw makes one and keeps it in the data folder. |
| `QUICKDRAW_DATA_DIR` | Where your leads are kept. Default `./data`. |
| `QUICKDRAW_TRUST_PROXY` | Set to `1` behind a proxy such as Render's. |
| `PORT`, `HOST` | Where to listen. Default `127.0.0.1:8080`; use `HOST=0.0.0.0` on a server. |

Services, answers, texts, opening hours, quiet hours, reminders, texts to you and missed calls are set in the dashboard.

**What's kept.** In the data folder, `quickdraw.json` holds your leads and their texts, with the Twilio token and calendar address encrypted. It's personal information about other people, so keep the folder private and back it up.

## Making changes

```bash
npm test        # replies, booking, missed calls and the public pages
npm run build   # copy src/ into the demo after you change it
```

See [CONTRIBUTING.md](CONTRIBUTING.md). How replies are read is in [src/chat.js](src/chat.js).

## Want help?

Quickdraw is made by **Aman Dudeja**. If you'd like it set up for your business, with services and answers that fit, get in touch at **[amandudeja.com](https://amandudeja.com)**.

## Licence

Quickdraw is released under the [GNU Affero General Public Licence, version 3](LICENSE). If you offer a changed version to others as a service, you must share your changes under the same licence.

The fonts are under the SIL Open Font Licence (see [site/fonts](site/fonts/README.md)). The demo's business, people and texts are made up. Twilio is a trademark of its owner; Quickdraw isn't made by Twilio or connected with it. The Quickdraw name and logo identify this project; see [docs/brand.md](docs/brand.md) for how to use them.

## Contributing

Bug reports, ideas and fixes are welcome. Start with [CONTRIBUTING.md](CONTRIBUTING.md).
