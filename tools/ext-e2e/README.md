# ext-e2e

The e2e tool of the extensions (FRU-740). The decisions and the measures are in
[docs/decisions/dev-loop.md](../../docs/decisions/dev-loop.md#the-e2e-tool-of-the-extensions-fru-740).

For now it holds the spikes of step 1 only: what each browser lets a test drive, measured with a probe
extension that knows nothing of Fruitback.

```bash
pnpm install
node tools/ext-e2e/spikes/chromium.ts <output folder> [port]   # the Chromium of @playwright/test
node tools/ext-e2e/spikes/firefox.ts <output folder> [port]    # the Firefox of @playwright/test, over BiDi
```

Each measure prints one line of JSON, and the captures go to the output folder. The page of the
probe is served on `port` (47431 by default) and Firefox's BiDi on `port + 1`. Nothing here runs in
CI: these are measures, not tests. The probe writes its `manifest.json` at run time, in a temporary
folder, so the repository holds no manifest for it.

To measure the Chromium of CI itself, run the spike in the image of the job `e2e-shard`:

```bash
docker run --rm --init --ipc=host -v "$PWD":/w:ro -v "$PWD/out":/out -w /w \
  mcr.microsoft.com/playwright:v1.64.1-noble node tools/ext-e2e/spikes/chromium.ts /out
```
