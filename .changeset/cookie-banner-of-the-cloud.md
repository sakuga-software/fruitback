---
'@fruitback/console': minor
---

The console of Fruitback Cloud asks for the consent to its funnel in a banner, on every screen and the setup included: what is measured, by whom (PostHog, EU region), with « Refuse » and « Accept » as two buttons of the same size and weight. The answer goes into the first-party cookie `fruitback_consent` (`granted` or `denied` and the day, 180 days, on `.fruitback.com`), and onto the account of a person signed in. « Cookie settings » in « My account » changes it. A console whose worker answers no `GET /analytics`, as a self-hosted one, draws nothing. The landing has the same banner and « Cookie settings » in its foot.
