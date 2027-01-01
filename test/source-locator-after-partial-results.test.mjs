import assert from "node:assert/strict";
import test from "node:test";
import { pickerResultSourceLocator } from "../packages/picker/src/picker-result-source-locator.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";
import {
  searchStateFrom,
  searchView,
} from "../packages/picker/src/search-view.ts";
import {
  compareSkippedSourceResultImpact,
  searchViewWithSkippedSourceResultImpact,
} from "../packages/picker/src/skipped-source-result-impact.ts";

function row(id, sources, overrides = {}) {
  return {
    id,
    kind: "skill",
    name: "Deploy check",
    provider: "team-a",
    sources,
    trust: "Trust not known",
    scores: [],
    ...overrides,
  };
}

function skip(
  source,
  reason,
  message = `${source} could not be reached`,
  extra = {},
) {
  return { source, reason, message, ...extra };
}

function snapshot(
  rows,
  skipped = [],
  respondingSources = 1,
  text = "deploy check",
) {
  return {
    state: searchStateFrom(text, rows, skipped, respondingSources),
  };
}

const ids = (rows) => rows.map((entry) => entry.id);

test("tracks surviving support, exclusive loss, same-name provider split, and a newly listing source", () => {
  const previous = snapshot(
    [
      row("shared-1", ["alpha", "beta"], {
        scores: [
          { source: "alpha", label: "Stars", value: 42 },
          { source: "beta", label: "Rating", value: 4, max: 5 },
        ],
      }),
      row("excl-alpha", ["alpha"], {
        name: "Alpha exclusive",
        scores: [{ source: "alpha", label: "Stars", value: 7 }],
      }),
      row("dup-name-b", ["beta"], {
        provider: "team-b",
        scores: [{ source: "beta", label: "Rating", value: 5, max: 5 }],
      }),
      row("gamma-only", ["gamma"], {
        name: "Gamma helper",
        provider: "team-c",
        scores: [{ source: "gamma", label: "Rank", value: 1 }],
      }),
    ],
    [],
    3,
  );

  // alpha is skipped; gamma starts listing shared-1 while beta keeps both rows.
  const partial = snapshot(
    [
      row("dup-name-b", ["beta"], {
        provider: "team-b",
        scores: [{ source: "beta", label: "Rating", value: 5, max: 5 }],
      }),
      row("shared-1", ["beta", "gamma"], {
        scores: [
          { source: "beta", label: "Rating", value: 4, max: 5 },
          { source: "gamma", label: "Rank", value: 3 },
        ],
      }),
      row("gamma-only", ["gamma"], {
        name: "Gamma helper",
        provider: "team-c",
        scores: [{ source: "gamma", label: "Rank", value: 1 }],
      }),
    ],
    [skip("alpha", "timeout", "Timed out after 5s")],
    2,
  );

  const originals = structuredClone([previous, partial]);
  const impact = compareSkippedSourceResultImpact(previous, partial);
  assert.ok(impact);
  assert.deepEqual(
    impact.sources.map((group) => group.source),
    ["alpha"],
  );
  assert.deepEqual(impact.sources[0].reasons, ["timeout"]);
  assert.deepEqual(ids(impact.sources[0].absentOnlyHere), ["excl-alpha"]);
  assert.deepEqual(impact.sources[0].absentShared, []);
  assert.deepEqual(ids(impact.sources[0].stillVisible), ["shared-1"]);
  assert.deepEqual(impact.sources[0].stillVisible[0].otherSources, [
    "beta",
    "gamma",
  ]);
  assert.deepEqual(impact.otherAbsent, []);
  assert.deepEqual(impact.totals, {
    absent: 1,
    absentOnlyHere: 1,
    absentShared: 0,
    stillVisible: 1,
  });

  // Check pickerResultSourceLocator for every source.
  const alphaHtml = renderNodes([
    pickerResultSourceLocator(partial.state, "alpha"),
  ]);
  assert.match(alphaHtml, /Results from alpha/);
  assert.match(alphaHtml, /No displayed results are listed on this source\./);
  assert.match(alphaHtml, /Skipped request for this source/);
  assert.match(alphaHtml, /timeout: Timed out after 5s/);
  assert.doesNotMatch(alphaHtml, /excl-alpha|shared-1|dup-name-b|gamma-only/);

  const betaHtml = renderNodes([
    pickerResultSourceLocator(partial.state, "beta"),
  ]);
  assert.match(betaHtml, /Results from beta/);
  assert.match(betaHtml, /Original result row 1 \(result-0\)/);
  assert.match(betaHtml, /Deploy check \(ID: dup-name-b\)/);
  assert.match(betaHtml, /No, listed only on this source/);
  assert.match(betaHtml, /Site scores from beta: Rating 5 \/ 5/);
  assert.match(betaHtml, /Original result row 2 \(result-1\)/);
  assert.match(betaHtml, /Deploy check \(ID: shared-1\)/);
  assert.match(betaHtml, /Yes, also listed on gamma/);
  assert.match(betaHtml, /Site scores from beta: Rating 4 \/ 5/);
  assert.doesNotMatch(betaHtml, /excl-alpha|gamma-only|Rank 3/);

  const gammaHtml = renderNodes([
    pickerResultSourceLocator(partial.state, "gamma"),
  ]);
  assert.match(gammaHtml, /Results from gamma/);
  assert.match(gammaHtml, /Original result row 2 \(result-1\)/);
  assert.match(gammaHtml, /Deploy check \(ID: shared-1\)/);
  assert.match(gammaHtml, /Yes, also listed on beta/);
  assert.match(gammaHtml, /Site scores from gamma: Rank 3/);
  assert.match(gammaHtml, /Original result row 3 \(result-2\)/);
  assert.match(gammaHtml, /Gamma helper \(ID: gamma-only\)/);
  assert.match(gammaHtml, /No, listed only on this source/);
  assert.match(gammaHtml, /Site scores from gamma: Rank 1/);
  assert.doesNotMatch(gammaHtml, /excl-alpha|dup-name-b|Rating 4 \/ 5/);

  // Compare with the rendered partial view and its impact section.
  const { view } = searchViewWithSkippedSourceResultImpact(previous, partial);
  const fullHtml = renderNodes(view.body);
  assert.match(fullHtml, /<h2>Partial results<\/h2>/);
  assert.match(fullHtml, /alpha: Timed out/);
  assert.match(fullHtml, /id="result-0".*team-b.*beta.*dup-name-b/s);
  assert.match(fullHtml, /id="result-1".*team-a.*beta, gamma.*shared-1/s);
  assert.match(fullHtml, /id="result-2".*team-c.*gamma.*gamma-only/s);
  assert.match(
    view.announcement,
    /3 results, 1 skipped source\. 1 earlier result is absent.*1 is still visible/,
  );

  const section = view.body.find(
    (node) => node.attrs?.id === "skipped-source-result-impact",
  );
  const sectionHtml = renderNodes([section]);
  assert.match(sectionHtml, /<h3>alpha — Timed out<\/h3>/);
  assert.match(sectionHtml, /Absent · Previously listed only here \(1\)/);
  assert.match(sectionHtml, /Alpha exclusive \(skill, ID excl-alpha\)/);
  assert.match(sectionHtml, /Still visible \(1\)/);
  assert.match(
    sectionHtml,
    /Deploy check \(skill, ID shared-1\)\. Now shown under beta, gamma\./,
  );
  assert.deepEqual([previous, partial], originals);
});

