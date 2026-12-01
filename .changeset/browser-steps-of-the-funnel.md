---
'@fruitback/console': minor
---

After « Accept » only, the console of Fruitback Cloud sends the step `setup_opened` of its funnel to PostHog, with `from` (`landing` or `direct`), and says once who the account is when the person is signed in. No code of PostHog runs in the browser: the console posts each step itself, as the worker does. The id is a random value in the first-party cookie `fruitback_funnel_id`, made at « Accept » and erased at « Refuse ». The Content-Security-Policy of the console of the Cloud allows the host of PostHog in `connect-src` (`FRUITBACK_POSTHOG_HOST` of the container, the EU region by default), and a self-hosted console allows none.
