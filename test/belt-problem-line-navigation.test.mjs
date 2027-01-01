import test from "node:test";
import assert from "node:assert/strict";
import { renderPage } from "../packages/picker/src/picker-view.ts";
import { createBeltProblemLineNavigation } from "../packages/picker/src/belt-problem-line-navigation.ts";

const problem = (
  line,
  field,
  message = `Problem ${field}`,
  fix = `Fix ${field}`,
) => ({
  line,
  field,
  message,
  fix,
});

test("sorts unsorted diagnostics into affected locations and keeps same-line details together", () => {
  const navigation = createBeltProblemLineNavigation({
    status: "invalid",
    problems: [
      problem(900, "last"),
      problem(12, "first-at-12"),
      problem(2, "first"),
      problem(12, "second-at-12"),
    ],
  });

  let html = renderPage(navigation.view());
  assert.match(html, /Line 2/);
  assert.match(html, /1 of 3 affected locations/);
  assert.match(html, /Fix first/);
  assert.doesNotMatch(html, /first-at-12/);

  html = renderPage(navigation.handle({ action: ["belt-problem-line-next"] }));
  assert.match(html, /Line 12/);
  assert.match(html, /2 of 3 affected locations/);
  assert.ok(html.indexOf("first-at-12") < html.indexOf("second-at-12"));
  assert.match(html, /Fix first-at-12/);
  assert.match(html, /Fix second-at-12/);

  html = renderPage(navigation.handle({ action: ["belt-problem-line-next"] }));
  assert.match(html, /Line 900/);
  assert.match(html, /3 of 3 affected locations/);
  assert.match(html, /All problems/);
});

test("keeps document-level problems reachable as a separate navigation location", () => {
  const navigation = createBeltProblemLineNavigation({
    status: "invalid",
    problems: [problem(0, "document", "Document issue", "Review the document")],
  });

  const html = renderPage(navigation.view());
  assert.match(html, /Document level/);
  assert.match(html, /1 of 1 affected locations/);
  assert.match(html, /Review the document/);
  assert.match(html, /All problems/);
});

test("returns to the full list and replaces stale locations when a corrected document arrives", () => {
  const navigation = createBeltProblemLineNavigation({
    status: "invalid",
    problems: [problem(700, "old")],
  });
  navigation.handle({ action: ["belt-problem-line-all"] });
  assert.match(renderPage(navigation.view()), /1 problem found/);
  assert.match(renderPage(navigation.view()), /old/);

  const html = renderPage(
    navigation.replaceDocument({
      status: "invalid",
      problems: [problem(4, "corrected-doc")],
    }),
  );
  assert.match(html, /Line 4/);
  assert.match(html, /corrected-doc/);
  assert.doesNotMatch(html, /Line 700|old/);
});

test("keeps the existing full problem list available when no precise line exists", () => {
  const navigation = createBeltProblemLineNavigation({
    status: "invalid",
    problems: [problem(-1, "document"), problem(-1, "another-document")],
  });
  const fullList = navigation.handle({ action: ["belt-problem-line-all"] });
  const html = renderPage(fullList);
  assert.match(html, /2 problems found/);
  assert.match(html, /another-document/);
  assert.match(html, /document/);
});
