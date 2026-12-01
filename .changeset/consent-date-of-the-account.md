---
'@fruitback/worker': minor
'@fruitback/console': minor
---

The console keeps the more recent answer to the cookie banner of Fruitback Cloud, between the account and the browser. `GET /console/me` gives when the account answered (`analyticsConsentAt`, ISO 8601), and `POST /console/me/analytics-consent` takes an optional `at`: the day of an answer the browser kept from the landing, which the account then keeps as its date (a date to come is now). A newer answer of the browser goes to the account; a newer answer of the account, or one of the same day, replaces the cookie, with its own day, so an older « Accept » of one browser no longer stands beside a newer refusal given in another. « Cookie settings » shows the answer that won, and its day.
