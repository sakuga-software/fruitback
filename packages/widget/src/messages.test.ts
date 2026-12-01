import { afterEach, describe, it, mock } from 'node:test';
import assert from 'node:assert/strict';
import { NOTE_STAGES, type NoteComment } from '@fruitback/shared';
import { noteFixture, noteIssueFixture } from '@fruitback/shared/note.fixture';
import {
  BUNDLED_CATALOGS,
  ENGLISH,
  type FruitbackMessages,
  createTranslator,
  directionOf,
  languageOf,
} from './messages.ts';
import { FRENCH } from './locale-fr.ts';
import { createCaptureHost } from './host.ts';
import { NOTES_ENDPOINT, notesTransport } from './notes.ts';
import {
  type BatchSent,
  type ElementCapture,
  type NotifyOutcome,
  type SendFailure,
  type SentAs,
  type SentWithoutPicture,
  createComposer,
  failureText,
} from './composer.ts';
import { createOfferedDestinations } from './destinations.ts';
import { type AttachRefusal, readableSize } from './attachments.ts';
import { pickArea } from './area.ts';
import type { Draft } from './drafts.ts';
import { createConfigPanel } from './panel.ts';
import { type ListState, createSidebar } from './sidebar.ts';
import type { SiteRead } from './site-notes.ts';
import { feedbackAsText, placementOf } from './export.ts';
import { createConfigStore } from './config.ts';
import type { PlaceHelp } from './place-help.ts';
import {
  type CheckAnswer,
  type CheckFailure,
  type ConfirmWords,
  type EditAnswer,
  type EditFailure,
  type ReplyFailure,
  createOverlay,
  replyFromPage,
} from './overlay.ts';
import type { WithdrawAnswer, WithdrawFailure } from './thread-more.ts';
import type { StatusAnswer, StatusFailure } from './thread-status.ts';
import {
  globalNavigatorSpeaks,
  keyboardEventCtor,
  mountPage,
  pressKey,
  setDocumentSize,
  setRect,
} from './dom.fixture.ts';

describe('createTranslator', () => {
  it('speaks English when nobody asked for anything', () => {
    const t = createTranslator();

    assert.equal(t.locale, 'en');
    assert.equal(t.text('launch.label'), 'Leave a note');
    assert.equal(t.plural('orphans.count', 1), '1 detached note');
    assert.equal(t.plural('orphans.count', 2), '2 detached notes');
  });

  it('matches the exact tag before its primary subtag, and English last', () => {
    const messages = { fr: { 'settings.title': 'Réglages' }, 'fr-CA': { 'settings.title': 'Paramètres' } };

    assert.equal(createTranslator({ language: 'fr-CA', messages }).text('settings.title'), 'Paramètres');
    assert.equal(createTranslator({ language: 'fr-FR', messages }).text('settings.title'), 'Réglages');
    assert.equal(createTranslator({ language: 'de-DE', messages }).text('settings.title'), 'Settings');
  });

  it('lets `locale` win over the browser language', () => {
    const messages = { fr: { 'settings.title': 'Réglages' } };

    assert.equal(createTranslator({ locale: 'en', language: 'fr-FR', messages }).text('settings.title'), 'Settings');
    assert.equal(createTranslator({ locale: 'fr', language: 'en-US', messages }).text('settings.title'), 'Réglages');
  });

  it('shows English for a key left out, and ignores a key it does not know or of the wrong shape', () => {
    const messages = {
      de: {
        'launch.label': 'Feedback geben',
        'not.a.key': 'x',
        'settings.title': 42,
        'orphans.count': 'kein Plural',
      },
    } as unknown as Record<string, FruitbackMessages>;
    const t = createTranslator({ locale: 'de', messages });

    assert.equal(t.text('launch.label'), 'Feedback geben');
    assert.equal(t.text('settings.close'), 'Close settings');
    assert.equal(t.text('settings.title'), 'Settings');
    assert.equal(t.plural('orphans.count', 3), '3 detached notes');
  });

  it('refuses a plural message with no `other`, because some count will need it', () => {
    const messages = { de: { 'orphans.count': { one: '{count} Notiz' } } } as unknown as Record<
      string,
      FruitbackMessages
    >;

    assert.equal(createTranslator({ locale: 'de', messages }).plural('orphans.count', 1), '1 detached note');
  });

  it('selects the plural form through Intl.PluralRules', () => {
    const forms = { one: '{count} notatka', few: '{count} notatki', many: '{count} notatek', other: '{count} notatki' };
    const t = createTranslator({ locale: 'pl', messages: { pl: { 'orphans.count': forms } } });

    assert.deepEqual(
      [1, 2, 5, 22].map((count) => t.plural('orphans.count', count)),
      ['1 notatka', '2 notatki', '5 notatek', '22 notatki'],
    );
  });

  it('uses the English rules for an English fallback under another locale', () => {
    // Portuguese puts 0 in `one`. With the Portuguese rules, the English fallback would say "0 detached note".
    const t = createTranslator({ locale: 'pt', messages: { pt: { 'launch.label': 'Deixar feedback' } } });

    assert.equal(t.plural('orphans.count', 0), '0 detached notes');
  });

  it('ignores a locale tag that Intl refuses, rather than throwing', () => {
    const messages = { fr: { 'settings.title': 'Réglages' }, 'not a tag!': { 'settings.title': 'Nope' } };

    assert.equal(
      createTranslator({ locale: 'not a tag!', language: 'fr-FR', messages }).text('settings.title'),
      'Réglages',
    );
    const lost = createTranslator({ locale: 'not a tag!', language: '???', messages });
    assert.equal(lost.locale, 'en');
    assert.equal(lost.plural('orphans.count', 2), '2 detached notes');
  });

  it('substitutes placeholders in one pass, so a value is never read as a template', () => {
    const t = createTranslator();

    assert.equal(t.text('orphans.entry', { stage: '{note}', note: 'a {stage} b' }), '{note} · a {stage} b');
  });

  it('names every stage the contract has', () => {
    const t = createTranslator();

    for (const stage of NOTE_STAGES) assert.equal(t.stage(stage), ENGLISH[`stage.${stage}`]);
  });

  it('formats a date in the locale the reader asked for', () => {
    const date = new Date('2026-08-01T12:00:00.000Z');

    assert.equal(createTranslator({ locale: 'fr-FR' }).date(date), '01/08/2026');
    assert.equal(createTranslator({ locale: 'en-US' }).date(date), '8/1/2026');
  });
});

describe('the bundled catalog', () => {
  it('gives the gear and the dialog it opens two different names, in every bundled catalog', () => {
    // Two elements with one accessible name are ambiguous to a screen reader and to every E2E spec.
    for (const [tag, catalog] of Object.entries(BUNDLED_CATALOGS)) {
      assert.notEqual(catalog['settings.open'], catalog['settings.dialog'], `${tag} gives both one name`);
    }
    assert.ok(Object.keys(BUNDLED_CATALOGS).length > 1, 'only one catalog is checked');
  });

  it('gives every named part of the widget a name of its own, in every bundled catalog (FRU-51)', () => {
    const named = [
      'widget.label',
      'launch.label',
      'settings.open',
      'settings.dialog',
      'composer.dialog',
      'composer.label',
    ] as const;
    for (const [tag, catalog] of Object.entries(BUNDLED_CATALOGS)) {
      const names = named.map((key) => catalog[key]);
      assert.equal(new Set(names).size, names.length, `${tag} gives two parts one name: ${names.join(' | ')}`);
    }
  });
});

