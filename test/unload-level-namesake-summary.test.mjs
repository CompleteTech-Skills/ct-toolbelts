import assert from "node:assert/strict";
import test from "node:test";
import { accessibilityProblems } from "../packages/picker/src/accessibility.ts";
import { unloadControlId } from "../packages/picker/src/loaded-items.ts";
import {
  renderNodes,
  renderUpdate,
} from "../packages/picker/src/picker-view.ts";
import { previewUnloadNextLevel } from "../packages/picker/src/unload-next-level-preview.ts";

function decodeHtml(value) {
  return value.replace(/&(?:amp|lt|gt|quot|#39);/g, (entity) => {
    switch (entity) {
      case "&amp;":
        return "&";
      case "&lt;":
        return "<";
      case "&gt;":
        return ">";
      case "&quot;":
        return '"';
      default:
        return "'";
    }
  });
}

function stripTags(value) {
  return decodeHtml(value.replace(/<[^>]*>/g, ""));
}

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

const lowers = (score = "24.2") => ({
  status: "known",
  warning: makeWarning(score, "good", "Good", "+"),
  staysInContext: false,
});

const staysSame = (score = "27.5", staysInContext = false) => ({
  status: "known",
  warning: makeWarning(score, "warning", "Warning", "!"),
  staysInContext,
});

const unknownProj = (reason = "No agent confirmation.") => ({
  status: "unknown",
  reason,
});

function parseLoadedSection(view) {
  const html = renderNodes(view.body);
  const heading = "<h2>Loaded items</h2>";
  const headingStart = html.indexOf(heading);
  assert.notEqual(headingStart, -1, "Loaded items heading must exist");
  const sectionStart = html.lastIndexOf("<section>", headingStart);
  const sectionEnd = html.indexOf("</section>", headingStart);
  assert.ok(sectionStart !== -1 && sectionEnd > sectionStart);
  const sectionHtml = html.slice(
    sectionStart,
    sectionEnd + "</section>".length,
  );

  const summaryMatch = /<h2>Loaded items<\/h2><p>([\s\S]*?)<\/p>/.exec(
    sectionHtml,
  );
  assert.ok(summaryMatch, "summary paragraph must follow heading");
  const summaryLine = decodeHtml(summaryMatch[1]);

  const rows = [];
  for (const liMatch of sectionHtml.matchAll(/<li>([\s\S]*?)<\/li>/g)) {
    const li = liMatch[1];
    const formMatch =
      /<form method="post" action="\/action">([\s\S]*?)<\/form>/.exec(li);
    assert.ok(formMatch, "each row must contain an unload form");
    const hidden = {};
    for (const input of formMatch[1].matchAll(
      /<input type="hidden" name="([^"]+)" value="([^"]*)">/g,
    )) {
      const name = decodeHtml(input[1]);
      const value = decodeHtml(input[2]);
      (hidden[name] ??= []).push(value);
    }
    const buttonMatch = /<button\b([^>]*)>([\s\S]*?)<\/button>/.exec(
      formMatch[1],
    );
    assert.ok(buttonMatch, "each form must contain a button");
    const idMatch = /\bid="([^"]*)"/.exec(buttonMatch[1]);
    const buttonLabel = stripTags(buttonMatch[2]);
    const explanationMatch = /<p>([\s\S]*?)<\/p>/.exec(li);
    assert.ok(explanationMatch, "each row must include a projection summary");
    rows.push({
      itemId: hidden.item?.[0] ?? "",
      hidden,
      buttonId: idMatch ? decodeHtml(idMatch[1]) : "",
      buttonLabel,
      controlSuffix: buttonLabel.startsWith("Unload ")
        ? buttonLabel.slice("Unload ".length)
        : buttonLabel,
      explanation: decodeHtml(explanationMatch[1]),
    });
  }

  return { summaryLine, rows };
}

