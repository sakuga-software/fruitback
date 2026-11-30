---
'@fruitback/worker': minor
'@fruitback/console': minor
---

A site with no destination sets what a task arrives with when its notes stay in Fruitback (FRU-751): a status of the site, a member of the workspace, a priority and labels. The tab « Destinations » draws a row « Fruitback » with « Settings ». The worker checks each default on save, and again when each note arrives: a person who left the workspace, a status removed or hidden, or a label removed since is left out, the note still arrives, and the row says « Action required » until a save. Migration `0067_sites_task_defaults` adds `sites.task_defaults`, empty for every site of before.
