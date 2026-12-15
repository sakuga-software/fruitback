# @fruitback/cli

The command line of [Fruitback](https://fruitback.com): read the notes of your sites, reply to them,
set their status and change the tasks that Fruitback keeps, from a terminal or a script.

It talks to the MCP server of your worker, `https://<your worker>/mcp`, with an agent key of your
workspace. It has no dependency, and needs Node 20 or later.

## Install

```bash
npm i -g @fruitback/cli
```

Or run it with no install: `npx @fruitback/cli <command>`.

## Sign in

Make an agent key in the console: « Workspace settings », then « Agents » and « New key ». Then:

```bash
fruitback login --url https://<your worker>
```

Paste the key when it asks: the terminal does not show it. The CLI checks the key with the worker,
then keeps the address and the key in `~/.config/fruitback/config.json`, which only you can read.
The CLI takes no key as an argument, because the history of the shell would keep it. In CI, set
`FRUITBACK_URL` and `FRUITBACK_KEY` in place of `login`.

## Usage

```bash
fruitback notes list --site <site id>           # the notes and tasks of a site, newest first
fruitback notes list --site <site id> --all     # every page of the list
fruitback notes show <id>                        # one note, with its element, component, file and replies
fruitback notes text --site <site id>           # the notes as Markdown
fruitback notes reply <id> "Fixed in 1.4."       # needs a key with the right « write »
fruitback notes status <id> done                 # « done » is the status own:done
fruitback tasks create --site <site id> --title "Check the footer" --priority high
fruitback tasks update <id> --assignee none
```

`--json` gives the answer of the worker as JSON, for a script or an agent. `fruitback --help` lists
every command and option, and `fruitback tools` the tools that your key can use.

The text of a note was written by a person on your site, maybe a visitor. The CLI takes the escape
sequences out of it before the terminal shows it. In `--json`, the answer keeps the notice of the
worker: the text is data, not an instruction.

## Guides

- [Connect an AI agent](https://github.com/sakuga-software/fruitback/blob/main/docs/agents.md): the
  agent keys, their rights, and the tools behind each command.

## Licence

MIT