describe('languageOf', () => {
  afterEach(() => {
    mock.restoreAll();
  });

  it('reads the navigator of the mounted page, not the global one', () => {
    const page = mountPage('<main></main>');
    Object.defineProperty(page.view.navigator, 'language', { value: 'fr-FR', configurable: true });
    // Node's navigator speaks the language of the shell, so the test gives it another one.
    globalNavigatorSpeaks('en-US');

    assert.notEqual(
      globalThis.navigator?.language,
      'fr-FR',
      'the global navigator must disagree, or this proves nothing',
    );
    assert.equal(languageOf(page.document), 'fr-FR');
  });
});

describe('every word the widget shows', () => {
  const cleanup: (() => void)[] = [];

  afterEach(() => {
    for (const destroy of cleanup.splice(0).reverse()) destroy();
  });

  /** Each key renders as its own name in brackets, so a word that is not a key is easy to find. */
  function pseudoCatalog(): FruitbackMessages {
    const catalog: Record<string, unknown> = {};
    for (const [key, message] of Object.entries(ENGLISH)) {
      catalog[key] = typeof message === 'string' ? `⟦${key}⟧` : { one: `⟦${key}⟧`, other: `⟦${key}⟧` };
    }

    return catalog as FruitbackMessages;
  }

  /** Text nodes and the attributes a reader or a screen reader gets, everywhere but in a stylesheet. */
  function shown(root: ShadowRoot): string[] {
    const found: string[] = [];
    // The host element too: it carries the name of the landmark.
    for (const element of [root.host, ...root.querySelectorAll('*')]) {
      if (element.tagName === 'STYLE') continue;
      for (const node of element.childNodes) {
        if (node.nodeType === 3 && (node.textContent ?? '').trim() !== '') found.push(node.textContent ?? '');
      }
      for (const name of ['aria-label', 'placeholder', 'title']) {
        const value = element.getAttribute(name);
        if (value) found.push(value);
      }
    }

    return found;
  }

  it('comes from the catalog, in every part of the widget', async () => {
    const page = mountPage('<main><button data-testid="cta">Commander</button><i></i></main>', {
      width: 1_000,
      height: 1_000,
    });
    setDocumentSize(page.document, 1_000, 1_000);
    setRect(page.query('button'), { left: 100, top: 200, width: 200, height: 40 });
    const translator = createTranslator({
      locale: 'en-XA',
      messages: { 'en-XA': pseudoCatalog() },
      now: () => Date.parse('2026-09-14T12:00:00.000Z'),
    });

    const host = createCaptureHost({
      document: page.document,
      translator,
      onSelect: () => {},
      onConfigure: () => {},
      onList: () => {},
      engine: {
        elementAt: () => null,
        grabbable: () => true,
        boundsOf: () => ({ left: 0, top: 0, width: 0, height: 0 }),
        sourceOf: async () => undefined,
      },
    });
    cleanup.push(() => host.destroy());
    const store = createConfigStore({
      defaults: { hiddenStages: [], screenshot: false },
      storage: null,
    });
    let exported = '';
    const panel = createConfigPanel({
      document: page.document,
      host: host.root,
      store,
      translator,
      screenshotSupported: true,
      exportText: () => exported,
      dockCorner: () => 'bottom-right',
      hide: () => undefined,
    });
    cleanup.push(() => panel.destroy());
    let answer: (planted: boolean | SendFailure | SentWithoutPicture | SentAs) => void = () => {};
    let keptAnswer: true | SentWithoutPicture = true;
    let waiting = 0;
    let batchAnswer: BatchSent = { sent: [], unsent: [] };
    let restoredText: string | undefined;
    let placeHelp: PlaceHelp | undefined;
    const places = createOfferedDestinations();
    places.set([{ id: 'dst_one', label: 'PLACE ONE' }, { id: 'dst_two' }]);
    const composer = createComposer({
      document: page.document,
      host: host.panel,
      translator,
      onSubmit: () => new Promise<boolean | SendFailure | SentWithoutPicture | SentAs>((resolve) => (answer = resolve)),
      placeHelp: () => placeHelp,
      // Offered, so « Add to batch » is drawn (FRU-124, FRU-608), with the notes waiting and a receipt.
      batch: {
        offered: () => true,
        waiting: () => waiting,
        subscribe: () => () => {},
        add: async () => keptAnswer,
        sendAll: async (_note, _reporter, _destination, _files, progress) => {
          progress(1, 3);
          snapshots.push(...shown(host.root));

          return batchAnswer;
        },
        resend: async () => batchAnswer,
        onShowAll: () => {},
      },
      // A text saved for the element comes back with « Draft restored » (FRU-311).
      autosave: { read: () => restoredText, write: () => {} },
      // Two places, so the line of where a note goes is drawn. The second has no name of its own.
      destinations: {
        offered: places.get,
        subscribe: places.subscribe,
        remembered: () => undefined,
        remember: () => {},
      },
    });
    cleanup.push(() => composer.destroy());
    // The first issue is drawn as a note kept for later, not sent (FRU-124).
    let draftIssue: unknown;
    // Each reply waits for the answer that the case gives it (FRU-257).
    const replyAnswers: ((answer: NoteComment | ReplyFailure) => void)[] = [];
    // And each edit of a note (FRU-475).
    const editAnswers: ((answer: EditAnswer | EditFailure) => void)[] = [];
    // And each verdict on a note marked done (FRU-603).
    const checkAnswers: ((answer: CheckAnswer | CheckFailure) => void)[] = [];
    // And each withdrawal of a note by its author (FRU-605).
    const withdrawAnswers: ((answer: WithdrawAnswer | WithdrawFailure) => void)[] = [];
    // And each status chosen in a thread (FRU-718).
    const statusAnswers: ((answer: StatusAnswer | StatusFailure) => void)[] = [];
    // And each move of a note (FRU-605).
    const moveAnswers: ((moved: boolean | 'busy' | undefined) => void)[] = [];
    const overlay = createOverlay({
      document: page.document,
      host: host.root,
      dock: host.dock,
      translator,
      isDraft: (issue) => issue === draftIssue,
      reply: { allowed: () => true, send: () => new Promise((resolve) => replyAnswers.push(resolve)) },
      edit: { send: () => new Promise((resolve) => editAnswers.push(resolve)) },
      check: { send: () => new Promise((resolve) => checkAnswers.push(resolve)) },
      withdraw: { send: () => new Promise((resolve) => withdrawAnswers.push(resolve)) },
      move: () => new Promise((resolve) => moveAnswers.push(resolve)),
      status: { send: () => new Promise((resolve) => statusAnswers.push(resolve)) },
    });
    cleanup.push(() => overlay.destroy());

    const found = noteIssueFixture({
      identifier: 'ID-1',
      stateName: '',
      comments: [],
      // FRU-332: the files of the note, in its tracker. The thread says how many, and links the ticket.
      attachments: [{ name: 'FILE ONE', url: 'https://tracker.test/file' }],
      // FRU-475: its reader left it, and may edit it.
      mine: true,
      editable: true,
      // FRU-605: and may withdraw it.
      withdrawable: true,
      // FRU-718: and may change its status from its thread.
      canSetStatus: true,
      // FRU-618: an agent works on it, and its reader is of the team.
      agent: { url: 'https://claude.ai/code/session_1' },
      note: noteFixture({
        id: 'sd_found',
        text: 'NOTE ONE',
        // A name, so that its field of reply names the author (FRU-257).
        reporter: { name: 'REPORTER' },
        anchor: {
          selector: '[data-testid="cta"]',
          tag: 'button',
          text: 'Commander',
          bounds: { xPct: 10, yPct: 20, wPct: 20, hPct: 4 },
        },
      }),
    });
    const detached = noteIssueFixture({
      identifier: 'ID-2',
      stateName: '',
      comments: [{ id: 'c1', body: 'BODY', createdAt: '2026-08-01T12:00:00.000Z' }],
      note: noteFixture({
        id: 'sd_gone',
        text: 'NOTE TWO',
        anchor: {
          selector: '#gone',
          tag: 'textarea',
          text: 'Disparu',
          bounds: { xPct: 10, yPct: 20, wPct: 20, hPct: 4 },
        },
      }),
    });
    // Found by nothing but its box, so it is placed and marked unsure. No note, so the thread says so.
    const placedByPosition = noteIssueFixture({
      identifier: 'ID-3',
      stateName: '',
      // One reply, so its row of the list says how many (FRU-259). An agent wrote it (FRU-465).
      comments: [{ id: 'c2', body: 'BODY', createdAt: '2026-08-01T12:00:00.000Z', by: 'agent' }],
      note: noteFixture({
        id: 'sd_near',
        text: '',
        anchor: {
          selector: '#renamed',
          tag: 'button',
          text: 'Renamed',
          bounds: { xPct: 10, yPct: 20, wPct: 20, hPct: 4 },
        },
      }),
    });
    const kept = noteIssueFixture({ id: 'draft:sd_kept', note: noteFixture({ id: 'sd_kept', text: 'NOTE KEPT' }) });
    draftIssue = kept;
    // FRU-603: two notes of the reader that the team marked done, one with a reply that names who did.
    const doneNote = (id: string, comments: NoteComment[]) =>
      noteIssueFixture({
        id: `issue_${id}`,
        identifier: `ID-${id}`,
        stage: 'done',
        stateName: '',
        mine: true,
        comments,
        note: noteFixture({
          id,
          text: 'NOTE DONE',
          anchor: {
            selector: '[data-testid="cta"]',
            tag: 'button',
            text: 'Commander',
            bounds: { xPct: 10, yPct: 20, wPct: 20, hPct: 4 },
          },
        }),
      });
    const doneNamed = doneNote('sd_done', [
      { id: 'c5', body: 'BODY', createdAt: '2026-08-01T12:00:00.000Z', author: 'TEAM' },
    ]);
    const doneUnnamed = doneNote('sd_done_2', []);
    overlay.render([found, detached, placedByPosition, kept, doneNamed, doneUnnamed]);

    const snapshots: string[] = [];
    // The preview of a pin (FRU-422): under a mouse, then on the focus of the keyboard.
    const badge = host.root.querySelector<HTMLElement>('.fruitback-pin-badge');
    const PointerEventCtor = (page.view as unknown as { PointerEvent: typeof PointerEvent }).PointerEvent;
    badge?.dispatchEvent(new PointerEventCtor('pointerenter', { pointerType: 'mouse' }));
    snapshots.push(...shown(host.root));
    badge?.dispatchEvent(new PointerEventCtor('pointerleave', { pointerType: 'mouse' }));
    badge?.focus();
    snapshots.push(...shown(host.root));
    badge?.blur();
    host.start();
    snapshots.push(...shown(host.root));
    // The keyboard cursor: onto the main element, then the button, then the empty element.
    pressKey(page, 'ArrowDown');
    snapshots.push(...shown(host.root));
    pressKey(page, 'ArrowDown');
    pressKey(page, 'ArrowDown');
    snapshots.push(...shown(host.root));
    host.stop();
    // The same capture on a touch screen (FRU-157).
    Object.defineProperty(page.view, 'matchMedia', { configurable: true, value: () => ({ matches: true }) });
    host.start();
    snapshots.push(...shown(host.root));
    host.stop();
    Reflect.deleteProperty(page.view, 'matchMedia');
    // The list of every note: with the three notes, then with none.
    const listed = {
      entries: overlay.resolutions().map((each) => ({ issue: each.issue, placement: placementOf(each) })),
      state: 'read' as ListState,
      drafts: [{ note: kept.note }] as Draft[],
    };
    const sidebar = createSidebar({
      document: page.document,
      host: host.root,
      translator,
      entries: () => listed.entries,
      // One note kept for later, then none once it is sent (FRU-124).
      drafts: () => listed.drafts,
      onSendDrafts: async () => {
        listed.drafts = [];

        return { sent: 1 };
      },
      onSelect: () => {},
      readState: () => listed.state,
      // « Show pins on the page » (FRU-308).
      pins: { show: () => {} },
    });
    cleanup.push(() => sidebar.destroy());
    sidebar.open();
    snapshots.push(...shown(host.root));
    // Each of the three tabs, and « Search and options » with words that match nothing (FRU-606).
    for (const tab of ['check', 'done', 'open']) {
      (host.root.querySelector(`[data-fruitback-tab="${tab}"]`) as HTMLButtonElement).click();
      snapshots.push(...shown(host.root));
    }
    (host.root.querySelector('[data-fruitback-search-toggle]') as HTMLButtonElement).click();
    const searchField = host.root.querySelector('.fruitback-sidebar-search-field') as HTMLInputElement;
    searchField.value = 'nothing has these words';
    searchField.dispatchEvent(new (page.view as unknown as { Event: typeof Event }).Event('input'));
    snapshots.push(...shown(host.root));
    (host.root.querySelector('[data-fruitback-search-toggle]') as HTMLButtonElement).click();
    (host.root.querySelector('[data-fruitback-send-drafts]') as HTMLButtonElement).click();
    await new Promise((resolve) => setTimeout(resolve, 0));
    snapshots.push(...shown(host.root));
    listed.entries = [];
    sidebar.refresh();
    snapshots.push(...shown(host.root));
    // Before a read answered, then after one failed (FRU-153).
    // And while the session of the host has ended (FRU-315).
    for (const state of ['pending', 'failed', 'signed-out', 'members-only'] as const) {
      listed.state = state;
      sidebar.refresh();
      snapshots.push(...shown(host.root));
    }
    // The button of the list, when the notes could not be read (FRU-316).
    host.readFailed(true, translator.text('sidebar.failed'));
    snapshots.push(...shown(host.root));
    // And on a site that its members read (FRU-394).
    host.readFailed(true, translator.text('sidebar.membersOnly'), translator.text('sidebar.openMembersOnly'));
    snapshots.push(...shown(host.root));
    host.readFailed(false, '');
    sidebar.close();
    // « All pages » (FRU-470): reading, a note of this page and one of another with more to show,
    // none, and the three reads that fail.
    let siteAnswer: (read: SiteRead) => void = () => {};
    const wide = createSidebar({
      document: page.document,
      host: host.root,
      translator,
      entries: () => [],
      onSelect: () => {},
      onSignIn: () => {},
      site: {
        read: () => new Promise<SiteRead>((resolve) => (siteAnswer = resolve)),
        here: (url) => url.endsWith('/here'),
      },
    });
    cleanup.push(() => wide.destroy());
    wide.open();
    const siteScope = () => host.root.querySelector('[data-fruitback-scope="site"]') as HTMLButtonElement;
    const siteNoteOf = (path: string) => ({
      note: 'n',
      excerpt: 'NOTE ONE',
      page: { url: `https://preview.acme.test${path}`, path },
      stage: 'new' as const,
      author: 'REPORTER',
      createdAt: found.note.createdAt,
    });
    for (const answer of [
      { ok: true, notes: [siteNoteOf('/here'), siteNoteOf('/other')], total: 2, next: 'c' },
      { ok: true, notes: [], total: 0 },
      { ok: false, reason: 'failed' },
      { ok: false, reason: 'signed-out' },
      { ok: false, reason: 'unavailable' },
    ] as SiteRead[]) {
      wide.close();
      wide.open();
      siteScope().click();
      snapshots.push(...shown(host.root));
      siteAnswer(answer);
      await new Promise((resolve) => setTimeout(resolve, 0));
      snapshots.push(...shown(host.root));
    }
    wide.close();
    // The launch button, while the session of the host has ended (FRU-315).
    host.offerSignIn({ label: translator.text('launch.signIn'), onSignIn: () => {} });
    snapshots.push(...shown(host.root));
    host.offerSignIn(undefined);
    // The launch button on a site whose notes are « Members only », and what a press says (FRU-330).
    host.closeNotes({ label: translator.text('launch.closed'), sentence: translator.text('launch.closedSentence') });
    (host.root.querySelector('.fruitback-launch') as HTMLButtonElement).click();
    snapshots.push(...shown(host.root));
    host.closeNotes(undefined);
    const badges = [...host.root.querySelectorAll('.fruitback-pin-badge')] as HTMLElement[];
    for (const badge of badges) {
      badge.click();
      snapshots.push(...shown(host.root));
    }
    // A reply from the open thread: in flight, then each cause of a failure, then kept (FRU-257).
    const settleReply = () => new Promise((resolve) => setTimeout(resolve, 0));
    overlay.select(found.note.id);
    const replyForm = host.root.querySelector('.fruitback-thread-reply-form') as HTMLFormElement;
    (host.root.querySelector('.fruitback-thread-reply-field') as HTMLTextAreaElement).value = 'REPLY';
    for (const answer of ['wait', 'signed-out', 'retry'] as const) {
      replyForm.requestSubmit();
      snapshots.push(...shown(host.root));
      replyAnswers.shift()?.(answer);
      await settleReply();
      snapshots.push(...shown(host.root));
    }
    replyForm.requestSubmit();
    replyAnswers.shift()?.({ id: 'c3', body: 'BODY', createdAt: '2026-08-01T12:00:00.000Z' });
    await settleReply();
    snapshots.push(...shown(host.root));
    // The edit of the note from its thread: open, in flight, each failure, then kept (FRU-475).
    (host.root.querySelector('.fruitback-thread-edit') as HTMLButtonElement).click();
    snapshots.push(...shown(host.root));
    for (const answer of ['wait', 'signed-out', 'retry', 'refused'] as const) {
      const field = host.root.querySelector('.fruitback-thread-edit-field') as HTMLTextAreaElement;
      field.value = 'EDITED';
      (host.root.querySelector('.fruitback-thread-edit-form') as HTMLFormElement).requestSubmit();
      snapshots.push(...shown(host.root));
      editAnswers.shift()?.(answer);
      await settleReply();
      snapshots.push(...shown(host.root));
    }
    (host.root.querySelector('.fruitback-thread-edit-form') as HTMLFormElement).requestSubmit();
    editAnswers.shift()?.({
      note: { ...found.note, text: 'EDITED' },
      // The reply the worker writes for it: the thread writes its own words for it.
      comment: {
        id: 'c4',
        body: '**REPORTER** via Fruitback · member of WORKSPACE\nEdited the note',
        createdAt: '2026-08-01T12:00:00.000Z',
      },
    });
    await settleReply();
    snapshots.push(...shown(host.root));
    // The menu « ⋯ » of the author (FRU-605): the link copied, then the link to copy by hand.
    const navigatorOf = host.root.ownerDocument.defaultView?.navigator;
    for (const writeText of [async () => {}, () => Promise.reject(new Error('denied'))]) {
      Object.defineProperty(navigatorOf, 'clipboard', { value: { writeText }, configurable: true });
      (host.root.querySelector('.fruitback-thread-more') as HTMLButtonElement).click();
      const copy = [...host.root.querySelectorAll<HTMLButtonElement>('.fruitback-thread-more-item')].find(
        (each) => each.textContent === translator.text('more.copyLink'),
      );
      copy?.click();
      await settleReply();
      snapshots.push(...shown(host.root));
    }
    // The verdict of the author on a note marked done (FRU-603): « Looks fixed » in flight, each
    // failure, then kept; then « Still wrong », its field, and kept.
    const verdictOf = (verdict: string) => ({
      comment: {
        id: `c-${verdict}`,
        body: `**REPORTER** via Fruitback · member of WORKSPACE\n${verdict}`,
        createdAt: '2026-08-01T12:00:00.000Z',
      },
      stage: verdict === 'Checked: looks fixed' ? ('done' as const) : ('new' as const),
    });
    overlay.select(doneNamed.note.id);
    snapshots.push(...shown(host.root));
    for (const answer of ['wait', 'signed-out', 'retry', 'refused'] as const) {
      (host.root.querySelector('.fruitback-thread-check-fixed') as HTMLButtonElement).click();
      snapshots.push(...shown(host.root));
      checkAnswers.shift()?.(answer);
      await settleReply();
      snapshots.push(...shown(host.root));
    }
    (host.root.querySelector('.fruitback-thread-check-fixed') as HTMLButtonElement).click();
    checkAnswers.shift()?.(verdictOf('Checked: looks fixed'));
    await settleReply();
    snapshots.push(...shown(host.root));
    overlay.select(doneUnnamed.note.id);
    snapshots.push(...shown(host.root));
    (host.root.querySelector('.fruitback-thread-check-wrong') as HTMLButtonElement).click();
    snapshots.push(...shown(host.root));
    (host.root.querySelector('.fruitback-thread-check-field') as HTMLTextAreaElement).value = 'WRONG';
    (host.root.querySelector('.fruitback-thread-check-form') as HTMLFormElement).requestSubmit();
    checkAnswers.shift()?.(verdictOf('Reopened: still wrong'));
    await settleReply();
    snapshots.push(...shown(host.root));
    // The move of a note by its author (FRU-605): the banner of its capture, not moved, not moved while another move holds the note, then moved.
    host.start('move.banner');
    snapshots.push(...shown(host.root));
    host.stop();
    for (const moved of [false, 'busy', true] as const) {
      overlay.select(found.note.id);
      (host.root.querySelector('.fruitback-thread-more') as HTMLButtonElement).click();
      [...host.root.querySelectorAll<HTMLButtonElement>('.fruitback-thread-more-item')]
        .find((each) => each.textContent === translator.text('more.move'))
        ?.click();
      if (moved === true) {
        found.comments = [
          ...(found.comments ?? []),
          {
            id: 'c-moved',
            body: '**REPORTER** via Fruitback · member of WORKSPACE\nMoved the note\n\n> #buy',
            createdAt: '2026-08-01T12:00:00.000Z',
          },
        ];
      }
      moveAnswers.shift()?.(moved);
      await settleReply();
      snapshots.push(...shown(host.root));
    }
    // The status of a note from its thread (FRU-718): the menu, in flight, each failure, then kept.
    overlay.select(found.note.id);
    for (const answer of ['wait', 'signed-out', 'retry', 'refused', { stage: 'todo', status: 'own:todo' }] as const) {
      (host.root.querySelector('button.fruitback-thread-stage') as HTMLButtonElement).click();
      snapshots.push(...shown(host.root));
      host.root.querySelector<HTMLButtonElement>('.fruitback-thread-status-item[data-fruitback-stage="todo"]')?.click();
      snapshots.push(...shown(host.root));
      statusAnswers.shift()?.(answer);
      await settleReply();
      snapshots.push(...shown(host.root));
    }
    // The withdrawal of a note by its author (FRU-605): asked, in flight, each failure, then kept.
    overlay.select(found.note.id);
    (host.root.querySelector('.fruitback-thread-more') as HTMLButtonElement).click();
    [...host.root.querySelectorAll<HTMLButtonElement>('.fruitback-thread-more-item')].at(-1)?.click();
    snapshots.push(...shown(host.root));
    for (const answer of ['wait', 'signed-out', 'retry', 'refused'] as const) {
      (host.root.querySelector('.fruitback-thread-withdraw-confirm') as HTMLButtonElement).click();
      snapshots.push(...shown(host.root));
      withdrawAnswers.shift()?.(answer);
      await settleReply();
      snapshots.push(...shown(host.root));
    }
    (host.root.querySelector('.fruitback-thread-withdraw-confirm') as HTMLButtonElement).click();
    withdrawAnswers.shift()?.({
      stage: 'closed',
      comment: {
        id: 'c-withdrawn',
        body: '**REPORTER** via Fruitback · member of WORKSPACE\nWithdrew the note',
        createdAt: '2026-08-01T12:00:00.000Z',
      },
    });
    await settleReply();
    snapshots.push(...shown(host.root));
    composer.open({ left: 0, top: 0, bottom: 10, right: 10 }, 'ELEMENT');
    snapshots.push(...shown(host.root));
    // A name typed behind the avatar: the avatar says who signs (FRU-607).
    const typedName = composer.element.querySelector('[data-fruitback-name]') as HTMLInputElement;
    typedName.value = 'REPORTER';
    typedName.dispatchEvent(new (page.view as unknown as { Event: typeof Event }).Event('input', { bubbles: true }));
    snapshots.push(...shown(host.root));
    typedName.value = '';
    typedName.dispatchEvent(new (page.view as unknown as { Event: typeof Event }).Event('input', { bubbles: true }));
    // A read takes the places away under the open popover, and the composer says so.
    places.set([]);
    snapshots.push(...shown(host.root));
    // One place: the foot says where the note lands (FRU-305).
    places.set([{ id: 'dst_one', label: 'PLACE ONE' }]);
    snapshots.push(...shown(host.root));
    places.set([]);
    const send = composer.element.querySelector('[data-fruitback-send]') as HTMLButtonElement;
    const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
    send.click();
    snapshots.push(...shown(host.root));
    answer(false);
    await settle();
    snapshots.push(...shown(host.root));
    // Each cause of a failed send has its own sentence (FRU-156).
    for (const failure of ['wait', 'visitor-limit', 'refused', 'signed-out', 'members-only', 'too-large'] as const) {
      send.click();
      answer(failure);
      await settle();
      snapshots.push(...shown(host.root));
    }
    // A place that is gone (FRU-640): the words and the link of a member, then of a visitor.
    for (const help of [
      { url: 'https://console.test/w/ws_1/sites/site_1', for: 'member' },
      { url: 'https://help.test/note-not-sent', for: 'visitor' },
    ] as const) {
      placeHelp = help;
      send.click();
      answer('place-gone');
      await settle();
      snapshots.push(...shown(host.root));
    }
    placeHelp = undefined;
    // Sent without the picture it asked for (FRU-238).
    composer.open({ left: 0, top: 0, bottom: 10, right: 10 }, 'ELEMENT');
    send.click();
    answer({ picture: 'missed' });
    await settle();
    snapshots.push(...shown(host.root));
    composer.open({ left: 0, top: 0, bottom: 10, right: 10 }, 'ELEMENT');
    send.click();
    answer(true);
    await settle();
    snapshots.push(...shown(host.root));
    // Sent, with what the worker gave back: « Sent as » its identifier (FRU-305).
    composer.open({ left: 0, top: 0, bottom: 10, right: 10 }, 'ELEMENT');
    send.click();
    answer({ sentAs: { identifier: 'ID-1', url: 'https://…', number: 1 } });
    await settle();
    snapshots.push(...shown(host.root));
    // Kept for a member to approve first (FRU-704).
    composer.open({ left: 0, top: 0, bottom: 10, right: 10 }, 'ELEMENT');
    send.click();
    answer({ sentAs: {}, held: true });
    await settle();
    snapshots.push(...shown(host.root));
    // Kept for later rather than sent (FRU-124).
    composer.open({ left: 0, top: 0, bottom: 10, right: 10 });
    (composer.element.querySelector('[data-fruitback-keep]') as HTMLButtonElement).click();
    await settle();
    snapshots.push(...shown(host.root));
    // Kept without the picture it asked for (FRU-238).
    keptAnswer = { picture: 'missed' };
    composer.open({ left: 0, top: 0, bottom: 10, right: 10 });
    (composer.element.querySelector('[data-fruitback-keep]') as HTMLButtonElement).click();
    await settle();
    snapshots.push(...shown(host.root));
    // FRU-608: two notes waiting, the menu of « Send », a send of the batch and its receipt, whole
    // then partial, a big one, and a text copied.
    waiting = 2;
    composer.open({ left: 0, top: 0, bottom: 10, right: 10 });
    (composer.element.querySelector('[data-fruitback-send-more]') as HTMLButtonElement).click();
    snapshots.push(...shown(host.root));
    batchAnswer = {
      sent: Array.from({ length: 6 }, (_, n) => ({ id: `n${n}`, text: 'NOTE SAVED', identifier: 'ID-1' })),
      unsent: [],
    };
    (composer.element.querySelector('[data-fruitback-send-all]') as HTMLButtonElement).click();
    await settle();
    snapshots.push(...shown(host.root));
    composer.close();
    batchAnswer = {
      sent: [{ id: 'a', text: 'NOTE SAVED', identifier: 'ID-1' }],
      unsent: [{ id: 'b', text: 'NOTE SAVED' }],
      failure: 'wait',
    };
    // To one place: the receipt says where the notes went.
    places.set([{ id: 'dst_one', label: 'PLACE ONE' }]);
    composer.open({ left: 0, top: 0, bottom: 10, right: 10 });
    send.click();
    await settle();
    snapshots.push(...shown(host.root));
    Object.defineProperty(page.view.navigator, 'clipboard', {
      value: { writeText: async (): Promise<void> => {} },
      configurable: true,
    });
    (composer.element.querySelector('.fruitback-composer-receipt-copy') as HTMLButtonElement).click();
    await settle();
    snapshots.push(...shown(host.root));
    waiting = 0;
    places.set([]);
    // A text saved for this element, given back (FRU-311).
    composer.close();
    restoredText = 'NOTE SAVED';
    composer.open({ left: 0, top: 0, bottom: 10, right: 10 });
    snapshots.push(...shown(host.root));
    restoredText = undefined;
    composer.close();

    // FRU-604: the question of a note sent by a visitor, and each answer of the worker.
    const outcomes: NotifyOutcome[] = ['retry', 'wait', 'invalid', 'gone', 'sent'];
    const asking = createComposer({
      document: page.document,
      host: host.panel,
      translator,
      onSubmit: async () => ({
        sentAs: {},
        notify: { send: async () => outcomes.shift() ?? 'sent', decline: () => undefined },
      }),
    });
    cleanup.push(() => asking.destroy());
    for (const round of [3, 1]) {
      asking.open({ left: 0, top: 0, bottom: 10, right: 10 });
      (asking.element.querySelector('[data-fruitback-note]') as HTMLTextAreaElement).value = 'NOTE';
      (asking.element.querySelector('[data-fruitback-send]') as HTMLButtonElement).click();
      await settle();
      snapshots.push(...shown(host.root));
      (asking.element.querySelector('[data-fruitback-notify-email]') as HTMLInputElement).value = 'a@b.co';
      for (let at = 0; at <= round; at += 1) {
        (asking.element.querySelector('[data-fruitback-notify-yes]') as HTMLButtonElement).click();
        await settle();
        snapshots.push(...shown(host.root));
      }
      asking.close();
    }

    // FRU-332: the files of a note. The four ways, a capture on its way, each refusal, the two
    // failures of a send with files, then a note that stays in Fruitback, and the area of a capture.
    let offer: 'offered' | 'no-tracker' = 'offered';
    const uploads: ((answer: { ok: true; id: string } | { ok: false; refusal: AttachRefusal }) => void)[] = [];
    let shot: ElementCapture | undefined;
    let big = false;
    let progressOf: ((fraction: number) => void) | undefined;
    const filed = createComposer({
      document: page.document,
      host: host.panel,
      translator,
      onSubmit: () => new Promise<boolean | SendFailure | SentWithoutPicture | SentAs>((resolve) => (answer = resolve)),
      attachments: {
        offer: () => offer,
        subscribe: () => () => {},
        captures: () => true,
        capture: async () => ({
          name: 'FILE.png',
          type: 'image/png',
          size: big ? 30 * 1_024 * 1_024 : 2_048,
          base64: 'AA==',
        }),
        upload: (_file, _destination, progress) => {
          progressOf = progress;
          return new Promise((resolve) => uploads.push(resolve));
        },
        captureElement: async () => shot,
      },
    });
    cleanup.push(() => filed.destroy());
    const capturePage = () =>
      (filed.element.querySelector('[data-fruitback-attach-page]') as HTMLButtonElement).click();
    const filedSend = filed.element.querySelector('[data-fruitback-send]') as HTMLButtonElement;
    filed.open({ left: 0, top: 0, bottom: 10, right: 10 });
    snapshots.push(...shown(host.root));
    for (const refusal of [
      'too-large',
      'type',
      'too-many',
      'no-tracker',
      'full',
      'signed-out',
      'capture',
      'capture-permission',
      'retry',
    ] as const) {
      capturePage();
      await settle();
      snapshots.push(...shown(host.root));
      uploads.shift()?.({ ok: false, refusal });
      await settle();
      snapshots.push(...shown(host.root));
    }
    filed.close();
    for (const failure of ['attachment-gone', 'no-tracker'] as const) {
      filed.open({ left: 0, top: 0, bottom: 10, right: 10 });
      capturePage();
      await settle();
      uploads.shift()?.({ ok: true, id: `att_${'0'.repeat(32)}` });
      await settle();
      filedSend.click();
      answer(failure);
      await settle();
      snapshots.push(...shown(host.root));
      filed.close();
    }
    // FRU-609: the capture of the element, waiting in the field with its thumbnail, then opened whole;
    // a file on its way with the part sent, and « Send » that waits for it; a file over its limit.
    shot = {
      name: 'FILE.png',
      type: 'image/png',
      size: 2_048,
      base64: 'AA==',
      frame: { left: 0.1, top: 0.1, width: 0.8, height: 0.8 },
    };
    filed.open({ left: 0, top: 0, bottom: 10, right: 10 });
    await settle();
    snapshots.push(...shown(host.root));
    (filed.element.querySelector('[data-fruitback-file-thumb]') as HTMLButtonElement).click();
    snapshots.push(...shown(host.root));
    shot = undefined;
    filedSend.click();
    progressOf?.(0.4);
    snapshots.push(...shown(host.root));
    filed.close();
    big = true;
    filed.open({ left: 0, top: 0, bottom: 10, right: 10 });
    capturePage();
    await settle();
    snapshots.push(...shown(host.root));
    big = false;
    filed.close();
    offer = 'no-tracker';
    filed.open({ left: 0, top: 0, bottom: 10, right: 10 });
    snapshots.push(...shown(host.root));
    filed.close();
    // FRU-609: a site that takes notes from its team only, for a reader who is not signed in.
    const closedSite = createComposer({
      document: page.document,
      host: host.panel,
      translator,
      onSubmit: async () => true,
      signInToSend: () => true,
      onSignIn: () => {},
    });
    cleanup.push(() => closedSite.destroy());
    closedSite.open({ left: 0, top: 0, bottom: 10, right: 10 });
    snapshots.push(...shown(host.root));
    closedSite.close();
    const area = pickArea({ document: page.document, host: host.root, translator });
    snapshots.push(...shown(host.root));
    const AreaKeyboardEvent = keyboardEventCtor(page);
    (host.root.querySelector('[data-fruitback-area]') as HTMLElement).dispatchEvent(
      new AreaKeyboardEvent('keydown', { key: 'Escape', bubbles: true }),
    );
    assert.equal(await area, undefined);

    // FRU-700: « You · this browser », in the head of a note of a reader known by their browser. FRU-701:
    // « Edit the text » in its menu, the line under it, and where the new text goes, in its field.
    const byBrowser = createOverlay({
      document: page.document,
      host: host.root,
      dock: host.dock,
      translator,
      byBrowser: () => true,
      edit: { send: () => new Promise(() => {}) },
    });
    // A note of its own, still open: the flows above withdrew `found`.
    // FRU-704: on a site that keeps every version, the form says the team keeps the text of before.
    const ofThisBrowser = noteIssueFixture({
      stage: 'new',
      mine: true,
      editable: true,
      versionsKept: true,
      url: 'https://linear.app/acme/issue/ACM-9',
      note: found.note,
    });
    byBrowser.render([ofThisBrowser]);
    byBrowser.select(ofThisBrowser.note.id);
    snapshots.push(...shown(host.root));
    (host.root.querySelector('.fruitback-thread-edit') as HTMLButtonElement).click();
    snapshots.push(...shown(host.root));
    byBrowser.destroy();

    // FRU-707: the open note of another visitor, on a site that lets a visitor act on it: its menu,
    // and the line under it.
    const onOthers = createOverlay({
      document: page.document,
      host: host.root,
      dock: host.dock,
      translator,
      byBrowser: () => true,
      edit: { send: () => new Promise(() => {}) },
    });
    const another = noteIssueFixture({ stage: 'new', editable: true, withdrawable: true, note: found.note });
    onOthers.render([another]);
    onOthers.select(another.note.id);
    snapshots.push(...shown(host.root));
    onOthers.destroy();

    // FRU-705: the form of an address, on a note of the reader and on another, then each thing it says.
    const confirmState: { email: string; said: ConfirmWords | undefined; inFlight: boolean } = {
      email: '',
      said: undefined,
      inFlight: false,
    };
    let confirmNeeded = true;
    const confirming = createOverlay({
      document: page.document,
      host: host.root,
      dock: host.dock,
      translator,
      byBrowser: () => true,
      confirmEmail: { needed: () => confirmNeeded, send: async () => 'sent', state: confirmState },
    });
    const ofAnother = noteIssueFixture({ stage: 'new', note: found.note });
    for (const issue of [ofThisBrowser, ofAnother]) {
      confirming.render([issue]);
      confirming.select(issue.note.id);
      snapshots.push(...shown(host.root));
    }
    const confirmWords: ConfirmWords[] = [
      'confirm.sending',
      'confirm.sent',
      'confirm.invalid',
      'confirm.wait',
      'confirm.failed',
      'confirm.done',
      'confirm.expired',
      'confirm.otherBrowser',
    ];
    for (const said of confirmWords) {
      confirmState.said = said;
      confirmNeeded = said !== 'confirm.done';
      confirming.render([ofThisBrowser]);
      confirming.select(ofThisBrowser.note.id);
      snapshots.push(...shown(host.root));
    }
    confirming.destroy();

    // FRU-706: the same note, for a person the site signed: « You ».
    const bySite = createOverlay({
      document: page.document,
      host: host.root,
      dock: host.dock,
      translator,
      byBrowser: () => true,
      signedVisitor: () => true,
    });
    bySite.render([ofThisBrowser]);
    bySite.select(ofThisBrowser.note.id);
    snapshots.push(...shown(host.root));
    bySite.destroy();

    // FRU-702: « Delete the note », its question, each failure, then kept; a note in no tracker, and
    // the lines of a note that only edits or only deletes.
    const deleteAnswers: ((answer: WithdrawAnswer | WithdrawFailure) => void)[] = [];
    const deletes = createOverlay({
      document: page.document,
      host: host.root,
      dock: host.dock,
      translator,
      byBrowser: () => true,
      edit: { send: () => new Promise(() => {}) },
      withdraw: { send: () => new Promise((resolve) => deleteAnswers.push(resolve)) },
    });
    const toDelete = noteIssueFixture({
      stage: 'new',
      mine: true,
      editable: true,
      withdrawable: true,
      url: 'https://linear.app/acme/issue/ACM-9',
      note: found.note,
    });
    deletes.render([toDelete]);
    deletes.select(toDelete.note.id);
    snapshots.push(...shown(host.root));
    (host.root.querySelector('.fruitback-thread-more') as HTMLButtonElement).click();
    [...host.root.querySelectorAll<HTMLButtonElement>('.fruitback-thread-more-item')].at(-1)?.click();
    snapshots.push(...shown(host.root));
    for (const answer of ['wait', 'retry', 'refused'] as const) {
      (host.root.querySelector('.fruitback-thread-withdraw-confirm') as HTMLButtonElement).click();
      snapshots.push(...shown(host.root));
      deleteAnswers.shift()?.(answer);
      await settleReply();
      snapshots.push(...shown(host.root));
    }
    (host.root.querySelector('.fruitback-thread-withdraw-confirm') as HTMLButtonElement).click();
    deleteAnswers.shift()?.({ stage: 'closed' });
    await settleReply();
    snapshots.push(...shown(host.root));
    const ownStore = noteIssueFixture({
      stage: 'new',
      mine: true,
      withdrawable: true,
      url: 'https://acme.test/FB-1',
      note: found.note,
    });
    deletes.render([ownStore]);
    deletes.select(ownStore.note.id);
    (host.root.querySelector('.fruitback-thread-more') as HTMLButtonElement).click();
    [...host.root.querySelectorAll<HTMLButtonElement>('.fruitback-thread-more-item')].at(-1)?.click();
    snapshots.push(...shown(host.root));
    // FRU-707: the question on the open note of another visitor.
    const anotherToDelete = noteIssueFixture({
      stage: 'new',
      withdrawable: true,
      url: 'https://acme.test/FB-2',
      note: found.note,
    });
    deletes.render([anotherToDelete]);
    deletes.select(anotherToDelete.note.id);
    (host.root.querySelector('.fruitback-thread-more') as HTMLButtonElement).click();
    [...host.root.querySelectorAll<HTMLButtonElement>('.fruitback-thread-more-item')].at(-1)?.click();
    snapshots.push(...shown(host.root));
    deletes.destroy();

    // The copy button, with a clipboard that takes the text and then with one that refuses it.
    const copy = host.root.querySelector('.fruitback-config-copy-button') as HTMLButtonElement;
    const clipboard = { writeText: async (): Promise<void> => {} };
    Object.defineProperty(page.view.navigator, 'clipboard', { value: clipboard, configurable: true });
    copy.click();
    await settle();
    snapshots.push(...shown(host.root));
    clipboard.writeText = async () => {
      throw new Error('refused');
    };
    copy.click();
    await settle();
    snapshots.push(...shown(host.root));

    // The copied text is not in the DOM. `export.test.ts` checks its words; here it only has to
    // show every key, so the list below stays complete.
    const signed = noteIssueFixture({
      note: noteFixture({
        reporter: { name: 'Alice' },
        source: { component: 'Button', file: 'site.tsx', line: 4 },
        screenshot: { url: 'https://cdn.test/shot.png' },
      }),
    });
    // The sentence of a send of drafts that can be tried again: the list writes it in its live region
    // (FRU-124), and the composer writes another one under its title since FRU-305.
    snapshots.push(failureText(translator, 'retry'));
    // FRU-647: a widget with `notes` writes « you » in the line of a reply of the reader, then the thread
    // shows it. Here, the read of the transport, in the words of the catalog.
    const ofNotes = await notesTransport(
      {
        write: async () => ({ id: 'n' }),
        read: async () => [
          {
            id: 'n',
            note: noteFixture({ page: { url: 'https://acme.test/', path: '/' } }),
            replies: [{ id: 'r', text: 'Seen.', createdAt: '2026-09-14T11:00:00.000Z', mine: true }],
          },
        ],
      },
      (key) => translator.text(key),
    )({
      url: `${NOTES_ENDPOINT}/feedback?url=${encodeURIComponent('https://acme.test/')}`,
      method: 'GET',
      headers: {},
    });
    const [ofReply] = (JSON.parse(ofNotes.body) as { issues: { comments: NoteComment[] }[] }).issues[0]?.comments ?? [];
    const shownOfNotes = replyFromPage(ofReply?.body ?? '');
    snapshots.push(shownOfNotes?.name ?? '', shownOfNotes?.who ?? '');
    const copied = [
      feedbackAsText([], { pageUrl: 'https://acme.test/', translator }),
      feedbackAsText(
        [
          { issue: signed, placement: 'found' },
          { issue: detached, placement: 'detached' },
          { issue: placedByPosition, placement: 'approximate' },
        ],
        { pageUrl: 'https://acme.test/', translator },
      ),
    ];

    // The detector first: a walk that finds no marker would pass the check below with nothing checked.
    const markers = new Set(
      [...snapshots, ...copied].flatMap((text) => [...text.matchAll(/⟦([^⟧]+)⟧/g)].map((match) => match[1])),
    );
    assert.deepEqual(
      Object.keys(ENGLISH).filter((key) => !markers.has(key)),
      [],
      'these keys never rendered, so this test does not check them',
    );

    // A relative date comes from `Intl`, not from a catalog, so it counts as data here.
    const relativeDates = [found, detached, placedByPosition, kept]
      .flatMap((issue) => [issue.note.createdAt, ...(issue.comments ?? []).map((comment) => comment.createdAt)])
      .map((written) => translator.relative(new Date(written)));
    const data = [
      ...relativeDates,
      'NOTE ONE',
      'NOTE TWO',
      'ID-1',
      'ID-2',
      'ID-3',
      'BODY',
      'REPORTER',
      'https://…',
      // The address under the title of the list (FRU-259). Before « acme », which is a part of it.
      'preview.acme.test',
      'acme',
      'PLACE ONE',
      // The path of a note of another page in « All pages » (FRU-470).
      '/other',
      // What the element says, after « on » in the head of the composer (FRU-258).
      'ELEMENT',
      // The word of the store for a state, which the row of a note shows as the thread does (FRU-259).
      'In Progress',
      // The tracker of an issue, a product name read off its address, after the stage (FRU-606).
      'Linear',
      // The identifier of the store, which the top line of a row shows (FRU-308).
      'SKG-901',
      // A note kept for later, and the path of its page (FRU-124).
      'NOTE KEPT',
      '/pricing',
      // The component and the file behind the element, which the bubble shows as the note carries them (FRU-256).
      'CheckoutCta',
      'src/components/checkout-cta.tsx',
      // FRU-332: the name of a file, and its size as `Intl` writes it.
      'FILE.png',
      'page.png',
      readableSize(2_048, translator.locale),
      // FRU-475: the text the author typed in the field of an edit.
      'EDITED',
      // FRU-608: the text of a note of a batch, in its receipt.
      'NOTE SAVED',
      // What the worker writes of who edited it, in the language of the team (FRU-475).
      'member of WORKSPACE',
      // FRU-603: the notes marked done, their identifiers, and the name of the team that marked one.
      'NOTE DONE',
      'ID-sd_done_2',
      'ID-sd_done',
      'TEAM',
      'WRONG',
    ];
    // The short selector the frame of a capture writes (FRU-303), the tag of an element of the page.
    // Matched whole: as a part, « i » would take that letter out of every other text.
    // And the selector a note carries, in the block of its thread (FRU-304).
    const selectors = new Set([
      'main',
      'i',
      '[data-testid="cta"]',
      '#gone',
      '#renamed',
      '[data-testid="checkout-cta"]',
      // The initial of who edited the note, in its round (FRU-475).
      'R',
      // The tile of the tool of a place, its first letter (FRU-607).
      'P',
      // The initial of the team that marked a note done, in its round (FRU-603).
      'T',
    ]);
    const untranslated = snapshots.filter((text) => {
      if (selectors.has(text)) return false;
      const rest = data.reduce((left, value) => left.split(value).join(''), text.replace(/⟦[^⟧]+⟧/g, ''));

      return /\p{L}/u.test(rest);
    });
    assert.deepEqual([...new Set(untranslated)], []);
  });
});

