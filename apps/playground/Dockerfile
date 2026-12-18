# syntax=docker/dockerfile:1

# The public demonstration (FRU-79, FRU-777): the playground, built in development mode and served by
# `react-router-serve`, as the E2E suite serves it (FRU-488). No server of Vite, and no socket of it.
#
# Build context is the REPO ROOT, like the worker's. In Dokploy: Dockerfile path
# `apps/playground/Dockerfile`, build context `.`, port 5177.
#
# **Development mode on purpose.** A note carries the React component and the source file of the
# element, and both come from metadata that only a development build of React keeps. Measured on a
# production build of this app: the component is `bound qi` and the file is a chunk of the bundle.
# `e2e/capture.spec.ts` checks `Button` and `site.tsx` on this build. The client source maps let
# react-grab read the file and the line from the bundle.
#
# The image holds nothing but this public repository: no secret, and no volume.
# The digest is Node 26.15.1, the fix for CVE-2026-143945 (SEC-58).
FROM node:26-alpine@sha256:5f34ae846dc28d3666d2929d94301a3cf79ca946c36f467525ee869dfb171e33 AS build

COPY --from=ghcr.io/pnpm/pnpm:12.15.0-alpine@sha256:f164ca19f7736a0994dae195b81756cd969542a93ef692f5ab466759d06c1da9 /opt/pnpm /opt/pnpm
RUN ln -s /opt/pnpm/pnpm /usr/local/bin/pnpm

# Vite writes its cache and React Router its typegen under the app, so `node` owns the tree. The
# files are copied as `node`: a `chown` after the copy would store every file a second time.
RUN mkdir /repo && chown node:node /repo
WORKDIR /repo
USER node

# Manifests first: this layer only busts when a dependency changes.
COPY --chown=node:node pnpm-lock.yaml pnpm-workspace.yaml package.json ./
COPY --chown=node:node packages/shared/package.json packages/shared/
COPY --chown=node:node packages/widget/package.json packages/widget/
COPY --chown=node:node apps/playground/package.json apps/playground/
RUN pnpm install --frozen-lockfile --filter @fruitback/playground...

COPY --chown=node:node packages/shared packages/shared
COPY --chown=node:node packages/widget packages/widget
COPY --chown=node:node apps/playground apps/playground

# Vite writes these into the bundle: the build is the demonstration's, so its values are the defaults.
# Both are public.
ARG VITE_FRUITBACK_WORKER=https://api.demo.fruitback.com
ARG VITE_FRUITBACK_DEMO_NOTICE="Public demo. Notes are erased every night."
RUN cd apps/playground \
  && NODE_ENV=development VITE_FRUITBACK_WORKER="$VITE_FRUITBACK_WORKER" VITE_FRUITBACK_DEMO_NOTICE="$VITE_FRUITBACK_DEMO_NOTICE" \
    node_modules/.bin/react-router build --mode development --minify false --sourcemapClient

# The run stage has no pnpm, npm or npx: the server starts from the binary of the app.
FROM node:26-alpine@sha256:5f34ae846dc28d3666d2929d94301a3cf79ca946c36f467525ee869dfb171e33 AS runtime

RUN apk upgrade --no-cache \
  && rm -rf /usr/local/lib/node_modules/npm /usr/local/bin/npm /usr/local/bin/npx
COPY --from=build --chown=node:node /repo /repo
WORKDIR /repo/apps/playground
USER node

EXPOSE 5177

# The server renders with the development build of React, as the client does: `playwright.config.ts`
# serves the same build with the same `NODE_ENV`.
ENV NODE_ENV=development PORT=5177

HEALTHCHECK --interval=15s --timeout=5s --start-period=20s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:5177/').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

CMD ["node_modules/.bin/react-router-serve", "./build/server/index.js"]
