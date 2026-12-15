#!/usr/bin/env node
import { homedir } from 'node:os';
import { run } from './cli.ts';
import { readSecret, readStdin } from './terminal.ts';
import manifest from '../package.json' with { type: 'json' };

process.exitCode = await run(
  process.argv.slice(2),
  {
    env: process.env,
    home: homedir(),
    readStdin,
    stdinIsTTY: process.stdin.isTTY === true,
    readSecret,
    out: (text) => process.stdout.write(`${text}\n`),
    err: (text) => process.stderr.write(`${text}\n`),
  },
  manifest.version,
);