test("handles a return with results in a new order both with another skip and on full recovery", () => {
  const partial = snapshot(
    [
      row("dup-name-b", ["beta"], { provider: "team-b" }),
      row("shared-1", ["beta", "gamma"]),
      row("gamma-only", ["gamma"], {
        name: "Gamma helper",
        provider: "team-c",
      }),
    ],
    [skip("alpha", "timeout", "Timed out")],
    2,
  );

  // Return in a new order while beta is now rate-limited.
  const reorderedWithSkip = snapshot(
    [
      row("gamma-only", ["gamma"], {
        name: "Gamma helper",
        provider: "team-c",
      }),
      row("excl-alpha", ["alpha"], { name: "Alpha exclusive" }),
      row("shared-1", ["alpha", "gamma"]),
    ],
    [skip("beta", "limit-reached", "Rate limit", { retryAt: 0 })],
    2,
  );

  const impact = compareSkippedSourceResultImpact(partial, reorderedWithSkip);
  assert.ok(impact);
  assert.deepEqual(
    impact.sources.map((group) => group.source),
    ["beta"],
  );
  assert.deepEqual(impact.sources[0].reasons, ["limit-reached"]);
  assert.deepEqual(ids(impact.sources[0].absentOnlyHere), ["dup-name-b"]);
  assert.deepEqual(ids(impact.sources[0].stillVisible), ["shared-1"]);
  assert.deepEqual(impact.sources[0].stillVisible[0].otherSources, [
    "alpha",
    "gamma",
  ]);
  assert.deepEqual(impact.totals, {
    absent: 1,
    absentOnlyHere: 1,
    absentShared: 0,
    stillVisible: 1,
  });

  const alphaHtml = renderNodes([
    pickerResultSourceLocator(reorderedWithSkip.state, "alpha"),
  ]);
  assert.match(alphaHtml, /Original result row 2 \(result-1\).*excl-alpha/s);
  assert.match(alphaHtml, /Original result row 3 \(result-2\).*shared-1/s);
  assert.match(alphaHtml, /Yes, also listed on gamma/);

  const betaHtml = renderNodes([
    pickerResultSourceLocator(reorderedWithSkip.state, "beta"),
  ]);
  assert.match(betaHtml, /No displayed results are listed on this source\./);
  assert.match(betaHtml, /limit-reached: Rate limit/);

  const gammaHtml = renderNodes([
    pickerResultSourceLocator(reorderedWithSkip.state, "gamma"),
  ]);
  assert.match(gammaHtml, /Original result row 1 \(result-0\).*gamma-only/s);
  assert.match(gammaHtml, /Original result row 3 \(result-2\).*shared-1/s);
  assert.match(gammaHtml, /Yes, also listed on alpha/);

  const { view } = searchViewWithSkippedSourceResultImpact(
    partial,
    reorderedWithSkip,
  );
  const viewHtml = renderNodes(view.body);
  assert.match(
    viewHtml,
    /beta: Rate limit reached \(retry at 1970-01-01T00:00:00\.000Z\)/,
  );
  assert.match(viewHtml, /<h3>beta — Rate limit reached<\/h3>/);
  assert.match(viewHtml, /dup-name-b/);
  assert.match(viewHtml, /Now shown under alpha, gamma\./);

  // Full recovery in a new order clears skipped comparison and updates positions.
  const recovered = snapshot(
    [
      row("shared-1", ["alpha", "beta", "gamma"]),
      row("dup-name-b", ["beta"], { provider: "team-b" }),
    ],
    [],
    3,
  );
  assert.equal(compareSkippedSourceResultImpact(partial, recovered), null);
  const recoveredAlpha = renderNodes([
    pickerResultSourceLocator(recovered.state, "alpha"),
  ]);
  assert.match(recoveredAlpha, /Original result row 1 \(result-0\)/);
  assert.match(recoveredAlpha, /Yes, also listed on beta, gamma/);
  assert.doesNotMatch(recoveredAlpha, /Skipped request for this source/);

  const recoveredViewHtml = renderNodes(searchView(recovered.state).body);
  assert.doesNotMatch(recoveredViewHtml, /Partial results|Skipped sources/);
});

