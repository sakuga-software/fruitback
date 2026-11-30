import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { Site } from './api.ts';
import {
  type Access,
  LEVEL_ACCESS,
  accessBody,
  accessOf,
  draftAfter,
  levelOf,
  sameAccess,
  visitorReplies,
  withHold,
  withLevel,
} from './access-policy.ts';

const SITE: Site = { id: 's1', origin: 'https://acme.dev', visibility: 'everyone' };
const CONTRIBUTE: Access = {
  ...LEVEL_ACCESS.contribute,
  notifyDone: false,
  visitorNotesPerHour: 10,
  holdVisitorNotes: false,
  keepNoteVersions: false,
  deletedNotesKeepDays: 30,
  visitorIdentity: 'browser',
};

describe('the access of a site, in the tab « Access » (FRU-703)', () => {
  it('reads a worker of before as it behaved: a site everyone read was open to anybody, and a visitor did nothing', () => {
    assert.deepEqual(accessOf(SITE), {
      visibility: 'everyone',
      writers: 'anyone',
      visitorEdit: 'never',
      visitorDelete: 'never',
      // FRU-707: a worker of before let no visitor act on the note of another.
      visitorOthers: { edit: 'never', delete: 'never', status: 'never' },
      notifyDone: false,
      // A worker of before counted nothing (FRU-704).
      visitorNotesPerHour: 0,
      holdVisitorNotes: false,
      keepNoteVersions: false,
      deletedNotesKeepDays: 90,
      // FRU-706: a worker of before knew a visitor by their browser.
      visitorIdentity: 'browser',
    });
    assert.equal(accessOf({ ...SITE, visibility: 'members' }).writers, 'members');
    assert.deepEqual(
      accessOf({ ...SITE, writers: 'members', visitorEdit: 'while-open', visitorDelete: 'never', notifyDone: true }),
      {
        visibility: 'everyone',
        writers: 'members',
        visitorEdit: 'while-open',
        visitorDelete: 'never',
        visitorOthers: { edit: 'never', delete: 'never', status: 'never' },
        notifyDone: true,
        visitorNotesPerHour: 0,
        holdVisitorNotes: false,
        keepNoteVersions: false,
        deletedNotesKeepDays: 90,
        visitorIdentity: 'browser',
      },
    );
    assert.equal(accessOf({ ...SITE, visitorNotesPerHour: 20 }).visitorNotesPerHour, 20);
  });

  it('names the level of each row of the table, and « custom » for a cell that differs', () => {
    assert.equal(levelOf(withLevel(CONTRIBUTE, 'closed')), 'closed');
    assert.equal(levelOf(withLevel(CONTRIBUTE, 'read-only')), 'read-only');
    assert.equal(levelOf(CONTRIBUTE), 'contribute');
    assert.equal(levelOf({ ...CONTRIBUTE, visitorEdit: 'never' }), 'custom');
    assert.equal(levelOf({ ...CONTRIBUTE, visitorDelete: 'never' }), 'custom');
    // A site its members read, where anybody writes: what FRU-330 called « Anyone on the page ».
    assert.equal(levelOf({ ...CONTRIBUTE, visibility: 'members' }), 'custom');
    // Where only members write, a visitor has no note: their rights are not read.
    assert.equal(levelOf({ ...withLevel(CONTRIBUTE, 'closed'), visitorEdit: 'while-open' }), 'closed');
  });

  it('fills the table when a level is chosen, and keeps the e-mail switch', () => {
    const chosen = withLevel({ ...CONTRIBUTE, notifyDone: true }, 'read-only');
    assert.deepEqual(chosen, {
      visibility: 'everyone',
      writers: 'members',
      visitorEdit: 'never',
      visitorDelete: 'never',
      visitorOthers: { edit: 'never', delete: 'never', status: 'never' },
      notifyDone: true,
      visitorNotesPerHour: 10,
      holdVisitorNotes: false,
      keepNoteVersions: false,
      deletedNotesKeepDays: 30,
      visitorIdentity: 'browser',
    });
  });

  it('sends what the table shows: the rights of a visitor always, the e-mail where anybody writes', () => {
    assert.deepEqual(accessBody('https://acme.dev', { ...CONTRIBUTE, visitorEdit: 'never' }), {
      url: 'https://acme.dev',
      visibility: 'everyone',
      writers: 'anyone',
      visitorEdit: 'never',
      visitorDelete: 'while-open',
      visitorOthers: { edit: 'never', delete: 'never', status: 'never' },
      notifyDone: false,
      visitorNotesPerHour: 10,
      holdVisitorNotes: false,
      keepNoteVersions: false,
      deletedNotesKeepDays: 30,
      visitorIdentity: 'browser',
    });
    // Where only members write, the table says « Never », and that is what is stored (#ca9e30): a
    // site opened again later brings back no right that nobody saw.
    assert.deepEqual(accessBody('https://acme.dev', { ...CONTRIBUTE, writers: 'members' }), {
      url: 'https://acme.dev',
      visibility: 'everyone',
      writers: 'members',
      visitorEdit: 'never',
      visitorDelete: 'never',
      visitorOthers: { edit: 'never', delete: 'never', status: 'never' },
    });
  });

  it('counts a change only where it would be stored differently', () => {
    const closed = withLevel(CONTRIBUTE, 'closed');
    // The e-mail does nothing where only members write.
    assert.equal(sameAccess({ ...closed, notifyDone: true }, closed), true);
    // Rights kept from before, which the table shows as « Never »: the save stores « Never ».
    assert.equal(sameAccess({ ...CONTRIBUTE, writers: 'members' }, { ...CONTRIBUTE, writers: 'members' }), false);
    assert.equal(sameAccess(CONTRIBUTE, { ...CONTRIBUTE, notifyDone: true }), false);
    assert.equal(sameAccess(CONTRIBUTE, { ...CONTRIBUTE, visitorDelete: 'never' }), false);
    assert.equal(sameAccess(CONTRIBUTE, closed), false);
    assert.equal(sameAccess(CONTRIBUTE, CONTRIBUTE), true);
    // FRU-704: the notes of a visitor in an hour count where anybody writes, and nowhere else.
    assert.equal(sameAccess(CONTRIBUTE, { ...CONTRIBUTE, visitorNotesPerHour: 0 }), false);
    assert.equal(sameAccess({ ...closed, visitorNotesPerHour: 50 }, closed), true);
    assert.equal(sameAccess(CONTRIBUTE, { ...CONTRIBUTE, holdVisitorNotes: true }), false);
    assert.equal(sameAccess({ ...closed, holdVisitorNotes: true }, closed), true);
    assert.equal(accessOf({ ...SITE, holdVisitorNotes: true }).holdVisitorNotes, true);
    assert.equal(sameAccess(CONTRIBUTE, { ...CONTRIBUTE, keepNoteVersions: true }), false);
    assert.equal(sameAccess({ ...closed, keepNoteVersions: true }, closed), true);
    assert.equal(accessOf({ ...SITE, keepNoteVersions: true }).keepNoteVersions, true);
    assert.equal(accessBody('https://acme.dev', { ...CONTRIBUTE, keepNoteVersions: true }).keepNoteVersions, true);
    assert.equal(sameAccess(CONTRIBUTE, { ...CONTRIBUTE, deletedNotesKeepDays: 7 }), false);
    assert.equal(sameAccess({ ...closed, deletedNotesKeepDays: 7 }, closed), true);
    assert.equal(accessOf({ ...SITE, deletedNotesKeepDays: 7 }).deletedNotesKeepDays, 7);
    assert.equal(accessBody('https://acme.dev', { ...CONTRIBUTE, deletedNotesKeepDays: 90 }).deletedNotesKeepDays, 90);
    // FRU-706: how a visitor is recognised counts where anybody writes, and nowhere else.
    assert.equal(sameAccess(CONTRIBUTE, { ...CONTRIBUTE, visitorIdentity: 'signed' }), false);
    assert.equal(sameAccess({ ...closed, visitorIdentity: 'signed' }, closed), true);
    assert.equal(accessOf({ ...SITE, visitorIdentity: 'signed' }).visitorIdentity, 'signed');
    assert.equal(
      accessBody('https://acme.dev', { ...CONTRIBUTE, visitorIdentity: 'signed' }).visitorIdentity,
      'signed',
    );
    assert.equal('visitorIdentity' in accessBody('https://acme.dev', { ...closed, visitorIdentity: 'signed' }), false);
  });

  it('lets a visitor reply where everyone reads and anybody writes, as the worker does', () => {
    assert.equal(visitorReplies(CONTRIBUTE), true);
    assert.equal(visitorReplies(withLevel(CONTRIBUTE, 'read-only')), false);
    assert.equal(visitorReplies({ ...CONTRIBUTE, visibility: 'members' }), false);
  });
});

