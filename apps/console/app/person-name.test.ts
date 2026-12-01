import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { shownName } from './person-name.ts';

describe('shownName (FRU-774)', () => {
  it('reads a blank name as no name', () => {
    for (const blank of ['', ' ', '   ', '\t\n', null, undefined]) assert.equal(shownName(blank), undefined);
  });

  it('keeps a name, without the spaces at its edges', () => {
    assert.equal(shownName('Ben Martin'), 'Ben Martin');
    assert.equal(shownName('  Ben Martin '), 'Ben Martin');
  });
});
