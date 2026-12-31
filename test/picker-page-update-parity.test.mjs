import test from "node:test";
import assert from "node:assert/strict";
import {
  actionForm,
  el,
  PICKER_ANNOUNCEMENT_ID,
  PICKER_MAIN_ID,
  renderNodes,
  renderPage,
  renderUpdate,
} from "../packages/picker/src/picker-view.ts";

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

function buildViewSequence() {
  return [
    {
      name: "initial",
      view: {
        title: "Choose checks & options",
        body: [
          el(
            "p",
            { id: "summary-desc" },
            "Line one: review scope & defaults.\nLine two: <draft> values stay local.",
          ),
          actionForm(
            "apply-selection",
            {
              session: "draft-1",
              revision: "1",
              selected: "lint,test",
            },
            el(
              "fieldset",
              {},
              el("legend", {}, "Execution mode"),
              el(
                "label",
                {},
                el("input", {
                  type: "radio",
                  name: "mode",
                  value: "safe",
                  checked: true,
                }),
                "Safe mode",
              ),
              el(
                "label",
                {},
                el("input", {
                  type: "radio",
                  name: "mode",
                  value: "strict",
                }),
                "Strict mode",
              ),
            ),
            el(
              "fieldset",
              {},
              el("legend", {}, "Included checks"),
              el(
                "label",
                {},
                el("input", {
                  type: "checkbox",
                  name: "check",
                  value: "lint",
                  checked: true,
                }),
                "Lint",
              ),
              el(
                "label",
                {},
                el("input", {
                  type: "checkbox",
                  name: "check",
                  value: "typecheck",
                }),
                "Typecheck",
              ),
              el(
                "label",
                {},
                el("input", {
                  type: "checkbox",
                  name: "check",
                  value: "test",
                  checked: true,
                }),
                "Test",
              ),
            ),
            el(
              "label",
              { for: "channel" },
              "Release channel",
              el(
                "select",
                { id: "channel", name: "channel" },
                el("option", { value: "stable", selected: true }, "Stable"),
                el("option", { value: "preview" }, "Preview"),
              ),
            ),
            el(
              "pre",
              {},
              "First note line\nSecond note line with \"quotes\" & 'apostrophes'",
            ),
            el("button", { type: "submit" }, "Apply selection"),
          ),
        ],
        announcement: '2 checks selected for <draft-1> & channel "stable".',
      },
      expectedAction: "apply-selection",
      expectedHidden: {
        session: "draft-1",
        revision: "1",
        selected: "lint,test",
      },
      expectedSelectedOption: '<option value="stable" selected>Stable</option>',
      expectedCheckName: "check",
      expectedCheckCount: 3,
      expectedDescriptionSubstring:
        "Line one: review scope &amp; defaults.\nLine two: &lt;draft&gt; values stay local.",
    },
    {
      name: "updated-announcement",
      view: {
        title: "Confirm checks (step 2)",
        body: [
          el(
            "p",
            { id: "summary-desc" },
            "Line one: updated scope.\nLine two: confirm before continuing.",
          ),
          actionForm(
            "confirm-selection",
            {
              session: "draft-1",
              revision: "2",
              selected: "typecheck,test",
            },
            el(
              "fieldset",
              {},
              el("legend", {}, "Execution mode"),
              el(
                "label",
                {},
                el("input", {
                  type: "radio",
                  name: "mode",
                  value: "safe",
                }),
                "Safe mode",
              ),
              el(
                "label",
                {},
                el("input", {
                  type: "radio",
                  name: "mode",
                  value: "strict",
                  checked: true,
                }),
                "Strict mode",
              ),
            ),
            el(
              "fieldset",
              {},
              el("legend", {}, "Included checks"),
              el(
                "label",
                {},
                el("input", {
                  type: "checkbox",
                  name: "check",
                  value: "lint",
                }),
                "Lint",
              ),
              el(
                "label",
                {},
                el("input", {
                  type: "checkbox",
                  name: "check",
                  value: "typecheck",
                  checked: true,
                }),
                "Typecheck",
              ),
              el(
                "label",
                {},
                el("input", {
                  type: "checkbox",
                  name: "check",
                  value: "test",
                  checked: true,
                }),
                "Test",
              ),
            ),
            el(
              "label",
              { for: "channel" },
              "Release channel",
              el(
                "select",
                { id: "channel", name: "channel" },
                el("option", { value: "stable" }, "Stable"),
                el("option", { value: "preview", selected: true }, "Preview"),
              ),
            ),
            el("pre", {}, "Updated line A\nUpdated line B"),
            el("button", { type: "submit" }, "Confirm selection"),
          ),
        ],
        announcement: "Selection updated: switched to strict mode & preview.",
      },
      expectedAction: "confirm-selection",
      expectedHidden: {
        session: "draft-1",
        revision: "2",
        selected: "typecheck,test",
      },
      expectedSelectedOption:
        '<option value="preview" selected>Preview</option>',
      expectedCheckName: "check",
      expectedCheckCount: 3,
      expectedDescriptionSubstring:
        "Line one: updated scope.\nLine two: confirm before continuing.",
    },
    {
      name: "cleared-announcement",
      view: {
        title: "Selection summary",
        body: [
          el(
            "p",
            { id: "summary-desc" },
            "Summary line 1\nSummary line 2: no active announcement.",
          ),
          actionForm(
            "reopen-selection",
            {
              session: "draft-1",
              revision: "3",
              selected: "test",
            },
            el(
              "fieldset",
              {},
              el("legend", {}, "Included checks"),
              el(
                "label",
                {},
                el("input", {
                  type: "checkbox",
                  name: "check",
                  value: "lint",
                }),
                "Lint",
              ),
              el(
                "label",
                {},
                el("input", {
                  type: "checkbox",
                  name: "check",
                  value: "test",
                  checked: true,
                }),
                "Test",
              ),
            ),
            el(
              "label",
              { for: "channel" },
              "Release channel",
              el(
                "select",
                { id: "channel", name: "channel" },
                el("option", { value: "stable", selected: true }, "Stable"),
                el("option", { value: "preview" }, "Preview"),
              ),
            ),
            el("button", { type: "submit" }, "Reopen selection"),
          ),
        ],
        announcement: null,
      },
      expectedAction: "reopen-selection",
      expectedHidden: {
        session: "draft-1",
        revision: "3",
        selected: "test",
      },
      expectedSelectedOption: '<option value="stable" selected>Stable</option>',
      expectedCheckName: "check",
      expectedCheckCount: 2,
      expectedDescriptionSubstring:
        "Summary line 1\nSummary line 2: no active announcement.",
    },
    {
      name: "restored-announcement",
      view: {
        title: "Ready to review",
        body: [
          el("p", { id: "summary-desc" }, "Final line 1\nFinal line 2"),
          actionForm(
            "submit-review",
            {
              session: "draft-1",
              revision: "4",
              selected: "lint,typecheck,test",
            },
            el(
              "fieldset",
              {},
              el("legend", {}, "Final checks"),
              el(
                "label",
                {},
                el("input", {
                  type: "checkbox",
                  name: "check",
                  value: "lint",
                  checked: true,
                }),
                "Lint",
              ),
              el(
                "label",
                {},
                el("input", {
                  type: "checkbox",
                  name: "check",
                  value: "typecheck",
                  checked: true,
                }),
                "Typecheck",
              ),
              el(
                "label",
                {},
                el("input", {
                  type: "checkbox",
                  name: "check",
                  value: "test",
                  checked: true,
                }),
                "Test",
              ),
            ),
            el(
              "label",
              { for: "channel" },
              "Release channel",
              el(
                "select",
                { id: "channel", name: "channel" },
                el("option", { value: "stable" }, "Stable"),
                el("option", { value: "preview", selected: true }, "Preview"),
              ),
            ),
            el("button", { type: "submit" }, "Submit review"),
          ),
        ],
        announcement: "Ready to review all 3 checks.",
      },
      expectedAction: "submit-review",
      expectedHidden: {
        session: "draft-1",
        revision: "4",
        selected: "lint,typecheck,test",
      },
      expectedSelectedOption:
        '<option value="preview" selected>Preview</option>',
      expectedCheckName: "check",
      expectedCheckCount: 3,
      expectedDescriptionSubstring: "Final line 1\nFinal line 2",
    },
  ];
}

