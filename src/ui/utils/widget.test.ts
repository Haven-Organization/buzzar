import { describe, expect, test } from "vitest";

import { parseWidgetParams, widgetResponse } from "./widget";

describe("parseWidgetParams", () => {
  test("not a widget", () => {
    expect(parseWidgetParams("")).toBeUndefined();
    expect(parseWidgetParams("?user=@a:example.org")).toBeUndefined();
  });

  test("user and homeserver, with no room", () => {
    expect(
      parseWidgetParams("?widget=1&user=%40a%3Aexample.org&hs=https%3A%2F%2Fmatrix.example.org%2F&matrix_room_id=")
    ).toEqual({ userId: "@a:example.org", homeserver: "https://matrix.example.org" });
  });

  test("placeholders the host didn't fill in, and addresses that aren't https, are left out", () => {
    const search = "?widget=1&user=$matrix_user_id&hs=$org.matrix.msc4039.matrix_base_url";
    expect(parseWidgetParams(search)).toEqual({ userId: undefined, homeserver: undefined });
    expect(parseWidgetParams("?widget=1&hs=javascript:alert(1)")?.homeserver).toBeUndefined();
    expect(parseWidgetParams("?widget=1&hs=http://example.org")?.homeserver).toBeUndefined();
  });
});

describe("renderMain", () => {
  test("kept with the other parameters, as the redirect to the sign-in drops the address's", () => {
    expect(parseWidgetParams("?widget=1&renderMain=1")?.renderMain).toBe(true);
    expect(parseWidgetParams("?widget=1&renderMain")?.renderMain).toBe(true);
    expect(parseWidgetParams("?widget=1")?.renderMain).toBeUndefined();
  });
});

describe("widgetResponse", () => {
  test("asks for no permissions", () => {
    expect(widgetResponse("capabilities")).toEqual({ capabilities: [] });
  });

  test("acknowledges notices and refuses what it doesn't know", () => {
    expect(widgetResponse("notify_capabilities")).toEqual({});
    expect(widgetResponse("theme_change")).toEqual({});
    expect(widgetResponse("screenshot")).toHaveProperty("error");
  });
});
