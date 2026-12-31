import test from "node:test";
import assert from "node:assert/strict";
import { renderNodes } from "../packages/picker/src/picker-view.ts";
import { pickerResultScoreContext } from "../packages/picker/src/picker-result-score-context.ts";

function makeRow(overrides = {}) {
  return {
    id: "skill-1",
    kind: "skill",
    name: "Example skill",
    provider: "example-team",
    sources: [],
    trust: "Trust not known",
    scores: [],
    ...overrides,
  };
}

function scoreLines(html) {
  return Array.from(html.matchAll(/<li>(.*?)<\/li>/gs), ([, line]) =>
    line.replace(/<\/?span\b[^>]*>/g, ""),
  );
}

test("keeps the value and maximum in left-to-right order after a Hebrew label", () => {
  const label = "איכות";
  const row = makeRow({
    sources: ["alpha"],
    scores: [{ source: "alpha", label, value: 0, max: 5 }],
  });
  const html = renderNodes([pickerResultScoreContext(row)]);

  assert.ok(
    html.includes(
      `<span dir="auto">${renderNodes([label])}</span>: ` +
        '<span dir="ltr"><span dir="ltr">0</span> / <span dir="ltr">5</span></span>',
    ),
  );
});

test("isolates quoted Arabic ratings from a maximum or its absence", () => {
  const value = "جيد";
  const row = makeRow({
    sources: ["alpha"],
    scores: [
      { source: "alpha", label: "Rating", value, max: 0 },
      { source: "alpha", label: "Rating", value },
    ],
  });
  const html = renderNodes([pickerResultScoreContext(row)]);
  const rating = `<span dir="auto">${renderNodes([`"${value}"`])}</span>`;

  assert.ok(
    html.includes(
      `<span dir="ltr">${rating} / <span dir="ltr">0</span></span>`,
    ),
  );
  assert.ok(html.includes(`${rating} (no maximum supplied)`));
});

test("keeps right-to-left names, IDs and unlisted sources separate from fixed wording", () => {
  const row = makeRow({
    name: "مثال",
    id: "معرف-1",
    scores: [{ source: "מקור", label: "Stars", value: 1 }],
  });
  const html = renderNodes([pickerResultScoreContext(row)]);

  assert.ok(
    html.includes('Published site scores for <span dir="auto">مثال</span>'),
  );
  assert.ok(html.includes('Result ID: <span dir="auto">معرف-1</span>'));
  assert.ok(
    html.includes('<span dir="auto">מקור</span> (not in listed sources)'),
  );
});

test("groups same score label from two sources with different supplied maxima", () => {
  const row = makeRow({
    sources: ["skills.sh", "skillsmp"],
    scores: [
      { source: "skills.sh", label: "Popularity", value: 8, max: 10 },
      { source: "skillsmp", label: "Popularity", value: 8, max: 100 },
    ],
  });
  const before = structuredClone(row);
  const html = renderNodes([pickerResultScoreContext(row)]);

  assert.match(html, /Published site scores for Example skill/);
  assert.match(html, /Result ID: skill-1/);
  assert.match(html, /<h3[^>]*>skills\.sh<\/h3>/);
  assert.match(html, /<h3[^>]*>skillsmp<\/h3>/);
  assert.deepEqual(scoreLines(html), [
    "Popularity: 8 / 10",
    "Popularity: 8 / 100",
  ]);
  assert.doesNotMatch(
    html,
    /80%|0\.8|average|combined|normalized|recommended|better|higher|trusted|safe/i,
  );
  assert.deepEqual(row, before);
});

test("distinguishes numeric zero and textual ratings from listed sources with no reported score", () => {
  const row = makeRow({
    sources: ["alpha", "beta", "gamma", "delta"],
    scores: [
      { source: "alpha", label: "Rating", value: 0, max: 5 },
      { source: "beta", label: "Rating", value: "A+", max: undefined },
      { source: "gamma", label: "Zero max", value: 0, max: 0 },
    ],
  });
  const html = renderNodes([pickerResultScoreContext(row)]);

  assert.match(html, /<h3[^>]*>alpha<\/h3>/);
  assert.match(html, /<h3[^>]*>beta<\/h3>/);
  assert.match(html, /<h3[^>]*>gamma<\/h3>/);
  assert.deepEqual(scoreLines(html), [
    "Rating: 0 / 5",
    "Rating: &quot;A+&quot; (no maximum supplied)",
    "Zero max: 0 / 0",
  ]);
  assert.match(html, /<h3[^>]*>delta<\/h3>/);
  assert.match(html, /No score reported by this source\./);
});

test("preserves repeated labels within the same source in order", () => {
  const row = makeRow({
    sources: ["alpha"],
    scores: [
      { source: "alpha", label: "Stars", value: 12 },
      { source: "alpha", label: "Stars", value: 4, max: 5 },
      { source: "alpha", label: "Stars", value: "high" },
    ],
  });
  const html = renderNodes([pickerResultScoreContext(row)]);

  assert.deepEqual(scoreLines(html), [
    "Stars: 12 (no maximum supplied)",
    "Stars: 4 / 5",
    "Stars: &quot;high&quot; (no maximum supplied)",
  ]);
});

test("deduplicates repeated source names and includes unlisted sources carrying scores", () => {
  const row = makeRow({
    sources: ["alpha", "alpha", "beta"],
    scores: [
      { source: "alpha", label: "Downloads", value: 10 },
      { source: "unlisted", label: "Rank", value: 3 },
    ],
  });
  const html = renderNodes([pickerResultScoreContext(row)]);

  assert.equal((html.match(/<h3[^>]*>alpha<\/h3>/g) ?? []).length, 1);
  assert.match(html, /<h3[^>]*>beta<\/h3>/);
  assert.match(html, /No score reported by this source\./);
  assert.match(html, /<h3[^>]*>unlisted \(not in listed sources\)<\/h3>/);
  assert.deepEqual(scoreLines(html), [
    "Downloads: 10 (no maximum supplied)",
    "Rank: 3 (no maximum supplied)",
  ]);
});

test("renders unusual names, labels, sources, and textual values as escaped plain text", () => {
  const row = makeRow({
    id: '<img src=x onerror="alert(1)">',
    name: '<script>alert("name")</script> & مرحبا',
    sources: ['src"<b>x</b>'],
    scores: [
      {
        source: 'src"<b>x</b>',
        label: "<svg onload=1>score</svg>",
        value: '<a href="javascript:evil">bad</a>',
      },
    ],
  });
  const html = renderNodes([pickerResultScoreContext(row)]);

  assert.doesNotMatch(html, /<script\b|<img\b|<svg\b|<a\b|<b>/i);
  assert.match(html, /&lt;script&gt;alert\(&quot;name&quot;\)&lt;\/script&gt;/);
  assert.match(html, /dir="auto"/);
  assert.match(html, /&lt;img src=x onerror=&quot;alert\(1\)&quot;&gt;/);
  assert.match(html, /&lt;svg onload=1&gt;score&lt;\/svg&gt;/);
  assert.match(
    html,
    /&lt;a href=&quot;javascript:evil&quot;&gt;bad&lt;\/a&gt;/,
  );
});

test("returns null when a row has no listed sources and no scores", () => {
  assert.equal(pickerResultScoreContext(makeRow()), null);
});
