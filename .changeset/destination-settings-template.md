---
'@fruitback/shared': minor
'@fruitback/worker': minor
'@fruitback/console': minor
---

A destination sets the words of its issues (FRU-744): a template of the title and of the description with variables in double braces (`{{note}}`, `{{page.url}}`, `{{component}}`, `{{reporter}}`…), and five boxes for the lines of the technical details. A variable the list does not have is refused on save with its name, an empty one writes nothing, and a line left empty goes. The panel « Settings » shows a preview with a note of example. Linear, GitHub, GitLab, ClickUp, Asana, Jira and Slack follow them. The JSON block of the note is written after the words, whole, always. `@fruitback/shared` exports `renderTemplate`, `checkTemplate`, `templateValues`, `issueProse`, `TEMPLATE_VARIABLES` and `DETAIL_LINES`.
