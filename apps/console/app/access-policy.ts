import type {
  DeletedNoteKeep,
  Site,
  Visibility,
  VisitorIdentity,
  VisitorNoteLimit,
  VisitorOthers,
  VisitorRight,
  Writers,
} from './api.ts';

/**
 * What a visitor with no account may do on a site (FRU-703), as the tab « Access » sets it. The worker
 * checks each value; the console only shows and sends them.
 *
 * - `visibility`: who reads the notes, `members` or `everyone`.
 * - `writers`: who leaves one, `members` or `anyone`. It decides on every site since FRU-703.
 * - `visitorEdit`, `visitorDelete`: what a visitor may do to a note of their own.
 * - `visitorOthers`: what a visitor may do to an open note of another visitor (FRU-707), « On notes of
 *   others ». Only where the notes of visitors are held (`holdVisitorNotes`): the worker refuses it
 *   otherwise, and the console sends every right closed then.
 * - `notifyDone`: the e-mail when a note is done (FRU-604), offered where anybody writes.
 * - `visitorNotesPerHour`: the notes a visitor leaves in an hour, `0` for no limit (FRU-704), a line
 *   of the card « Safeguards ». It counts where anybody writes; a level does not change it.
 * - `holdVisitorNotes`: a note of a visitor waits for a member before it goes on (FRU-704), the same.
 * - `keepNoteVersions`: an edit or a deletion of a note keeps the version of before (FRU-704), the same.
 * - `deletedNotesKeepDays`: the days a note its visitor deleted is kept, then erased (FRU-704), the same.
 * - `visitorIdentity`: how a visitor is recognised (FRU-706), the same: the key of their browser, or a
 *   token the backend of the site signs.
 */
export type Access = {
  visibility: Visibility;
  writers: Writers;
  visitorEdit: VisitorRight;
  visitorDelete: VisitorRight;
  visitorOthers: VisitorOthers;
  notifyDone: boolean;
  visitorNotesPerHour: VisitorNoteLimit;
  holdVisitorNotes: boolean;
  keepNoteVersions: boolean;
  deletedNotesKeepDays: DeletedNoteKeep;
  visitorIdentity: VisitorIdentity;
};

/** Every right on the notes of others closed: every level but « Collaborate ». */
export const NO_OTHERS: VisitorOthers = { edit: 'never', delete: 'never', status: 'never' };

/** Every right on the notes of others open, while the note is open: « Collaborate » (FRU-707). */
export const EVERY_OTHERS: VisitorOthers = { edit: 'while-open', delete: 'while-open', status: 'while-open' };

/**
 * The levels of the card « Public access », in the order of the mockup. FRU-707: « Collaborate » is
 * chosen only where the notes of visitors are held (`collaborates`).
 */
export const LEVELS = ['closed', 'read-only', 'contribute', 'collaborate'] as const;
export type Level = (typeof LEVELS)[number];
export type ChosenLevel = Level;

/** What each level that can be chosen sets: the table of the mockup. */
export const LEVEL_ACCESS: Readonly<
  Record<
    ChosenLevel,
    Omit<
      Access,
      | 'notifyDone'
      | 'visitorNotesPerHour'
      | 'holdVisitorNotes'
      | 'keepNoteVersions'
      | 'deletedNotesKeepDays'
      | 'visitorIdentity'
    >
  >
> = {
  closed: {
    visibility: 'members',
    writers: 'members',
    visitorEdit: 'never',
    visitorDelete: 'never',
    visitorOthers: NO_OTHERS,
  },
  'read-only': {
    visibility: 'everyone',
    writers: 'members',
    visitorEdit: 'never',
    visitorDelete: 'never',
    visitorOthers: NO_OTHERS,
  },
  contribute: {
    visibility: 'everyone',
    writers: 'anyone',
    visitorEdit: 'while-open',
    visitorDelete: 'while-open',
    visitorOthers: NO_OTHERS,
  },
  // FRU-707: and every right on the open notes of other visitors.
  collaborate: {
    visibility: 'everyone',
    writers: 'anyone',
    visitorEdit: 'while-open',
    visitorDelete: 'while-open',
    visitorOthers: EVERY_OTHERS,
  },
};

/** FRU-707: whether a visitor may be let act on the notes of others: anybody writes, and their notes are held. */
export function collaborates(access: Access): boolean {
  return access.writers === 'anyone' && access.holdVisitorNotes;
}

/** What a visitor may do to the notes of others, as the worker takes it: every right closed without `collaborates`. */
function othersOf(access: Access): VisitorOthers {
  return collaborates(access) ? access.visitorOthers : NO_OTHERS;
}

/** Whether two sets of rights on the notes of others are the same, right by right. */
export function sameOthers(one: VisitorOthers, other: VisitorOthers): boolean {
  return one.edit === other.edit && one.delete === other.delete && one.status === other.status;
}

/**
 * The access of a site as the worker answered it. A worker of before sends no `writers`: a site that
 * everyone read took a note from anybody, and one of members from its members (FRU-330 made the
 * field). It sends no right of a visitor either: `never`, as a visitor could do neither.
 */
export function accessOf(site: Site): Access {
  return {
    visibility: site.visibility,
    writers: site.writers ?? (site.visibility === 'everyone' ? 'anyone' : 'members'),
    visitorEdit: site.visitorEdit ?? 'never',
    visitorDelete: site.visitorDelete ?? 'never',
    // FRU-707: a worker of before let no visitor act on the note of another.
    visitorOthers: site.visitorOthers ?? NO_OTHERS,
    notifyDone: site.notifyDone === true,
    visitorNotesPerHour: site.visitorNotesPerHour ?? 0,
    holdVisitorNotes: site.holdVisitorNotes === true,
    keepNoteVersions: site.keepNoteVersions === true,
    // A worker of before kept a deleted note as long as the note: the longest of the list stands for it.
    deletedNotesKeepDays: site.deletedNotesKeepDays ?? 90,
    // FRU-706: a worker of before knew a visitor by their browser only.
    visitorIdentity: site.visitorIdentity ?? 'browser',
  };
}

