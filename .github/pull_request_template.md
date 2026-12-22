<!--
Title: type(scope): imperative lowercase summary (TICKET)
Guide: https://github.com/sakuga-software/.github/blob/main/docs/pull-requests.md

Keep one of these lines at the top if it applies, and delete the others:
**CRITICAL** — what makes it critical (migration, access rights, public contract, payment, CI, secrets…).
> ⛔ Merge order: after #123 (reason).
Stack: #121 → #122 → #123
-->

## What

### What is this code for?

<!-- For a person who did not write this. Two to five sentences: what somebody can now see or do, and why
it matters for the product. No file name, no jargon. -->

### Implementation notes

<!-- For a developer or an agent who knows the code. A short, technical list: files and functions, choices
and their reason, invariants, edge cases, what you left out, traps. -->

## How it was tested

<!-- The tests you added, and what you ran by hand. Say what you did NOT check: "not tried in Safari" is a
useful line. -->

## Risk and rollback

<!-- For a critical change: what can break, how we would see it, how to go back. Otherwise delete it. -->

## Recordings and screenshots

<!-- Links to the comments that hold them. If nothing changes for a user: "No recording: <reason>". -->

## Checklist

- [ ] A fix comes with a test that fails without it.
- [ ] `pnpm lint`, `pnpm format`, `pnpm typecheck` and `pnpm test` pass, and `pnpm e2e`.
- [ ] A change of `packages/shared` is explained above, and `NOTE_VERSION` is bumped if a note changes shape.
- [ ] A change of the threat model is in `SECURITY.md`.
- [ ] The `postgres` check passes in CI: it runs the account store on a real PostgreSQL, if you changed `accounts-postgres.ts`, `postgres.ts` or a migration.
- [ ] The `dependencies` check passes in CI: `pnpm audit --prod` finds no advisory in the production dependencies.
- [ ] The `changeset` check passes in CI: a change to `packages/*` adds a file with `pnpm changeset`.
- [ ] The `changes` check passes in CI, and the `docker image` check passes or was skipped because no file of its images changed: it builds the worker image, plants a pin through `docker-compose.yml`, and restores a snapshot of the database.
- [ ] The `zizmor` check passes in CI: it audits the workflows.
- [ ] The documentation that this change makes wrong is updated.
- [ ] No secret, personal data or customer data in the diff, the tests, the recordings or this text.
