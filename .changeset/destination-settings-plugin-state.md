---
'@fruitback/worker': minor
'@fruitback/console': minor
---

A Jira, ClickUp or Asana place sets the status a note arrives in (FRU-746). The panel « Settings » lists the statuses of the Jira project or of the ClickUp list, or the sections of the Asana project, read when it opens, each with its stage. Jira moves the issue there by a transition right after the create, ClickUp takes the status at the create, and Asana puts the task in the section. A status the tracker refuses does not lose the note: the issue arrives where it opens, and the place says « Action required » with the tracker's words until its panel saves. A GitHub or GitLab place says in one line that it has no status of arrival.
