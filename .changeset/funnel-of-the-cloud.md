---
'@fruitback/worker': minor
---

The worker of Fruitback Cloud sends the steps of its funnel to PostHog (EU region): `account_created`, `workspace_created`, `site_added`, `widget_first_seen` and `first_note`, after the answer, with a timeout of 2 s. A step names the account and its workspace only when the person consented, on their account (`POST /console/me/analytics-consent`, answered by `GET /console/me`); otherwise it names nobody. `GET /analytics` gives the browser the public key and the host, on the Cloud only. A self-hosted worker sends nothing, even with `FRUITBACK_POSTHOG_KEY` set, and says so at boot. With `FRUITBACK_POSTHOG_PERSONAL_KEY`, an account an administrator deletes is deleted in PostHog too. A migration adds `analyticsConsent` and `analyticsConsentAt` to `user`, and `first_note_at` to `sites`, written for the sites of before from the index.
