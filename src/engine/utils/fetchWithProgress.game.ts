import { GameContext } from "../GameTypes";
import { Thread } from "../module/module.common";

export const FetchProgressMessageType = "fetch-progress-message";

export interface FetchProgressMessage {
  type: typeof FetchProgressMessageType;
  /** Buzzar: done is set once the whole file has arrived (the only end signal when the size isn't known). */
  status: { loaded: number; total: number; done?: boolean };
}

function reportStatus(ctx: GameContext, status: FetchProgressMessage["status"]) {
  ctx.sendMessage<FetchProgressMessage>(Thread.Main, {
    type: FetchProgressMessageType,
    status,
  });
}

/**
 * @param onProgress Buzzar: report progress to this callback instead of the world loading screen (e.g. for
 *   avatar downloads, which have their own in-world progress bar).
 */
export async function fetchWithProgress(
  ctx: GameContext,
  url: string,
  options?: RequestInit,
  onProgress?: (loaded: number, total: number) => void
): Promise<Response> {
  const status: FetchProgressMessage["status"] = { loaded: 0, total: 0 };
  const report = (s: FetchProgressMessage["status"]) =>
    onProgress ? onProgress(s.loaded, s.total) : reportStatus(ctx, s);

  const response = await fetch(url, options);
  const contentLength = response.headers.get("content-length");
  const total = parseInt(contentLength || "0", 10);

  status.total = total;
  report(status);

  let loaded = 0;

  const res = new Response(
    new ReadableStream({
      async start(controller) {
        const reader = response.body?.getReader();
        if (reader)
          for (;;) {
            const { done, value } = await reader.read();
            if (done) break;
            loaded += value.byteLength;
            status.loaded = loaded;
            report(status);
            controller.enqueue(value);
          }
        if (!onProgress) reportStatus(ctx, { ...status, done: true });
        controller.close();
      },
    }),
    // Buzzar: keep the real status so callers can tell a failed download (4xx/5xx) from a file.
    { status: response.status, statusText: response.statusText, headers: response.headers }
  );

  return res;
}
