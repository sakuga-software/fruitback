-- Rows for restore-drill.sh (FRU-143): at least one in every table of the worker, and not the same
-- number in each, so a table that a restore lost or mixed up shows in the counts.
-- The drill fails on a table with no row: a migration that adds a table adds its rows here.
-- Nothing here is a secret: no digest is the digest of a code, and no key opens anything.

-- The tables of better-auth (FRU-144). The people, their ways to sign in, the workspaces and their
-- members are rows of these tables since FRU-146, written by the store of the accounts: an id of the
-- worker, a verified address, the id of a workspace for its slug, and the columns of the tokens of a
-- provider empty. The other three are written by better-auth only, and no route serves it yet, so
-- the drill writes them: an empty table proves nothing. As the worker writes them (FRU-181): a digest
-- in the place of the token of a session and of a link.

INSERT INTO "user" ("id", "name", "email", "emailVerified", "image", "createdAt", "updatedAt", "locale") VALUES
  ('acc_drill1', 'Alice Martin', 'alice@acme.dev', true, NULL, '2026-10-11 10:00:00+00', '2026-10-11 10:00:00+00', 'fr'),
  ('acc_drill2', '', 'bob@acme.dev', true, NULL, '2026-10-11 10:01:00+00', '2026-10-11 10:01:00+00', NULL);

INSERT INTO "account" ("id", "accountId", "providerId", "userId", "accessToken", "refreshToken", "idToken", "accessTokenExpiresAt", "refreshTokenExpiresAt", "scope", "password", "createdAt", "updatedAt") VALUES
  ('lgn_drill1', 'alice@acme.dev', 'email', 'acc_drill1', NULL, NULL, NULL, NULL, NULL, NULL, NULL, '2026-10-11 10:00:00+00', '2026-10-11 10:00:00+00'),
  ('lgn_drill2', '4242', 'github', 'acc_drill1', NULL, NULL, NULL, NULL, NULL, NULL, NULL, '2026-10-11 10:02:00+00', '2026-10-11 10:02:00+00'),
  ('lgn_drill3', 'bob@acme.dev', 'email', 'acc_drill2', NULL, NULL, NULL, NULL, NULL, NULL, NULL, '2026-10-11 10:01:00+00', '2026-10-11 10:01:00+00');

INSERT INTO "organization" ("id", "name", "slug", "logo", "createdAt", "metadata") VALUES
  ('ws_drill1', 'Acme', 'acme', NULL, '2026-10-11 10:00:00+00', NULL);

INSERT INTO "member" ("id", "organizationId", "userId", "role", "createdAt") VALUES
  ('mem_drill1', 'ws_drill1', 'acc_drill1', 'owner', '2026-10-11 10:00:00+00'),
  ('mem_drill2', 'ws_drill1', 'acc_drill2', 'guest', '2026-10-11 10:01:00+00');

INSERT INTO connectors (id, workspace_id, kind, label, sealed, created_at) VALUES
  ('con_drill1', 'ws_drill1', 'rest', 'Hook', 'drill-not-a-sealed-key', 1);

INSERT INTO sites (id, workspace_id, origin, visibility, created_at) VALUES
  ('site_drill1', 'ws_drill1', 'https://acme.dev', 'members', 1),
  ('site_drill2', 'ws_drill1', 'https://two.dev', 'everyone', 2),
  ('site_drill3', 'ws_drill1', 'https://three.dev', 'members', 3),
  ('site_drill4', 'ws_drill1', 'https://four.dev', 'members', 4);

INSERT INTO site_destinations (site_id, position, connector_id, team_id, project_id, label) VALUES
  ('site_drill1', 0, 'con_drill1', NULL, NULL, 'Hook'),
  ('site_drill1', 1, 'con_drill1', 'team_1', NULL, 'Hook, team 1'),
  ('site_drill2', 0, 'con_drill1', NULL, NULL, NULL);

