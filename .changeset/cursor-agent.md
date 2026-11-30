---
'@fruitback/worker': minor
---

The trigger of a site can start a Cursor Cloud Agent (FRU-596). A `cursor-agent` connector keeps an API key of Cursor, the repository, the branch to start from, and whether the agent may reply, sealed. Each call is a `POST https://api.cursor.com/v1/agents` with identifiers only and a pull request at the end, and gives the agent, in `mcpServers`, a key of Fruitback made for that run alone: it reads the notes of that call only, replies on them when the connector allows it, ends one hour after the call, and is kept as its digest only. Notes sent together start one agent. The page of each agent started is kept 30 days, as the session of a routine. The card of the console comes with the recipes of FRU-593. Migration `0068_agent_run_keys` adds the table of those keys.