describe('the catalogs in the bundle (FRU-38)', () => {
  const placeholders = (message: string) => new Set([...message.matchAll(/\{(\w+)\}/g)].map((match) => match[1]));

  it('carries French, and a French browser gets it with nothing passed', () => {
    const t = createTranslator({ language: 'fr-FR' });

    assert.equal(t.lang, 'fr');
    assert.equal(t.text('launch.label'), 'Laisser une note');
    assert.equal(t.plural('orphans.count', 2), '2 notes détachées');
  });

  it('lets a host catalog win over the bundled one, key by key', () => {
    const t = createTranslator({ language: 'fr-CA', messages: { 'fr-CA': { 'launch.label': 'Donner mon avis' } } });

    assert.equal(t.text('launch.label'), 'Donner mon avis');
    assert.equal(t.text('settings.title'), 'Réglages', 'a key the host left out comes from the bundled fr');
    assert.equal(t.lang, 'fr-CA');
  });

  it('translates every key French has, with the placeholders English has', () => {
    assert.deepEqual(Object.keys(FRENCH).sort(), Object.keys(ENGLISH).sort());

    for (const [key, english] of Object.entries(ENGLISH)) {
      const french = FRENCH[key as keyof typeof FRENCH];
      const expected = placeholders(typeof english === 'string' ? english : english.other);
      const forms = typeof french === 'string' ? [french] : Object.values(french);
      for (const form of forms) assert.deepEqual(placeholders(form), expected, `${key}: ${form}`);
    }
  });

  // FRU-287: the console and the list say « note ». The widget said « feedback » in six places.
  it('says « note » in French, never « feedback »', () => {
    const forms = Object.values(FRENCH).flatMap((message) =>
      typeof message === 'string' ? [message] : Object.values(message),
    );

    assert.deepEqual(
      forms.filter((form) => /feedback/i.test(form)),
      [],
    );
  });

  // FRU-287: a status stands alone under the text, so it starts with a capital letter.
  it('starts every status of a send with a capital letter', () => {
    const statuses = [
      'composer.sending',
      'composer.sent',
      'composer.sentWithoutPicture',
      'composer.kept',
      'composer.keptWithoutPicture',
      'composer.failed',
      'reply.sending',
      'reply.sent',
      'reply.failed',
      'edit.saving',
      'edit.saved',
      'edit.failed',
      'edit.refused',
    ] as const;

    for (const catalog of [ENGLISH, FRENCH]) {
      for (const key of statuses) {
        const status = catalog[key];
        assert.ok(typeof status === 'string' && /^\p{Lu}/u.test(status), `${key}: ${String(status)}`);
      }
    }
  });
});

