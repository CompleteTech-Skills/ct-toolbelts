import assert from "node:assert/strict";
import test from "node:test";
import { unloadControlId } from "../packages/picker/src/loaded-items.ts";
import {
  renderPage,
  renderUpdate,
} from "../packages/picker/src/picker-view.ts";
import { previewUnloadNextLevel } from "../packages/picker/src/unload-next-level-preview.ts";

const makeWarning = (score, level, label, symbol = "!") => ({
  score,
  level,
  label,
  symbol,
  message:
    level === "warning"
      ? "Results may suffer with this much loaded."
      : level === "slow-down" || level === "strong-warning"
        ? "Hey bro, slow down. This may not perform as well as you think."
        : null,
  note: null,
  confirm: level === "strong-warning" ? "click" : "none",
});

const makeRow = (id, kind, name, tokens) => ({ id, kind, name, tokens });

test("large retained item stays at same level while smaller removable item lowers level", () => {
  const large = makeRow("skill:large", "skill", "large-retained", 2000);
  const small = makeRow("tool:small", "tool", "small-removable", 600);
  const snapshot = {
    loaded: [small, large],
    staying: [],
    warning: makeWarning("28", "warning", "Warning", "!"),
  };
  const projections = {
    "skill:large": {
      status: "known",
      warning: makeWarning("27.5", "warning", "Warning", "!"),
      staysInContext: true,
    },
    "tool:small": {
      status: "known",
      warning: makeWarning("24.4", "good", "Good", "+"),
      staysInContext: false,
    },
  };
  const beforeSnapshot = structuredClone(snapshot);
  const beforeProjections = structuredClone(projections);

  const preview = previewUnloadNextLevel(snapshot, projections);

  assert.deepEqual(snapshot, beforeSnapshot);
  assert.deepEqual(projections, beforeProjections);
  assert.deepEqual(
    preview.items.map((item) => item.row.id),
    ["skill:large", "tool:small"],
  );
  assert.deepEqual(preview.loweringItemIds, ["tool:small"]);
  assert.deepEqual(preview.stayingItemIds, ["skill:large"]);
  assert.deepEqual(preview.unknownItemIds, []);

  assert.equal(preview.items[0].effect, "same-level");
  assert.equal(preview.items[0].staysInContext, true);
  assert.match(preview.items[0].summary, /27\.5/);
  assert.match(preview.items[0].summary, /expected to stay in context/i);

  assert.equal(preview.items[1].effect, "lowers-level");
  assert.equal(preview.items[1].staysInContext, false);
  assert.match(preview.items[1].summary, /24\.4/);
  assert.match(preview.items[1].summary, /could lower warning/i);

  const html = renderPage(preview.view);
  const listStart = html.indexOf("<ul>");
  const listEnd = html.indexOf("</ul>");
  assert.ok(listStart !== -1 && listEnd > listStart);
  const listHtml = html.slice(listStart, listEnd);
  assert.ok(
    listHtml.indexOf("large-retained") < listHtml.indexOf("small-removable"),
  );
  assert.match(html, new RegExp(`id="${unloadControlId("skill:large")}"`));
  assert.match(html, new RegExp(`id="${unloadControlId("tool:small")}"`));
  assert.match(html, /name="action" value="unload"/);
  assert.match(html, /name="item" value="skill:large"/);
  assert.match(html, /name="item" value="tool:small"/);
  assert.match(html, /Expected to stay in context/i);
  assert.match(html, /Could lower warning from Warning: small-removable/i);
});

test("reordered projections and equal-size ties keep deterministic size ordering", () => {
  const tieA = makeRow("skill:a", "skill", "alpha", 500);
  const tieB = makeRow("skill:b", "skill", "beta", 500);
  const sameName1 = makeRow("tool:1", "tool", "gamma", 500);
  const sameName2 = makeRow("tool:2", "tool", "gamma", 500);
  const snapshot = {
    loaded: [sameName2, tieB, sameName1, tieA],
    staying: [],
    warning: makeWarning("52", "slow-down", "Slow down", ">"),
  };
  const projections = {
    "tool:2": {
      status: "known",
      warning: makeWarning("49.5", "warning", "Warning", "!"),
      staysInContext: false,
    },
    "skill:b": {
      status: "known",
      warning: makeWarning("51", "slow-down", "Slow down", ">"),
      staysInContext: false,
    },
    "tool:1": {
      status: "known",
      warning: makeWarning("49.5", "warning", "Warning", "!"),
      staysInContext: false,
    },
    "skill:a": {
      status: "known",
      warning: makeWarning("51", "slow-down", "Slow down", ">"),
      staysInContext: false,
    },
    "skill:ignored-extra": {
      status: "known",
      warning: makeWarning("10", "good", "Good", "+"),
      staysInContext: false,
    },
  };

  const preview = previewUnloadNextLevel(snapshot, projections);
  assert.deepEqual(
    preview.items.map((item) => item.row.id),
    ["skill:a", "skill:b", "tool:1", "tool:2"],
  );
  assert.deepEqual(preview.loweringItemIds, ["tool:1", "tool:2"]);
});

test("respects caller warning level when scores round near a cutoff", () => {
  const staysAtBoundary = makeRow("skill:stay", "skill", "stay-at-25", 400);
  const dropsBelow = makeRow("skill:drop", "skill", "drop-to-24-9", 500);
  const snapshot = {
    loaded: [staysAtBoundary, dropsBelow],
    staying: [],
    warning: makeWarning("25", "warning", "Warning", "!"),
  };
  const projections = {
    "skill:stay": {
      status: "known",
      warning: makeWarning("25", "warning", "Warning", "!"),
      staysInContext: false,
    },
    "skill:drop": {
      status: "known",
      warning: makeWarning("24.9", "good", "Good", "+"),
      staysInContext: false,
    },
  };

  const preview = previewUnloadNextLevel(snapshot, projections);
  assert.deepEqual(preview.loweringItemIds, ["skill:drop"]);
  assert.equal(preview.items[0].effect, "lowers-level");
  assert.equal(preview.items[1].effect, "same-level");
});