test("renderPage and renderUpdate stay equivalent across grouped forms, multiline text, and announcements", () => {
  const steps = buildViewSequence();

  for (const step of steps) {
    const pageHtml = renderPage(step.view);
    const page = extractPageParts(pageHtml);
    const update = renderUpdate(step.view);
    const renderedBody = renderNodes(step.view.body);

    assert.equal(update.title, step.view.title, `${step.name}: update title`);
    assert.equal(
      page.title,
      escapeHtml(update.title),
      `${step.name}: <title> matches escaped update title`,
    );
    assert.equal(
      page.heading,
      escapeHtml(update.title),
      `${step.name}: <h1> matches escaped update title`,
    );
    assert.equal(
      unescapeHtml(page.title),
      update.title,
      `${step.name}: unescaped <title> matches update title`,
    );

    assert.equal(
      update.main,
      renderedBody,
      `${step.name}: update main matches renderNodes`,
    );
    assert.equal(
      page.main,
      update.main,
      `${step.name}: page main matches update main`,
    );

    if (step.view.announcement === null) {
      assert.equal(
        update.announcement,
        null,
        `${step.name}: update announcement is null`,
      );
      assert.equal(
        page.announcement,
        "",
        `${step.name}: page live region is empty when announcement is null`,
      );
    } else {
      assert.equal(
        update.announcement,
        step.view.announcement,
        `${step.name}: update announcement text`,
      );
      assert.equal(
        page.announcement,
        escapeHtml(update.announcement),
        `${step.name}: page live region matches escaped announcement`,
      );
      assert.equal(
        unescapeHtml(page.announcement),
        update.announcement,
        `${step.name}: unescaped live region matches update announcement`,
      );
    }

    assert.ok(
      update.main.includes("<fieldset><legend>"),
      `${step.name}: grouped fieldset and legend rendered`,
    );
    assert.ok(
      update.main.includes('<form method="post" action="/action">'),
      `${step.name}: actionForm posts to /action`,
    );
    assert.ok(
      update.main.includes(
        `<input type="hidden" name="action" value="${escapeHtml(step.expectedAction)}">`,
      ),
      `${step.name}: hidden action input rendered`,
    );
    for (const [key, value] of Object.entries(step.expectedHidden)) {
      assert.ok(
        update.main.includes(
          `<input type="hidden" name="${escapeHtml(key)}" value="${escapeHtml(value)}">`,
        ),
        `${step.name}: hidden input ${key} rendered`,
      );
    }
    assert.ok(
      update.main.includes(step.expectedSelectedOption),
      `${step.name}: selected option rendered`,
    );
    assert.ok(
      update.main.includes(step.expectedDescriptionSubstring),
      `${step.name}: multiline description preserved`,
    );
    assert.equal(
      countMatches(
        update.main,
        new RegExp(
          `<input type="checkbox" name="${step.expectedCheckName}"[\\s>]`,
          "g",
        ),
      ),
      step.expectedCheckCount,
      `${step.name}: repeated checkbox name count`,
    );
    assert.doesNotMatch(
      update.main,
      /<script\b/i,
      `${step.name}: no script tag inside main content`,
    );
  }
});

