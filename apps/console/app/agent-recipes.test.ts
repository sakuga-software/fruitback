import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import type { Connector } from './api.ts';
import {
  GITHUB_WORKFLOW,
  RECIPE_IDS,
  ROUTINE_PROMPT,
  connectorToCall,
  mcpAddress,
  replacedBy,
  trackerOf,
} from './agent-recipes.ts';

/** The guide the recipes copy from: what a person copies in the console is what the guide says. */
const GUIDE = readFileSync(new URL('../../../docs/agents.md', import.meta.url), 'utf8');

/** The code block of a kind that follows a heading of the guide, its indent of a list item removed. */
function blockAfter(heading: string, kind: string): string {
  const from = GUIDE.indexOf(`\n${heading}\n`);
  assert.ok(from >= 0, `the guide has no heading « ${heading} »`);
  const block = new RegExp(`^( *)\`\`\`${kind}\\n([\\s\\S]*?)^\\1\`\`\``, 'm').exec(GUIDE.slice(from));
  assert.ok(block, `no \`\`\`${kind} block after « ${heading} »`);
  const indent = block[1] as string;

  return (block[2] as string)
    .split('\n')
    .map((line) => (line.startsWith(indent) ? line.slice(indent.length) : line))
    .join('\n')
    .trimEnd();
}

const connector = (id: string, kind: Connector['kind']): Connector =>
  ({ id, kind, label: `${kind} · ${id}`, createdAt: '2026-11-30T10:00:00.000Z' }) as Connector;

describe('the recipes that start an agent (FRU-593)', () => {
  it('copy the prompt of the routine as the guide writes it', () => {
    assert.equal(ROUTINE_PROMPT, blockAfter('### Start a Claude Code routine', 'text'));
  });

  it('copy the workflow of GitHub Actions as the guide writes it', () => {
    assert.equal(GITHUB_WORKFLOW, blockAfter('### Claude Code in GitHub Actions, on the issue of a note', 'yaml'));
  });

  it('are the routine and Cursor first, then the two with no code, each on its tracker', () => {
    assert.deepEqual(RECIPE_IDS, ['claude-routine', 'cursor-agent', 'linear-agent', 'github-actions']);
    assert.deepEqual(RECIPE_IDS.map(trackerOf), [undefined, undefined, 'linear', 'github']);
  });

  it('give the routine the /mcp of this worker', () => {
    assert.equal(mcpAddress('https://api.fruitback.com'), 'https://api.fruitback.com/mcp');
    assert.equal(mcpAddress('http://localhost:8788/'), 'http://localhost:8788/mcp');
  });
});

describe('the connector the last step calls', () => {
  const linear = connector('c1', 'linear');
  const old = connector('c2', 'claude-routine');
  const hook = connector('c3', 'rest');
  const fresh = connector('c4', 'claude-routine');
  const cursor = connector('c5', 'cursor-agent');

  it('is none while the workspace has no routine: an address that receives is not one', () => {
    assert.equal(connectorToCall([linear, hook], 'claude-routine', undefined, undefined), undefined);
  });

  it('is the one chosen, then the one just connected, then the newest', () => {
    assert.equal(connectorToCall([old, hook, fresh], 'claude-routine', 'c2', 'c4'), 'c2');
    assert.equal(connectorToCall([old, hook, fresh], 'claude-routine', undefined, 'c2'), 'c2');
    assert.equal(connectorToCall([old, hook, fresh], 'claude-routine', undefined, undefined), 'c4');
  });

  it('is never a connector that left the workspace, nor one that is not a routine', () => {
    assert.equal(connectorToCall([old, hook], 'claude-routine', 'c4', 'c4'), 'c2');
    assert.equal(connectorToCall([old, hook], 'claude-routine', 'c3', undefined), 'c2');
  });

  it('is of the kind of its recipe: a Cursor agent for Cursor, never a routine (FRU-770)', () => {
    assert.equal(connectorToCall([old, fresh], 'cursor-agent', undefined, undefined), undefined);
    assert.equal(connectorToCall([old, cursor, fresh], 'cursor-agent', 'c4', undefined), 'c5');
    assert.equal(connectorToCall([old, cursor, fresh], 'claude-routine', 'c5', 'c5'), 'c4');
  });
});

describe('the trigger that turning a recipe on replaces', () => {
  const on = { connector: 'c3', moment: 'verified-note', enabled: true, waiting: 0 } as const;

  it('is the connector a site calls today, when it is another', () => {
    assert.equal(replacedBy(on, 'c4'), 'c3');
  });

  it('is nothing for a site with no trigger, a trigger that is off, or one that calls this routine', () => {
    assert.equal(replacedBy(null, 'c4'), undefined);
    assert.equal(replacedBy({ ...on, enabled: false }, 'c4'), undefined);
    assert.equal(replacedBy(on, 'c3'), undefined);
  });
});