-- The statuses of a site (FRU-365): a state of a connector renamed and recoloured, one re-staged and
-- hidden, a status of the worker's own store added by the team, with a text colour it chose, and one
-- of another site. Five rows, a count no other table has.
INSERT INTO statuses (site_id, source, key, name, stage, color, text_color, position, origin, hidden) VALUES
  ('site_drill1', 'con_drill1', 'st_review', 'In Review', 'progress', '#7dd3fc', NULL, 2, 'tracker', false),
  ('site_drill1', 'con_drill1', 'st_wontfix', NULL, 'closed', NULL, NULL, 5, 'tracker', true),
  ('site_drill1', 'own', 'waiting', 'Waiting for the client', 'todo', '#5560c4', '#ffffff', 1, 'team', false),
  ('site_drill1', 'own', 'done', 'Shipped', 'done', NULL, NULL, 3, 'tracker', false),
  ('site_drill2', 'con_drill1', 'st_review', NULL, 'done', NULL, NULL, 0, 'tracker', false);

-- The domains of a workspace (FRU-103): one never proven, one proven that covers the previews of a
-- site, one whose proof is lost, and three more so the count is no other table's.
INSERT INTO domains (id, workspace_id, domain, created_at, verified_at, lost_at, checked_at, previews_site_id) VALUES
  ('dom_drill1', 'ws_drill1', 'pending.acme.dev', 1, NULL, NULL, NULL, NULL),
  ('dom_drill2', 'ws_drill1', 'preview.acme.dev', 2, 3, NULL, 3, 'site_drill1'),
  ('dom_drill3', 'ws_drill1', 'lost.acme.dev', 3, 4, 5, 5, 'site_drill2'),
  ('dom_drill4', 'ws_drill1', 'four.acme.dev', 4, NULL, NULL, 4, NULL),
  ('dom_drill5', 'ws_drill1', 'five.acme.dev', 5, 6, NULL, 6, NULL),
  ('dom_drill6', 'ws_drill1', 'six.acme.dev', 6, NULL, NULL, NULL, NULL);

INSERT INTO deliveries (id, connector_id, body, created_at, next_at, event) VALUES
  ('dlv_drill1', 'con_drill1', '{"note":"one"}', 1, 1, 'note.created'),
  ('dlv_drill2', 'con_drill1', '{"note":"two"}', 2, NULL, 'agent.requested');

-- The trigger of a site that starts an agent (FRU-468): it calls the address of the workspace.
INSERT INTO site_agent_triggers (site_id, workspace_id, connector_id, moment, enabled, updated_at) VALUES
  ('site_drill1', 'ws_drill1', 'con_drill1', 'verified-note', true, 1);

-- The session a Claude Code routine started for a call (FRU-594). No text of a note: identifiers.
INSERT INTO agent_sessions (id, connector_id, site_id, identifiers, session_url, started_at) VALUES
  ('dlv_drill3', 'con_drill1', 'site_drill1', '["FB-1"]', 'https://claude.ai/code/session_drill', 1);

-- FRU-596: the key of one run of a Cursor agent, its digest only.
INSERT INTO agent_run_keys (id, key_hash, workspace_id, connector_id, delivery_id, site_id, notes, can_reply, created_by, created_at, expires_at) VALUES
  ('run_drill1', 'drill-not-a-digest-of-a-run-key', 'ws_drill1', 'con_drill1', 'dlv_drill3', 'site_drill1', '["n1"]', false, 'acc_drill1', 1, 3600001);

INSERT INTO email_links (code_hash, email, created_at, expires_at) VALUES
  ('drill-not-a-digest', 'alice@acme.dev', 1, 2);

INSERT INTO pairings (code_hash, subject, name, email, workspace, created_at, expires_at) VALUES
  ('drill-not-a-digest', 'alice', 'Alice Martin', 'alice@acme.dev', 'ws_drill1', 1, 2);

INSERT INTO sessions (token_hash, subject, workspace, created_at, expires_at, predecessor_hash, root_hash) VALUES
  ('drill-not-a-digest-1', 'alice', 'ws_drill1', 1, 2, NULL, NULL),
  ('drill-not-a-digest-2', 'alice', 'ws_drill1', 1, 2, 'drill-not-a-digest-1', 'drill-not-a-digest-1'),
  ('drill-not-a-digest-3', 'bob', NULL, 1, 2, NULL, NULL),
  ('drill-not-a-digest-4', 'bob', NULL, 1, 2, NULL, NULL),
  ('drill-not-a-digest-5', 'bob', NULL, 1, 2, NULL, NULL);

-- A session of an account (FRU-238): of the account, of no workspace, with the label of its browser.
INSERT INTO sessions (token_hash, subject, workspace, created_at, expires_at, account_id, browser, connection_id) VALUES
  ('drill-not-a-digest-6', 'acc_drill1', NULL, 1, 2, 'acc_drill1', 'Chrome on macOS', 'drill-connection-1');

