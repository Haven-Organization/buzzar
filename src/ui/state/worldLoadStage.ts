import { atom } from "jotai";

/**
 * Buzzar: what a world load is doing after (and during) the download, so the loading card can say so instead of
 * sitting on "100%". Set by useWorldLoader.
 * - download: fetching the scene (and its script)
 * - build: the download is done (or in flight); the engine is building the world from it
 * - join: the world is built; still joining its call
 * - enter: spawning your avatar
 * - graphics: compiling the world's shaders before showing it (capped at SHADER_WAIT_MS)
 */
export type WorldLoadStage = "download" | "build" | "join" | "enter" | "graphics";

export const worldLoadStageAtom = atom<{ stage: WorldLoadStage; since: number }>({ stage: "download", since: 0 });

/** The scene being loaded, as an mxc:// URI (for Haven's progress reports on relayed downloads). */
export const worldLoadSceneAtom = atom<string | undefined>(undefined);

/** The longest the loader waits for shaders (waitForShadersSettled's cap). */
export const SHADER_WAIT_MS = 8000;

/** Each step's share of the bar, in percent: [start, end]. Downloading is most of the wait on a slow connection. */
const BANDS: Record<WorldLoadStage, [number, number]> = {
  download: [0, 70],
  build: [70, 80],
  join: [80, 85],
  enter: [85, 90],
  graphics: [90, 100],
};

/** Approaches 1 without reaching it: progress for a step whose length isn't known. */
const creep = (elapsedMs: number, tauMs: number) => 1 - Math.exp(-Math.max(0, elapsedMs) / tauMs);

/**
 * The whole load's progress, 0–100.
 * @param downloaded the download's fraction 0–1, or undefined when its size isn't known
 * @param elapsedMs time spent in the current step
 */
export function worldLoadPercent(stage: WorldLoadStage, downloaded: number | undefined, elapsedMs: number): number {
  const [start, end] = BANDS[stage];
  let fraction: number;
  if (stage === "download") {
    fraction = downloaded === undefined ? creep(elapsedMs, 15000) * 0.9 : Math.min(1, Math.max(0, downloaded));
  } else if (stage === "graphics") {
    fraction = Math.min(1, elapsedMs / SHADER_WAIT_MS);
  } else {
    fraction = creep(elapsedMs, 3000) * 0.9;
  }
  return Math.floor(start + (end - start) * fraction);
}
