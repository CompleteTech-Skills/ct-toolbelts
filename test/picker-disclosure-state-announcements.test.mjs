import test from "node:test";
import assert from "node:assert/strict";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";
import { accessibilityProblems } from "../packages/picker/src/accessibility.ts";
import {
  createOtherItemsSizeDisclosure,
  toggleOtherItemsSizeDisclosure,
} from "../packages/picker/src/other-items-size-disclosure.ts";
import {
  PICKER_ANNOUNCEMENT_ID,
  PICKER_MAIN_ID,
  renderPage,
  renderUpdate,
} from "../packages/picker/src/picker-view.ts";
import { describeScore } from "../packages/picker/src/score-warning.ts";
import {
  createWarningCapacityExplanation,
  toggleWarningCapacityExplanation,
} from "../packages/picker/src/warning-capacity-explanation.ts";

function escapeHtml(value) {
  return value.replace(/[&<>"']/g, (character) => {
    switch (character) {
      case "&":
        return "&amp;";
      case "<":
        return "&lt;";
      case ">":
        return "&gt;";
      case '"':
        return "&quot;";
      default:
        return "&#39;";
    }
  });
}

function unescapeHtml(value) {
  return value
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&quot;", '"')
    .replaceAll("&#39;", "'")
    .replaceAll("&amp;", "&");
}

function countMatches(text, pattern) {
  return (text.match(pattern) ?? []).length;
}

function textContent(node) {
  if (typeof node === "string") return node;
  return node.children.map(textContent).join("");
}

function elements(node, tag, found = []) {
  if (typeof node === "string") return found;
  if (node.tag === tag) found.push(node);
  for (const child of node.children) elements(child, tag, found);
  return found;
}

function viewElements(view, tag) {
  const found = [];
  for (const node of view.body) elements(node, tag, found);
  return found;
}

function extractPageParts(html) {
  assert.match(html, /^<!doctype html>/i);
  assert.equal(countMatches(html, /<title\b/g), 1, "expected one <title>");
  assert.equal(countMatches(html, /<h1\b/g), 1, "expected one <h1>");
  assert.equal(countMatches(html, /<main\b/g), 1, "expected one <main>");
  assert.equal(
    countMatches(html, new RegExp(`\\bid="${PICKER_MAIN_ID}"`, "g")),
    1,
    `expected one id="${PICKER_MAIN_ID}"`,
  );
  assert.equal(
    countMatches(html, new RegExp(`\\bid="${PICKER_ANNOUNCEMENT_ID}"`, "g")),
    1,
    `expected one id="${PICKER_ANNOUNCEMENT_ID}"`,
  );
  assert.equal(
    countMatches(html, /\baria-live=/g),
    1,
    "expected one aria-live target",
  );

  const titleMatch = html.match(/<title>([\s\S]*?)<\/title>/);
  assert.ok(titleMatch, "missing <title> element");

  const headingMatch = html.match(/<h1 tabindex="-1">([\s\S]*?)<\/h1>/);
  assert.ok(headingMatch, "missing focusable <h1> element");

  const mainStart = `<main id="${PICKER_MAIN_ID}">`;
  const mainEnd = `</main><div id="${PICKER_ANNOUNCEMENT_ID}" aria-live="polite" aria-atomic="true">`;
  const mainStartIndex = html.indexOf(mainStart);
  const mainEndIndex = html.indexOf(mainEnd);
  assert.ok(mainStartIndex >= 0, "missing main container opening tag");
  assert.ok(mainEndIndex > mainStartIndex, "missing main container boundary");
  const main = html.slice(mainStartIndex + mainStart.length, mainEndIndex);

  const announcementStart = mainEndIndex + mainEnd.length;
  const announcementEndToken = "</div><noscript>";
  const announcementEnd = html.indexOf(announcementEndToken, announcementStart);
  assert.ok(
    announcementEnd >= announcementStart,
    "missing announcement closing",
  );
  const announcement = html.slice(announcementStart, announcementEnd);

  return {
    title: titleMatch[1],
    heading: headingMatch[1],
    main,
    announcement,
  };
}

