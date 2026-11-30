import { type Dispatch, type SetStateAction, useEffect, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router';
import { API, type Me, type Site, type Workspace, call, myInvitations, readSite, saveLanguage } from '../api';
import { adoptLanguage, t } from '../i18n';
import { adoptAppearance } from '../appearance';
import { InstallOptions } from '../install-options';
import {
  type SetupCalls,
  type Stage,
  firstWorkspace,
  leaveFor,
  noted,
  resolveStage,
  siteNow,
  siteStage,
} from '../setup-stage';
import { BrowserFrame, Button, EntryPage, Lead, Problem, Step, type StepState, Steps, Title } from '../ui';
import { useLocale } from '../use-locale';
import { Account, Ask, Sent, Unnamed } from '../parts/setup-account';
import { FirstNoteIn, PutDone, PutOnSite } from '../parts/setup-install';
import { RETURN_KEYS, connectorReturnOf } from '../parts/setup-destination';
import { SiteForm, SiteSummary } from '../parts/setup-site';
import { SitePreview } from '../site-preview';
import { instanceOf } from '../instance';
import { ReadProblem } from '../read-problem';
import { forgetSetupAddress, setupAddress } from '../setup-address';
import { siteLabel } from '../site-address';
import { NEW_SITE } from '../setup-stage';

/** Whether this console calls Fruitback Cloud: the build holds no flag, the host of the worker decides. */
const CLOUD = instanceOf(API).cloud;

/**
 * The setup, on one screen (FRU-239, screen 01 of the mockup of 2026-10-13): « Your account »,
 * « Your site », « Put it on the site ». The three steps show together; one that is done is a
 * summary, and opens again.
 *
 * Nobody names a workspace here: it takes its name from the address of the person
 * (`workspace-name.ts`), and « Rename » changes it. The choice of a tracker is not a step any more:
 * it is in Connectors, after.
 */

// `InstallOptions` moved to its own module. The Sites screen still reads it from here.
export { InstallOptions };

const SITE = 'https://fruitback.com';

/** What the setup asks of the worker, and the lock of the browser. Where it goes: `setup-stage.ts`. */
const CALLS: SetupCalls = {
  // Quiet: a person who is not signed in gets the first step, not the notice of a session that ended.
  me: () => call<Me>('GET', '/console/me', undefined, { quiet: true }),
  invitations: myInvitations,
  sites: (workspace) => call<{ sites: Site[] }>('GET', `/console/workspaces/${workspace.id}/sites?limit=1`),
  site: (workspace, site) => readSite(workspace.id, site),
  createWorkspace: (name) => call<Workspace>('POST', '/console/workspaces', { name }),
  // Said, not left to the worker: the sentence of step 2 names these two values (FRU-610).
  addSite: (workspace, url) => call<Site>('POST', `/console/workspaces/${workspace.id}/sites`, { url, ...NEW_SITE }),
  // No lock outside a secure context (`http` on a host other than localhost): two tabs can then each
  // make one. docs/decisions/console.md says so.
  alone: (task) =>
    typeof navigator === 'undefined' || navigator.locks === undefined
      ? task()
      : navigator.locks.request('fruitback:first-workspace', task),
};

/** The state of a step whose step before is in `before`: the one to do now, or one to come. */
function stepAfter(before: StepState): StepState {
  return before === 'done' ? 'current' : 'pending';
}

let resolving: Promise<Stage> | undefined;

/**
 * WARNING: one resolution at a time in this tab. It can make the first workspace and add the site of
 * `known`, and two resolutions in flight would ask for each twice.
 */
function resolveOnce(known: string | undefined): Promise<Stage> {
  resolving ??= resolveStage(
    CALLS,
    (me) => {
      adoptLanguage(me.account, saveLanguage);
      adoptAppearance(me.account);
    },
    known,
  ).finally(() => {
    resolving = undefined;
  });

  return resolving;
}

/** The sentence under the title: it names the site when the visit came with its address (FRU-635). */
function leadOf(known: string | undefined): string {
  // Only Fruitback Cloud is hosted in Europe: a self-hosted worker is where its owner put it (FRU-321).
  if (known === undefined) {
    return CLOUD
      ? t('Three steps to your first note on a live page. Hosted in Europe.')
      : t('Three steps to your first note on a live page.');
  }
  const site = siteLabel(known);

  return CLOUD
    ? t('Three steps to your first note on {site}. Hosted in Europe.', { site })
    : t('Three steps to your first note on {site}.', { site });
}

/** How often the site is read again while the setup waits for its first note (FRU-242). */
const FIRST_NOTE_EVERY_MS = 5_000;

/**
 * Reads the site again every five seconds while the tab is shown, until its first note came: the
 * step then is done, by itself. A hidden tab asks nothing, and asks again when it is shown. A read
 * that fails changes nothing, and the next one is made at its time.
 */
function useFirstNote(stage: Stage, setStage: Dispatch<SetStateAction<Stage>>): void {
  const waiting = stage.kind === 'install' && !noted(stage.site) ? stage : undefined;
  useEffect(() => {
    if (waiting === undefined) return;
    const { workspace, site } = waiting;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let asking = false;
    let stopped = false;
    const schedule = () => {
      if (stopped || asking || timer !== undefined || document.visibilityState !== 'visible') return;
      timer = setTimeout(() => void ask(), FIRST_NOTE_EVERY_MS);
    };
    const ask = async () => {
      timer = undefined;
      if (document.visibilityState !== 'visible') return;
      asking = true;
      const now = await siteNow(CALLS, workspace, site);
      asking = false;
      if (stopped) return;
      if (now !== undefined && noted(now)) {
        return setStage((current) =>
          current.kind === 'install' && current.site.id === now.id ? { ...current, site: now } : current,
        );
      }
      schedule();
    };
    document.addEventListener('visibilitychange', schedule);
    schedule();

    return () => {
      stopped = true;
      if (timer !== undefined) clearTimeout(timer);
      document.removeEventListener('visibilitychange', schedule);
    };
  }, [waiting, setStage]);
}

export default function Setup() {
  useLocale();
  const navigate = useNavigate();
  const [search, setSearch] = useSearchParams();
  // FRU-635: the address of the site that came with the visit, read once: `?site=`, or the one kept
  // in this tab before a sign-in with a provider.
  const [known] = useState(() => setupAddress(search));
  // FRU-753: the way back of a connection that step 3 started, read once, then taken out of the address.
  const [returned] = useState(() => connectorReturnOf(search));
  useEffect(() => {
    if (!RETURN_KEYS.some((key) => search.has(key))) return;
    const kept = new URLSearchParams(search);
    for (const key of RETURN_KEYS) kept.delete(key);
    setSearch(kept, { replace: true });
  }, [search, setSearch]);
  const [stage, setStage] = useState<Stage>({ kind: 'loading' });
  // Kept above the stages: « Use another address » gives the form back with the address in it.
  const [email, setEmail] = useState('');

  useEffect(() => {
    let live = true;
    void resolveOnce(known).then((resolved) => {
      if (live) setStage(resolved);
    });

    return () => {
      live = false;
    };
  }, [known]);

  // The site of the setup is there: the address of the visit is spent.
  useEffect(() => {
    if (stage.kind === 'install') forgetSetupAddress();
  }, [stage.kind]);

  useFirstNote(stage, setStage);

  useEffect(() => {
    const away = leaveFor(stage);
    if (away !== undefined) void navigate(away, { replace: true });
  }, [stage, navigate]);

  // The title of the tab, as the mockup names it. The cleanup gives back the name of the product.
  useEffect(() => {
    const before = document.title;
    document.title = t('Set up Fruitback');

    return () => {
      document.title = before;
    };
  });

  const account = 'account' in stage ? stage.account : undefined;
  const workspace = 'workspace' in stage ? stage.workspace : undefined;
  // The first step is to do until somebody is signed in and has a workspace: invitations that could
  // not be read, or a workspace that was not made, keep it current. The last one is the current one
  // once a site is there.
  const signedIn = account !== undefined && workspace !== undefined;
  const installing = stage.kind === 'install';
  const first: StepState = signedIn ? 'done' : 'current';
  const second: StepState = installing ? 'done' : stepAfter(first);
  // The setup ends at the first note on the site: the last step is done then, by itself.
  const finished = stage.kind === 'install' && noted(stage.site);
  let third: StepState = installing ? 'current' : 'pending';
  if (finished) third = 'done';
  const prefix = t('Current step:');
  // The site the preview frames: the one added, or the address of the visit from the first screen
  // (FRU-635). The form of step 2, open on an address the worker refused, frames none.
  let previewed: string | undefined;
  if (stage.kind === 'install') previewed = stage.site.origin;
  else if (known !== undefined && stage.kind !== 'site') previewed = new URL(known).origin;

  return (
    <EntryPage
      width="full"
      aside={
        <p>
          {/* On a phone the question is for a screen reader only: the link fits beside the logo, on one line. */}
          <span className="max-sm:sr-only">{t('Running your own server?')}</span>{' '}
          <a
            href={`${SITE}/self-hosting.html`}
            className="text-ink underline decoration-1 underline-offset-3 hover:text-accent-strong"
          >
            {t('Self-hosting guide')}
          </a>
        </p>
      }
    >
      <section aria-labelledby="setup-title" className="max-w-135 min-w-0 flex-1 basis-100">
        <div id="setup-title" className="mb-2">
          <Title size="setup">{t('Set up Fruitback')}</Title>
        </div>
        <Lead className="mb-9">
          <span className="wrap-anywhere">{leadOf(known)}</span>
        </Lead>

        <Steps>
          <Step state={first} number={1} title={t('Your account')} currentPrefix={prefix}>
            {stage.kind === 'loading' ? <p aria-busy="true" /> : null}
            {stage.kind === 'email' ? (
              <Ask email={email} onEmail={setEmail} onSent={(sent) => setStage({ kind: 'sent', email: sent })} />
            ) : null}
            {stage.kind === 'sent' ? (
              <Sent
                email={stage.email}
                onBack={() => setStage({ kind: 'email' })}
                // Signed in from another tab: the same resolution as a visit.
                onSignedIn={() => void resolveOnce(known).then(setStage)}
              />
            ) : null}
            {stage.kind === 'unchecked' ? (
              <div className="mt-3 flex flex-col items-start gap-3 [&>[role=alert]]:self-stretch">
                <Problem>
                  <ReadProblem />
                </Problem>
                <Button tone="outline" onClick={() => void resolveOnce(known).then(setStage)}>
                  {t('Try again')}
                </Button>
              </div>
            ) : null}
            {stage.kind === 'unnamed' ? (
              <Unnamed
                account={stage.account}
                tried={stage.problem}
                make={(name) => firstWorkspace(CALLS, stage.account, name)}
                onCreated={(made) => void siteStage(CALLS, stage.account, made, known).then(setStage)}
              />
            ) : null}
            {account !== undefined && workspace !== undefined ? (
              <Account
                account={account}
                workspace={workspace}
                onRenamed={(renamed) => setStage((now) => ('workspace' in now ? { ...now, workspace: renamed } : now))}
              />
            ) : null}
          </Step>

          <Step state={second} number={2} title={t('Your site')} currentPrefix={prefix}>
            {second === 'pending' && known === undefined ? (
              <p className="mt-0.5 text-small text-muted">{t('The address you review.')}</p>
            ) : null}
            {/* FRU-635: the address of the visit is said before the sign-in, as what will be added. */}
            {second === 'pending' && known !== undefined ? (
              <div className="mt-0.5 flex flex-col gap-0.5">
                <p className="text-body font-semibold wrap-anywhere">{siteLabel(known)}</p>
                <p className="text-small text-muted">{t('Added as soon as you are signed in.')}</p>
              </div>
            ) : null}
            {stage.kind === 'unread' ? (
              <div className="mt-3 flex flex-col items-start gap-3 [&>[role=alert]]:self-stretch">
                <Problem>
                  <ReadProblem /> {t('Your sites are safe.')}
                </Problem>
                <Button
                  tone="outline"
                  onClick={() => void siteStage(CALLS, stage.account, stage.workspace, known).then(setStage)}
                >
                  {t('Try again')}
                </Button>
              </div>
            ) : null}
            {stage.kind === 'site' ? (
              <SiteForm
                workspace={stage.workspace}
                replaces={stage.replaces}
                asked={stage.asked}
                onDone={(added) =>
                  setStage({ kind: 'install', account: stage.account, workspace: stage.workspace, ...added })
                }
              />
            ) : null}
            {stage.kind === 'install' ? (
              <SiteSummary
                workspace={stage.workspace}
                site={stage.site}
                left={stage.left}
                onChange={() =>
                  setStage({
                    kind: 'site',
                    account: stage.account,
                    workspace: stage.workspace,
                    replaces: { site: stage.site, ...(stage.fresh === true ? { fresh: true } : {}) },
                  })
                }
              />
            ) : null}
          </Step>

          <Step state={third} number={3} title={t('Put it on the site')} currentPrefix={prefix}>
            {stage.kind === 'install' && finished ? <PutDone site={stage.site} /> : null}
            {stage.kind === 'install' && !finished ? (
              <PutOnSite workspace={stage.workspace} site={stage.site} returned={returned} />
            ) : null}
            {stage.kind === 'install' ? null : (
              <p className="mt-0.5 text-small text-muted">{t('The extension, or a script tag.')}</p>
            )}
          </Step>
        </Steps>
        {stage.kind === 'install' && finished ? <FirstNoteIn workspace={stage.workspace} site={stage.site} /> : null}
      </section>

      {/* Sticky: the steps grow longer than a screen, and the site stays in view beside them. */}
      <section aria-label={t('Preview of your site')} className="sticky top-8 min-w-0 flex-999 basis-130">
        {/* The site itself, live (FRU-354): `key` gives a site that changed a frame of its own. */}
        {previewed === undefined ? (
          <BrowserFrame
            address={t('your site')}
            empty={t('Your site shows here once you add it, with its pins.')}
            caption={t('A preview of your site. Pins show the same way on the real page.')}
          />
        ) : (
          <SitePreview key={previewed} origin={previewed} />
        )}
      </section>
    </EntryPage>
  );
}
