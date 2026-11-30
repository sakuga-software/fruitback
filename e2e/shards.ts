import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

/**
 * The spec files of one part of the E2E suite on CI, chosen by their duration (FRU-268).
 *
 * `--shard` of Playwright cuts the suite by the count of tests. The tests of the extension are few
 * and slow, so the part that got them took twice the time of another one: 1335, 665 and 967 s of
 * tests on run 40720268982. The parts are chosen here from `durations.json`, the seconds that each
 * file took on CI, so that each part ends at about the same time.
 *
 * A part runs its files on `workers` workers. Playwright gives each worker the next file in the
 * order of the paths, and a file stays on one worker. The time of a part is the time of its busiest
 * worker in that order, and each file goes, longest first, to the part where that time grows least.
 *
 * WARNING: this is a model. A file takes longer on a runner that runs heavier files beside it, and
 * one runner is slower than another. The first run of these parts took 6.0, 4.1 and 5.8 min of tests
 * for 4.9 min each in the model (run 40729487712). Write `durations.json` again from recent runs
 * when one part stays the longest over several runs.
 *
 * A spec file that is not in `durations.json` counts as the mean of the files that are, but the
 * suite refuses one (`unmeasured`): a pull request that adds a spec writes its seconds too, measured
 * on CI or from a spec of the same kind. Seven specs came in without theirs, counted as 0 by the test
 * of the balance, and the next new spec turned it red (FRU-743). Every spec file of the folder is in
 * exactly one part, whatever the file holds. `pnpm e2e:durations` writes the file again from the log
 * of a run (`tools/ci/e2e-durations.ts`).
 */

export const SPEC = /\.spec\.ts$/;

/**
 * The workers of a part on CI. The parts are cut for this count wherever they are computed, so
 * `E2E_SHARD=2/3` on a machine runs the files of the second part of CI, on any count of workers.
 */
export const CI_WORKERS = 4;

/** The time of a part: its files, in the order of their paths, each on the first free worker. */
export function partSeconds(files: readonly string[], seconds: (file: string) => number, workers: number): number {
  const busy: number[] = Array.from({ length: workers }, () => 0);
  for (const file of files.toSorted()) {
    const free = busy.indexOf(Math.min(...busy));
    busy[free] = (busy[free] ?? 0) + seconds(file);
  }

  return Math.max(...busy);
}

/**
 * The files of `files` that `durations` does not measure: no seconds, or seconds that are not a
 * positive number. No run takes 0 s, so a 0 is a file counted as free, the miscount this guards
 * against. The suite requires none (`ci-e2e-shards.test.ts`), so a new spec brings its seconds with it.
 */
export function unmeasured(files: readonly string[], durations: Readonly<Record<string, number>>): string[] {
  return files.filter((file) => !measured(durations[file])).toSorted();
}

/** Seconds that a run measured: a finite number above 0. The guard and the model read them alike. */
function measured(seconds: number | undefined): seconds is number {
  return seconds !== undefined && Number.isFinite(seconds) && seconds > 0;
}

/**
 * The seconds of a file in the model: its duration, or the mean of the files of `files` that have one.
 * A file that no run measured still takes time on CI: counting it as 0 makes its part look short.
 */
export function modelSeconds(
  files: readonly string[],
  durations: Readonly<Record<string, number>>,
): (file: string) => number {
  const known = files.map((file) => durations[file]).filter(measured);
  const mean = known.length === 0 ? 1 : known.reduce((sum, each) => sum + each, 0) / known.length;

  // A 0, a negative or a NaN counts as the mean, as `unmeasured` names it: never as a free file.
  return (file) => {
    const seconds = durations[file];

    return measured(seconds) ? seconds : mean;
  };
}

/** `files` in `parts` parts, by their `durations` in seconds. The files of each part are sorted. */
export function partsOf(
  files: readonly string[],
  durations: Readonly<Record<string, number>>,
  parts: number,
  workers: number,
): string[][] {
  const seconds = modelSeconds(files, durations);
  const total = (part: readonly string[]): number => part.reduce((sum, file) => sum + seconds(file), 0);

  const out: string[][] = Array.from({ length: parts }, () => []);
  // The name breaks a tie, so every job of the matrix computes the same parts.
  const longestFirst = files.toSorted((a, b) => seconds(b) - seconds(a) || a.localeCompare(b));
  for (const file of longestFirst) {
    let best = 0;
    let bestKey: [number, number] | undefined;
    out.forEach((part, index) => {
      const key: [number, number] = [partSeconds([...part, file], seconds, workers), total(part)];
      if (bestKey === undefined || key[0] < bestKey[0] || (key[0] === bestKey[0] && key[1] < bestKey[1])) {
        best = index;
        bestKey = key;
      }
    });
    out[best]?.push(file);
  }

  return out.map((part) => part.toSorted());
}

/** `2/3` → `{ index: 2, total: 3 }`. Throws on anything else: a part that runs nothing proves nothing. */
export function shardOf(value: string): { index: number; total: number } {
  const match = /^(\d+)\/(\d+)$/.exec(value);
  const index = Number(match?.[1]);
  const total = Number(match?.[2]);
  if (match === null || index < 1 || total < 1 || index > total) {
    throw new Error(`E2E_SHARD is « ${value} », not « <part>/<parts> » with 1 <= part <= parts`);
  }

  return { index, total };
}

/** The spec files of the part `value` (`2/3`) of `dir`, as names in that folder. */
export function filesOfShard(value: string, dir: string, workers = CI_WORKERS): string[] {
  const { index, total } = shardOf(value);
  const files = readdirSync(dir).filter((name) => SPEC.test(name));
  const durations = JSON.parse(readFileSync(join(dir, 'durations.json'), 'utf8')) as Record<string, number>;

  return partsOf(files, durations, total, workers)[index - 1] ?? [];
}
