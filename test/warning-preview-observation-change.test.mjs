import test from "node:test";
import assert from "node:assert/strict";
import { renderNodes } from "../packages/picker/src/picker-view.ts";
import { refreshWarningPreview } from "../packages/picker/src/warning-preview-observation-change.ts";
import { readLoadRequest } from "../packages/picker/src/belt-view.ts";

const base = {
  requestId: "review-1",
  name: "Starter belt",
  items: [
    {
      id: "guide",
      kind: "skill",
      name: "Guide",
      provider: "Acme",
      trust: "verified",
      tokens: 1200,
    },
  ],
  warning: {
    score: "49.9",
    level: "warning",
    label: "Warning",
    symbol: "!",
    message: "Results may suffer with this much loaded.",
    note: null,
    confirm: "none",
  },
};

function observation(
  requestId,
  display,
  level,
  options = {},
  contextCapacity = null,
) {
  return {
    requestId,
    score: {
      itemCount: 1,
      tokensUsed: 1200,
      contextCapacity: level === null ? null : contextCapacity,
      percentUsed: level === null ? null : (1200 / contextCapacity) * 100,
      rawScore: level === null ? null : Number(display),
      display,
      level,
    },
    options: { estimate: false, personPresent: true, ...options },
  };
}

function shown(result) {
  return `${renderNodes(result.view.body)} ${result.view.announcement}`;
}

test("refreshes warning to strong warning and rejects the earlier confirmation", () => {
  const first = refreshWarningPreview(
    base,
    observation("review-2", "80", "strong-warning", { estimate: true }, 3750),
  );
  const copy = shown(first);

  assert.match(copy, /Strong warning: 80/);
  assert.match(copy, /Hey bro, slow down/);
  assert.match(copy, /Estimate: the agent did not report its context size\./);
  assert.match(copy, /Load anyway/);
  assert.match(first.view.announcement, /80 Strong warning/);
  assert.equal(first.warning.confirm, "click");
  assert.equal(
    readLoadRequest(
      {
        request: ["review-1"],
        item: ["guide"],
        confirmed: ["yes"],
      },
      first.input,
    ).ok,
    false,
  );

  const confirmed = readLoadRequest(
    {
      request: ["review-2"],
      item: ["guide"],
      confirmed: ["yes"],
    },
    first.input,
  );
  assert.deepEqual(confirmed, { ok: true, items: ["guide"] });
});

test("refreshes back to a lower level and removes stale confirmation controls", () => {
  const strong = refreshWarningPreview(
    base,
    observation("review-2", "80", "strong-warning", {}, 3750),
  );
  const lower = refreshWarningPreview(
    strong.input,
    observation("review-3", "24.9", "good", {}, 12550),
  );
  const copy = shown(lower);

  assert.match(copy, /Good: 24\.9/);
  assert.doesNotMatch(copy, /Strong warning|Load anyway|Hey bro/);
  assert.match(lower.view.announcement, /24\.9 Good/);
  assert.equal(lower.warning.confirm, "none");
  assert.equal(
    readLoadRequest(
      { request: ["review-3"], item: ["guide"], confirmed: ["yes"] },
      lower.input,
    ).ok,
    true,
  );
});

test("unknown measurements show the unknown level and latest estimate note", () => {
  const result = refreshWarningPreview(
    base,
    observation("review-2", "unknown", null, { estimate: true }),
  );
  const copy = shown(result);

  assert.match(copy, /\? Unknown: unknown/);
  assert.match(copy, /context size is not known, so there is no score/i);
  assert.match(copy, /Estimate: the agent did not report its context size\./);
  assert.match(result.view.announcement, /unknown Unknown/);
  assert.equal(result.warning.confirm, "none");
});

test("a person leaving changes confirmation to waiting in copy and announcement", () => {
  const result = refreshWarningPreview(
    base,
    observation(
      "review-2",
      "80",
      "strong-warning",
      {
        personPresent: false,
      },
      3750,
    ),
  );
  const copy = shown(result);

  assert.match(copy, /Strong warning: 80/);
  assert.match(copy, /Waiting for a person/);
  assert.doesNotMatch(copy, /Load anyway/);
  assert.match(result.view.announcement, /80 Strong warning/);
  assert.equal(result.warning.confirm, "waiting");
  assert.equal(
    readLoadRequest(
      {
        request: ["review-2"],
        item: ["guide"],
        confirmed: ["yes"],
      },
      result.input,
    ).ok,
    false,
  );
});