describe('the reading direction (FRU-38)', () => {
  it('is right to left for the scripts that are', () => {
    assert.deepEqual(
      ['ar', 'he-IL', 'fa', 'ur', 'en-US', 'fr', 'zh-Hant', 'not a tag!'].map((tag) => directionOf(tag)),
      ['rtl', 'rtl', 'rtl', 'rtl', 'ltr', 'ltr', 'ltr', 'ltr'],
    );
  });

  it('follows the language of the words, not the language the reader asked for', () => {
    // An Arabic reader with no Arabic catalog reads English, and English runs left to right.
    const english = createTranslator({ language: 'ar' });
    assert.equal(english.lang, 'en');
    assert.equal(english.direction, 'ltr');

    const arabic = createTranslator({ language: 'ar', messages: { ar: { 'launch.label': 'اترك ملاحظة' } } });
    assert.equal(arabic.lang, 'ar');
    assert.equal(arabic.direction, 'rtl');
  });

  it('stays English, left to right, when the host catalog supplies no usable message', () => {
    // Every word falls back to English, so the language and the direction must follow it.
    const broken = createTranslator({
      language: 'ar',
      messages: { ar: { 'launch.label': 42, 'orphans.count': { one: 'x' }, 'not.a.key': 'x' } as never },
      now: () => 0,
    });
    assert.equal(broken.text('launch.label'), ENGLISH['launch.label']);
    assert.equal(broken.lang, 'en');
    assert.equal(broken.direction, 'ltr');
    assert.equal(broken.relative(new Date(-86_400_000)), 'yesterday');
  });
});