describe('the draft of the tab « Access » when the frame holds another site (FRU-689)', () => {
  const kept: Site = { ...SITE, visibility: 'members', writers: 'members' };

  it('keeps a draft that somebody changed and did not save, when the same site is read again', () => {
    const changed: Access = { ...accessOf(SITE), notifyDone: true };
    assert.notDeepEqual(changed, accessOf(kept));
    assert.deepEqual(draftAfter(changed, SITE, kept), changed);
  });

  it('follows the site when nobody changed the draft, and starts again on another site', () => {
    assert.deepEqual(draftAfter(accessOf(SITE), SITE, kept), accessOf(kept));
    const changed: Access = { ...accessOf(SITE), notifyDone: true };
    const other: Site = { ...kept, id: 's2' };
    assert.deepEqual(draftAfter(changed, SITE, other), accessOf(other));
  });
});

describe('« Collaborate » and « On notes of others » (FRU-707)', () => {
  const HELD: Access = { ...CONTRIBUTE, holdVisitorNotes: true };
  const EVERY = { edit: 'while-open', delete: 'while-open', status: 'while-open' } as const;

  it('is chosen only where the notes of visitors are held, and opens every right on the notes of others', () => {
    assert.deepEqual(withLevel(CONTRIBUTE, 'collaborate'), CONTRIBUTE);
    const chosen = withLevel(HELD, 'collaborate');
    assert.deepEqual(chosen.visitorOthers, EVERY);
    assert.equal(levelOf(chosen), 'collaborate');
    // Back to « Contribute »: every right on the notes of others closes.
    assert.deepEqual(withLevel(chosen, 'contribute').visitorOthers, LEVEL_ACCESS.contribute.visitorOthers);
    assert.equal(levelOf({ ...chosen, visitorOthers: { ...EVERY, status: 'never' } }), 'custom');
  });

  it('closes every right on the notes of others with « Hold new visitor notes », and sends them closed without it', () => {
    const chosen = withLevel(HELD, 'collaborate');
    const off = withHold(chosen, false);
    assert.equal(off.holdVisitorNotes, false);
    assert.deepEqual(off.visitorOthers, { edit: 'never', delete: 'never', status: 'never' });
    assert.equal(levelOf(off), 'contribute');
    assert.deepEqual(withHold(chosen, true).visitorOthers, EVERY);

    assert.deepEqual(accessBody('https://acme.dev', chosen).visitorOthers, EVERY);
    // Rights kept in a draft without the hold: the table says « Never », and that is what is sent.
    assert.deepEqual(accessBody('https://acme.dev', { ...chosen, holdVisitorNotes: false }).visitorOthers, {
      edit: 'never',
      delete: 'never',
      status: 'never',
    });
    assert.equal(sameAccess(chosen, HELD), false);
    assert.equal(sameAccess({ ...HELD, holdVisitorNotes: false, visitorOthers: EVERY }, CONTRIBUTE), true);
    assert.deepEqual(accessOf({ ...SITE, holdVisitorNotes: true, visitorOthers: EVERY }).visitorOthers, EVERY);
  });
});
