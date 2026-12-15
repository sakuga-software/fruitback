---
'@fruitback/worker': minor
'@fruitback/console': minor
---

An agent key can hold the right « Manage sites » (FRU-780), a box of « New key » and of the consent page of OAuth (the scope `sites`). With it, and only while the member who made the key is an owner or an admin, `/mcp` gives `list_sites`, `get_site`, `create_site` and `update_site`: the agent lists and reads the sites of the workspace, creates a site that its members see (over https, 10 an hour for its member, added to the key up to 20 sites), and changes the visibility, the first destination and the statuses of a site of the key, each checked as the console checks it. No tool deletes a site. A key made before has the right off. Each site created or changed is in the log of the key.
