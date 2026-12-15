# @fruitback/cli

## 0.10.0

### Minor Changes

- ca33301: A new package, `@fruitback/cli`, with the command `fruitback`. It reads the notes of your sites, replies to them, sets their status and changes the tasks that Fruitback keeps, from a terminal or a script, with an agent key. It calls the MCP server of the worker (`/mcp`), has no dependency, and needs Node 22 or later. `fruitback login` reads the key from the standard input and keeps it in a file that only you can read. `--json` gives the answer of the worker to a script.
