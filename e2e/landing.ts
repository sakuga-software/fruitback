import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { BrowserContext } from '@playwright/test';

/**
 * The landing of fruitback.com and its page /demo/, as GitHub Pages renders them, for a spec (FRU-645).
 *
 * Jekyll is not a dependency of this repository. The two files use a handful of Liquid tags, and this
 * renders exactly those: `relative_url` of a path and the values of `site`. Anything else of Liquid
 * fails the render, so a new tag in the files fails the spec instead of reaching the browser as text.
 */

/** What `demo` of `docs/_config.yml` says, as a spec chooses it. */
export type DemoConfig = { script: string };

/** A file of `docs/`, rendered with `demo`. From the root of the repository, where Playwright runs. */
export function renderDocsPage(path: string, demo: DemoConfig): string {
  const source = readFileSync(`docs/${path}`, 'utf8').replace(/^---\n[\s\S]*?\n---\n/, '');
  const values: Record<string, string> = {
    'site.description': 'Visual feedback on a live site, delivered to your tracker.',
    'site.demo.script': demo.script,
    content: '',
  };
  const rendered = source
    .replaceAll(/\{\{ '([^']+)' \| relative_url \}\}/g, (_, url: string) => url)
    .replaceAll(/\{\{ ([a-z.]+) \}\}/g, (tag: string, name: string) => {
      const value = values[name];
      if (value === undefined) throw new Error(`landing.ts renders no ${tag}`);

      return value;
    });
  const left = /\{[{%][\s\S]*?[%}]\}/.exec(rendered);
  if (left !== null) throw new Error(`landing.ts renders no ${left[0]}`);

  return rendered;
}

const TYPES: Record<string, string> = {
  css: 'text/css',
  svg: 'image/svg+xml',
  webp: 'image/webp',
  png: 'image/png',
  js: 'text/javascript',
};

/**
 * The landing, served on this machine on a port of its own: `/`, `/demo/`, the files of `docs/assets/`,
 * and the script of the widget at `/fruitback.iife.js`, as the console serves it.
 *
 * A server and not `page.route`: the page and its frame come from one origin, as on GitHub Pages, so
 * the spec counts each request that leaves it as the browser sends it.
 */
export async function serveLanding(demo: DemoConfig): Promise<{ origin: string; close: () => Promise<void> }> {
  const widget = readFileSync('packages/widget/dist/fruitback.iife.js', 'utf8');
  const server = createServer((request, response) => {
    const path = new URL(request.url ?? '/', 'http://localhost').pathname;
    const answer = (type: string, body: string | Buffer) => response.writeHead(200, { 'Content-Type': type }).end(body);
    try {
      if (path === '/') return answer('text/html', renderDocsPage('_layouts/landing.html', demo));
      if (path === '/demo/') return answer('text/html', renderDocsPage('demo/index.html', demo));
      if (path === '/fruitback.iife.js') return answer('text/javascript', widget);
      if (/^\/assets\/[a-z0-9-]+\.[a-z]+$/.test(path)) {
        const type = TYPES[path.split('.').at(-1) ?? ''];
        if (type !== undefined) return answer(type, readFileSync(`docs${path}`));
      }
    } catch (error) {
      return response.writeHead(500, { 'Content-Type': 'text/plain' }).end(String(error));
    }

    return response.writeHead(404).end();
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;

  return {
    origin: `http://localhost:${port}`,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

/**
 * The worker of the Cloud that the landing names (`consent.js` asks it for `/analytics`), answered
 * `404` here: a spec reaches no server of the Cloud, and the banner of the cookies stays away.
 */
export async function withoutCloud(context: BrowserContext): Promise<void> {
  await context.route('https://api.fruitback.com/**', (route) =>
    route.fulfill({ status: 404, headers: { 'Access-Control-Allow-Origin': '*' }, body: '' }),
  );
}