function assertPageAndUpdateParity(view, expectedAnnouncement, label) {
  assert.deepEqual(
    accessibilityProblems(view),
    [],
    `${label}: accessibilityProblems`,
  );
  const page = extractPageParts(renderPage(view));
  const update = renderUpdate(view);

  assert.equal(update.title, view.title, `${label}: update title`);
  assert.equal(
    page.title,
    escapeHtml(update.title),
    `${label}: page <title> matches update title`,
  );
  assert.equal(
    page.heading,
    escapeHtml(update.title),
    `${label}: page <h1> matches update title`,
  );
  assert.equal(page.main, update.main, `${label}: page main matches update`);

  if (expectedAnnouncement === null) {
    assert.equal(update.announcement, null, `${label}: update announcement`);
    assert.equal(page.announcement, "", `${label}: page live region empty`);
  } else {
    assert.equal(
      update.announcement,
      expectedAnnouncement,
      `${label}: update announcement`,
    );
    assert.equal(
      page.announcement,
      escapeHtml(expectedAnnouncement),
      `${label}: page live region matches update announcement`,
    );
    assert.equal(
      unescapeHtml(page.announcement),
      expectedAnnouncement,
      `${label}: unescaped live region text`,
    );
  }

  return { page, update };
}

function makeWarningDisclosure() {
  const input = {
    items: Array.from({ length: 20 }, () => ({
      kind: "tool",
      tokens: 900,
      loaded: true,
    })),
    freeContext: 60_000,
  };
  const score = calculateLoadScore(input);
  const warning = describeScore(score, {
    estimate: false,
    personPresent: true,
  });
  return createWarningCapacityExplanation({ warning, score, input });
}

test("warning capacity disclosure cycles closed, expanded, and closed in page and update output", () => {
  const closed = makeWarningDisclosure();
  const expanded = toggleWarningCapacityExplanation(closed, "expand");
  const returned = toggleWarningCapacityExplanation(expanded, "return");

  const steps = [
    {
      name: "closed",
      state: closed,
      expanded: false,
      nextAction: "expand",
      buttonLabel: "Show how available context was calculated",
      announcement: "Context explanation hidden.",
    },
    {
      name: "expanded",
      state: expanded,
      expanded: true,
      nextAction: "return",
      buttonLabel: "Hide context explanation",
      announcement: `Context explanation shown. ${closed.explanation}`,
    },
    {
      name: "closed-again",
      state: returned,
      expanded: false,
      nextAction: "expand",
      buttonLabel: "Show how available context was calculated",
      announcement: "Context explanation hidden.",
    },
  ];

  for (const step of steps) {
    assert.equal(step.state.expanded, step.expanded, `${step.name}: expanded`);
    const buttons = viewElements(step.state.view, "button");
    assert.equal(buttons.length, 1, `${step.name}: single disclosure button`);
    assert.equal(
      buttons[0].attrs.type,
      "submit",
      `${step.name}: native submit`,
    );
    assert.equal(
      buttons[0].attrs["aria-expanded"],
      String(step.expanded),
      `${step.name}: button aria-expanded`,
    );
    assert.equal(
      textContent(buttons[0]),
      step.buttonLabel,
      `${step.name}: button visible action`,
    );

    const { page, update } = assertPageAndUpdateParity(
      step.state.view,
      step.announcement,
      `warning-${step.name}`,
    );

    for (const html of [page.main, update.main]) {
      assert.match(
        html,
        /<form method="post" action="\/action">/,
        `${step.name}: form posts to /action`,
      );
      assert.match(
        html,
        /<input type="hidden" name="action" value="warning-capacity-explanation">/,
        `${step.name}: hidden action input`,
      );
      assert.match(
        html,
        new RegExp(
          `<input type="hidden" name="state" value="${step.nextAction}">`,
        ),
        `${step.name}: hidden state input`,
      );
      assert.match(
        html,
        new RegExp(
          `<button type="submit" aria-expanded="${step.expanded}">${escapeHtml(step.buttonLabel)}</button>`,
        ),
        `${step.name}: rendered button markup`,
      );
      if (step.expanded) {
        assert.match(
          html,
          /<section aria-label="Context explanation">/,
          `${step.name}: explanation section shown`,
        );
        assert.ok(
          html.includes(escapeHtml(closed.explanation)),
          `${step.name}: explanation text shown`,
        );
      } else {
        assert.doesNotMatch(
          html,
          /<section aria-label="Context explanation">/,
          `${step.name}: explanation section absent`,
        );
        assert.ok(
          !html.includes("Available context:"),
          `${step.name}: explanation details absent`,
        );
      }
    }
  }
});

