# Contributing to Quickdraw

Thanks for helping. Quickdraw is for local businesses that lose bookings to whoever answers first. It texts customers in the business's name, so changes that keep it polite, honest about being automated and careful to answer only from the owner's own information are the easiest to accept.

## Before you start

- **Bugs:** open an issue with the "Something's broken" form. Say what you did, what you expected and what you saw.
- **Ideas:** open an issue with the "Idea" form before writing code, so we can agree on the shape first.
- **Small fixes** (typos, docs, a clear bug) can go straight to a pull request.

## Working on the code

You need [Node.js](https://nodejs.org) 22 or newer. There's nothing to install from npm: Quickdraw uses only what comes with Node.

```bash
npm run dev     # the dashboard at http://localhost:8080
npm test        # replies, booking, missed calls and the public pages
npm run build   # after changing src/, copy it into the demo
```

How it fits together:

| Path | What it does |
| --- | --- |
| `server.mjs` | The HTTP routes: the dashboard, the enquiry page, the lead webhook, Twilio texts and calls, and the calendar feed. |
| `src/chat.js` | How replies are read and answered: services, saved answers, days, times and prices. |
| `src/core.js` | Leads, texts, booking, reminders, alerts and the daily summary, reports and the dashboard's routes. |
| `src/slots.js` | Free times from your hours, your bookings and your own calendar, and the iCal feed. |
| `src/pages.js` | The public enquiry page. Plain HTML that works without JavaScript. |
| `src/send.js` | Sending texts through Twilio, and checking that requests really came from Twilio. |
| `src/sim.js` | A made-up hair studio, for the demo and the tests. |
| `site/app/` | The dashboard. Also the demo. |
| `test/` | Tests using Node's built-in test runner. |

## Guidelines

- **Consent first.** Quickdraw texts only people who ticked the box, agreed on a call, or called you with missed-call texts turned on. STOP ends it.
- **Only your own information.** It answers from your services and saved answers, and hands anything else to you.
- **A person is always one reply away.** Tricky ones come to the owner, with a text.
- **No dependencies.** Quickdraw uses only Node.
- **Plain language.** Messages and docs are read by people who aren't developers. Say what to do, not what went wrong inside.
- Add or update tests with your change, and run `npm test` before opening a pull request.

## Pull requests

Keep each one to a single change, describe what someone would see before and after, and add a screenshot for anything visual.

By contributing, you agree that your contribution is licensed under the [GNU Affero General Public Licence, version 3](LICENSE).

## Be kind

Assume good intent, keep feedback about the work, and help newcomers. Harassment of any kind isn't welcome here.
