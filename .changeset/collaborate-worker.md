---
'@fruitback/worker': minor
'@fruitback/shared': patch
---

The routes of the level « Collaborate » (FRU-707): on a site that holds the notes of its visitors, a visitor may edit, delete or change the status of the open note of another visitor, each as the site's « On notes of others » rights allow it, never on a note of a member nor on a note done or closed. Every such action is kept in the history of the note with « a visitor » and nothing more, and a member puts the text or the status back from the console API (`POST …/notes/<note>/versions/<version>/restore`), or restores a deleted note. The read contract only widens the documentation of `editable`, `withdrawable` and `canSetStatus`.
