/**
 * Buzzar as a Matrix widget: a page another Matrix client (Haven, Element…) shows in a frame. Buzzar stays a Matrix
 * client with a sign-in of its own; the host only says who its user is, so there's little left to type:
 *
 *   https://buzzar.example/?widget=1&user=$matrix_user_id&hs=$org.matrix.msc4039.matrix_base_url
 *
 * It needs no room, and asks the host for no permissions. Anyone can frame Buzzar with any values, so these are only
 * suggestions: the user still signs in, on their homeserver's own page.
 */

export interface WidgetParams {
  /** The host's user, if it said. */
  userId?: string;
  /** Their homeserver's client API address, if the host said. */
  homeserver?: string;
  /** Draw on the main thread: some hosts' web views (Android's) stop drawing from a worker. */
  renderMain?: boolean;
}

const STORAGE_KEY = "buzzar_widget";

/** Reads the widget parameters of a page address, or undefined when it isn't a widget's. */
export function parseWidgetParams(search: string): WidgetParams | undefined {
  const params = new URLSearchParams(search);
  if (params.get("widget") !== "1") return undefined;
  const user = params.get("user") ?? "";
  const hs = params.get("hs") ?? "";
  return {
    // A host that doesn't know a placeholder leaves it as it is ("$matrix_user_id").
    userId: /^@[^:\s]*:\S+$/.test(user) ? user : undefined,
    homeserver: /^https:\/\/[^\s/?#]+/.test(hs) ? hs.replace(/\/+$/, "") : undefined,
    renderMain: params.has("renderMain") || undefined,
  };
}

function inFrame() {
  return window.parent !== window;
}

function read(): WidgetParams | undefined {
  if (!inFrame()) return undefined;
  const params = parseWidgetParams(window.location.search);
  try {
    // In-app navigation drops the address's parameters; a reload after it still needs them.
    if (params) sessionStorage.setItem(STORAGE_KEY, JSON.stringify(params));
    else return JSON.parse(sessionStorage.getItem(STORAGE_KEY) ?? "null") ?? undefined;
  } catch {
    // storage unavailable
  }
  return params;
}

let current: { params?: WidgetParams } | undefined;

/** How the host started Buzzar, or undefined when it isn't a widget. */
export function widgetParams(): WidgetParams | undefined {
  current ??= { params: read() };
  return current.params;
}

interface WidgetRequest {
  api: "toWidget";
  requestId: string;
  widgetId: string;
  action: string;
  data: Record<string, unknown>;
  response?: unknown;
}

const API_VERSIONS = ["0.0.1", "0.0.2"];

/** What Buzzar answers the host's request with. */
export function widgetResponse(action: string): Record<string, unknown> {
  if (action === "capabilities") return { capabilities: [] };
  if (action === "supported_api_versions") return { supported_versions: API_VERSIONS };
  const acknowledged = ["notify_capabilities", "visibility", "theme_change", "language_change", "widget_config"];
  if (acknowledged.includes(action)) return {};
  return { error: { message: "Unknown or unsupported action" } };
}

/** Answers the host's widget API requests, so it counts Buzzar as loaded. */
export function startWidgetApi() {
  if (!widgetParams()) return;
  window.addEventListener("message", (event) => {
    if (event.source !== window.parent) return;
    const request = event.data as WidgetRequest | undefined;
    if (request?.api !== "toWidget" || !request.requestId || !request.action || request.response) return;
    // Desktop apps' own origins can't all be named as a target. Nothing in the answers is private.
    window.parent.postMessage({ ...request, response: widgetResponse(request.action) }, "*");
  });
}