test("reports missing IDs and offline reasons across every source in an empty offline state", () => {
  const previous = snapshot(
    [
      row("dup-name-b", ["beta"], { provider: "team-b" }),
      row("shared-1", ["beta", "gamma"]),
      row("gamma-only", ["gamma"], {
        name: "Gamma helper",
        provider: "team-c",
      }),
    ],
    [skip("alpha", "timeout", "Timed out")],
    2,
  );

  const emptyOffline = snapshot(
    [],
    [
      skip("alpha", "offline", "No network"),
      skip("beta", "offline", "No network"),
      skip("gamma", "offline", "No network"),
    ],
    0,
  );

  assert.equal(emptyOffline.state.state, "offline");
  const { impact, view } = searchViewWithSkippedSourceResultImpact(
    previous,
    emptyOffline,
  );
  assert.ok(impact);
  assert.deepEqual(
    impact.sources.map((group) => group.source),
    ["alpha", "beta", "gamma"],
  );
  const [alpha, beta, gamma] = impact.sources;
  for (const group of [alpha, beta, gamma]) {
    assert.deepEqual(group.reasons, ["offline"]);
    assert.deepEqual(group.stillVisible, []);
  }
  assert.deepEqual(alpha.absentOnlyHere, []);
  assert.deepEqual(alpha.absentShared, []);
  assert.deepEqual(ids(beta.absentOnlyHere), ["dup-name-b"]);
  assert.deepEqual(ids(beta.absentShared), ["shared-1"]);
  assert.deepEqual(ids(gamma.absentOnlyHere), ["gamma-only"]);
  assert.deepEqual(ids(gamma.absentShared), ["shared-1"]);
  assert.deepEqual(impact.totals, {
    absent: 3,
    absentOnlyHere: 2,
    absentShared: 1,
    stillVisible: 0,
  });

  for (const source of ["alpha", "beta", "gamma"]) {
    const html = renderNodes([
      pickerResultSourceLocator(emptyOffline.state, source),
    ]);
    assert.match(html, new RegExp(`Results from ${source}`));
    assert.match(html, /No displayed results are listed on this source\./);
    assert.match(html, /offline: No network/);
    assert.match(html, /Offline refresh: these are saved results\./);
  }
  assert.equal(pickerResultSourceLocator(emptyOffline.state, "delta"), null);

  const html = renderNodes(view.body);
  assert.match(html, /<h2>Offline<\/h2>/);
  assert.match(html, /No saved results\./);
  assert.match(html, /alpha: Offline/);
  assert.match(html, /beta: Offline/);
  assert.match(html, /gamma: Offline/);
  assert.match(
    view.announcement,
    /^Offline\. 0 results, 3 skipped sources\..*3 earlier results are absent.*0 are still visible/,
  );
});

