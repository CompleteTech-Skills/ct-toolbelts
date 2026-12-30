import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import {
  AGENT_PAGE_LIMIT,
  agentPageComparisonMarkdown,
  agentPageSearch,
  runAgentPageComparison,
} from "../experiments/agent-page-comparison.ts";
import {
  compareSearches,
  plainTextSearch,
} from "../experiments/index-comparison.ts";
import { startAgentQuery } from "../packages/core/src/agent-query-pages.ts";
import { estimateItemSize } from "../packages/core/src/item-size.ts";
import {
  SEARCH_CHOICE_SAMPLES,
  SYNTHETIC_INDEX_ENTRIES,
} from "./fixtures/search-choice-samples.mjs";

const REPORT_PATH = path.resolve(
  import.meta.dirname,
  "..",
  "docs",
  "research",
  "agent-page-comparison.md",
);

function selectComparisonJobs(samples) {
  const excludedNoSearch = [];
  const jobs = [];

  for (const sample of samples) {
    if (sample.expectedIntent === "no-search") {
      excludedNoSearch.push(sample.id);
      continue;
    }

    jobs.push({
      id: sample.id,
      query: sample.query.text,
      rightIds: [...sample.acceptableResultIds],
      wording: sample.wording === "literal" ? "same" : "different",
    });
  }

  return { jobs, excludedNoSearch };
}

function makeStore(entries) {
  const snapshot = entries.map((entry) => structuredClone(entry));
  return {
    all() {
      return snapshot.map((entry) => structuredClone(entry));
    },
  };
}

function makeSyntheticEntry(id, name, description, kind = "skill") {
  return {
    id,
    name,
    description,
    version: "1.0.0",
    kind: { value: kind, origin: "stated" },
    tasks: { value: [], origin: "stated" },
    category: { value: "testing-and-quality", origin: "stated" },
    sources: { value: [`https://example.test/${id}`], origin: "stated" },
    private: false,
    mayBeSaved: true,
  };
}

test("agent page comparison reproduces the offline report and records presentation cost", async () => {
  const { jobs, excludedNoSearch } = selectComparisonJobs(
    SEARCH_CHOICE_SAMPLES,
  );
  assert.equal(jobs.length, 21);
  assert.equal(excludedNoSearch.length, 6);

  const result = await runAgentPageComparison(jobs, SYNTHETIC_INDEX_ENTRIES);

  assert.deepEqual(result.totals, {
    jobs: 21,
    agentHits: 21,
    localHits: 21,
    plainHits: 21,
    agentTokens: 3527,
    localTokens: 2617,
    plainTokens: 1778,
    presentationTokens: 910,
    continuationHintJobs: 11,
    hiddenNoticeJobs: 0,
    flippedToWorseJobs: 0,
  });

  const screenshotParaphrase = result.observations.find(
    (row) => row.id === "single-screenshot-paraphrase",
  );
  assert.ok(screenshotParaphrase);
  assert.equal(screenshotParaphrase.agentTokens, 136);
  assert.equal(screenshotParaphrase.localTokens, 142);
  assert.equal(screenshotParaphrase.presentationTokens, -6);
  assert.equal(screenshotParaphrase.hasMore, false);

  const webAudit = result.observations.find(
    (row) => row.id === "several-web-audit-literal",
  );
  assert.ok(webAudit);
  assert.equal(webAudit.agentTokens, 257);
  assert.equal(webAudit.localTokens, 152);
  assert.equal(webAudit.presentationTokens, 105);
  assert.equal(webAudit.hasMore, true);

  const generated = agentPageComparisonMarkdown(result).trimEnd();
  const reportText = (await readFile(REPORT_PATH, "utf8")).replace(
    /\r\n/g,
    "\n",
  );

  assert.ok(
    reportText.includes(generated),
    "docs/research/agent-page-comparison.md must contain the exact agentPageComparisonMarkdown output",
  );
  assert.match(reportText, /estimate/i);
  assert.match(reportText, /No live model trials/i);

  for (const id of excludedNoSearch) {
    assert.ok(
      !generated.includes(`| ${id} |`),
      `no-search sample ${id} must not appear in comparison table`,
    );
  }
});