/**
 * The level that an access is, or `custom` when a cell of the table differs from every level. Where
 * only members write, a visitor has no note of their own: what they could do to one changes nothing,
 * and is not read.
 */
export function levelOf(access: Access): ChosenLevel | 'custom' {
  if (access.writers === 'members') return access.visibility === 'members' ? 'closed' : 'read-only';
  const others = othersOf(access);
  for (const level of ['contribute', 'collaborate'] as const) {
    const each = LEVEL_ACCESS[level];
    if (
      access.visibility === each.visibility &&
      access.visitorEdit === each.visitorEdit &&
      access.visitorDelete === each.visitorDelete &&
      sameOthers(others, each.visitorOthers)
    ) {
      return level;
    }
  }

  return 'custom';
}

/**
 * The access once a level is chosen: the table is filled; the e-mail and the safeguards stay as they
 * were. FRU-707: « Collaborate » is chosen only where the notes of visitors are held: the card is
 * disabled otherwise, and the access stays as it was.
 */
export function withLevel(access: Access, level: ChosenLevel): Access {
  if (level === 'collaborate' && !access.holdVisitorNotes) return access;

  return { ...access, ...LEVEL_ACCESS[level] };
}

/**
 * The access once « Hold new visitor notes » changes (FRU-707): off, every right on the notes of others
 * closes with it, as the worker takes no right without it.
 */
export function withHold(access: Access, holdVisitorNotes: boolean): Access {
  return { ...access, holdVisitorNotes, ...(holdVisitorNotes ? {} : { visitorOthers: NO_OTHERS }) };
}

/**
 * Whether the draft holds what is stored: the rights of a visitor count everywhere, as the body sends
 * them; the e-mail and the notes of a visitor in an hour count only where anybody writes.
 */
export function sameAccess(draft: Access, stored: Access): boolean {
  const sent = accessBody('', draft);

  return (
    sent.visibility === stored.visibility &&
    sent.writers === stored.writers &&
    sent.visitorEdit === stored.visitorEdit &&
    sent.visitorDelete === stored.visitorDelete &&
    sameOthers(othersOf(draft), othersOf(stored)) &&
    (draft.writers === 'members' ||
      (draft.notifyDone === stored.notifyDone &&
        draft.visitorNotesPerHour === stored.visitorNotesPerHour &&
        draft.holdVisitorNotes === stored.holdVisitorNotes &&
        draft.keepNoteVersions === stored.keepNoteVersions &&
        draft.deletedNotesKeepDays === stored.deletedNotesKeepDays &&
        draft.visitorIdentity === stored.visitorIdentity))
  );
}

/**
 * The draft of the tab « Access » once the frame of the page holds another site (FRU-689): a read
 * again, « Save », or a link to another site. Another site starts from its own access. The same site
 * replaces a draft that nobody changed, and keeps one that somebody did: what was chosen and not
 * saved is never lost under the hand of the person.
 */
export function draftAfter(draft: Access, before: Site, site: Site): Access {
  if (before.id !== site.id || sameAccess(draft, accessOf(before))) return accessOf(site);

  return draft;
}

/** What `accessBody` sends to `POST …/sites`, typed so that the save check of the tab needs no cast. */
export type AccessBody = {
  url: string;
  visibility: Access['visibility'];
  writers: Access['writers'];
  visitorEdit: Access['visitorEdit'];
  visitorDelete: Access['visitorDelete'];
  visitorOthers: VisitorOthers;
  notifyDone?: Access['notifyDone'];
  visitorNotesPerHour?: Access['visitorNotesPerHour'];
  holdVisitorNotes?: Access['holdVisitorNotes'];
  keepNoteVersions?: Access['keepNoteVersions'];
  deletedNotesKeepDays?: Access['deletedNotesKeepDays'];
  visitorIdentity?: Access['visitorIdentity'];
};

/**
 * What the console sends to `POST …/sites` for this access: what the table shows. Where only members
 * write, the table says « Never » for the rights of a visitor, and that is what is stored: a site
 * opened again later does not bring back rights nobody sees. The e-mail is sent where anybody writes
 * only, as FRU-604 did: the worker keeps it, and it does nothing elsewhere.
 */
export function accessBody(origin: string, access: Access): AccessBody {
  const writes = access.writers === 'anyone';

  return {
    url: origin,
    visibility: access.visibility,
    writers: access.writers,
    visitorEdit: writes ? access.visitorEdit : 'never',
    visitorDelete: writes ? access.visitorDelete : 'never',
    // FRU-707: what the table shows: every right closed where the notes of visitors are not held.
    visitorOthers: othersOf(access),
    // FRU-704: as the e-mail: where only members write, no visitor is counted, and the value stays.
    ...(writes
      ? {
          notifyDone: access.notifyDone,
          visitorNotesPerHour: access.visitorNotesPerHour,
          holdVisitorNotes: access.holdVisitorNotes,
          keepNoteVersions: access.keepNoteVersions,
          deletedNotesKeepDays: access.deletedNotesKeepDays,
          visitorIdentity: access.visitorIdentity,
        }
      : {}),
  };
}

/**
 * Whether a visitor replies to a note (`replyAuthorFor` of the worker): a reply with no session needs
 * a site that everyone reads and anybody writes.
 */
export function visitorReplies(access: Access): boolean {
  return access.visibility === 'everyone' && access.writers === 'anyone';
}
