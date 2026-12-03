import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { CONSENT_DAYS, consentHolds } from './consent.ts';

const DAY = 86_400_000;
const NOW = Date.parse('2026-12-01T10:00:00.000Z');

describe('how long an answer to the banner holds (FRU-772)', () => {
  it('is 180 days', () => {
    assert.equal(CONSENT_DAYS, 180);
  });

  it('holds up to the last millisecond of its 180 days, and no longer', () => {
    assert.equal(consentHolds(NOW, NOW), true);
    assert.equal(consentHolds(NOW - 179 * DAY, NOW), true);
    assert.equal(consentHolds(NOW - CONSENT_DAYS * DAY + 1, NOW), true);
    assert.equal(consentHolds(NOW - CONSENT_DAYS * DAY, NOW), false);
    assert.equal(consentHolds(NOW - 181 * DAY, NOW), false);
  });

  it('holds an answer of the future: the clock of a browser is not the one of the worker', () => {
    assert.equal(consentHolds(NOW + DAY, NOW), true);
  });

  it('holds no answer whose date is not a number: its age is not known (finding e41b86 of Kentō)', () => {
    assert.equal(consentHolds(Number.NaN, NOW), false);
    assert.equal(consentHolds(NOW, Number.NaN), false);
  });
});
