import test from "node:test";
import assert from "node:assert/strict";
import { pinnedInstructions } from "../packages/server/src/pinned-load.ts";

const skill = (name) => ({ kind: "skill", name, shown: name });
const tool = (server, name) => ({
  kind: "tool",
  server,
  name,
  shown: `${server}/${name}`,
});

const sharedPins = {
  loaded: [
    {
      belt: "first",
      items: [skill("shared"), skill("first-only"), tool("alpha", "read")],
    },
    {
      belt: "second",
      items: [skill("shared"), skill("second-only"), tool("alpha", "read")],
    },
  ],
  notLoaded: [
    { belt: "failed-pin", status: "failed", reason: "private detail" },
  ],
};

test("normal mode deduplicates shared skills and hidden tool identities", () => {
  const text = pinnedInstructions("Base.", sharedPins);

  assert.equal(
    text,
    "Base. Already loaded: shared, first-only, second-only. Pinned tools; definitions unavailable in normal mode: alpha/read. Not loaded: failed-pin (failed).",
  );
  assert.doesNotMatch(text, /private detail/);
});

test("lookup mode deduplicates shared tools but keeps same names on different servers", () => {
  const result = {
    loaded: [
      { belt: "one", items: [tool("alpha", "read"), tool("beta", "read")] },
      { belt: "two", items: [tool("alpha", "read")] },
    ],
    notLoaded: [],
  };

  assert.equal(
    pinnedInstructions("Base.", result, 250, true),
    "Base. Already loaded: alpha/read, beta/read.",
  );
});

test("omitted count uses distinct entries so a later unique skill fits", () => {
  const result = {
    loaded: [
      { belt: "one", items: [skill("shared"), skill("shared")] },
      { belt: "two", items: [skill("shared"), skill("later-unique")] },
    ],
    notLoaded: [],
  };
  const text = pinnedInstructions("Base.", result, 83);

  assert.equal(text, "Base. Already loaded: shared, later-unique.");
  assert.ok(text.length <= 83);
});