-- A request of the extension that a person approved and the extension claimed (FRU-238).
INSERT INTO connect_requests (request_hash, claim_hash, word, browser, created_at, expires_at, outcome, account_id, answered_at, claimed_at, misses) VALUES
  ('drill-not-a-digest-request', 'drill-not-a-digest-claim', 'PLUM 47', 'Chrome on macOS', 1, 2, 'approved', 'acc_drill1', 1, 1, 1);

INSERT INTO "session" ("id", "expiresAt", "token", "createdAt", "updatedAt", "ipAddress", "userAgent", "browser", "userId", "activeOrganizationId") VALUES
  ('ses_drill1', '2026-10-18 10:00:00+00', 'drill-not-a-digest', '2026-10-11 10:00:00+00', '2026-10-11 10:00:00+00', NULL, NULL, 'Firefox on Linux', 'acc_drill1', 'ws_drill1');

INSERT INTO "verification" ("id", "identifier", "value", "expiresAt", "createdAt", "updatedAt") VALUES
  ('ver_drill1', 'drill-not-a-digest', 'alice@acme.dev', '2026-10-11 10:15:00+00', '2026-10-11 10:00:00+00', '2026-10-11 10:00:00+00');

INSERT INTO "invitation" ("id", "organizationId", "email", "role", "status", "expiresAt", "createdAt", "inviterId") VALUES
  ('inv_drill1', 'ws_drill1', 'carol@acme.dev', 'member', 'pending', '2026-10-18 10:00:00+00', '2026-10-11 10:00:00+00', 'acc_drill1'),
  ('inv_drill2', 'ws_drill1', 'dana@client.fr', 'guest', 'pending', '2026-10-18 10:00:00+00', '2026-10-11 10:03:00+00', 'acc_drill1');

-- The guest of one site (FRU-250): the site an invitation of a guest names, and the site shared with
-- Bob, who is a guest.
INSERT INTO invitation_sites (invitation_id, site_id) VALUES
  ('inv_drill2', 'site_drill3');
INSERT INTO site_shares (workspace_id, account_id, site_id, created_at) VALUES
  ('ws_drill1', 'acc_drill2', 'site_drill1', 1);

-- An agent key of the workspace and the sites it names (FRU-461): the digest of a key, never a key.
INSERT INTO agent_keys (id, workspace_id, name, key_hash, can_write, verified_only, created_by, created_at, expires_at, last_used_at) VALUES
  ('agk_drill1', 'ws_drill1', 'Claude on CI', 'digest-of-a-drill-key', false, true, 'acc_drill1', 1, 7776000001, 60001);
INSERT INTO agent_key_sites (key_id, site_id) VALUES
  ('agk_drill1', 'site_drill1'),
  ('agk_drill1', 'site_drill2');
-- A client of OAuth, a connection it was given, and a token of it (FRU-467): fake digests, no secret.
INSERT INTO oauth_clients (id, name, redirect_uris, secret_hash, created_at) VALUES
  ('fbo_drill1', 'Claude', '["https://claude.ai/api/mcp/auth_callback"]', NULL, 1);
INSERT INTO agent_keys (id, workspace_id, name, key_hash, can_write, verified_only, created_by, created_at, expires_at, last_used_at, client_id) VALUES
  ('agk_drill2', 'ws_drill1', 'Claude', NULL, false, true, 'acc_drill1', 1, 7776000001, NULL, 'fbo_drill1');
INSERT INTO agent_key_sites (key_id, site_id) VALUES
  ('agk_drill2', 'site_drill1');
INSERT INTO oauth_tokens (token_hash, kind, key_id, expires_at, used_at) VALUES
  ('digest-of-a-drill-refresh-token', 'refresh', 'agk_drill2', 2592000001, NULL);
-- A write of that key (FRU-464).
INSERT INTO agent_writes (id, workspace_id, key_id, key_name, site_id, note_id, action, status, at) VALUES
  ('agw_drill1', 'ws_drill1', 'agk_drill1', 'Claude on CI', 'site_drill1', 'sd_drill1', 'status', 'own:done', 1);