test("other items size disclosure cycles closed, expanded, and closed in page and update output", () => {
  const report = {
    supported: true,
    items: [
      { kind: "skill", name: "audit-helper", tokens: 120 },
      { kind: "tool", name: "search-index", tokens: 45 },
      { kind: "tool", name: "legacy-hook", tokens: null },
    ],
  };

  const closed = createOtherItemsSizeDisclosure(report);
  const expanded = toggleOtherItemsSizeDisclosure(closed, "expand");
  const returned = toggleOtherItemsSizeDisclosure(expanded, "collapse");

  const steps = [
    {
      name: "closed",
      state: closed,
      expanded: false,
      nextAction: "expand",
      buttonLabel: "Show item breakdown",
      announcement: "Other item breakdown hidden.",
    },
    {
      name: "expanded",
      state: expanded,
      expanded: true,
      nextAction: "collapse",
      buttonLabel: "Hide item breakdown",
      announcement: "Other item breakdown shown.",
    },
    {
      name: "closed-again",
      state: returned,
      expanded: false,
      nextAction: "expand",
      buttonLabel: "Show item breakdown",
      announcement: "Other item breakdown hidden.",
    },
  ];

  for (const step of steps) {
    assert.equal(step.state.expanded, step.expanded, `${step.name}: expanded`);
    const buttons = viewElements(step.state.view, "button");
    assert.equal(buttons.length, 1, `${step.name}: single disclosure button`);
    assert.equal(
      buttons[0].attrs.type,
      "submit",
      `${step.name}: native submit`,
    );
    assert.equal(
      buttons[0].attrs["aria-expanded"],
      String(step.expanded),
      `${step.name}: button aria-expanded`,
    );
    assert.equal(
      textContent(buttons[0]),
      step.buttonLabel,
      `${step.name}: button visible action`,
    );

    const { page, update } = assertPageAndUpdateParity(
      step.state.view,
      step.announcement,
      `other-items-${step.name}`,
    );

    for (const html of [page.main, update.main]) {
      assert.match(
        html,
        /3 items: about 165 tokens \(estimate\), plus 1 item of unknown size/,
        `${step.name}: summary stays visible`,
      );
      assert.match(
        html,
        /1 size is missing\./,
        `${step.name}: missing size note stays visible`,
      );
      assert.match(
        html,
        /<input type="hidden" name="action" value="other-items-size-disclosure">/,
        `${step.name}: hidden action input`,
      );
      assert.match(
        html,
        new RegExp(
          `<input type="hidden" name="state" value="${step.nextAction}">`,
        ),
        `${step.name}: hidden state input`,
      );
      assert.match(
        html,
        new RegExp(
          `<button type="submit" aria-expanded="${step.expanded}">${escapeHtml(step.buttonLabel)}</button>`,
        ),
        `${step.name}: rendered button markup`,
      );
      if (step.expanded) {
        assert.match(html, /<ul>/, `${step.name}: item breakdown list shown`);
        assert.match(html, /skill audit-helper: about 120 tokens \(estimate\)/);
        assert.match(html, /tool search-index: about 45 tokens \(estimate\)/);
        assert.match(html, /tool legacy-hook: Size not known/);
      } else {
        assert.doesNotMatch(
          html,
          /<ul>/,
          `${step.name}: item breakdown list absent`,
        );
        assert.doesNotMatch(html, /audit-helper/);
        assert.doesNotMatch(html, /search-index/);
        assert.doesNotMatch(html, /legacy-hook/);
      }
    }
  }
});

