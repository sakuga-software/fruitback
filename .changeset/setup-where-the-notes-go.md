---
'@fruitback/worker': minor
'@fruitback/console': minor
---

Step 3 of the setup asks where the notes of the site go: « Keep them in Fruitback » (chosen by default), « Send to Linear » or « Send to GitHub », for the trackers this Fruitback connects in one move. A press on a tracker starts its connection for the site, and the provider sends the person back to the setup. When Linear answers one team, or the GitHub App covers one repository, the worker writes it as the destination of the site; with several, the setup lists them, and the choice writes it. A connection made from « Connectors » changes no site, as before. `POST …/connectors/linear/oauth` and `…/github/start` take an optional `site` of the workspace.
