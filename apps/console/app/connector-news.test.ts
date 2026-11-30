import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { NEW_FOR_DAYS, isNewKind } from './connector-news.ts';

/** When a kind of connector is new, for the group « New in Fruitback » of the catalogue (FRU-741). */

const at = (iso: string) => Date.parse(iso);

describe('a new kind of connector (FRU-741)', () => {
  it('is new from the day of its release for 60 days, and not after', () => {
    assert.equal(NEW_FOR_DAYS, 60);
    assert.equal(isNewKind('2026-11-26', 0, at('2026-11-26T00:00:00Z')), true);
    assert.equal(isNewKind('2026-11-26', 0, at('2027-01-24T23:59:59Z')), true);
    // Day 60 after the release: out of the group.
    assert.equal(isNewKind('2026-11-26', 0, at('2027-01-25T00:00:00Z')), false);
    // Before the release (a clock behind): not new yet.
    assert.equal(isNewKind('2026-11-26', 0, at('2026-11-25T23:59:59Z')), false);
  });

  it('is not new to a workspace that has connected one', () => {
    assert.equal(isNewKind('2026-11-26', 1, at('2026-12-01T10:00:00Z')), false);
    assert.equal(isNewKind('2026-11-26', 2, at('2026-12-01T10:00:00Z')), false);
  });

  it('is never new with no day of release, or with a day it cannot read', () => {
    assert.equal(isNewKind(undefined, 0, at('2026-12-01T10:00:00Z')), false);
    assert.equal(isNewKind('soon', 0, at('2026-12-01T10:00:00Z')), false);
  });
});