test("rendered agent page text includes references, explanations, and continuation hints", async () => {
  const store = makeStore(SYNTHETIC_INDEX_ENTRIES);
  const search = agentPageSearch(store);

  const withMore = await search("release notes changelog draft tests");
  assert.equal(withMore.ids.length, AGENT_PAGE_LIMIT);
  assert.match(
    withMore.text,
    /^Results 1-5 of \d+ \(more available; next offset 5\)/m,
  );
  assert.match(withMore.text, /matched: /);
  for (const id of withMore.ids) {
    assert.ok(
      withMore.text.includes(JSON.stringify(id)),
      `page text must include JSON-encoded reference ${JSON.stringify(id)}`,
    );
  }

  const withoutMore = await search("pdf tables");
  assert.ok(
    withoutMore.ids.length > 0 && withoutMore.ids.length < AGENT_PAGE_LIMIT,
  );
  assert.match(withoutMore.text, /end of results\)/);
  assert.doesNotMatch(withoutMore.text, /more available; next offset/);
});

test("hit calculation excludes hidden filter matches even when named in page notice text", async () => {
  const entries = [
    makeSyntheticEntry(
      "skill:target-hidden",
      "Zebra Lint Skill",
      "Check zebra lint rules for release docs.",
      "skill",
    ),
    makeSyntheticEntry(
      "tool:visible-other",
      "Zebra Tool",
      "Inspect zebra lint output.",
      "tool",
    ),
  ];
  const store = makeStore(entries);
  const filters = { kind: "tool" };

  const session = startAgentQuery(store, {
    text: "zebra lint",
    limit: AGENT_PAGE_LIMIT,
    filters,
  });
  assert.deepEqual(session.firstPage.refs, ["tool:visible-other"]);
  assert.equal(session.firstPage.hiddenTotal, 1);
  assert.ok(
    session.firstPage.text.includes(JSON.stringify("skill:target-hidden")),
    "hidden entry reference should appear in the rendered notice text",
  );
  assert.match(session.firstPage.text, /Notice: Filters hid 1 word match/);

  const jobs = [
    {
      id: "hidden-right-answer",
      query: "zebra lint",
      rightIds: ["skill:target-hidden"],
      wording: "same",
    },
  ];
  const agent = agentPageSearch(store, { filters });
  const plain = plainTextSearch(entries);
  const comparison = await compareSearches(jobs, agent, plain);

  assert.equal(comparison.jobs[0].index.hit, false);
  assert.equal(comparison.jobs[0].plain.hit, true);
  assert.equal(comparison.jobs[0].worse, true);
  assert.equal(
    comparison.jobs[0].index.tokens,
    estimateItemSize(session.firstPage.text),
  );
});

test("hit calculation excludes a sixth matching result on the next page", async () => {
  const entries = [
    makeSyntheticEntry("skill:top-1", "Alpha Gamma", "Alpha gamma rule one."),
    makeSyntheticEntry("skill:top-2", "Alpha Gamma", "Alpha gamma rule two."),
    makeSyntheticEntry("skill:top-3", "Alpha Gamma", "Alpha gamma rule three."),
    makeSyntheticEntry("skill:top-4", "Alpha Gamma", "Alpha gamma rule four."),
    makeSyntheticEntry("skill:top-5", "Alpha Gamma", "Alpha gamma rule five."),
    makeSyntheticEntry("skill:sixth-right", "Alpha", "Only alpha rule six."),
  ];
  const store = makeStore(entries);
  const query = "alpha gamma";

  const session = startAgentQuery(store, {
    text: query,
    limit: AGENT_PAGE_LIMIT,
  });
  assert.equal(session.firstPage.total, 6);
  assert.equal(session.firstPage.refs.length, AGENT_PAGE_LIMIT);
  assert.equal(session.firstPage.hasMore, true);
  assert.ok(!session.firstPage.refs.includes("skill:sixth-right"));
  assert.match(
    session.firstPage.text,
    /Results 1-5 of 6 \(more available; next offset 5\)/,
  );

  const secondPage = session.nextPage();
  assert.ok(secondPage);
  assert.deepEqual(secondPage.refs, ["skill:sixth-right"]);

  const jobs = [
    {
      id: "sixth-right-answer",
      query,
      rightIds: ["skill:sixth-right"],
      wording: "same",
    },
  ];
  const comparison = await compareSearches(
    jobs,
    agentPageSearch(store),
    plainTextSearch(entries),
  );

  assert.equal(comparison.jobs[0].index.hit, false);
  assert.equal(
    comparison.jobs[0].index.tokens,
    estimateItemSize(session.firstPage.text),
  );
});
