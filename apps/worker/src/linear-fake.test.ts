import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { afterEach, describe, it } from 'vitest';
import { noteFixture } from '@fruitback/shared/note.fixture';
import { createLinearStore } from './linear.ts';
import {
  LINEAR_FAKE_GRAPHQL,
  LINEAR_FAKE_ORGANIZATION,
  LINEAR_FAKE_REVOKE,
  LINEAR_FAKE_TEAM,
  LINEAR_FAKE_TOKEN,
  createLinearFake,
  installLinearFake,
} from './linear-fake.fixture.ts';

/**
 * The fake Linear of the bench of the extension (FRU-426). The bench says « the tracker received
 * the files » from what this fake keeps, so the fake must keep what `linear.ts` really sends.
 */

const network = globalThis.fetch;
const POLICY = {
  showComments: true,
  identitySecret: undefined,
  read: 'public',
  write: 'public',
  locale: 'en',
} as const;
const config = { apiKey: 'lin_api_fake', teamId: LINEAR_FAKE_TEAM, projectId: undefined };

describe('the fake Linear of the bench (FRU-426)', () => {
  afterEach(() => {
    globalThis.fetch = network;
  });

  it('keeps the bytes of each file, the attachment, and gives the issue back to the read of its page', async () => {
    const fake = createLinearFake();
    installLinearFake(fake);
    const content = new Uint8Array([137, 80, 78, 71, 1, 2, 3]);
    const note = noteFixture();
    const store = createLinearStore(config);

    await store.create(note, undefined, POLICY, [{ id: 'att_1', name: 'area.png', type: 'image/png', content }]);

    const received = fake.received();
    assert.equal(received.issues.length, 1);
    assert.equal(received.issues[0]?.teamId, LINEAR_FAKE_TEAM);
    assert.deepEqual(
      received.puts.map(({ type, bytes, sha256 }) => ({ type, bytes, sha256 })),
      [{ type: 'image/png', bytes: content.byteLength, sha256: createHash('sha256').update(content).digest('hex') }],
    );
    assert.deepEqual(
      received.attachments.map(({ issueId, title }) => ({ issueId, title })),
      [{ issueId: received.issues[0]?.id, title: 'area.png' }],
    );

    const read = await store.findForPage({ url: note.page.url, clientId: undefined }, undefined, POLICY);
    assert.equal(read.length, 1);
    assert.deepEqual(
      read[0]?.attachments?.map((file) => file.name),
      ['area.png'],
    );
  });

  it('answers the OAuth of a connection: a pair of tokens for a code, and an organization with its id (FRU-752)', async () => {
    const fake = createLinearFake();
    const token = (form: Record<string, string>) =>
      fake.answer(LINEAR_FAKE_TOKEN, { method: 'POST', body: new URLSearchParams(form).toString() });

    const challenge = createHash('sha256').update('a-verifier').digest('base64url');
    const code = fake.consent(challenge);
    // The control: a code the consent never gave, and the code with another verifier.
    for (const wrong of [
      { grant_type: 'authorization_code', code: 'a-code-of-nobody', code_verifier: 'a-verifier' },
      { grant_type: 'authorization_code', code, code_verifier: 'another-verifier' },
      { grant_type: 'authorization_code', code },
    ] as Record<string, string>[]) {
      const refused = await token(wrong);
      assert.equal(refused?.status, 400, JSON.stringify(wrong));
      assert.deepEqual(await refused?.json(), { error: 'invalid_grant' });
    }
    const granted = await token({ grant_type: 'authorization_code', code, code_verifier: 'a-verifier' });
    assert.equal(granted?.status, 200);
    assert.deepEqual(await granted?.json(), {
      access_token: 'lin_oauth_fake_1',
      refresh_token: 'lin_refresh_fake_1',
      token_type: 'Bearer',
      expires_in: 86_399,
      scope: 'read,write',
    });
    const refreshed = await token({ grant_type: 'refresh_token', refresh_token: 'lin_refresh_fake_1' });
    assert.equal(
      ((await refreshed?.json()) as { access_token?: string } | undefined)?.access_token,
      'lin_oauth_fake_2',
    );
    assert.equal((await fake.answer(LINEAR_FAKE_REVOKE, { method: 'POST', body: '' }))?.status, 200);
    // A code, and a refresh token, work once; a refresh token the fake never issued works never.
    for (const again of [
      { grant_type: 'authorization_code', code, code_verifier: 'a-verifier' },
      { grant_type: 'refresh_token', refresh_token: 'lin_refresh_fake_1' },
      { grant_type: 'refresh_token', refresh_token: 'lin_refresh_fake_9' },
    ] as Record<string, string>[]) {
      assert.equal((await token(again))?.status, 400, JSON.stringify(again));
    }
    const rotated = await token({ grant_type: 'refresh_token', refresh_token: 'lin_refresh_fake_2' });
    assert.equal(
      ((await rotated?.json()) as { refresh_token?: string } | undefined)?.refresh_token,
      'lin_refresh_fake_3',
    );

    const viewer = await fake.answer(LINEAR_FAKE_GRAPHQL, {
      method: 'POST',
      body: JSON.stringify({ query: 'query FruitbackViewer { viewer { name } organization { id name } }' }),
    });
    assert.deepEqual(await viewer?.json(), {
      data: { viewer: { name: 'Bench' }, organization: { id: LINEAR_FAKE_ORGANIZATION, name: 'Bench' } },
    });
  });

  it('leaves every request that is not for Linear to the network', () => {
    const fake = createLinearFake();
    assert.equal(fake.answer('https://example.test/graphql', { method: 'POST', body: '{}' }), undefined);
    assert.equal(fake.answer('https://storage.linear.fake/put/1', { method: 'GET' }), undefined);
  });
});
