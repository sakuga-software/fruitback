---
'@fruitback/worker': minor
'@fruitback/console': minor
---

A Linear place sets the status a note arrives in (FRU-745). The panel « Settings » lists the states of the team, read from Linear when it opens, each with its stage. The issue is created in that state. A state removed from the team since does not lose the note: the issue arrives in the default state of the team, and the place says « Action required » with Linear's cause until its panel saves. The worker refuses on save a state that Linear does not list for the team.