test("report becoming unavailable while expanded clears stale breakdown and keeps warning independent", () => {
  const previousReport = {
    supported: true,
    items: [
      { kind: "skill", name: "stale-skill", tokens: 320 },
      { kind: "tool", name: "stale-tool", tokens: null },
    ],
  };

  const expandedBeforeLoss = createOtherItemsSizeDisclosure(
    previousReport,
    true,
  );
  assert.equal(expandedBeforeLoss.expanded, true);
  assertPageAndUpdateParity(
    expandedBeforeLoss.view,
    "Other item breakdown shown.",
    "other-items-before-loss",
  );

  // Simulate the report becoming unavailable while details were expanded.
  const unavailable = createOtherItemsSizeDisclosure(
    { supported: false, reason: "inventory API unavailable" },
    expandedBeforeLoss.expanded,
  );
  const expandAttempt = toggleOtherItemsSizeDisclosure(unavailable, "expand");

  const mainRegion = {
    id: PICKER_MAIN_ID,
    innerHTML: extractPageParts(renderPage(expandedBeforeLoss.view)).main,
  };
  const announcementTarget = {
    id: PICKER_ANNOUNCEMENT_ID,
    textContent: expandedBeforeLoss.view.announcement,
  };

  for (const [name, state] of [
    ["unavailable", unavailable],
    ["unavailable-after-expand-attempt", expandAttempt],
  ]) {
    assert.equal(state.expanded, false, `${name}: stays collapsed`);
    assert.equal(state.summary, null, `${name}: no stale summary`);
    assert.equal(
      viewElements(state.view, "button").length,
      0,
      `${name}: no disclosure button`,
    );
    assert.equal(
      viewElements(state.view, "li").length,
      0,
      `${name}: no stale list items`,
    );

    const { page, update } = assertPageAndUpdateParity(
      state.view,
      null,
      `other-items-${name}`,
    );

    mainRegion.innerHTML = update.main;
    announcementTarget.textContent =
      typeof update.announcement === "string" ? update.announcement : "";
    assert.equal(
      announcementTarget.textContent,
      "",
      `${name}: previous announcement cleared`,
    );

    for (const html of [page.main, update.main, mainRegion.innerHTML]) {
      assert.match(
        html,
        /This agent does not report them: inventory API unavailable/,
        `${name}: unavailable message shown`,
      );
      assert.doesNotMatch(html, /stale-skill/, `${name}: no stale skill name`);
      assert.doesNotMatch(html, /stale-tool/, `${name}: no stale tool name`);
      assert.doesNotMatch(
        html,
        /320 tokens/,
        `${name}: no stale token estimate`,
      );
      assert.doesNotMatch(html, /<ul>/, `${name}: no stale breakdown list`);
      assert.doesNotMatch(
        html,
        /Show item breakdown|Hide item breakdown/,
        `${name}: no stale toggle label`,
      );
      assert.doesNotMatch(
        html,
        /aria-expanded=/,
        `${name}: no stale aria-expanded`,
      );
    }
  }

  // A still-available warning capacity disclosure can still expand independently.
  const warningClosed = makeWarningDisclosure();
  const warningExpanded = toggleWarningCapacityExplanation(
    warningClosed,
    "expand",
  );
  const warningReturned = toggleWarningCapacityExplanation(
    warningExpanded,
    "return",
  );

  assert.equal(warningExpanded.expanded, true);
  const { page: expandedPage, update: expandedUpdate } =
    assertPageAndUpdateParity(
      warningExpanded.view,
      `Context explanation shown. ${warningClosed.explanation}`,
      "independent-warning-expanded",
    );
  for (const html of [expandedPage.main, expandedUpdate.main]) {
    assert.match(html, /aria-expanded="true"/);
    assert.match(html, /Hide context explanation/);
    assert.match(html, /<section aria-label="Context explanation">/);
    assert.doesNotMatch(html, /stale-skill|stale-tool/);
  }

  assert.equal(warningReturned.expanded, false);
  const { page: returnedPage, update: returnedUpdate } =
    assertPageAndUpdateParity(
      warningReturned.view,
      "Context explanation hidden.",
      "independent-warning-returned",
    );
  for (const html of [returnedPage.main, returnedUpdate.main]) {
    assert.match(html, /aria-expanded="false"/);
    assert.match(html, /Show how available context was calculated/);
    assert.doesNotMatch(html, /<section aria-label="Context explanation">/);
  }
});

test("empty supported report stays collapsed with no stale breakdown when expanded is requested", () => {
  const expanded = createOtherItemsSizeDisclosure(
    {
      supported: true,
      items: [{ kind: "tool", name: "old-item", tokens: 90 }],
    },
    true,
  );
  assert.equal(expanded.expanded, true);

  const empty = createOtherItemsSizeDisclosure(
    { supported: true, items: [] },
    expanded.expanded,
  );
  const expandAttempt = toggleOtherItemsSizeDisclosure(empty, "expand");

  for (const [name, state] of [
    ["empty", empty],
    ["empty-after-expand-attempt", expandAttempt],
  ]) {
    assert.equal(state.expanded, false, `${name}: stays collapsed`);
    const { page, update } = assertPageAndUpdateParity(
      state.view,
      null,
      `other-items-${name}`,
    );
    for (const html of [page.main, update.main]) {
      assert.match(html, /None reported/);
      assert.doesNotMatch(html, /old-item/);
      assert.doesNotMatch(html, /90 tokens/);
      assert.doesNotMatch(html, /<ul>/);
      assert.doesNotMatch(html, /aria-expanded=/);
    }
  }
});
