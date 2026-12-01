// The banner of the cookies of Fruitback Cloud, on the landing (FRU-758). The console has the same
// banner (`apps/console/app/consent.ts`), and both write the same cookie, `fruitback_consent`, on
// `.fruitback.com`: `consent-landing.test.ts` of the console holds the two to one format.
//
// - The banner shows only when the worker of the Cloud answers `GET /analytics`, and only while this
//   browser holds no answer. A page with no script shows no banner and loads nothing.
// - « Refuse » and « Accept » are the same button, side by side: refusing is as easy as accepting.
// - « Cookie settings » in the footer opens it again. It shows on the Cloud only.
// - Nothing of PostHog runs here before « Accept »: no script, no cookie, no event.
(() => {
  const NAME = 'fruitback_consent';
  const DAYS = 180;
  const script = document.currentScript;
  const api = (script && script.dataset.api) || 'https://api.fruitback.com';

  /** The answer this browser holds, `{ consent, day }`, or `undefined`. */
  const read = (cookies) => {
    for (const part of cookies.split(';')) {
      const [name, ...value] = part.trim().split('=');
      if (name !== NAME) continue;
      const found = /^(granted|denied)\.(\d{4}-\d{2}-\d{2})$/.exec(value.join('='));
      if (found) return { consent: found[1], day: found[2] };
    }

    return undefined;
  };

  /** The line that writes an answer in `document.cookie`, for a page at `place`. */
  const line = (consent, now, place) => {
    const host = place.hostname;
    const shared = host === 'fruitback.com' || host.endsWith('.fruitback.com');

    return [
      `${NAME}=${consent}.${now.toISOString().slice(0, 10)}`,
      `Max-Age=${DAYS * 86400}`,
      'Path=/',
      'SameSite=Lax',
      ...(shared ? ['Domain=.fruitback.com'] : []),
      ...(place.protocol === 'https:' ? ['Secure'] : []),
    ].join('; ');
  };

  /**
   * The id of the funnel (FRU-756), the cookie `apps/console/app/funnel.ts` writes: made at « Accept »,
   * erased at « Refuse », and nothing else. The landing sends no step: the setup sends the first.
   */
  const ID = 'fruitback_funnel_id';
  const idLine = (id, place) => {
    const host = place.hostname;
    const shared = host === 'fruitback.com' || host.endsWith('.fruitback.com');

    return [
      `${ID}=${id === undefined ? '' : id}`,
      `Max-Age=${id === undefined ? 0 : DAYS * 86400}`,
      'Path=/',
      'SameSite=Lax',
      ...(shared ? ['Domain=.fruitback.com'] : []),
      ...(place.protocol === 'https:' ? ['Secure'] : []),
    ].join('; ');
  };
  const hasId = (cookies) => cookies.split(';').some((part) => part.trim().startsWith(`${ID}=`));

  window.fruitbackConsent = { read, line, idLine };
  if (typeof document.createElement !== 'function') return;

  let asked;
  /** Whether the worker of the Cloud asks for the consent: once per page, with no cookie. */
  const target = () => {
    asked =
      asked ||
      fetch(`${api}/analytics`, { credentials: 'omit' })
        // A body that is not read keeps the request open in Chromium: the body of a refusal is cancelled.
        .then((answer) => (answer.ok ? answer.json() : answer.body && answer.body.cancel().then(() => undefined)))
        .then((body) => (body && typeof body.key === 'string' && typeof body.host === 'string' ? body : undefined))
        .catch(() => undefined);

    return asked;
  };

  let banner;
  const close = () => {
    if (banner) banner.remove();
    banner = undefined;
  };
  const choose = (consent) => {
    document.cookie = line(consent, new Date(), window.location);
    if (consent === 'granted' && !hasId(document.cookie))
      document.cookie = idLine(crypto.randomUUID(), window.location);
    if (consent === 'denied' && hasId(document.cookie)) document.cookie = idLine(undefined, window.location);
    close();
    document.dispatchEvent(new CustomEvent('fruitback:consent', { detail: { consent } }));
  };
  const choice = (label, consent) => {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'button button-outline button-small';
    button.textContent = label;
    button.addEventListener('click', () => choose(consent));

    return button;
  };
  const open = () => {
    if (banner) return;
    banner = document.createElement('section');
    banner.className = 'consent';
    banner.setAttribute('aria-labelledby', 'consent-title');
    const title = document.createElement('h2');
    title.id = 'consent-title';
    title.textContent = 'Cookies on Fruitback Cloud';
    const text = document.createElement('p');
    text.textContent =
      'With your consent, Fruitback Cloud measures how teams get started, from the account to the first note, with PostHog in the EU. Nothing is loaded and no cookie of PostHog is set until you accept. Your notes, your pages and your visitors are never measured. ';
    const more = document.createElement('a');
    more.href = '/privacy.html#the-funnel-of-fruitback-cloud-fru-755';
    more.textContent = 'What is measured';
    text.append(more);
    const choices = document.createElement('div');
    choices.className = 'consent-choices';
    choices.append(choice('Refuse', 'denied'), choice('Accept', 'granted'));
    banner.append(title, text, choices);
    document.body.append(banner);
  };

  const start = () => {
    void target().then((found) => {
      if (!found) return;
      for (const settings of document.querySelectorAll('[data-consent-settings]')) {
        settings.hidden = false;
        settings.addEventListener('click', open);
      }
      if (!read(document.cookie)) open();
    });
  };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start);
  else start();
})();