test("unknown capacity produces unknown effects without promising a level drop", () => {
  const itemA = makeRow("skill:a", "skill", "alpha", 800);
  const itemB = makeRow("tool:b", "tool", "beta", 400);
  const snapshot = {
    loaded: [itemA, itemB],
    staying: [],
    warning: makeWarning("unknown", null, "Unknown", "?"),
  };
  const projections = {
    "skill:a": {
      status: "known",
      warning: makeWarning("unknown", null, "Unknown", "?"),
      staysInContext: true,
    },
    "tool:b": {
      status: "known",
      warning: makeWarning("10", "good", "Good", "+"),
      staysInContext: false,
    },
  };

  const preview = previewUnloadNextLevel(snapshot, projections);
  assert.deepEqual(preview.loweringItemIds, []);
  assert.deepEqual(preview.unknownItemIds, ["skill:a", "tool:b"]);
  assert.deepEqual(preview.stayingItemIds, ["skill:a"]);
  assert.match(preview.items[0].summary, /capacity is unknown/i);
  assert.match(preview.items[0].summary, /expected to stay in context/i);
  assert.match(preview.items[1].summary, /capacity is unknown/i);
  assert.doesNotMatch(preview.view.announcement ?? "", /Could lower warning/i);
});

test("unknown projected capacity leaves known retention intact in the summary and announcement", () => {
  const skill = makeRow("skill:a", "skill", "alpha", 1180);
  const preview = previewUnloadNextLevel(
    {
      loaded: [skill],
      staying: [],
      warning: makeWarning("30", "warning", "Warning"),
    },
    {
      [skill.id]: {
        status: "known",
        warning: makeWarning("unknown", null, "Unknown", "?"),
        staysInContext: true,
      },
    },
  );

  assert.deepEqual(preview.unknownItemIds, [skill.id]);
  assert.deepEqual(preview.stayingItemIds, [skill.id]);
  const { main, announcement } = renderUpdate(preview.view);
  assert.match(main, /Expected to stay in context\./);
  for (const text of [main, announcement]) {
    assert.match(text, /Some projected warning level changes are unknown\./);
    assert.doesNotMatch(text, /unknown retention|retention is uncertain/i);
  }
});

test("missing and explicit unknown projections avoid promising savings", () => {
  const missing = makeRow("skill:missing", "skill", "missing-proj", 900);
  const uncertain = makeRow("skill:uncertain", "skill", "uncertain-proj", 600);
  const protoKey = makeRow("toString", "tool", "proto-name", 300);
  const snapshot = {
    loaded: [missing, uncertain, protoKey],
    staying: [],
    warning: makeWarning("30", "warning", "Warning", "!"),
  };
  const projections = {
    "skill:uncertain": {
      status: "unknown",
      reason: "Retention could not be confirmed by the agent.",
    },
  };

  const preview = previewUnloadNextLevel(snapshot, projections);
  assert.deepEqual(preview.loweringItemIds, []);
  assert.deepEqual(preview.unknownItemIds, [
    "skill:missing",
    "skill:uncertain",
    "toString",
  ]);
  assert.match(preview.items[0].summary, /no projection was supplied/i);
  assert.match(preview.items[0].summary, /no savings are promised/i);
  assert.match(preview.items[1].summary, /Retention could not be confirmed/i);
  assert.match(preview.items[1].summary, /no savings are promised/i);
  assert.match(preview.items[2].summary, /no projection was supplied/i);
  assert.match(
    renderPage(preview.view),
    /No single removal is known to lower the warning level/i,
  );
});

test("relies on refreshed snapshot after an action and rejects duplicate loaded ids", () => {
  const first = makeRow("skill:a", "skill", "alpha", 800);
  const second = makeRow("skill:b", "skill", "beta", 400);
  const before = previewUnloadNextLevel(
    {
      loaded: [first, second],
      staying: [],
      warning: makeWarning("26", "warning", "Warning", "!"),
    },
    {
      "skill:a": {
        status: "known",
        warning: makeWarning("24", "good", "Good", "+"),
        staysInContext: false,
      },
      "skill:b": {
        status: "known",
        warning: makeWarning("25.2", "warning", "Warning", "!"),
        staysInContext: false,
      },
    },
  );
  assert.deepEqual(before.loweringItemIds, ["skill:a"]);

  const after = previewUnloadNextLevel(
    {
      loaded: [second],
      staying: [first],
      warning: makeWarning("25.5", "warning", "Warning", "!"),
    },
    {
      "skill:b": {
        status: "known",
        warning: makeWarning("24.8", "good", "Good", "+"),
        staysInContext: false,
      },
    },
    { notice: "alpha unloaded." },
  );
  assert.deepEqual(
    after.items.map((item) => item.row.id),
    ["skill:b"],
  );
  assert.deepEqual(after.loweringItemIds, ["skill:b"]);
  const afterHtml = renderPage(after.view);
  assert.match(afterHtml, /alpha unloaded\./);
  assert.match(afterHtml, /Unloaded, but still counting/);

  assert.throws(
    () =>
      previewUnloadNextLevel(
        {
          loaded: [first, { ...first }],
          staying: [],
          warning: makeWarning("26", "warning", "Warning", "!"),
        },
        {},
      ),
    RangeError,
  );
});