-- The picture of a note (FRU-44): the first bytes of a PNG, enough for a row that the drill compares.
INSERT INTO screenshots (id, workspace_id, account_id, site_id, content, width, height, created_at) VALUES
  ('shot_drill1', 'ws_drill1', 'acc_drill1', 'site_drill1', '\x89504e470d0a1a0a0000000d49484452', 120, 60, 1);

-- The notes the worker keeps itself, and the replies to them (FRU-218). An explicit number, as the
-- copy of a SQLite file writes them, and the sequence moved after it: a restore that left the
-- sequence at 1 would give the next note the number of one that exists. Three notes and two replies.
-- The second note is in a status of its site (FRU-365); the others are drawn by their stage.
-- The first note is a task with its fields (FRU-652): an assignee, a priority, a day and a label.
INSERT INTO notes (id, client_id, page_url, stage, status_key, payload, created_at, updated_at, assignee_account_id, priority, due_on) VALUES
  (1, 'site_drill1', 'https://staging.acme.dev/pricing', 'new', NULL, '{"id":"sd_drill1","text":"The price is cut off on a phone."}', 1, 1, 'acc_drill1', 'high', '2026-12-01'),
  (2, 'site_drill1', 'https://staging.acme.dev/pricing', 'done', 'done', '{"id":"sd_drill2","text":"Done."}', 2, 3, NULL, NULL, NULL),
  (7, NULL, 'https://staging.acme.dev/', 'new', NULL, '{"id":"sd_drill7","text":"A note that names no site."}', 4, 4, NULL, NULL, NULL);
SELECT setval(pg_get_serial_sequence('notes', 'id'), 7);

INSERT INTO labels (id, workspace_id, name, color, created_at) VALUES
  ('lbl_drill1', 'ws_drill1', 'Bug', '#dc2626', 5);

INSERT INTO note_labels (note_id, label_id) VALUES
  (1, 'lbl_drill1');

-- The defaults of a task of a site with no destination (FRU-751): a built-in status, a member, a
-- priority and a label of the workspace, as JSON.
UPDATE sites SET task_defaults = '{"status":"todo","assignee":"acc_drill1","priority":"high","labels":["lbl_drill1"]}'
  WHERE id = 'site_drill3';

INSERT INTO note_comments (note_id, author, body, created_at) VALUES
  (1, 'Alice Martin', 'We see it too.', 5),
  (1, NULL, 'Fixed in the next deployment.', 6);

-- What the replicas share (FRU-67): a count of the rate limiter. Nothing of it must survive a
-- restore, and the drill compares it like any other row.
INSERT INTO kv (key, value, expires_at) VALUES
  ('fruitback:drill:count', '3', 1);

-- The index of the notes (FRU-237): a note that went to a connector, and one the worker keeps. And
-- a task of the workspace with no site (FRU-672): `site_id` is '', and `site_ref`, computed, is NULL.
INSERT INTO note_index (site_id, note_id, workspace_id, page_url, excerpt, stage, channel, author_kind, author_account_id, place, connector_id, reference, reference_url, created_at, checked_at) VALUES
  ('site_drill1', 'sd_drill1', 'ws_drill1', 'https://staging.acme.dev/pricing', 'The price is cut off on a phone.', 'new', 'script', 'visitor', NULL, 'fruitback', NULL, 'FB-1', NULL, 1, 1),
  ('site_drill1', 'sd_drill9', 'ws_drill1', 'https://staging.acme.dev/', 'Sent to the hook.', 'done', 'extension', 'member', 'acc_drill1', 'connector', 'con_drill1', 'hook-1', NULL, 2, 3),
  ('', 'task_drill1', 'ws_drill1', '', 'Renew the domain.', 'todo', NULL, 'member', 'acc_drill1', 'fruitback', NULL, 'FB-90', NULL, 4, 4);

-- Who to tell when a note is done (FRU-604): the account of a member, and the address that a
-- visitor gave for one note, which a read is sending now (`claimed_until`). Not a real address.
INSERT INTO done_notices (site_id, note_id, account_id, email, locale, created_at, expires_at, claimed_until) VALUES
  ('site_drill1', 'sd_drill9', 'acc_drill1', NULL, NULL, 1, 7776000001, NULL),
  ('site_drill1', 'sd_drill1', NULL, 'visitor@example.com', 'fr', 2, 7776000002, 3);