test("applying updates in memory preserves one stable main region and announcement target", () => {
  const steps = buildViewSequence();
  const initialPage = extractPageParts(renderPage(steps[0].view));

  const mainRegion = {
    id: PICKER_MAIN_ID,
    innerHTML: initialPage.main,
  };
  const announcementTarget = {
    id: PICKER_ANNOUNCEMENT_ID,
    textContent: unescapeHtml(initialPage.announcement),
  };
  const doc = {
    title: unescapeHtml(initialPage.title),
    heading: unescapeHtml(initialPage.heading),
    main: mainRegion,
    announcement: announcementTarget,
  };

  for (const step of steps) {
    const update = renderUpdate(step.view);
    const freshPage = extractPageParts(renderPage(step.view));

    doc.title = update.title;
    doc.heading = update.title;
    doc.main.innerHTML = update.main;
    doc.announcement.textContent =
      typeof update.announcement === "string" ? update.announcement : "";

    assert.equal(
      doc.main,
      mainRegion,
      `${step.name}: main region stays stable`,
    );
    assert.equal(
      doc.announcement,
      announcementTarget,
      `${step.name}: announcement target stays stable`,
    );
    assert.equal(
      doc.title,
      unescapeHtml(freshPage.title),
      `${step.name}: document title parity`,
    );
    assert.equal(
      doc.heading,
      unescapeHtml(freshPage.heading),
      `${step.name}: heading parity`,
    );
    assert.equal(
      doc.main.innerHTML,
      freshPage.main,
      `${step.name}: main innerHTML parity`,
    );
    assert.equal(
      doc.announcement.textContent,
      unescapeHtml(freshPage.announcement),
      `${step.name}: live text parity`,
    );
  }

  // Confirm the cleared step explicitly emptied the live target.
  const cleared = renderUpdate(steps[2].view);
  assert.equal(cleared.announcement, null);
  assert.equal(extractPageParts(renderPage(steps[2].view)).announcement, "");
});
