import { type Me, type Site, type Workspace, call, myInvitations, readSite } from './api';
import { NEW_SITE, type SetupCalls } from './setup-stage';

/**
 * What the setup asks of the worker, and the lock of the browser. Where it goes: `setup-stage.ts`.
 * The page « Connect » makes the first workspace with the same calls (FRU-754), under the same lock.
 */
export const SETUP_CALLS: SetupCalls = {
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
