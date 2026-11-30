import { expect, test } from "vitest";

import { ScriptPeers } from "./scriptPeers";

test("a player the script was never told of isn't said to leave", () => {
  expect(new ScriptPeers().exit(1)).toBe(false);
});

test("each player is told of once, until they leave", () => {
  const peers = new ScriptPeers();
  expect(peers.enter(1)).toBe(true);
  expect(peers.enter(1)).toBe(false);
  expect(peers.enter(2)).toBe(true);
  expect(peers.exit(1)).toBe(true);
  expect(peers.exit(1)).toBe(false);
  expect(peers.enter(1)).toBe(true);
});
