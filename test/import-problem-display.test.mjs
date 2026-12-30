import test from "node:test";
import assert from "node:assert/strict";
import { renderPage } from "../packages/picker/src/picker-view.ts";
import { importProblemsView } from "../packages/picker/src/import-problems.ts";

test("shows validation problems in document order with escaped details", () => {
  const view = importProblemsView({
    status: "invalid",
    problems: [
      {
        line: 9,
        field: "items[0].name<&",
        message: "Bad <value> & unsafe",
        fix: 'Use "safe" text',
      },
      {
        line: 2,
        field: "version",
        message: "Invalid version",
        fix: "Use 1.2.3",
      },
    ],
  });

  const html = renderPage(view);
  assert.ok(html.indexOf("version") < html.indexOf("items[0].name&lt;&amp;"));
  assert.match(html, /Bad &lt;value&gt; &amp; unsafe/);
  assert.match(html, /Use &quot;safe&quot; text/);
  assert.match(html, /aria-live="polite"/);
  assert.match(html, /2 problems found/);
  assert.match(html, /Cancel import/);
  assert.doesNotMatch(html, /<script>alert/);
});

test("shows a concise generic validation message when no details are available", () => {
  const view = importProblemsView({ status: "invalid", problems: [] });
  assert.equal(view.announcement, "Belt is invalid.");
  assert.match(renderPage(view), /could not be validated/);
});

test("distinguishes every failure reason without showing source messages", async (t) => {
  const cases = [
    ["cancelled", "Import cancelled."],
    ["too-large", "The belt file exceeds the size limit."],
    ["timed-out", "Import timed out."],
    ["not-found", "The belt file could not be found."],
    ["not-text", "The belt content is not readable text."],
    ["unreachable", "The belt could not be read."],
    ["not-https", "The link must use HTTPS."],
    ["bad-redirect", "The link redirected too many times."],
  ];

  for (const [reason, expected] of cases) {
    await t.test(reason, () => {
      const view = importProblemsView({
        status: "failed",
        reason,
        message:
          "PRIVATE /home/person/belt.yaml https://private.example/x?token=secret",
      });
      const html = renderPage(view);
      assert.ok(html.includes(expected));
      assert.doesNotMatch(
        html,
        /PRIVATE|private\.example|token=secret|\/home\/person/,
      );
      assert.match(html, /Import failed:/);
      assert.match(html, /Cancel import/);
      assert.doesNotMatch(html, /name="action" value="(?:save|load)/);
    });
  }
});
