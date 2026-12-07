/**
 * Buzzar (Third Room #211): dynamic resolution scaling. While frames take noticeably longer than the display's
 * refresh interval, the renderer draws at a lower resolution, and goes back up once they're quick again. Each
 * second's average frame time is compared with the refresh interval, estimated from the quicker frames of recent
 * seconds. Off in XR and when you chose a render quality yourself (it's on with Auto).
 *
 * The lowest is half the quality's resolution, but never under 0.75 screen pixels per CSS pixel: on a 1× screen half
 * was a smeared picture (seen in Haven, stuck there while frames were smooth again).
 */
import { getModule } from "../../module/module.common";
import { RenderStats } from "../renderer.common";
import { RenderContext, RendererModule } from "../renderer.render";

const MIN_SCALE = 0.5;
/** The fewest screen pixels per CSS pixel it draws (Low quality's own resolution). */
const MIN_PIXEL_RATIO = 0.75;
/** Frames quicker than this are a catch-up frame after a late one, not the display's refresh. */
const SHORTEST_REFRESH = 1 / 250;
const STEP = 0.1;
/** Slower than this × the refresh interval on average counts as a slow second. */
const SLOW = 1.25;
/** Faster than this × the refresh interval counts as a smooth second. */
const SMOOTH = 1.1;
const SLOW_SECONDS_TO_DROP = 2;
const SMOOTH_SECONDS_TO_RAISE = 4;

let windowStart = 0;
let windowFrames = 0;
let windowTime = 0;
const windowDts: number[] = [];
let refreshInterval = 1 / 60;
let slowSeconds = 0;
let smoothSeconds = 0;

/** Decides the next scale from one second of frames. Exported for tests. */
export function nextResolutionScale(
  scale: number,
  averageDt: number,
  refresh: number,
  counters: { slow: number; smooth: number },
  minScale = MIN_SCALE
): number {
  if (averageDt > refresh * SLOW) {
    counters.slow++;
    counters.smooth = 0;
  } else if (averageDt < refresh * SMOOTH) {
    counters.smooth++;
    counters.slow = 0;
  } else {
    counters.slow = 0;
    counters.smooth = 0;
  }
  if (counters.slow >= SLOW_SECONDS_TO_DROP && scale > minScale) {
    counters.slow = 0;
    return Math.max(minScale, Math.round((scale - STEP) * 100) / 100);
  }
  if (counters.smooth >= SMOOTH_SECONDS_TO_RAISE && scale < 1) {
    counters.smooth = 0;
    return Math.min(1, Math.round((scale + STEP) * 100) / 100);
  }
  return scale;
}

/** The lowest scale for a quality drawing basePixelRatio screen pixels per CSS pixel. Exported for tests. */
export function minResolutionScale(basePixelRatio: number): number {
  return Math.min(1, Math.max(MIN_SCALE, Math.ceil((MIN_PIXEL_RATIO / basePixelRatio) * 100) / 100));
}

/**
 * The display's refresh interval from one second of frame times: the quickest quarter of them, so one catch-up frame
 * (two frames back to back after a late one) doesn't count. It was the single quickest frame, and one short frame made
 * smooth 60 fps look slow, so the resolution dropped to its lowest and stayed there for the best part of a minute.
 * It goes down at once (a faster display) but up by at most 5% a second, so a slow stretch isn't taken for a slower
 * display. Exported for tests.
 */
export function nextRefreshInterval(refresh: number, dts: number[]): number {
  const usable = dts.filter((dt) => dt >= SHORTEST_REFRESH).sort((a, b) => a - b);
  if (usable.length < 4) return refresh;
  const quick = usable[Math.floor(usable.length / 4)];
  return Math.min(quick, refresh * 1.05);
}

export function DynamicResolutionSystem(ctx: RenderContext) {
  const rendererModule = getModule(ctx, RendererModule);
  const pipeline = rendererModule.renderPipeline;
  rendererModule.statsBuffer.f32[RenderStats.resolutionScale] = pipeline.resolutionScale;

  if (!rendererModule.dynamicResolution || rendererModule.renderer.xr.isPresenting) {
    pipeline.setResolutionScale(1);
    return;
  }

  // Ignore stalls (a tab in the background, a world loading): they say nothing about drawing.
  if (ctx.dt <= 0 || ctx.dt > 0.25) return;

  windowFrames++;
  windowTime += ctx.dt;
  windowDts.push(ctx.dt);
  const now = performance.now();
  if (!windowStart) windowStart = now;
  if (now - windowStart < 1000 || windowFrames < 10) return;

  refreshInterval = nextRefreshInterval(refreshInterval, windowDts);
  const counters = { slow: slowSeconds, smooth: smoothSeconds };
  const minScale = minResolutionScale(pipeline.getBasePixelRatio());
  pipeline.setResolutionScale(
    Math.max(
      minScale,
      nextResolutionScale(pipeline.resolutionScale, windowTime / windowFrames, refreshInterval, counters, minScale)
    )
  );
  slowSeconds = counters.slow;
  smoothSeconds = counters.smooth;

  windowStart = now;
  windowFrames = 0;
  windowTime = 0;
  windowDts.length = 0;
}