function assertPreviewMatchesControls(
  preview,
  expectedLoweringIds,
  expectedLabels,
) {
  assert.deepEqual(preview.loweringItemIds, expectedLoweringIds);
  assert.deepEqual(accessibilityProblems(preview.view), []);

  const { summaryLine, rows } = parseLoadedSection(preview.view);
  assert.equal(rows.length, preview.items.length);

  for (let i = 0; i < rows.length; i += 1) {
    const row = rows[i];
    const entry = preview.items[i];
    assert.equal(row.itemId, entry.row.id);
    assert.deepEqual(row.hidden, { action: ["unload"], item: [entry.row.id] });
    assert.equal(row.buttonId, unloadControlId(entry.row.id));
    assert.equal(row.explanation, entry.summary);
    assert.equal(row.buttonLabel, `Unload ${row.controlSuffix}`);
  }

  const labelById = new Map(rows.map((r) => [r.itemId, r.controlSuffix]));
  const expectedSummary =
    expectedLoweringIds.length === 0
      ? undefined
      : `Could lower warning from ${preview.currentWarning.label}: ${expectedLoweringIds
          .map((id) => labelById.get(id))
          .join(", ")}.`;

  if (expectedSummary !== undefined) {
    assert.equal(summaryLine, expectedSummary);
    const { announcement } = renderUpdate(preview.view);
    assert.ok(
      preview.view.announcement?.includes(expectedSummary),
      `expected announcement to include ${JSON.stringify(expectedSummary)}, got ${JSON.stringify(preview.view.announcement)}`,
    );
    assert.ok(
      announcement.includes(expectedSummary),
      `expected rendered announcement to include ${JSON.stringify(expectedSummary)}, got ${JSON.stringify(announcement)}`,
    );
  }

  if (expectedLabels !== undefined) {
    assert.deepEqual(
      expectedLoweringIds.map((id) => labelById.get(id)),
      expectedLabels,
    );
  }

  return { summaryLine, rows };
}

test("unique loaded names preserve the short form in summary and announcement", () => {
  const snapshot = {
    loaded: [
      makeRow("skill:alpha", "skill", "alpha", 900),
      makeRow("tool:beta", "tool", "beta", 500),
    ],
    staying: [],
    warning: makeWarning("28", "warning", "Warning", "!"),
  };
  const projections = {
    "skill:alpha": staysSame(),
    "tool:beta": lowers(),
  };
  const beforeSnapshot = structuredClone(snapshot);
  const beforeProjections = structuredClone(projections);

  const preview = previewUnloadNextLevel(snapshot, projections);

  assert.deepEqual(snapshot, beforeSnapshot);
  assert.deepEqual(projections, beforeProjections);
  assertPreviewMatchesControls(preview, ["tool:beta"], ["beta"]);
});

test("same-name skills distinguish the lowering row against staying and unknown rows", () => {
  const loaded = [
    makeRow("skill:deploy-1", "skill", "deploy", 800),
    makeRow("skill:deploy-2", "skill", "deploy", 600),
    makeRow("skill:deploy-3", "skill", "deploy", 400),
  ];
  const warning = makeWarning("28", "warning", "Warning", "!");

  const first = previewUnloadNextLevel(
    { loaded, staying: [], warning },
    {
      "skill:deploy-1": lowers("24.0"),
      "skill:deploy-2": staysSame("27.5", true),
      "skill:deploy-3": unknownProj(),
    },
  );
  const firstParsed = assertPreviewMatchesControls(
    first,
    ["skill:deploy-1"],
    ["skill deploy (skill:deploy-1)"],
  );
  assert.match(firstParsed.rows[0].explanation, /could lower warning/i);
  assert.match(firstParsed.rows[1].explanation, /Expected to stay in context/i);
  assert.match(firstParsed.rows[2].explanation, /unknown/i);

  // Move the beneficial projection to the third row; the second has no projection.
  const moved = previewUnloadNextLevel(
    { loaded, staying: [], warning },
    {
      "skill:deploy-1": staysSame("27.9", false),
      "skill:deploy-3": lowers("24.1"),
    },
  );
  const movedParsed = assertPreviewMatchesControls(
    moved,
    ["skill:deploy-3"],
    ["skill deploy (skill:deploy-3)"],
  );
  assert.match(movedParsed.rows[0].explanation, /stays at Warning/i);
  assert.match(movedParsed.rows[1].explanation, /no projection was supplied/i);
  assert.match(movedParsed.rows[2].explanation, /could lower warning/i);
});

test("tool sharing a skill name uses kind qualifier even when the other row is unknown or stays", () => {
  const loaded = [
    makeRow("skill:search", "skill", "search", 700),
    makeRow("tool:search", "tool", "search", 500),
  ];
  const warning = makeWarning("28", "warning", "Warning", "!");

  const skillLowers = previewUnloadNextLevel(
    { loaded, staying: [], warning },
    {
      "skill:search": lowers("23.5"),
      "tool:search": unknownProj("Retention unconfirmed."),
    },
  );
  assertPreviewMatchesControls(skillLowers, ["skill:search"], ["skill search"]);

  const toolLowers = previewUnloadNextLevel(
    { loaded, staying: [], warning },
    {
      "skill:search": staysSame("27.8", true),
      "tool:search": lowers("24.0"),
    },
  );
  assertPreviewMatchesControls(toolLowers, ["tool:search"], ["tool search"]);
});

