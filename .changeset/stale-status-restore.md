---
'@fruitback/worker': patch
'@fruitback/console': patch
---

« Put this status back » no longer undoes a status set after the visitor's (FRU-771). The version of a status a visitor set keeps that status too (migration `0070_note_versions_status_after`), and the worker puts the status of before back only while the note is still in it, read under the lock of the write; otherwise it answers `409 status-moved` and the history of the note says why, in English and in French. A version written before the migration does not say the status set, and its status is not put back. « Put this text back » is unchanged.
