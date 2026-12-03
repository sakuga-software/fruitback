# What the widget collects

The widget runs on a page somebody else visits, and what they write leaves that page. If your team is
in the European Union, or your reporters are, that is a processing of personal data and you are the
one who has to declare it. You cannot do that without a list of what is sent, so this page is the
list.

**This is not legal advice.** It says what the code does, field by field, and what it does not do
yet. What you owe your reporters under the law that applies to you is for you, or your counsel, to
decide.

## What a note carries

A note is a JSON object the widget builds in the reporter's browser and posts to your
worker. Its shape is `noteSchema` in [`packages/shared/src/note.ts`](https://github.com/sakuga-software/fruitback/blob/main/packages/shared/src/note.ts),
and nothing outside that schema is sent.

| Field                                      | What it is                                                                       | Sent                                    | What controls it                                                          |
| ------------------------------------------ | -------------------------------------------------------------------------------- | --------------------------------------- | ------------------------------------------------------------------------- |
| `note`                                     | what the reporter typed, up to 5,000 characters                                  | always                                  | the reporter                                                              |
| `page.url`, `page.path`                    | the page address, with the fragment and the tracking parameters removed          | always                                  | nothing: the page address is how a pin is found again                     |
| `page.title`                               | the page's `<title>`                                                             | when the page has one                   | the site                                                                  |
| `viewport`                                 | the window's width, height and pixel ratio                                       | always                                  | nothing                                                                   |
| `anchor`                                   | a selector, a structural path, the tag, up to 160 characters of the element text | always                                  | nothing: this is what places the pin                                      |
| `anchor.attrs`                             | the element's `id`, test id, `name`, `role` and `aria-label`, when present       | when the element has them               | the site's markup                                                         |
| `source`                                   | the React component, file, line and column behind the element                    | when the build exposes them             | the site's build: a production build usually exposes none                 |
| `client.id`                                | the client id the site was given                                                 | always                                  | the integrator                                                            |
| `reporter.name`                            | what the reporter typed in the optional name field                               | **only if the reporter fills it in**    | the reporter                                                              |
| `reporter.id`, `.name`, `.email`           | the identity in a signed token, replacing anything typed                         | added by the worker, from a valid token | the integrator (`identityToken`) or, in team mode, the pairing            |
| `env.userAgent`, `env.locale`, `.platform` | the browser's user agent string, language and platform                           | only if the integrator turns it on      | the integrator: `init({ includeEnv: true })`, or the attribute on the tag |
| `screenshot`                               | the URL of a picture of the page                                                 | only if the reporter turns it on        | the integrator supplies `captureScreenshot`; the reporter switches it on  |
| `id`, `createdAt`                          | a random identifier and the time of writing                                      | always                                  | nothing                                                                   |

The excerpt of the element's text (`anchor.text`) is the site's own text, not the reporter's. It can
still be personal data: an element that shows a customer's name carries that name into the note.
If your staging site shows real customer records, keep that in mind before you invite reviewers.

### What is right by default

- A reporter who does nothing is anonymous. The name field sits behind a disclosure, is
  optional, and is sent only when filled in. The widget asks for no e-mail address.
- The widget remembers nobody who did not ask. The name stays in the reporter's browser only if
  the reporter ticks « Remember me in this browser », and unticking the box erases it at once.
- No picture leaves the page unless somebody chose it. The widget bundles no screen capture.
  The setting is absent unless the integrator supplied `captureScreenshot`, and present, it starts
  off: the reporter turns it on. The picture goes to your storage, and the note holds only its
  URL: whether that URL is public is your decision. A file that a person joins to a note through
  the worker goes to the ticket of the tracker, never into the note: see below.
- In the extension, the composer joins a capture to a note by default, where the note takes files:
  of the element and some page around it, unless an owner or an admin of the workspace set the
  destination of the note to join the whole visible window of the tab, or no capture at all. It is
  shown in the field as a thumbnail, with a cross that removes it. It is taken in the browser and
  stays there until the person sends the note: removed, or never sent, it leaves nothing. Sent, it is
  a file of the note like any other, below. The visible window shows whatever the tab showed then,
  other parts of the page included, so a team that does not want them sends the element, or none.
- The identity token never enters the note. It travels in an `Authorization` header and is
  verified, not stored. The note is kept verbatim for as long as the issue exists, and a credential
  in it would outlive its expiry by months.
- A typed name is never presented as checked. Only a signed token makes `reporter.verified`
  true; the worker removes the flag from anything a browser sends.
- The browser environment stays on the page. A user agent string, with a language and a time,
  narrows down who a reporter is, so `env` is not sent. The extension's extension mode mounts the
  widget with its defaults, so it sends none either.

### What you can turn on

- The browser environment. Pass `includeEnv: true` to `init`, or write
  `data-fruitback-include-env="true"` on the `<script>` tag, and every note carries the user agent,
  the language and the platform of its reporter. Only the word `true` turns it on. If you do, say so
  in [your notice](privacy/notice.md).

## Where it goes

The widget talks to one address: the worker the integrator, or the reviewer in the extension, named.
On a self-hosted instance that worker is yours, and Fruitback receives nothing. On the Cloud it is
the worker that Sakuga Software runs for you. The worker then writes the note to the store it is
configured with:

| Store      | Where a note lands                                       | Who runs it                         |
| ---------- | -------------------------------------------------------- | ----------------------------------- |
| `linear`   | an issue in your Linear workspace, the note in its body  | Linear, outside your infrastructure |
| `github`   | an issue in your GitHub repository, the note in its body | GitHub, outside your infrastructure |
| `postgres` | a row in the database of the worker, beside the accounts | you                                 |

A workspace can connect **its own GitHub**, on the Cloud or on an instance that sets
`FRUITBACK_GITHUB_CONNECTOR`: an organisation installs the
GitHub App of Fruitback, and each site sends its notes to one of its repositories, as issues. The
worker keeps the id of the installation, and no key and no token of GitHub. When a person installs
the App, GitHub gives the worker a token of that person for a moment. The worker uses it
once, to read which installations the person reaches. It keeps no copy of it and writes it in no
log.

A workspace can also connect an address of its own, on the Cloud or on an instance
that sets `FRUITBACK_SECRETS_KEY`. The note is then kept
in the worker and a copy is posted to that address, whole and signed. Who runs that address decides
who reads the copy. [Receiving notes on your own address](rest-connector.md) is the request.

`postgres` is the default, and the database is the one every instance has: the notes of
every workspace are in it, in the clear, beside the accounts. Who reads them there is whoever can
read the database or a dump of it: the role of `FRUITBACK_DATABASE_URL`, the people who run the
server, and whoever holds a backup. [SECURITY.md](https://github.com/sakuga-software/fruitback/blob/main/SECURITY.md#what-the-database-keeps-and-who-reads-it)
says it in full.

In the two trackers, the issue description also states the reporter's name and e-mail in a line
your team reads, and the note below it repeats them. [SECURITY.md](https://github.com/sakuga-software/fruitback/blob/main/SECURITY.md#a-note-is-stored-in-the-clear-in-your-database-or-your-tracker)
says who can read each store. On a public GitHub repository, that is everyone.

The description of an issue has two parts. The lines at the top are written for your team: the text, the page, the element, the component, the size of the window, who reported it. The block at the end holds the whole note as JSON, because that block is how Fruitback finds the note again and draws its pin: the anchor, the DOM path, the component, the viewport and, when the integrator turned it on, the browser environment are all in it. A setting of a destination that leaves a detail out of the lines at the top, or that changes their wording with a template, never changes the block. A detail that must not reach your tracker has to stay out of the note itself: a production build that exposes no component, and `includeEnv` left off.

A place of a destination can name the person its issues are assigned to (Linear, GitHub, GitLab, Jira, ClickUp, Asana). Fruitback keeps the identifier the tracker gives that person in the settings of the connector, in your database: the id of a Linear user, the login of GitHub, the number of a GitLab or a ClickUp user, the `accountId` of Atlassian, the gid of an Asana user. It keeps no name and no address of them. To offer the list, the console asks the tracker for the people of the place when an owner or an admin opens the panel « Settings », and keeps nothing of that list. Choosing « Nobody » takes the identifier away. Fruitback sends that person nothing: whatever the tracker sends them about an issue assigned to them follows the settings of the tracker.

### An AI agent of your team (FRU-461 to FRU-464)

A workspace can make **agent keys** (see [Connect an AI agent](agents.md)). An agent with a key reads
the notes of the sites it names, whole, name and e-mail of the reporter included, through `/mcp`.
From there the notes go wherever that agent runs, and to the provider of the model your team
uses: a processor of the notes that Fruitback does not choose and does not see. Fruitback calls no
model itself. When a site starts a Claude Code routine of your team, the call to Anthropic carries
the identifiers of the notes and of the site, never their text: the routine reads the notes with
its own access, as any agent does. Fruitback keeps the address of the session it started for 30
days, to show it to your team. Whoever reads a note on its page is told that an agent works on it;
the address of the session is given only to a member of the workspace whose role sees the tracker,
never to a guest, a reviewer of the site, or a visitor. When a site starts a Cursor agent of your
team, the call to Cursor carries the identifiers of the notes and of the site, the address of your
repository, and a key of Fruitback made for that run alone: never the text of a note. With that key
the agent reads the notes of that call through `/mcp`, whole, name and e-mail of the reporter
included, and no other note; it can reply on them only if your team allowed it when connecting
Cursor. The key ends one hour after the call, and Fruitback keeps only its digest. From there the
notes go where the agent of Cursor runs, and to the model it uses: Cursor is then a processor of
those notes that your team chose. Fruitback keeps the address of the agent at Cursor for 30 days, as
the address of a session of a routine. With no key, no note leaves this way. On a site that everyone reads, a key reads only
the notes of a known person unless the team made it otherwise. A reply that an agent writes is
stored where the note is, under the name of the key and the word « agent ».

An agent also reads the fields of a task that Fruitback keeps: the name of the member it
is assigned to, its priority, its day and its labels. A key whose member reads the members of the
workspace reads the names of its members who are not guests, to choose an assignee, and the
address of a member who gave no name, as the console shows it. A key that writes changes these fields, as a person of the team does in the console, and
each change is in the log of the key. It also writes a task with no page (`create_task`): its title,
its text and its fields, as « New task » of the console writes them, with the member who made the key
as its author. Each task it writes is in the log of the key.

### Who can read a note back

The widget reads the notes of a page to draw their pins, and the answer carries **the whole note**,
name and e-mail included, and the replies of your team with their authors' names. Who can read
them is the visibility of the site, chosen in the console when it is added: `members`, a
session of its workspace and nobody else, which is what a site added with no visibility gets; or
`everyone`, anybody who knows a page address and the id of the site, with or without the widget.
[SECURITY.md](https://github.com/sakuga-software/fruitback/blob/main/SECURITY.md#who-reads-the-pins-the-visibility-of-each-site) says it in full.
The tab « Access » of a site in the console sets it, with who may leave a note and what a visitor
may do to a note of their own. These are settings of the site, kept on its row: they
hold nothing about a person.

- A worker of before 0.3.0 read `FRUITBACK_READ` instead, public by default. That worker no longer
  starts.
- `FRUITBACK_HIDE_COMMENTS=1`, or `showComments: false` on one client, keeps your team's replies,
  and the names of the people who wrote them, out of the answer.
- In the Cloud, the switch « Show Linear comments as replies » of a connector does the same for the
  sites that send there. It cannot show what the worker hides.

### A reply to a note (FRU-257)

A reply written from the page goes where its note went: the tracker of the workspace, or the
database for a site that sends nowhere. It holds what the person wrote, quoted, under one line: the
name of their account and the workspace for a member, the name they typed (or « Visitor ») and « not
verified » for anybody else. The worker keeps no copy of a reply that went to a tracker. In Linear
the comment is shown under the app of Fruitback, or under the owner of a personal key.

A reply written from the panel of a note in the console is the same reply: it goes the same
way, under the same line, with the name of the account of the person signed in to the console and
their workspace, a guest included. The worker keeps nothing more for it, and no copy of a reply that
went to a tracker.

### « Looks fixed » and « Still wrong » (FRU-294)

A verdict on a note marked done is a reply: it goes where the note went, under the same line as a
reply of a member (the name of their account and their workspace), then one line that says
« Checked: looks fixed » or « Reopened: still wrong », then what the person typed, if anything,
quoted. « Still wrong » also moves the note back in the tracker. The worker keeps no copy of the
verdict: a read finds it in the replies. The index of the notes keeps nothing new; it already keeps
the account of the member who left a note, and that is what says who may give a verdict.

### A note edited by its author (FRU-475)

The person who left a note can change its text while the note is open: new, to do or in progress.
A note done or closed cannot be edited. Where the note goes decides what is kept:

- On a note the worker keeps, the new text replaces the old one in the database: **the worker keeps no
  copy of the text of before**, unless the site keeps every version (below). A reply under the note
  says who edited it and when, with no text.
- On a note sent to an address, the same happens in the worker, and the address receives a
  `note.edited` event that holds identifiers only, never a text. The address keeps the note it was
  first sent.
- On a note sent to Linear or GitHub, the issue keeps its description, with the text of before: it
  is the team's, and they may have changed it. A comment under the issue says who edited the note,
  with the new text. Taking out a text from Linear or GitHub is done there, by the team. A site whose
  replies are hidden takes no edit. On a public GitHub repository, the new text is public too, as
  the note is.

The excerpt of the index of the notes is written again from the new text.

### The versions of a note (FRU-704)

A site that keeps every version (« Keep every version » in its tab « Access », on by default) keeps,
for its members, what an edit or a deletion takes away from a note, wherever the note went:

- What: the text before each edit, and the text of the note when its author deleted or withdrew
  it, with the moment and who did it: the account of a member, or « a visitor » and nothing more (no
  key, no digest of it, no name, no address). In the table `note_versions` of the database.
- Who reads it: the members, admins and owners of the workspace, on the page of the note in the
  console. A guest and the widget read none. The form of an edit tells its author, before they save,
  that the team keeps the text of before.
- How long: as long as the note is in the index of its site, 50 versions at most for one note, the
  oldest going first. They go with the note, its site and its workspace.
- Why: so that an edit or a deletion of a note left on a public page cannot take away from the team
  what it already read, or rewrite a note once it was acted on. A site whose authors must be able to
  take a text out for good turns the switch off: nothing is kept from then, and an edit is again the
  only copy, until a member puts another text back over it from the history (below). The versions
  kept before stay with their note.

### What a visitor does to the note of another visitor (FRU-707)

On a site at the level « Collaborate » of its tab « Access », which also holds the notes of its
visitors for a member, a visitor may edit, delete or change the status of the open note of another
visitor, as the site allows each. Fruitback keeps what each such action takes away, on every site
(whatever « Keep every version » says), in the table `note_versions`:

- What: the text before an edit, the text of the note when it was deleted, and for a change of status
  the text then, the status of before and the status the visitor set (a member puts the status of
  before back only while the note is still in it). With the moment, and « a visitor » and nothing
  more: no key, no digest of it, no name, no address, no IP.
- Who reads it: the members, admins and owners of the workspace, in the history of the note in the
  console, who put the text or the status back from there. A guest and the widget read none.
- How long: as the versions above, as long as the note is in the index of its site, 50 at most.
- Why: so that a member can undo anything a visitor did to the note of somebody else.

When a member puts a text back from the history (« Put this text back »), the text it replaces is kept
the same way, as a version of that member, on every site: on a site that keeps no version, it may be
a newer edit of the author, and it is not erased with no trace.

A note deleted this way is kept and restored as a note deleted by its visitor (below). The reply that
an edit or a deletion writes under the note names « a visitor », never the name the note was sent
with. The site keeps three settings more, the rights of « On notes of others »: no personal data.

### A note moved by its author

The person who left a note can move it to another element of its page while it is open. The worker
keeps the new place (the element, as the widget reads it, and the size of the window) in place of
the old one. On a note sent to Linear, the issue keeps the place in its description, and a comment
says who moved the note and to which element, with the new place in it. An address receives a
`note.moved` event that holds identifiers only. A note sent to GitHub is moved as on Linear.

### A note withdrawn by its author

The person who left a note can withdraw it while it is open. **Nothing is deleted**: the note is
closed, and a reply under it says who withdrew it and when. On a note sent to an address, the address
receives a `note.withdrawn` event that holds identifiers only. On a note sent to Linear, the issue
gets the same reply as a comment, and moves to the first canceled state of its team. On a note sent
to GitHub, the issue gets the same comment, and is closed as « not planned ». To have a note
deleted, ask the team of the site.

### A note deleted by its visitor

When a visitor with no account deletes their note, it leaves its page for every reader at once. The
site keeps it for its members the days it chose in its tab « Access » (« Deleted notes »: 7, 30 or 90
days, 30 by default), so that a note deleted by mistake, or to hide something the team needs, can be
restored. Then the worker erases it for good, by itself:

- A note the worker keeps (in Fruitback, or sent on to an address) is deleted from its database, with
  its replies, its labels, its versions, and the address the visitor gave to be told when it is done.
- A note sent to a tracker stays in the tracker, which is the team's: the worker erases what it keeps
  of it (the excerpt, the digest of the key of the browser, the element, the versions, the address),
  and keeps only a marker, with no words, so that the issue never shows on the page again.

### The demo of the landing (FRU-645)

The shop « Acme roasters » in the hero of fruitback.com is a real page with the widget on it, on a
site of Fruitback Cloud that the worker names as its demo site (`FRUITBACK_DEMO_SITE`). A note left
there is kept like any note of a site with no tracker, with two differences:

- Only its author reads it. The read of the page gives a visitor the notes of their own browser,
  known by the key the widget keeps in that browser, and nobody else's. A visitor with no key reads
  none. The members of the workspace of the demo still read every note in the console.
- It is erased one hour after it was written: the worker looks every five minutes and deletes it
  from its database, with its replies, its versions and the row of its index, so a note lives an hour
  and five minutes at most. The safeguards of the site (« Notes per visitor ») count as on any site.

### The changes of a task, told to an address

A note sent to an address is a task the worker keeps. When its status, one of its fields (the
assignee, the priority, the labels, the day) or its replies change, the address receives an event
that holds identifiers and names only: the status before and after, the names of the fields that
changed, or the id of a new reply. **Never the text of a reply, nor who is assigned, nor a label or
a day.** The address reads them by `/mcp`, with an agent key of the workspace, if the workspace gives
it one. A reply under a note sent to an address is kept in the worker, as under a note with no
destination.

### An e-mail when a note is done

When the team marks a note done, the worker can write once to the person who left it. **It is a
setting of each site, off by default**: « Offer visitors an e-mail when their note is done », in
the console, in the tab « Access » of the site. The console shows it only for a site where anybody
may leave a note, and it does nothing on a site whose notes come from its members only. Off, the
widget asks nobody, the worker keeps no address and no account for it, and sends nothing. Turned
off, it deletes every address and account that waited for a message on that site. It needs a worker
that sends e-mail too: one with `FRUITBACK_SCALEWAY_TEM` set. The mail provider receives the address
and the message.

On a site where it is on:

- A member of the workspace is written to at the address of their account, in its language. The
  worker keeps their account id with the note, and no address.
- A visitor with no account is asked, just after the note is sent: « Want to know when it's fixed? ».
  The widget sends an address only after « Notify me ». It goes to the worker for that one note,
  with the language of the widget, and to nobody else: not to the tracker, not into the note,
  not into the index of the notes. A member is never asked, and neither is a reporter that the
  site names with a token, nor a reviewer whose widget the browser extension shows: the badge on
  its icon tells them.
- The message holds the host of the page and a link to the note on its page. It holds no word of
  the note, and no picture, so it says nothing of when it was opened.

The address of a visitor is deleted:

- when the message leaves;
- when its note leaves the index: the site is removed, the workspace is deleted, or `forget`
  deletes the note;
- 90 days after it was given, if the note is not done by then, or was closed without being done.
  The worker looks for these each hour.

A dump of the database taken while the address waits holds it, for as long as you keep the dump.
The worker writes to nobody a second time for the same note, even when it is reopened and done again.

The table `done_notices` keeps one row for each note that waits:

| Column               | What it holds                                                                                       |
| -------------------- | --------------------------------------------------------------------------------------------------- |
| `site_id`, `note_id` | The note, as the index of the notes names it.                                                       |
| `account_id`         | The account of the member who left the note. Empty for a visitor.                                   |
| `email`              | The address a visitor gave for this note, in lower case. Empty for a member.                        |
| `locale`             | The language of the widget when the visitor gave the address, `en` or `fr`. Empty for a member.     |
| `created_at`         | When the row was written.                                                                           |
| `expires_at`         | When the row goes if the note is not done by then: 90 days after `created_at`.                      |
| `claimed_until`      | While a message is being sent, or for 5 minutes after one that failed, until when. Empty otherwise. |

### What the worker keeps besides the note

- On a site that recognises its visitors by a confirmed address: for each browser that confirmed one,
  a digest of the key of the browser and a digest of the site and of the address, in
  `visitor_addresses`, until the site goes. Never the address: the worker sends the link to it once,
  and keeps it nowhere. The link names digests only, and works 30 minutes, once.

- The key of a site that signs its visitors, « Signed by your site » in the tab « Access »:
  sealed with `FRUITBACK_SECRETS_KEY`, in `sites.identity_key`, until a new key replaces it or the site
  goes. It is a secret of the site, about no person. The token the backend of the site signs is never
  kept: the worker reads `sub`, `name` and `email` from it when a note comes, as for every token a site
  signs, and keeps a digest of `sub` with the site in the index, so that the notes of the person are
  theirs on every device. The tracker gets the name and the address the token gives, as the reporter.

- No access log. The worker writes to its output at boot, on a configuration problem and on a
  failed request. It does not log the requests it serves. Your reverse proxy probably does: its
  access log holds the address of every visitor that loaded a pin, and you set its retention.
- The address of a caller, for two minutes. The rate limit counts requests per address over
  one-minute windows, and keeps a window for two. It is a row of the table `kv` of the database,
  so that the replicas share one limit: the address is in the database for those two
  minutes, and in a backup taken during them. Expired rows are removed as requests come.
- The note of a visitor that waits for a member, on a site that holds the notes of its visitors: its
  text, its page, its anchor, the name the visitor typed and the digest of the key of their browser,
  in the table `held_notes` of the database. It goes when a member approves it (it then goes to the
  tracker, as any note) or rejects it, and after 30 days with no answer. The site chooses this in its
  tab « Access », so that nothing a visitor writes reaches the tracker unseen.
- The address and the key of a visitor, for two hours, on a site that limits the notes of a
  visitor in an hour (10 by default). The worker counts the notes of each visitor with no
  account by the digest of the key of their browser and by their address, on that site, over
  windows of one hour, and keeps a window for two. They are rows of the same table `kv`, and the
  digest is never the key. A site that says « No limit » keeps neither.
- The answer to a read, for 15 seconds, in the same table. The read
  cache keeps a page's notes so a burst of visitors costs one call to the store.
- The address a sign-in link or an invitation was sent to, for the time of its limit, in the same
  place, as the key of a count: the worker sends a few messages to one address in a window, and no
  more.
- The extension's sessions, in the PostgreSQL database of `FRUITBACK_DATABASE_URL`.
  Each row holds the
  subject, name and e-mail the operator gave when minting the pairing code, its dates, and a SHA-256
  digest of the code or token, never the token itself. Expired rows are removed when a new code is
  redeemed.
- The extension that a person connects from the console. While it waits, a request
  holds a SHA-256 digest of its id and of its secret, the word both screens show, the short name of
  the browser the extension gave (« Chrome on macOS », 60 characters at most, never the user agent
  and never an address), its dates, and the account that answered it. It is deleted by the first
  request that comes after its 15 minutes. The session it opens is a row of the sessions above, of the
  account and of no workspace, and keeps that short name, so that « My account » can list it with the
  day it was connected and the last time it was used; it goes when its owner ends it there, when the
  account is deleted, or 30 days after it was made.
- The accounts, in the PostgreSQL database of `FRUITBACK_DATABASE_URL` (and nowhere
  else since 0.3.0). For each person: the
  address a provider or a link proved, the name the provider gave or the one they chose in « My
  account » (the notes already in a tracker keep the name they were sent with), and which
  provider signed them in or was linked by them
  with the id it gives them, and the language they read (the browser that opened their first sign-in
  link, or their own choice), which their e-mails are written in. For each workspace: the key of each
  tracker it connected, encrypted, and where each site sends its notes; for each connector, whether
  its tracker refused it and since when, and when its last send arrived (a moment, never what was
  sent); its name, its members and their roles, and the address
  of each site it reviews. No password, and no token of a provider that signs a person in. Deleting a workspace removes its
  members, its sites and the notes that Fruitback keeps for them; the notes already in a tracker stay
  there.
- When the widget was last seen on a site: two dates of each site, in the table `sites`
  (`script_seen_at`, `extension_seen_at`). The worker writes one when the widget reads the pins of a
  page of the site, by the script or by the extension, at most once an hour. No page, no address of
  the visitor, no person, no count of visits: a date per site and per way, which the console shows
  as « Installed » and « Seen on the site 2 h ago ». It goes with its site.
- When the index took the first note of a site: one date of each site, in the table `sites`
  (`first_note_at`), written once, so that the funnel of Fruitback Cloud counts its step « first
  note » once (below). No note, no page and no person. It is written on every worker, and only the
  Cloud sends anything; it goes with its site.
- The views a person keeps in the console: for each view, its name and the filters of the Notes
  screen it opens, the words of a search included, in the table `saved_views`, beside the membership
  of that person in the workspace. No note, no result, and nothing about another person: a view is
  read, renamed and deleted by its person only, and no browser keeps a copy. It goes when they
  delete it, when they leave the workspace or are removed from it, and with the workspace.

- The tables of better-auth, in the same PostgreSQL database. Since 0.2.0 the
  accounts above are in four of them (`user`, `account`, `organization`, `member`): the same things,
  in other tables, and every address there counts as proven. The console signs in with better-auth
  since 0.2.0. The seven hold: for each person, the address, whether it is proven, and the name,
  and no picture; for each sign-in by a provider, which provider and the id it gives the person,
  never its tokens; for each session of the console, the SHA-256 of its token, never
  the token, and its dates. The address and the user agent of the browser are kept with a session
  only when the operator sets `FRUITBACK_AUTH_TRACK_IP=1`; by default the row holds
  neither. Each session keeps a short label of its browser (decision of 2026-10-13):
  a family and a system from a closed list, « Chrome on macOS », read once from the user agent when
  the session opens, so that « My account » can say where the person is signed in. Never the user
  agent itself, no version and no device. A session opened before has none. For each member of a
  workspace, the day they were last seen there: the day of UTC, and no hour, of their last
  call to the console in that workspace or of the last refresh of their extension for it. Only an
  owner or an admin of the workspace reads it, as « Last seen »; it goes when the person leaves. A session goes 7 days after its last day of use, or when it is ended. For a sign-in link
  that waits, the SHA-256 of its token and the address it was sent to; the workspaces, their members, the address each invitation was sent
  to and whether a message of it left. The state of a sign-in with a provider is in a cookie of the browser that started it, not in
  the database.
  A provider that a person links from « My account » waits for their confirmation,
  10 minutes at most: the provider, the id of the provider account, the address the provider gave
  and the id of the session that started the link, in the table `verification`. It goes when the
  person confirms or cancels, or when it expires. Once linked, the account keeps the provider and
  its id, as for a sign-in, and since 0.4.0 the address the provider verified, as another address
  of the account (below). The alert that follows a link goes to the primary address, and names the
  provider account.
- The other addresses of an account, in the table `account_emails`: each address, the
  account, the providers that give it, and whether and when Fruitback proved it, with the day it was
  added. An address that a person adds waits 24 hours at most in the table `verification`: a digest
  of the token of its link, the account and the address. It goes when the link is opened or expires.
  A provider's address follows what the provider gives at each sign-in, and goes when the provider is
  unlinked, unless Fruitback proved it too. The person sees them all in « My account », and takes one
  away there. The deletion of the account deletes them all (the rows go with the account), and
  `forget --email` with any address of an account deletes the notes of every address of that
  account: a note was signed with the primary address of its day. The notes, the tickets and the
  messages of Fruitback carry the primary address only. The worker sends a few links of verification
  to one address in an hour, and keeps that address in the `Kv` for the hour, as the key of a count.

- The sites shared with a guest: for each invitation of a guest, the ids of the sites
  it names; for each guest who accepted one, the ids of those sites, with the workspace, the account
  and the date. Nothing else: the sites themselves are the rows above. A row goes with its site, its
  invitation, its workspace or its account, and when the guest leaves or is removed.

- The files of the notes, in transit, in the PostgreSQL database: a capture of the
  page or of an area, an image or a file that a person joined to a note that goes to a tracker. Each
  with its name, its type as the worker checked it, the workspace and the site of its note, the
  account that sent it, its date and its end. Fruitback keeps no file: it waits there until the
  tracker has it, 7 days at most. Linear takes it with the note, and it leaves the worker at once;
  a REST address reads it by an address of one hour in its delivery, and it leaves the worker one
  hour after that delivery arrived; a file whose note never reaches the tracker leaves at the end of
  its 7 days, and the note goes without it. A note that stays in Fruitback, or goes to GitHub, takes
  no file. Nobody reads a file in Fruitback: no route shows one to a member, a guest or a page.
  Who reads it after is who reads the ticket in the tracker, and the receiver of the REST address.
  Deleting the workspace deletes the files that wait. The table is still named `screenshots`; the
  migration of 0.3.0 deletes no picture of before: each one ends 7 days after the migration, and
  the sweep of the transit removes it then. A note still on its way is delivered with its picture
  until then. The pictures
  of the notes kept in Fruitback, with no tracker, are gone with this version: Fruitback stores no
  image of a note (decision of 2026-10-20), and the address in such a note, `GET /screenshot/<id>`, answers
  nothing any more. A note of before sent again to a site with no tracker goes without its picture,
  and the answer says why (`notTaken: 'no-tracker'`).

- The logo of a workspace, when its owner or an admin sent one: the image as it came,
  its metadata included (a JPEG can say where and when it was taken), in `workspace_logos`. Every
  member of the workspace reads it. It goes when it is removed or replaced, or with its workspace.

- The short name of a workspace, the `acme` of its address in the console, in
  `organization.slug`: read in its name when it is made, changed by its owner or an admin. Every
  member of the workspace reads it, and nobody else. The short names it left are kept 30 days each,
  5 at most, in `workspace_former_slugs`, with the instant each is free again: so that an old link
  still opens the workspace, and opens no other workspace in that time. A row past its 30 days is
  deleted at the next change of a short name on the instance, and every row goes with its workspace.
  A short name says what the name says, nothing more: an owner who names a workspace after a person
  or a client puts that name in its address.

- The notes that wait to be sent to a connected address, in the database of the accounts.
  A note goes from there when it arrives, and 30 days after its last attempt when it never does.

- The fields of a task that the worker keeps, in the table `notes`: the account it is assigned to,
  its priority, its day, its place in its column and when it was archived. The labels of a workspace are in `labels` (a name and a colour), and
  the labels of each task in `note_labels`. Every member who reads the site of a task reads its
  fields, and so does an agent key of that site. The assignee is cleared when the account goes. A label goes with its workspace, or when
  a person removes it. The fields go with their note.

- The defaults of a task of a site, in `sites.task_defaults`, as JSON: the status, the
  account, the priority and the labels that a note which stays in Fruitback arrives with. An owner or
  an admin sets them, and reads them back. The account is an id, never a name or an address: the
  name is read from the members when the console shows it. A person who leaves the workspace is no
  longer given the tasks that arrive after, and the id stays in the column until an owner or an admin
  saves the defaults again. The column goes with its site, and is empty for a site that sets none.

- A task written by hand in the console, or by an agent key that writes (`create_task` of `/mcp`), in
  the table `notes` with the notes of its site: its title and its text as the person or the agent
  wrote them, in the clear, and its author, the account and the name it had then (for an agent, the
  member who made the key). Its row of the index keeps the first 64 characters of the title as its excerpt,
  and the account. It has no page, no element, no picture and no environment of a browser. Every
  member who reads its site reads it, and so does an agent key of that site (`get_note`,
  `notes_as_text` and `list_notes`). It goes when a person deletes it, with its site, and with
  `forget` of the worker by its number or by the name of its author, as a note does.
  A task may also have no site: it belongs to the workspace. Then every member reads it, no guest and
  no agent key does, and it goes with the workspace, not with a site.

### The index of the notes, on a worker with accounts (FRU-237)

A worker with a database keeps **one row for each note it planted for a site of a workspace**,
wherever the note went: Linear, GitHub, a REST endpoint, or its own store. The console counts the notes of a
site from it, and reads the list of the notes from it. The row is written when the note is planted, and its stage is written
again each time a read of the page asks the store; a note planted before the index is written at
the first read of its page, with what that read says.

| Column                       | What it holds                                                                                                                                                                                                                                                                             |
| ---------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `site_id`, `workspace_id`    | The site of the note and its workspace.                                                                                                                                                                                                                                                   |
| `note_id`                    | The id the widget gave the note.                                                                                                                                                                                                                                                          |
| `page_url`                   | The address of the page, as the worker canonicalised it.                                                                                                                                                                                                                                  |
| `excerpt`                    | The first 64 characters of the text, never more, spaces and line breaks made one space, cut between two characters. For a person to tell one note from another.                                                                                                                           |
| `stage`                      | The stage the store last said, and `checked_at` when it said it.                                                                                                                                                                                                                          |
| `channel`                    | `script` or `extension`: whether a session of an extension signed the note. Empty for a note from before the index.                                                                                                                                                                       |
| `author_kind`                | `visitor`, `site` (a token the site signed), `member` (a session of the workspace) or `verified` (a note from before the index whose reporter was verified).                                                                                                                              |
| `author_account_id`          | The account of a member who left the note. Empty for everyone else, and emptied when the account is removed.                                                                                                                                                                              |
| `author_visitor`             | For a note of a visitor, a SHA-256 digest of the key of their browser and of the site. Never the key. For a person the site signed (`author_kind` `site`), a digest of the id the site gave them and of the site, never the id. Empty for everyone else, and for a note sent with no key. |
| `removed_at`                 | When the visitor who left the note deleted it from the page. The note and its row stay, closed, for the team. Empty for every other note.                                                                                                                                                 |
| `place`, `connector_id`      | Where the note went: the worker's own store, or a connector of the workspace.                                                                                                                                                                                                             |
| `reference`, `reference_url` | What the store calls the note (`ACM-151`, `FB-12`) and its address there.                                                                                                                                                                                                                 |
| `created_at`                 | When the worker took the note.                                                                                                                                                                                                                                                            |
| `confirmed`                  | Whether the newest verdict in the replies of the note is « looks fixed », as the last read that saw them said it. Empty until one did. No name, no text.                                                                                                                                  |
| `selector`, `component`      | The element of the note: its selector, shadow hosts included, and the name of its component when the build gave one. Code of the site, no text of the note.                                                                                                                               |

A note of 64 characters or fewer is in the index whole, as its excerpt: that is what « the first
64 characters » means for a short note.

What the index does not keep: the rest of the text, the name or the address a reporter typed,
the rest of the anchor (the text of the element, its attributes, its place on the page), the
environment, the picture, the replies. Those stay where the note went. So a
visitor's typed name is in the tracker and never in the index: the console shows « Visitor ».

It goes with its site and its workspace: removing a site removes its rows at once, with the
notes that Fruitback keeps for the site. `forget` removes the rows of the notes it deletes,
before it deletes them and again after, so a read of their page during the command does not leave
one behind. A note that went to a tracker is not found by an address or a name, since the index
keeps neither: `forget --note <id>`, with the `id` of the note that its issue holds, removes its row,
whatever the store, and the issue is deleted in the tracker. A note deleted in a tracker keeps its row, excerpt included, until its
site goes: the worker is not told of a deletion there, and a read of the page cannot tell a note
that was deleted from one that a tracker did not list. That is the one place where up to 64
characters of a note outlive it; `docs/decisions/worker.md` says how it would be closed.

The console lists these rows: the excerpt, the page, the element, the site, the stage, the dates,
the way the note came, and, for a role that sees the tracker, where it went and its reference. Its
search reads these columns only. The name of an author is the name of a member's account as it is
now, read from the account at each request and not kept in the index; a member who left the
workspace is shown with no name.

The side panel of the extension lists the same rows, for one site
(`GET /session/notes`), to the same people, with fewer columns: no place, no channel and no delivery.
It reads no data the console does not, and keeps none: the panel holds a page of the list while it is
open.

### The administrator of the instance, and what each of their reads leaves (FRU-261)

**Whoever runs a worker reads its database, and needs no console for it.** On the Cloud that is
Sakuga, the operator. What follows is what the console gives the administrator of the instance, and
what it writes each time.

- Who. The first account of the instance, and the accounts that an administrator names:
  `role` of `user` says it.
  On the Cloud it is the account of the operator. Since 0.3.0 the database keeps four more columns
  for each person: `role` (`admin` for the administrator, empty for the others), `banned`,
  `banReason` and `banExpires`. `role` has a route that writes it, and `banned` too since 0.3.0:
  it says that an administrator suspended the account. `banReason` and `banExpires` stay empty.
- What the console shows them, of every workspace: its name and its owners, the name, the address
  and the role of each member, the day each was last seen, the ways each person signs in, the sites
  and who sees them, where each site sends its notes, the label of each connector and whether it
  needs attention, the invitations that wait, and the counts of the notes by stage and of the
  deliveries that did not arrive. Never a key of a connector, a token or a digest.
- The notes of every workspace, the same on the Cloud and in self-hosting:
  - of each note: its workspace and its site, the address of its page, its stage, its date, by which
    way it came, whether its author was a visitor, a member or the site, where it went, its reference
    and its link in the tracker, and its first 64 characters. Never the name of its author;
  - the whole text of a note that Fruitback keeps in its own store: a site that sends nowhere, or
    a receiving address (REST), which keeps the note before it sends it;
  - of a note that went to a tracker (Linear, GitHub), the 64 characters and nothing more. The
    worker does not ask the tracker of a workspace for the rest of a note, or for its replies.
- Each read in a workspace the administrator is not a member of leaves a row in `admin_reads`:
  the workspace, the account and the address of the administrator, which read (`instance`,
  `workspaces`, `workspace`, `users`, `notes` or `actions`) and its moment. The read does not answer when the row cannot
  be written. The owners of the workspace read these rows, and nobody else: no other member, and
  not the administrator. A row goes with its workspace; it keeps the address of the administrator
  after their account goes.
- Each action of an administrator that changes something leaves a row in `admin_actions`:
  the account and the address of the administrator who acted, which action (`admin-named`,
  `admin-removed`, and since 0.3.0 `account-suspended` or `account-restored`), the account and the
  address of the person it touched, the workspace when the action is in one, a detail when the action
  needs one, and its moment. The administrators of the instance read these rows. A suspension or
  a restoration writes one row for each workspace that the person is a member of at that moment, and
  the owners of that workspace read it, with the address of the administrator and of the person,
  beside the reads. A row keeps both addresses after the accounts go, and stays after its workspace
  goes. Nothing deletes a row: it lives as long as the database.
- A suspended workspace has one row in `workspace_suspensions`: its moment, and the
  reason that the administrator wrote, if any, of 200 characters at most. Only the administrators
  of the instance read the reason: a member, a guest or an owner of the workspace reads
  that it is suspended and since when, in `/console/me` and in the refusal of a write, and never why.
  The restoration deletes the row. Each suspension and each restoration also leaves a row in
  `admin_actions` (`workspace-suspended`, `workspace-restored`), with the workspace and the reason in
  its `detail`: the owners of the workspace read who acted and when beside the reads, without the
  reason, and the administrators read the reason too. The reason of a suspension that ended stays
  there, as long as the database. A suspension deletes no note: the
  notes that Fruitback keeps, their replies, the files in transit and the deliveries that wait stay, and a
  restoration serves them again. While it lasts, the widget takes no note on its sites, and no
  delivery goes to its receiving addresses. Its owner can delete the workspace, which deletes all of
  it as for any workspace.
- An administrator of the instance can delete any workspace, after typing its name.
  The deletion is at once and nothing undoes it. It deletes what the deletion by its owner deletes:
  its members, its invitations, its sites, its connectors, the deliveries that wait, and the notes
  that Fruitback kept for its sites with their replies. The accounts of its people stay. The issues
  stay in the tracker of the client: Fruitback only revokes its own access to Linear. The deletion
  leaves one row in `admin_actions` (`workspace-deleted`): the account and the address of the
  administrator, the moment, the id and the name of the workspace, and how many sites, members,
  invitations, connectors and kept notes went. The row stays as long as the database, and the
  administrators of the instance read it; no owner does, as the workspace is gone.
- An administrator of the instance writes in any workspace: the role of a member, a
  member added by the address of their account, a new owner (the owners of before become admins),
  an invitation of an address that has no account, and a new workspace for an account. Each write
  leaves one row in `admin_actions`: the administrator, the moment, the workspace, the address of the
  person and the role given, and for a new owner the addresses of the owners of before. The owners
  of the workspace read these rows beside the reads. An invitation by an administrator is an
  invitation like any other: its address, its role, its end, and its message when the instance sends
  mail. It names the administrator as the one who invites.
- An administrator of the instance can delete an account, after typing its address,
  except one that owns a workspace alone, their own, and the last administrator's. It deletes the
  account, its sessions in the console and in the extension, its ways to sign in, its memberships,
  the invitations it made and the sites shared with it. Its notes stay: their text, in Fruitback
  or in the tracker, and the name the tracker got with them; the console lists them as of a
  « Former member », with no name. `forget` deletes the notes of a person. The deletion leaves one
  row in `admin_actions` (`account-deleted`) for each workspace of the account, with the address of
  the account, and the owners of each workspace read it.
- When an administrator opens « Instance », or a page of the console that shows the banner of a
  release, the worker asks GitHub for the number of the last release of Fruitback, once a day at most. The request is `GET` on the API of GitHub. It
  carries no cookie and nothing of the instance, its people or its notes, but GitHub sees the
  address of the server. `FRUITBACK_NO_UPDATE_CHECK=1` stops it. The worker keeps the answer in its
  memory, and nowhere else. The browser of the administrator keeps the version of a banner that they
  dismissed, in `localStorage`, and nothing else of it.
- The account of a person keeps the appearance they chose in Settings › Appearance, so
  their other browsers show it: the theme, the mode, the tint of the sidebar, the accent, the
  density, the radius and the size of the text, as eight words and numbers of a fixed list. It is a
  preference of display, for their own console: no other person reads it, and it goes with the
  account when the account is deleted. « Reset » erases it from the account.
- Their browser keeps a copy, in `localStorage` under `fruitback.appearance`, with the values of the
  tokens it gives, so the first paint of a page shows it. The console writes the choice of the
  account there at each sign-in and visit, and erases it when the account holds none and at a
  sign-out.
- The answer of a person to the banner of the funnel of Fruitback Cloud, on their account: `granted`
  or `denied`, and when they gave it (the columns `analyticsConsent` and `analyticsConsentAt` of
  `user`). Empty until they answer, and for every account of before. The console writes it when they
  answer or change their choice, and reads both in `GET /console/me` to keep the more recent of the
  account and the browser; the worker reads the answer before a step names them (below). It
  goes with the account.

### The funnel of Fruitback Cloud (FRU-755)

Fruitback Cloud counts the steps of a new team, from its account to its first note, with
**PostHog, in its EU region** (`eu.i.posthog.com`). It is the only service of a third party the
funnel uses. A self-hosted Fruitback sends nothing: the worker sends a step only when
`FRUITBACK_POSTHOG_KEY` is set and the host of `FRUITBACK_PUBLIC_URL` is the host of the Cloud, and a
self-hosted worker with a key says at boot that it sends nothing.

What the worker sends, from its own address, after it answered the request:

| Step                | When                                               | Its one property                              |
| ------------------- | -------------------------------------------------- | --------------------------------------------- |
| `account_created`   | an account is made                                 | `provider`: `email`, `google` or `github`     |
| `workspace_created` | a workspace is made in the console                 | none                                          |
| `site_added`        | a site is added, from the console or the extension | `from`: `console` or `extension`              |
| `widget_first_seen` | the widget reads the pins of a site the first time | `way`: `script` or `extension`, once for each |
| `first_note`        | the first note of a site is taken                  | `channel`: `script` or `extension`            |

- Who a step names is the choice of the person. With `granted` on their account, a step carries
  the id of their account (`distinct_id`) and the id of the workspace (a group of PostHog). Without
  it, or with `denied`, a step carries a random id used once, and asks PostHog for no profile
  (`$process_person_profile: false`): no id of an account, no id of a workspace, nothing to link two
  steps. A step of a site (`widget_first_seen`, `first_note`) is caused by a visitor of the site, and
  takes the choice of the owner of its workspace.
- A choice holds 180 days from the moment it was given, as the cookie of the banner does. An
  « Accept » older than that names nobody: the banner asks again, and until the person answers, a
  step carries a random id, as without the consent.
- Never, whatever the choice: an e-mail, a name, the text of a note, an address of a page or of a
  site, or anything of a visitor. The worker sends from its own address and asks PostHog for no
  place (`$geoip_disable`), so PostHog never sees the address of a person.
- A send never slows or fails a request: it starts after the answer, it waits 2 seconds at most,
  and a failure is one line in the log of the worker. Nothing is queued or sent again.
- A deleted account is deleted in PostHog too, with its events, when the Cloud has the personal
  key of PostHog that can delete persons (`FRUITBACK_POSTHOG_PERSONAL_KEY`). Without that key, the
  events stay in PostHog for the time the project of PostHog keeps them; the ones sent without the
  consent name nobody.
- The key of the project of PostHog is public: `GET /analytics` gives it to a browser of the Cloud,
  and answers `404` elsewhere. No build of the console or of the landing carries it.

#### The banner, and the cookie of the answer (FRU-758)

- The landing, the setup and the console of the Cloud ask first, in a banner: what is measured, by
  whom (PostHog, EU region), and a link to this page. « Refuse » and « Accept » are two buttons of
  the same size and weight, side by side. A self-hosted console shows no banner: its worker answers
  `404` to `GET /analytics`.
- The answer is kept in one cookie of Fruitback, `fruitback_consent`, on `.fruitback.com`, so that
  the landing, the setup and the console share it. It holds `granted` or `denied` and the day of the
  answer (`granted.2026-11-30`), and no identifier. It lasts 180 days; the banner then asks again.
  It is the one cookie written before an answer, and it is written by the answer itself.
- A person signed in to the console also has their answer written on their account (above), with
  the moment they gave it, so that the worker knows it. A click on the banner writes the account.
- The more recent answer wins, between the account and the browser, by the day each was
  given. An answer given on the landing before the sign-in goes to the account with its own day,
  when the account holds none or an older one. An answer of the account of a later day, or of the
  same day, replaces the cookie of the browser, with its own day and what is left of its 180 days: a
  refusal given in another browser is not undone by an older « Accept » of this one. An answer of the
  account older than 180 days counts as none, as its cookie would. « Cookie settings » in « My
  account » shows the answer that won, and its day.
- « Cookie settings », in the foot of the landing and in « My account », opens the banner again.
- Nothing of PostHog runs in the browser before « Accept »: no script, no cookie, no event.

#### The steps of the browser (FRU-756)

- After « Accept », and never before, the console sends one step of its own to PostHog: `setup_opened`,
  when the setup opens (once per tab), with `from`: `landing` when the address of a site came from the
  landing, `direct` otherwise. Its body is the one of the worker: the step, its one property, and an
  id. No page address, no text, nothing of a site.
- The id is random, made at « Accept » and kept in a cookie of Fruitback, `fruitback_funnel_id`, on
  `.fruitback.com`, for 180 days. Once the person is signed in, the console says once that this id is
  their account (`$identify`), so that PostHog links the steps of the browser and of the worker.
- « Refuse », at any time, erases the id, and nothing more is sent.
- No code of PostHog runs in the browser: the console posts the step itself, to the host of PostHog
  alone, which its Content-Security-Policy allows on the Cloud and nowhere else. PostHog sees the
  address of the browser that sends a step; the console asks it to place nobody (`$geoip_disable`).

### What the extension declares to Firefox (FRU-333)

Firefox asks a new extension to declare what it sends out of the browser, and shows that list when
somebody installs it. The extension declares five categories, all required, with the name Mozilla
gives each one:

| Category                    | What the extension sends                                                 |
| --------------------------- | ------------------------------------------------------------------------ |
| `websiteContent`            | the selector, the excerpt of the element text, the page title, a picture |
| `browsingActivity`          | the address of the page of the note                                      |
| `personalCommunications`    | the text of the note                                                     |
| `personallyIdentifyingInfo` | a typed name, or the name and the address of a member in team mode       |
| `authenticationInfo`        | the session of the account that the extension keeps                      |

The list says what the extension can send, not what each note holds: a note with no typed name, for
example, carries no name. It goes to the worker named in the extension, and nowhere else. Because
Firefox shows this list itself only from Firefox 140, the extension asks for Firefox 140 or later.

### What stays in the reporter's browser

Since 0.2.0 an account also holds the language its person reads, taken from the browser that opened their first sign-in link, or chosen by them: the e-mails to that address are written in it.

- `localStorage`, under `fruitback:config` (or the `configKey` the integrator chose): the stages the
  reporter hid, the screenshot switch, and the corner of the dock once the reporter chose one in the
  settings. The reporter's name too, **only if the reporter ticked
  « Remember me in this browser »**. For a member of a team who chose where a note goes, the identifier of that place: an opaque
  value, with no name of the tracker. No e-mail, no note. In extension mode the extension writes `fruitback:config:extension` into the site's
  storage, so a site can see that a reviewer used the extension on it.
- `localStorage`, under `fruitback:visitor:<site>`: the key of this browser for this site,
  32 random bytes. The widget makes it at the first note a visitor sends with no account, and sends
  it with each call to the worker, which keeps only a digest of it in the index. It names nobody:
  it only lets the worker tell this browser's notes from the others, to mark them « You ». It stays
  until the site or the visitor clears the storage of the site. Any script of the page can read it,
  and whoever has it is taken for this browser. A widget that the extension carries makes none. A
  widget that a site mounts with an identity token keeps one too: a token that the worker
  does not take falls back on it.
- `localStorage`, under `fruitback:notify-ask`: the answer to « Want to know when it's fixed? »,
  `yes`, or `no` and its day. Never the address. After « Notify me » the widget asks no more in
  this browser on this site; after « No thanks » it asks again after 30 days.
- `localStorage`, under `fruitback:notes` (or the `key` the integrator chose), only on a site that
  mounts the widget with `notes: localNotes()`: every note sent from this browser, whole,
  with the name typed if any, and its replies, its verdicts, its new text, its stage,
  and the names of its files (never their bytes). Nothing leaves the browser. They stay until the
  site or the reporter clears the storage of the site. Any script of the page can read and change
  them.
- `sessionStorage`, under `fruitback:config:drafts` (or the `configKey` with `:drafts`): the notes a
  reporter chose to keep for later and has not sent yet, each a whole note, with the name
  they typed if any. Only after a click on « Keep for later ». They go when they are sent, and with
  the tab. Any script of the page can read them while they are there.
- `sessionStorage`, under `fruitback:config:typing` (or the `configKey` with `:typing`): the note
  being written, as it is typed, with the address of its page and the anchor of its
  element, so that a reload or a closed composer does not lose it. Twenty at most. It goes when the
  note is sent or kept for later, when the field is emptied, and with the tab. Any script of the page
  can read it, as it can already read the field while somebody types: the widget's Shadow root is
  open.
- The rules of the extension leave the browser only when the reviewer asks. With
  « Keep my rules in the account of this browser » ticked in the options page, the extension copies
  its rules to `storage.sync`, which the vendor of the browser keeps with the reviewer's account
  (Google for Chrome, Mozilla for Firefox) and gives to their other browsers. A rule holds the
  address of a site, or its pattern, the address of its worker, a client id, whether it is on, and
  two things the reviewer or the workspace named: the label of the launch button, when the rule has
  one, and the name of the workspace of a site turned on from a session.
  No session token, no access, no note, and no name or address of a person travel. The box is off by default, and
  turning it off stops the copy; what the account already holds stays there until the rules are
  removed while it is on. That vendor is a recipient you did not have before: say so to a reviewer
  whose staging addresses are confidential.
- The extension keeps its rules and its session tokens in its own storage, which no page can read.
  While a sign-in from the popup waits for the console, it keeps that request there too,
  until it ends or the browser closes; then the address of the console, for « Open the console ». To
  start a sign-in it sends the worker the name of the browser and of its system (« Chrome on
  macOS »), which the console shows to the person who approves. It also keeps the language of the reviewer's account there. That language goes to a page where
  the extension mounts the widget, so the widget speaks it: a site a reviewer turned on can read
  which language their account is set to.
- The console keeps one thing in `sessionStorage`, under `fruitback:connect`, for fifteen minutes at
  most: the id of a request of the extension, while a person signs in with a provider from
  « Connect this browser », so the console goes back to that request after the provider.
  It is read once and forgotten, and the tab forgets it when it closes. No name, no address, no
  token.
- The side panel of the browser, when the reviewer opens it from the popup, reads the
  address of the active tab of its window, the way the popup does: only for a site the extension
  has access to, or after the click on its icon. It keeps nothing, and sends nothing to a worker.
- « Name on my notes », when the reviewer types one in the page of the extension, is
  kept in the extension's own storage and given to the widget the extension mounts on a site in
  extension mode, to fill the name of a note. That page can read it while the widget is mounted. It is
  sent only with a note the reviewer sends, as a name typed in the note is.
- The colour of the note button (« Appearance »), when the reviewer chooses one, is kept in
  the extension's own storage and given to the widget the extension mounts, which paints « Send » in
  it. The page of the site can read it while the widget is mounted. It is sent to no worker.
- An extension installed by hand asks GitHub for the number of the last release, once a
  day at most, when its popup or its page opens: a folder loaded from an archive, Firefox's temporary
  add-on, a build of the sources. The request is `GET` on the API of GitHub, with no cookie, no
  referrer and nothing of the reviewer, but GitHub sees the address it comes from. An extension from
  the Chrome Web Store or addons.mozilla.org, or one an administrator installs by policy, asks
  nothing: the browser updates it. The extension keeps the number and the time of the question in its own storage.
- The widget sets no cookie.

## How long a note is kept

As long as the issue or the row exists, and in Fruitback no longer than its site.

- Linear and GitHub: the retention of your workspace or repository. Closing an issue does not
  delete it.
- PostgreSQL: yours, and the dumps of the database are part of it. A dump kept for a year keeps
  every note for a year. Removing a site deletes the notes that Fruitback keeps for it: their
  text, their replies and the deliveries that wait to send them. Deleting a workspace does the same
  for each of its sites. A site added again gets a new id, and nothing gives it the old notes back.
  The notes already in a tracker stay there.
- The demo site of the landing: an hour, then the worker erases the note by itself.

## Next steps

- [Delete a reporter's notes](privacy/delete-notes.md): list them, read the list, then delete, in the database or in your tracker.
- [A notice you can adapt](privacy/notice.md): a paragraph to put near the widget, or in your own privacy policy.
