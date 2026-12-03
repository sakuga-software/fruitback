---
'@fruitback/worker': patch
'@fruitback/shared': patch
'@fruitback/console': patch
---

The worker of Fruitback Cloud no longer names a person in the funnel on an answer to the cookie banner older than 180 days (FRU-772): past them the console asks again, and the worker now counts the answer as none too, so a step carries a random id and no account or workspace id until the person answers again. An answer with no date names nobody either. `@fruitback/shared` exports the lifetime, `CONSENT_DAYS`, and `consentHolds(at, now)`, which the console and the worker both read.