test("differences in case and spacing still disambiguate matching controls", () => {
  const loaded = [
    makeRow("t-upper", "tool", "  Search  Plan ", 800),
    makeRow("t-lower", "tool", "search plan", 600),
    makeRow("s-mixed", "skill", "SEARCH   plan", 400),
  ];
  const warning = makeWarning("28", "warning", "Warning", "!");

  const upperLowers = previewUnloadNextLevel(
    { loaded, staying: [], warning },
    {
      "t-upper": lowers("24.0"),
      "t-lower": staysSame("27.5"),
      "s-mixed": unknownProj(),
    },
  );
  assertPreviewMatchesControls(
    upperLowers,
    ["t-upper"],
    ["tool   Search  Plan  (t-upper)"],
  );

  const skillLowers = previewUnloadNextLevel(
    { loaded, staying: [], warning },
    {
      "t-upper": staysSame("27.5"),
      "t-lower": unknownProj(),
      "s-mixed": lowers("24.3"),
    },
  );
  assertPreviewMatchesControls(
    skillLowers,
    ["s-mixed"],
    ["skill SEARCH   plan"],
  );
});

test("literal names resembling generated qualifiers keep summary, controls, and announcements aligned", () => {
  const loaded = [
    makeRow("A", "tool", "Search", 300),
    makeRow("a", "tool", "search", 200),
    makeRow("s", "skill", "tool search (a) (1 of 2)", 100),
  ];
  const warning = makeWarning("28", "warning", "Warning", "!");

  const first = previewUnloadNextLevel(
    { loaded, staying: [], warning },
    {
      A: lowers("24.0"),
      a: staysSame("27.5"),
      s: unknownProj(),
    },
  );
  assertPreviewMatchesControls(first, ["A"], ["tool Search (A) (1 of 2)"]);

  const second = previewUnloadNextLevel(
    { loaded, staying: [], warning },
    {
      A: staysSame("27.5"),
      a: lowers("24.1"),
      s: staysSame("27.9"),
    },
  );
  assertPreviewMatchesControls(second, ["a"], ["tool search (a) (2 of 2)"]);

  const third = previewUnloadNextLevel(
    { loaded, staying: [], warning },
    {
      A: unknownProj(),
      a: staysSame("27.5"),
      s: lowers("24.2"),
    },
  );
  assertPreviewMatchesControls(
    third,
    ["s"],
    ["skill tool search (a) (1 of 2) (s)"],
  );
});

test("tied sizes and reversed inputs produce identical summary, controls, and announcement", () => {
  const forwardLoaded = [
    makeRow("tool:a", "tool", "search", 500),
    makeRow("tool:b", "tool", "search", 500),
    makeRow("skill:a", "skill", "search", 500),
    makeRow("tool:literal", "tool", "skill search", 500),
  ];
  const warning = makeWarning("28", "warning", "Warning", "!");
  const forwardProjections = {
    "tool:a": staysSame("27.5"),
    "tool:b": lowers("24.0"),
    "skill:a": lowers("24.2"),
    "tool:literal": unknownProj(),
  };
  const reversedLoaded = [...forwardLoaded].reverse();
  const reversedProjections = Object.fromEntries(
    Object.entries(forwardProjections).reverse(),
  );

  const forward = previewUnloadNextLevel(
    { loaded: forwardLoaded, staying: [], warning },
    forwardProjections,
  );
  const reversed = previewUnloadNextLevel(
    { loaded: reversedLoaded, staying: [], warning },
    reversedProjections,
  );

  assert.deepEqual(
    assertPreviewMatchesControls(
      forward,
      ["skill:a", "tool:b"],
      ["skill search (skill:a)", "tool search (tool:b)"],
    ),
    assertPreviewMatchesControls(
      reversed,
      ["skill:a", "tool:b"],
      ["skill search (skill:a)", "tool search (tool:b)"],
    ),
  );
  assert.equal(reversed.view.announcement, forward.view.announcement);
});
