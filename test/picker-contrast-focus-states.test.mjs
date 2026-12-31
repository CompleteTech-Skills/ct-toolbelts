import test from "node:test";
import assert from "node:assert/strict";
import {
  contrastRatio,
  meetsContrast,
} from "../packages/picker/src/accessibility.ts";
import {
  PICKER_STYLE,
  renderNodes,
} from "../packages/picker/src/picker-view.ts";
import { searchView } from "../packages/picker/src/search-view.ts";
import { DEFAULT_SCORE_SETTINGS } from "../packages/core/src/score-settings.ts";
import { scoreSettingsView } from "../packages/picker/src/score-settings-view.ts";
import { createWarningConfirmationReview } from "../packages/picker/src/warning-confirmation-review.ts";

function parseRules(css) {
  return [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map(
    ([, selector, body]) => {
      const declarations = Object.fromEntries(
        body.split(";").flatMap((part) => {
          const colon = part.indexOf(":");
          return colon < 0
            ? []
            : [
                [
                  part.slice(0, colon).trim().toLowerCase(),
                  part.slice(colon + 1).trim(),
                ],
              ];
        }),
      );
      return {
        selectors: selector.split(",").map((item) => item.trim()),
        declarations,
      };
    },
  );
}

function styleFor(rules, element, focus = false) {
  const result = {};
  for (const rule of rules) {
    for (const selector of rule.selectors) {
      const isFocus = selector.endsWith(":focus-visible");
      const base = isFocus
        ? selector.slice(0, -":focus-visible".length)
        : selector;
      const matches =
        base === "" ||
        base === "*" ||
        base === ":root" ||
        base === element.tag ||
        (base.startsWith(".") && element.classes.includes(base.slice(1)));
      if (matches && (!isFocus || focus))
        Object.assign(result, rule.declarations);
    }
  }
  return result;
}

function parseControls(html) {
  return [...html.matchAll(/<([a-z][\w-]*)\b([^>]*)>/gi)]
    .filter(
      ([, tag, attrs]) =>
        tag.toLowerCase() === "button" ||
        (tag.toLowerCase() === "input" && !/\btype="hidden"/i.test(attrs)),
    )
    .map(([, tag, attrs]) => ({
      tag: tag.toLowerCase(),
      classes: /\bclass="([^"]*)"/i.exec(attrs)?.[1]?.split(/\s+/) ?? [],
    }));
}

const score = {
  itemCount: 20,
  tokensUsed: 900,
  contextCapacity: 2000,
  percentUsed: 45,
  rawScore: 45,
  display: "45",
  level: "warning",
};
const warningView = createWarningConfirmationReview({
  proposal: {
    proposalId: "focus-fixture",
    items: [{ id: "sample", kind: "skill" }],
  },
  score,
  options: { estimate: false, personPresent: true },
}).view;
const renderedControls = [
  ...parseControls(renderNodes(searchView({ state: "empty" }).body)),
  ...parseControls(renderNodes(scoreSettingsView(DEFAULT_SCORE_SETTINGS).body)),
  ...parseControls(renderNodes(warningView.body)),
];

function focusProblems(css) {
  const rules = parseRules(css);
  const focusRules = rules.filter((rule) =>
    rule.selectors.some((selector) => selector.endsWith(":focus-visible")),
  );
  const hasSuppressingRule = focusRules.some((rule) => {
    const outline = rule.declarations.outline
      ?.toLowerCase()
      .replace(/\s+/g, " ");
    return (
      outline === "none" ||
      outline?.startsWith("0 ") ||
      outline?.startsWith("0px ")
    );
  });
  const issues = [];
  if (focusRules.length === 0) issues.push("missing-visible-indicator");
  if (hasSuppressingRule) issues.push("keyboard-outline-removed");
  for (const control of renderedControls) {
    const style = styleFor(rules, control, true);
    if (!style.outline || style.outline.toLowerCase() === "none") {
      issues.push(`missing-outline:${control.tag}`);
      continue;
    }
    const match = /^(\d+(?:\.\d+)?)px\s+solid\s+(#[\da-f]{6})$/i.exec(
      style.outline,
    );
    if (!match || Number(match[1]) < 2) {
      issues.push(`unsupported-outline:${control.tag}`);
      continue;
    }
    const offset = Number.parseFloat(style["outline-offset"] ?? "0");
    const root = styleFor(rules, { tag: ":root", classes: [] });
    const body = styleFor(rules, { tag: "body", classes: [] });
    // A positive outline offset places the ring beyond the control border;
    // the adjacent surface is the picker page background in these views.
    const adjacentSurface =
      offset >= 0
        ? (root.background ?? body.background)
        : (style.background ?? root.background);
    if (!adjacentSurface) {
      issues.push(`unsupported-adjacent-surface:${control.tag}`);
    } else if (!meetsContrast(match[2], adjacentSurface, "control")) {
      issues.push(`blending-ring:${control.tag}`);
    }
  }
  return issues;
}

test("focus ring contrasts with the adjacent surface for rendered search and warning controls", () => {
  assert.deepEqual(focusProblems(PICKER_STYLE), []);
  assert.ok(contrastRatio("#0b4fa8", "#ffffff") >= 3);
});

test("reports missing, blending, and keyboard-suppressed focus indicators", () => {
  const missing = PICKER_STYLE.replace(/:focus-visible\s*\{[^}]*\}/, "");
  const blending = PICKER_STYLE.replace(
    "#0b4fa8; outline-offset",
    "#ffffff; outline-offset",
  );
  const removed = `${PICKER_STYLE}\n:focus-visible { outline: none; }`;
  assert.ok(
    focusProblems(missing).some((issue) =>
      issue.startsWith("missing-visible-indicator"),
    ),
  );
  assert.ok(
    focusProblems(blending).some((issue) => issue.startsWith("blending-ring:")),
  );
  assert.ok(focusProblems(removed).includes("keyboard-outline-removed"));
});