test("keeps result names, source labels, IDs, and skip details as plain text", () => {
  const skippedSource = 'Alpha <script>alert("src")</script>';
  const liveSource = "Beta & <img src=x onerror=alert(1)>";
  const xssName = "<script>alert('name')</script>";
  const xssId = 'id-"<svg onload=alert(2)>';
  const xssMessage = "<b>not markup</b>";

  const previous = snapshot(
    [row(xssId, [skippedSource, liveSource], { name: xssName })],
    [],
    2,
  );
  const partial = snapshot(
    [row(xssId, [liveSource], { name: xssName })],
    [skip(skippedSource, "bad-response", xssMessage)],
    1,
  );

  const skippedLocator = renderNodes([
    pickerResultSourceLocator(partial.state, skippedSource),
  ]);
  const liveLocator = renderNodes([
    pickerResultSourceLocator(partial.state, liveSource),
  ]);
  const { view } = searchViewWithSkippedSourceResultImpact(previous, partial);
  const section = view.body.find(
    (node) => node.attrs?.id === "skipped-source-result-impact",
  );
  const sectionHtml = renderNodes([section]);
  const fullHtml = renderNodes(view.body);

  for (const html of [skippedLocator, liveLocator, sectionHtml, fullHtml]) {
    assert.doesNotMatch(html, /<script\b|<img\b|<svg\b|<b>not markup<\/b>/i);
  }
  assert.match(
    skippedLocator,
    /&lt;script&gt;alert\(&quot;src&quot;\)&lt;\/script&gt;/,
  );
  assert.match(skippedLocator, /bad-response: &lt;b&gt;not markup&lt;\/b&gt;/);
  assert.match(
    liveLocator,
    /&lt;script&gt;alert\(&#39;name&#39;\)&lt;\/script&gt;/,
  );
  assert.match(liveLocator, /id-&quot;&lt;svg onload=alert\(2\)&gt;/);
  assert.match(
    sectionHtml,
    /Alpha &lt;script&gt;alert\(&quot;src&quot;\)&lt;\/script&gt; — Invalid response/,
  );
  assert.match(sectionHtml, /Beta &amp; &lt;img src=x onerror=alert\(1\)&gt;/);
  assert.doesNotMatch(
    skippedLocator + liveLocator + sectionHtml,
    /<(?:form|button|input|select|a)\b/i,
  );
});
