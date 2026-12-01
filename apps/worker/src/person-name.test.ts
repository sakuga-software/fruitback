import assert from 'node:assert/strict';
import { describe, it } from 'vitest';
import { shownName } from './person-name.ts';

describe('the name of a person as the worker writes it (FRU-776)', () => {
  it('reads a blank name as no name, so the caller writes its fallback', () => {
    for (const blank of [undefined, null, '', ' ', '   ', '\t\n']) {
      assert.equal(shownName(blank), undefined, JSON.stringify(blank));
      assert.equal(shownName(blank) ?? 'ana@test.dev', 'ana@test.dev');
    }
  });

  it('keeps a name, without the spaces around it', () => {
    assert.equal(shownName('Ana Lima'), 'Ana Lima');
    assert.equal(shownName('  Ana Lima \n'), 'Ana Lima');
  });
});