-- The notes of visitors that wait for a member (FRU-704): one in the queue, one an approval claimed.
INSERT INTO held_notes (site_id, note_id, workspace_id, payload, author_visitor, held_at, claimed_until) VALUES
  ('site_drill2', 'sd_held1', 'ws_drill1', '{"id":"sd_held1","text":"Held for a member."}', 'digest-of-a-test-key', 1, NULL),
  ('site_drill2', 'sd_held2', 'ws_drill1', '{"id":"sd_held2","text":"Being approved."}', NULL, 2, 3);

-- The browsers whose visitor confirmed an address (FRU-705): digests of a test, never a key nor an
-- address.
INSERT INTO visitor_addresses (site_id, visitor, identity, confirmed_at) VALUES
  ('site_drill1', 'digest-of-a-test-key', 'digest-of-a-test-address', 1);

-- The versions of a note (FRU-704): the text of before an edit of its visitor, and a deletion by a
-- member. Test words only.
INSERT INTO note_versions (id, site_id, note_id, workspace_id, kind, text, author_kind, author_account_id, at) VALUES
  ('ver_drill1', 'site_drill1', 'sd_drill1', 'ws_drill1', 'edit', 'The price is cut.', 'visitor', NULL, 1),
  ('ver_drill2', 'site_drill1', 'sd_drill9', 'ws_drill1', 'delete', 'Sent to the hook.', 'member', 'acc_drill1', 2);

-- The day a member was last seen in the workspace (FRU-249).
INSERT INTO last_seen (member_id, day) VALUES
  ('mem_drill1', '2026-10-11');

-- The views of a person (FRU-723): six of Alice, and one of Bob, a guest, on the site shared with
-- him. A name and the filters of the Notes screen, as JSON text. Seven rows, a count no other table has.
INSERT INTO saved_views (id, member_id, name, filters, created_at) VALUES
  ('view_drill1', 'mem_drill1', 'Urgent bugs', '{"priority":"urgent","stage":"new"}', 1),
  ('view_drill2', 'mem_drill1', 'Menus', '{"q":"menu"}', 2),
  ('view_drill3', 'mem_drill1', 'Not delivered this week', '{"undelivered":"1","created":"week"}', 3),
  ('view_drill4', 'mem_drill1', 'Mine', '{"mine":"1"}', 4),
  ('view_drill5', 'mem_drill1', 'Due this week', '{"due":"week"}', 5),
  ('view_drill6', 'mem_drill1', 'Archived', '{"archived":"1"}', 6),
  ('view_drill7', 'mem_drill2', 'My site', '{"site":"site_drill1"}', 7);

-- A read of an administrator in a workspace they are not a member of (FRU-261): its trace, which the
-- owners of the workspace read.
INSERT INTO admin_reads (id, workspace_id, admin_account_id, admin_email, what, at) VALUES
  ('read_drill1', 'ws_drill1', 'acc_drill1', 'alice@acme.dev', 'workspace', 1760000000000);

-- An action of an administrator of the instance (FRU-280): its trace, which the administrators read.
INSERT INTO admin_actions (id, at, actor_account_id, actor_email, action, target_account_id, target_email, workspace_id, detail) VALUES
  ('ada_drill1', 1760000000000, 'acc_drill1', 'alice@acme.dev', 'admin-named', 'acc_drill2', 'bob@acme.dev', NULL, NULL);

-- A workspace that an administrator of the instance suspended (FRU-282). Its sites answer as unknown.
INSERT INTO workspace_suspensions (workspace_id, since, reason) VALUES
  ('ws_drill1', 1760000000000, 'impayé');

-- The logo of a workspace (FRU-428): the first bytes of a PNG, enough for a row that the drill compares.
INSERT INTO workspace_logos (workspace_id, content_type, content, updated_at) VALUES
  ('ws_drill1', 'image/png', '\x89504e470d0a1a0a0000000d49484452', 1760000000000);

-- A short name that the workspace left (FRU-715): it still opens the workspace until the instant.
INSERT INTO workspace_former_slugs (slug, workspace_id, until) VALUES
  ('acme-old', 'ws_drill1', 1760000000000);

-- The other addresses of an account (FRU-450): one that GitHub gave, one that Fruitback verified.
INSERT INTO account_emails (email, account_id, providers, verified_at, created_at) VALUES
  ('alice@home.example', 'acc_drill1', '{github}', NULL, 1760000000000),
  ('alice@work.example', 'acc_drill1', '{}', 1760000000000, 1760000000000);
