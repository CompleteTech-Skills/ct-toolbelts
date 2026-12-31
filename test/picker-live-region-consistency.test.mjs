import test from "node:test";
import assert from "node:assert/strict";
import { accessibilityProblems } from "../packages/picker/src/accessibility.ts";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";
import { loadedItemsView } from "../packages/picker/src/loaded-items.ts";
import { el } from "../packages/picker/src/picker-view.ts";
import { scoreSettingsView } from "../packages/picker/src/score-settings-view.ts";
import { searchView } from "../packages/picker/src/search-view.ts";
import { createWarningConfirmationReview } from "../packages/picker/src/warning-confirmation-review.ts";

const view = (...body) => ({ title: "Picker", body, announcement: null });
const liveRegionProblems = (candidate) =>
  accessibilityProblems(candidate).filter(({ rule }) => rule === "live-region");

test("allows valid implicit live roles, explicit polite status, assertive alerts, and ordinary hidden text", () => {
  assert.deepEqual(
    liveRegionProblems(
      view(
        el("p", { role: "status" }, "Saved changes."),
        el("div", { role: "alert" }, "Could not save changes."),
        el("p", { role: "status", "aria-live": "polite" }, "2 items selected."),
        el(
          "p",
          { role: "alert", "aria-live": "assertive" },
          "Fix the highlighted field.",
        ),
        el(
          "div",
          { "aria-hidden": "false" },
          el("p", { role: "status" }, "Visible status region."),
        ),
        el(
          "div",
          { hidden: true },
          el("p", {}, "Ordinary hidden supporting text."),
        ),
        el("span", { "aria-hidden": "true" }, "Decorative marker."),
        el("p", { "aria-live": "off" }, "Static supporting copy."),
      ),
    ),
    [],
  );
});

test("flags status and alert regions with explicit aria-live set to off", () => {
  const problems = liveRegionProblems(
    view(
      el(
        "p",
        { id: "save-status", role: "status", "aria-live": "off" },
        "Saved.",
      ),
      el("div", { role: "ALERT", "aria-live": " OFF " }, "Validation failed."),
    ),
  );

  assert.equal(problems.length, 2);
  assert.equal(problems[0].rule, "live-region");
  assert.match(problems[0].message, /save-status/);
  assert.match(problems[0].message, /role="status"/);
  assert.match(problems[0].message, /aria-live="off"/);
  assert.equal(problems[1].rule, "live-region");
  assert.match(problems[1].message, /role="alert"/);
  assert.match(problems[1].message, /aria-live="off"/);
});

test("flags status and alert regions hidden directly via hidden or aria-hidden", () => {
  const problems = liveRegionProblems(
    view(
      el("p", { id: "hidden-status", role: "status", hidden: true }, "Busy."),
      el(
        "p",
        { id: "aria-hidden-alert", role: "alert", "aria-hidden": "true" },
        "Error.",
      ),
      el("p", { role: "status", "ARIA-HIDDEN": " TRUE " }, "Updated."),
    ),
  );

  assert.equal(problems.length, 3);
  assert.match(problems[0].message, /hidden-status/);
  assert.match(problems[0].message, /hidden/);
  assert.match(problems[1].message, /aria-hidden-alert/);
  assert.match(problems[1].message, /aria-hidden="true"/);
  assert.match(problems[2].message, /role="status"/);
  assert.match(problems[2].message, /aria-hidden="true"/);
});

test("avoids duplicate findings for nested hidden containers and combined contradictions", () => {
  const problems = liveRegionProblems(
    view(
      el(
        "div",
        { hidden: true },
        el(
          "section",
          { "aria-hidden": "true" },
          el(
            "p",
            { id: "nested-status", role: "status" },
            "Still hidden inside nested containers.",
          ),
        ),
      ),
      el(
        "div",
        { "aria-hidden": "true" },
        el(
          "p",
          {
            id: "combined-alert",
            role: "alert",
            hidden: true,
            "aria-live": "off",
          },
          "Contradicted in multiple ways.",
        ),
      ),
    ),
  );

  assert.equal(problems.length, 2);
  assert.match(problems[0].message, /nested-status/);
  assert.match(problems[0].message, /hidden ancestor div \(hidden\)/);
  assert.match(problems[1].message, /combined-alert/);
  assert.match(problems[1].message, /aria-live="off"/);
  assert.match(problems[1].message, /hidden/);
  assert.doesNotMatch(problems[1].message, /hidden ancestor/);
});

test("remains compatible with representative search, loaded status, score error, and warning views", () => {
  const searchResults = searchView({
    state: "results",
    text: "lint",
    rows: [
      {
        id: "skill-1",
        kind: "skill",
        name: "Lint helper",
        description: "Checks formatting rules.",
        provider: "Example Org",
        sources: ["local"],
        trust: "local",
        scores: [],
      },
    ],
    skipped: [{ source: "remote", reason: "offline", message: "Offline." }],
  });

  const loadedWithNotice = loadedItemsView(
    {
      loaded: [
        { id: "skill-1", kind: "skill", name: "Lint helper", tokens: 400 },
      ],
      staying: [],
      warning: {
        score: "25",
        level: "warning",
        label: "Warning",
        symbol: "!",
        message: "Results may suffer with this much loaded.",
        note: null,
        confirm: "none",
      },
    },
    "Unloaded 1 item.",
  );

  const scoreError = scoreSettingsView(
    {
      totalContext: 10000,
      warnThreshold: 50,
      highThreshold: 80,
      skillTokens: 400,
      toolTokens: 250,
    },
    ["Enter a whole number for total context."],
  );

  const warningReview = createWarningConfirmationReview({
    proposal: {
      proposalId: "proposal-1",
      items: [{ id: "skill-1", kind: "skill", name: "Lint helper" }],
    },
    score: calculateLoadScore({
      items: [{ kind: "skill", tokens: 100, loaded: true }],
      totalContext: 1000,
    }),
    options: { estimate: false, personPresent: true },
  }).view;

  assert.deepEqual(liveRegionProblems(searchResults), []);
  assert.deepEqual(liveRegionProblems(loadedWithNotice), []);
  assert.deepEqual(liveRegionProblems(scoreError), []);
  assert.deepEqual(liveRegionProblems(warningReview), []);
});
