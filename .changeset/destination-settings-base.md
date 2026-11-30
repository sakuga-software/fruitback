---
'@fruitback/worker': minor
'@fruitback/console': minor
---

Each place where the notes of a site go has a panel « Settings », opened from its row in the tab « Destinations » and from the panel of its connector (FRU-743). It says that the settings are shared by every site that sends to the place, shows only what the tool takes and the worker applies, and says « Action required » with the cause when the tracker refused a setting, until the next save. `GET` and `POST …/connectors/<id>/settings` answer every kind of connector, with its `capabilities`, and a save keeps every field it does not name.
