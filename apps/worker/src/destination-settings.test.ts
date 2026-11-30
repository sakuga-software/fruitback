import { describe, it } from 'vitest';
import assert from 'node:assert/strict';
import { connectorSettingsOf } from './account-rows.ts';
import {
  CAPABILITIES,
  DESTINATION_SETTINGS,
  MAX_PLACES,
  applySettingsPatch,
  destinationSettingsOf,
  noteRefusal,
  placeKey,
  readSettingsPatch,
} from './destination-settings.ts';

const EVERY = DESTINATION_SETTINGS;

describe('the patch of a save (FRU-743)', () => {
  it('takes each field of the spec, for a kind that takes it', () => {
    const body = {
      place: 'team_web/project_shop',
      template: { title: '[{{site}}] {{note.first_line}}', description: '{{note}}' },
      details: { viewport: false, browser: false },
      capture: { join: true, area: 'element' },
      places: { 'team_web/project_shop': { state: 'state_triage', labels: ['label_bug'] }, team_old: null },
    };

    assert.deepEqual(readSettingsPatch(body, 'linear', EVERY), { patch: body });
  });

  it('refuses a field it does not know, the refusals of the worker first', () => {
    for (const body of [
      { refused: {} },
      { refused: null },
      { showComments: true, refused: { team_web: { setting: 'state', cause: 'x', since: '', count: 1 } } },
      { shape: 'round' },
      { template: { title: 'x', footer: 'y' } },
      { details: { domPath: false } },
      { details: { viewport: 'no' } },
      { capture: { join: true } },
      { capture: { join: true, area: 'page' } },
      { places: { team_web: { owner: 'ana' } } },
      { places: { team_web: { labels: Array.from({ length: 11 }, (_, index) => `l${index}`) } } },
      { places: { team_web: { labels: ['bug', 'bug'] } } },
      { places: { 'team\nweb': {} } },
      { template: { title: 'x'.repeat(201) } },
      { template: { description: 'x'.repeat(4_001) } },
      { places: Object.fromEntries(Array.from({ length: MAX_PLACES + 1 }, (_, index) => [`team_${index}`, {}])) },
      { place: '' },
      [],
      'settings',
    ]) {
      assert.deepEqual(readSettingsPatch(body, 'linear', EVERY), { error: 'invalid-settings' }, JSON.stringify(body));
    }
  });

  it('refuses a setting the kind does not take, with its name', () => {
    assert.deepEqual(readSettingsPatch({ showComments: false }, 'slack'), {
      error: 'setting-not-taken',
      setting: 'replies',
    });
    // FRU-750: GitHub takes no file, so no capture by default.
    assert.deepEqual(readSettingsPatch({ capture: { join: true, area: 'window' } }, 'github'), {
      error: 'setting-not-taken',
      setting: 'capture',
    });
    assert.deepEqual(readSettingsPatch({ template: { title: '{{note}}' } }, 'rest'), {
      error: 'setting-not-taken',
      setting: 'template',
    });
    assert.deepEqual(readSettingsPatch({ places: { 'acme/shop': { state: 'open' } } }, 'github', ['labels']), {
      error: 'setting-not-taken',
      setting: 'state',
    });
    // An address of your own receives the whole note: nothing of its text is set. FRU-750: it takes
    // the files as links, so the capture by default is.
    assert.deepEqual(CAPABILITIES.rest, ['capture']);
    assert.deepEqual(readSettingsPatch({ place: 'x' }, 'rest'), { patch: { place: 'x' } });
  });
});