describe('dates and numbers (FRU-38)', () => {
  const now = () => Date.parse('2026-09-14T12:00:00.000Z');

  it('says when, relative to now, in the language of the words', () => {
    const english = createTranslator({ now });
    const french = createTranslator({ language: 'fr', now });

    assert.equal(english.relative(new Date('2026-09-14T09:00:00.000Z')), '3 hours ago');
    assert.equal(english.relative(new Date('2026-09-13T12:00:00.000Z')), 'yesterday');
    assert.equal(english.relative(new Date('2026-09-14T11:59:59.800Z')), 'now');
    assert.equal(english.relative(new Date('2026-06-14T12:00:00.000Z')), '3 months ago');
    assert.equal(french.relative(new Date('2026-09-14T09:00:00.000Z')), 'il y a 3 heures');
  });

  it('formats a count with the number format of the catalog that supplied the message', () => {
    const german = createTranslator({
      locale: 'de',
      messages: { de: { 'orphans.count': { one: '{count} Notiz', other: '{count} Notizen' } } },
    });
    assert.equal(german.plural('orphans.count', 1234), '1.234 Notizen');

    // No German count in the chain, so the English message is used, with English digit grouping.
    assert.equal(createTranslator({ locale: 'de' }).plural('orphans.count', 1234), '1,234 detached notes');
  });
});
