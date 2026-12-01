---
'@fruitback/worker': minor
---

The settings of the level « Collaborate » (FRU-707) in the console API: `POST …/sites` takes `visitorOthers` (edit, delete, status, each `never` or `while-open`), refuses another key or value (`400 invalid-visitor-others`), and refuses any open right on a site that does not hold the notes of its visitors (`400 collaborate-needs-hold`). The worker's own store moves a note only while it is open when a visitor asks it, under the lock of the row.
