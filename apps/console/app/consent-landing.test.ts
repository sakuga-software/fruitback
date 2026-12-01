import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import { runInNewContext } from 'node:vm';
import { consentCookie, readConsent } from './consent.ts';
import { funnelIdCookie } from './funnel.ts';

/**
 * The landing writes the cookie of the answer with its own script (`docs/assets/consent.js`), and the
 * console with `consent.ts` (FRU-758): one cookie, one format, or the banner of one asks again what the
 * other was told. The script runs here with no page: it gives its two functions and draws nothing.
 */
type Landing = {
  read: (cookies: string) => unknown;
  line: (consent: string, now: Date, place: { hostname: string; protocol: string }) => string;
  idLine: (id: string | undefined, place: { hostname: string; protocol: string }) => string;
};

function landing(): Landing {
  const window: { fruitbackConsent?: Landing } = {};
  runInNewContext(readFileSync(new URL('../../../docs/assets/consent.js', import.meta.url), 'utf8'), {
    window,
    document: { currentScript: null },
  });
  assert.ok(window.fruitbackConsent, 'the script of the landing gave no functions');

  return window.fruitbackConsent;
}

describe('the cookie of the landing and of the console (FRU-758)', () => {
  it('is written the same way by both, for every answer and every place', () => {
    const { line } = landing();
    for (const consent of ['granted', 'denied'] as const) {
      for (const place of [
        { hostname: 'fruitback.com', protocol: 'https:' },
        { hostname: 'app.fruitback.com', protocol: 'https:' },
        { hostname: 'localhost', protocol: 'http:' },
        { hostname: 'console.acme.dev', protocol: 'https:' },
      ]) {
        const now = new Date('2026-11-30T23:59:59.000Z');
        assert.equal(line(consent, now, place), consentCookie(consent, now, place), `${consent} on ${place.hostname}`);
      }
    }
  });

  it('writes and erases the id of the funnel the same way on both (FRU-756)', () => {
    const { idLine } = landing();
    for (const id of ['0b6f8c1e-2d3a-4b5c-8d9e-0f1a2b3c4d5e', undefined]) {
      for (const place of [
        { hostname: 'fruitback.com', protocol: 'https:' },
        { hostname: 'app.fruitback.com', protocol: 'https:' },
        { hostname: 'localhost', protocol: 'http:' },
      ]) {
        assert.equal(idLine(id, place), funnelIdCookie(id, place), `${id ?? 'erased'} on ${place.hostname}`);
      }
    }
  });

  it('is read the same way by both', () => {
    const { read } = landing();
    for (const cookies of [
      'fruitback_consent=granted.2026-11-30',
      'a=1; fruitback_consent=denied.2026-01-02',
      'fruitback_consent=maybe.2026-11-30',
      '',
    ]) {
      // Through JSON: an object of the context of the script has another prototype.
      assert.deepEqual(JSON.parse(JSON.stringify(read(cookies) ?? null)), readConsent(cookies) ?? null, cookies);
    }
  });
});
