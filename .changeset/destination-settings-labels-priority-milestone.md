---
'@fruitback/worker': minor
'@fruitback/console': minor
---

A place sets the labels, the priority and the milestone its issues arrive with, for the tools that take them (FRU-749): Linear all three, GitHub and GitLab labels and a milestone, Jira labels and a priority, ClickUp tags and a priority, Asana tags. The panel « Settings » reads what the place offers from the tool when it opens, ten labels at most, and the worker refuses on save a value the tool does not list. Fruitback's own labels always stay beside them, so a read still finds the notes. A value the tool refuses does not lose the note: the issue arrives without it, and the place says « Action required » with the tool's words until its panel saves.