describe('a save merged into the column (FRU-743)', () => {
  const stored = {
    showComments: false,
    stages: { state_todo: 'progress' },
    template: { title: '{{note}}' },
    places: { team_web: { state: 'state_triage' }, team_api: { assignee: 'user_ana' } },
    refused: { team_web: { setting: 'state', cause: 'gone', since: '2026-11-28T00:00:00.000Z', count: 3 } },
    // A field of a later worker: this one does not know it, and keeps it.
    priorityOfTheFuture: { team_web: 'urgent' },
  };

  it('keeps every field the patch does not name, also one this worker does not know', () => {
    assert.deepEqual(applySettingsPatch(stored, { showComments: true }), { ...stored, showComments: true });
  });

  it('takes a field away with null, and a place with null or no setting', () => {
    const next = applySettingsPatch(stored, { template: null, places: { team_api: null, team_new: {} } });
    const { template: _gone, ...rest } = stored;
    assert.deepEqual(next, { ...rest, places: { team_web: { state: 'state_triage' } } });
  });

  it('ends the refusal of the place whose panel saved, and only that one', () => {
    assert.deepEqual(applySettingsPatch(stored, { place: 'team_api' }), stored);
    const { refused: _gone, ...rest } = stored;
    assert.deepEqual(applySettingsPatch(stored, { place: 'team_web' }), rest);
  });

  it('refuses a merge that would keep more than MAX_PLACES places', () => {
    const full = {
      places: Object.fromEntries(Array.from({ length: MAX_PLACES }, (_, index) => [`t${index}`, { state: 's' }])),
    };
    assert.equal(applySettingsPatch(full, { places: { another: { state: 's' } } }), 'too-many-places');
    assert.notEqual(applySettingsPatch(full, { places: { t0: { state: 'other' } } }), 'too-many-places');
  });
});

describe('a refusal of the tracker (FRU-743)', () => {
  it('keeps the first moment, counts the issues, and starts again for another setting', () => {
    const once = noteRefusal({}, 'team_web', 'state', 'The state was removed.', Date.UTC(2026, 10, 28));
    const twice = noteRefusal(once, 'team_web', 'state', 'Still removed.', Date.UTC(2026, 10, 29));
    assert.deepEqual(twice.refused, {
      team_web: { setting: 'state', cause: 'Still removed.', since: '2026-11-28T00:00:00.000Z', count: 2 },
    });
    const other = noteRefusal(twice, 'team_web', 'assignee', 'Ana left.', Date.UTC(2026, 10, 30));
    assert.deepEqual(other.refused, {
      team_web: { setting: 'assignee', cause: 'Ana left.', since: '2026-11-30T00:00:00.000Z', count: 1 },
    });
  });

  it('cuts a long cause, and never keeps more than MAX_PLACES places', () => {
    const long = noteRefusal({}, 'team_web', 'state', 'x'.repeat(1_000), 0);
    assert.equal((long.refused as Record<string, { cause: string }>).team_web?.cause.length, 300);
    const full = {
      refused: Object.fromEntries(
        Array.from({ length: MAX_PLACES }, (_, index) => [
          `t${index}`,
          { setting: 'state', cause: 'c', since: '2026-11-28T00:00:00.000Z', count: 1 },
        ]),
      ),
    };
    assert.deepEqual(noteRefusal(full, 'another', 'state', 'c', 0), full);
  });
});

describe('the settings a row holds (FRU-743)', () => {
  it('reads each field on its own: a broken one is absent, the others stay', () => {
    const row = JSON.stringify({
      showComments: false,
      template: { title: 42 },
      details: { viewport: false },
      capture: { join: true, area: 'page' },
      places: { team_web: { state: 'state_triage' }, team_api: { state: 7 } },
      refused: { team_web: { setting: 'state', cause: 'gone', since: 'never', count: 1 } },
      later: true,
    });

    assert.deepEqual(connectorSettingsOf(row), {
      showComments: false,
      stages: {},
      details: { viewport: false },
      places: { team_web: { state: 'state_triage' } },
    });
    assert.deepEqual(destinationSettingsOf({}), {});
  });

  it('names a place by its team, then its project', () => {
    assert.equal(placeKey('team_web', undefined), 'team_web');
    assert.equal(placeKey('team_web', 'project_shop'), 'team_web/project_shop');
    assert.equal(placeKey('acme/shop', undefined), 'acme/shop');
    assert.equal(placeKey(undefined, undefined), undefined);
  });
});
