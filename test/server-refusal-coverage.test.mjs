import test from "node:test";
import assert from "node:assert/strict";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import { renderPage } from "../packages/picker/src/picker-view.ts";
import { explainServerChoiceImpact } from "../packages/picker/src/server-choice-impact.ts";

const hash = (ch) => `sha256:${ch.repeat(64)}`;

function skill(name, extra = {}) {
  return {
    kind: "skill",
    name,
    repo: "github.com/example-org/skills",
    path: `skills/${name}`,
    commit: "0123456789abcdef0123456789abcdef01234567",
    ...extra,
  };
}

function npmServer(server, pkg, tools) {
  return {
    kind: "tool",
    server,
    package: pkg,
    tools: tools.map(({ name, fingerprint }) => ({ name, fingerprint })),
  };
}

function urlServer(server, url, tools) {
  return {
    kind: "tool",
    server,
    url,
    tools: tools.map(({ name, fingerprint }) => ({ name, fingerprint })),
  };
}

function makeBelt(items) {
  return {
    format_version: 1,
    name: "coverage-fixture-belt",
    version: "1.0.0",
    description: "Synthetic belt fixture for server refusal coverage.",
    license: "CC-BY-4.0",
    tasks: ["review refusal coverage"],
    category: "testing-and-quality",
    items,
  };
}

test("two same-name tools with different definitions stay distinct and are not treated as interchangeable", () => {
  const fpA = hash("a");
  const fpB = hash("b");
  const belt = makeBelt([
    skill("review-notes"),
    npmServer("alpha", "npm:@example-org/alpha@1.0.0", [
      { name: "search", fingerprint: fpA },
      { name: "alpha_only", fingerprint: hash("c") },
    ]),
    npmServer("beta", "npm:@example-org/beta@2.0.0", [
      { name: "search", fingerprint: fpB },
    ]),
  ]);
  const original = structuredClone(belt);
  const known = [{ server: "alpha", package: "npm:@example-org/alpha@1.0.0" }];

  const impact = explainServerChoiceImpact({
    belt,
    known,
    answers: { beta: "refuse" },
  });

  assert.equal(impact.proposedOnly, true);
  assert.equal(impact.emptyRemainder, false);
  assert.equal(impact.hasExplicitRefusals, true);
  assert.equal(impact.hasUnresolvedChoices, false);
  assert.deepEqual(belt, original);

  assert.deepEqual(
    impact.disappearedTools.map((entry) => entry.tool),
    [],
  );
  assert.deepEqual(
    impact.unaffectedTools.map((entry) => entry.tool),
    ["alpha_only"],
  );
  assert.deepEqual(
    impact.unaffectedSkills.map((entry) => entry.name),
    ["review-notes"],
  );

  assert.equal(impact.stillPresentTools.length, 1);
  const search = impact.stillPresentTools[0];
  assert.equal(search.tool, "search");
  assert.equal(search.status, "still-present-elsewhere");
  assert.equal(search.hasDistinctFingerprints, true);
  assert.equal(search.hasSeparateAddresses, true);
  assert.equal(search.matchingFingerprintOnSeparateAddresses, false);
  assert.deepEqual(search.distinctServers, ["alpha", "beta"]);
  assert.deepEqual(search.distinctFingerprints, [fpA, fpB]);
  assert.equal(search.remainingEntries.length, 1);
  assert.equal(search.remainingEntries[0].server, "alpha");
  assert.equal(search.remainingEntries[0].fingerprint, fpA);
  assert.equal(search.refusedEntries.length, 1);
  assert.equal(search.refusedEntries[0].server, "beta");
  assert.equal(search.refusedEntries[0].fingerprint, fpB);
  assert.match(search.explanation, /different definitions/i);
  assert.match(search.explanation, /not interchangeable/i);

  const html = renderPage(impact.view);
  assert.match(html, /alpha/);
  assert.match(html, /beta/);
  assert.match(html, new RegExp(fpA));
  assert.match(html, new RegExp(fpB));
  assert.match(html, /review-notes/);
  assert.match(html, /not treated as interchangeable|not interchangeable/i);
  assert.doesNotMatch(html, /replaced by|safe to swap|equivalent/i);
});

test("matching definitions at separate addresses remain distinct entries when one server is refused", () => {
  const sharedFp = hash("d");
  const belt = makeBelt([
    urlServer("primary-docs", "https://primary.example.test/mcp", [
      { name: "lookup", fingerprint: sharedFp },
    ]),
    urlServer("mirror-docs", "https://mirror.example.test/mcp", [
      { name: "lookup", fingerprint: sharedFp },
    ]),
  ]);
  const known = [
    { server: "primary-docs", url: "https://primary.example.test/mcp" },
  ];

  const impact = explainServerChoiceImpact({
    belt,
    known,
    answers: { "mirror-docs": "refuse" },
  });

  assert.equal(impact.disappearedTools.length, 0);
  assert.equal(impact.stillPresentTools.length, 1);

  const lookup = impact.stillPresentTools[0];
  assert.equal(lookup.tool, "lookup");
  assert.equal(lookup.status, "still-present-elsewhere");
  assert.equal(lookup.hasDistinctFingerprints, false);
  assert.equal(lookup.hasSeparateAddresses, true);
  assert.equal(lookup.matchingFingerprintOnSeparateAddresses, true);
  assert.deepEqual(lookup.distinctFingerprints, [sharedFp]);
  assert.deepEqual(lookup.distinctAddresses, [
    "https://primary.example.test/mcp",
    "https://mirror.example.test/mcp",
  ]);
  assert.equal(lookup.remainingEntries[0].server, "primary-docs");
  assert.equal(
    lookup.remainingEntries[0].address,
    "https://primary.example.test/mcp",
  );
  assert.equal(lookup.refusedEntries[0].server, "mirror-docs");
  assert.equal(
    lookup.refusedEntries[0].address,
    "https://mirror.example.test/mcp",
  );
  assert.match(lookup.explanation, /matching definition/i);
  assert.match(lookup.explanation, /separate addresses/i);
  assert.match(lookup.explanation, /not treated as interchangeable/i);

  const html = renderPage(impact.view);
  assert.match(html, /https:\/\/primary\.example\.test\/mcp/);
  assert.match(html, /https:\/\/mirror\.example\.test\/mcp/);
  assert.match(html, /distinct/i);
});

test("a blocked URL shows the requested path without its query or fragment", () => {
  const path = "https://a.example.test/v2/mcp";
  const fingerprint = hash("a");
  for (const suffix of ["?token=fixture-query", "#fixture-fragment"]) {
    const url = path + suffix;
    const impact = explainServerChoiceImpact({
      belt: makeBelt([
        urlServer("url", url, [{ name: "lookup", fingerprint }]),
      ]),
      known: [{ server: "url", url: "https://a.example.test/mcp" }],
    });

    const [lookup] = impact.disappearedTools;
    assert.equal(lookup.blockedEntries[0].excludedReason, "name-in-use");
    assert.deepEqual(lookup.distinctAddresses, [url]);
    const html = renderPage(impact.view);
    assert.doesNotMatch(html, /token=|fixture-query|fixture-fragment/);
    assert.ok(
      html.includes(`url (${path}, ${fingerprint}, blocked (name-in-use))`),
    );
  }
});

test("redacted URL labels distinguish full addresses consistently across tools and choices", () => {
  const path = "https://example.test/mcp";
  const first = `${path}?key=fixture-one`;
  const second = `${path}?key=fixture-two`;
  const third = `${second}#fixture-three`;
  const lookup = { name: "lookup", fingerprint: hash("a") };
  const list = { name: "list", fingerprint: hash("b") };
  const impact = explainServerChoiceImpact({
    belt: makeBelt([
      urlServer("present", first, [lookup, list]),
      urlServer("declined", second, [lookup]),
      urlServer("waiting", third, [lookup]),
      urlServer("setup", "https://EXAMPLE.test:443/mcp?key=fixture-one", [
        list,
      ]),
      urlServer("plain", path, [{ name: "other", fingerprint: hash("c") }]),
    ]),
    known: [{ server: "present", url: first }],
    answers: { declined: "refuse", setup: "add" },
  });

  const [coverage] = impact.stillPresentTools;
  assert.deepEqual(coverage.distinctAddresses, [first, second, third]);
  assert.equal(coverage.matchingFingerprintOnSeparateAddresses, true);
  const html = renderPage(impact.view);
  assert.doesNotMatch(html, /key=|fixture-one|fixture-two|fixture-three/);
  assert.equal(html.split(`present (${path} [address 1],`).length - 1, 2);
  assert.ok(html.includes(`declined (${path} [address 2],`));
  assert.ok(html.includes(`waiting (${path} [address 3],`));
  assert.ok(html.includes(`setup (${path} [address 1],`));
  assert.ok(html.includes(`plain (${path} [address 4],`));
});

test("a local server with no address stays visible without adding a location", () => {
  const url = "https://example.test/mcp";
  const tools = [{ name: "lookup", fingerprint: hash("a") }];
  const source = JSON.stringify(
    makeBelt([
      urlServer("alpha", url, tools),
      { kind: "tool", server: "beta", tools },
    ]),
  );
  const parsed = readBelt(source, "local");
  assert.equal(parsed.ok, true);
  const known = [{ server: "alpha", url }];
  const impact = explainServerChoiceImpact({ belt: parsed.belt, known });
  const [lookup] = impact.stillPresentTools;
  assert.equal(lookup.blockedEntries[0].server, "beta");
  assert.equal(lookup.blockedEntries[0].excludedReason, "no-address");
  assert.equal(lookup.blockedEntries[0].address, null);
  assert.equal(lookup.hasSeparateAddresses, false);
  assert.equal(lookup.matchingFingerprintOnSeparateAddresses, false);
  assert.deepEqual(lookup.distinctAddresses, [url]);
  const html = renderPage(impact.view);
  assert.match(html, /beta \(no address, .*blocked \(no-address\)/);
  assert.doesNotMatch(html, /separate addresses/i);

  const present = explainServerChoiceImpact({
    belt: parsed.belt,
    known: [...known, { server: "beta" }],
  });
  const [available] = present.unaffectedTools;
  assert.equal(available.remainingEntries.length, 2);
  assert.equal(available.hasSeparateAddresses, false);
  assert.equal(available.matchingFingerprintOnSeparateAddresses, false);
});

test("equivalent HTTPS URLs count once while each server keeps its original URL", () => {
  const url = "https://example.test/mcp";
  const alias = "https://EXAMPLE.test:443/mcp";
  const tools = [{ name: "lookup", fingerprint: hash("a") }];
  const parsed = readBelt(
    JSON.stringify(
      makeBelt([
        urlServer("alpha", url, tools),
        urlServer("beta", alias, tools),
      ]),
    ),
    "portable",
  );
  assert.equal(parsed.ok, true);
  const impact = explainServerChoiceImpact({
    belt: parsed.belt,
    known: [{ server: "alpha", url }],
    answers: { beta: "refuse" },
  });
  assert.equal(impact.remainderResult.plan.offers[0].url, url);
  const [lookup] = impact.stillPresentTools;
  assert.deepEqual(
    lookup.originalEntries.map(({ server, address, status }) => [
      server,
      address,
      status,
    ]),
    [
      ["alpha", url, "present"],
      ["beta", alias, "refused"],
    ],
  );
  assert.equal(lookup.hasSeparateAddresses, false);
  assert.equal(lookup.matchingFingerprintOnSeparateAddresses, false);
  assert.deepEqual(lookup.distinctAddresses, [url]);
  const html = renderPage(impact.view);
  assert.ok(html.includes(url));
  assert.ok(html.includes(alias));
  assert.doesNotMatch(html, /separate addresses/i);
});

test("invalid and ambiguous addresses do not count, but a valid conflicting URL does", () => {
  const url = "https://example.test/mcp";
  const other = "https://example.test/other";
  const tools = [{ name: "lookup", fingerprint: hash("a") }];
  const items = [
    urlServer("alpha", url, tools),
    urlServer("invalid", "not a URL", tools),
    npmServer("unpinned", "npm:lookup@latest", tools),
    { ...urlServer("ambiguous", other, tools), package: "npm:lookup@1.0.0" },
  ];
  const known = [
    { server: "alpha", url },
    { server: "conflict", url },
  ];
  const impact = explainServerChoiceImpact({ belt: makeBelt(items), known });
  const [lookup] = impact.stillPresentTools;
  assert.deepEqual(
    lookup.blockedEntries.map((entry) => entry.excludedReason),
    ["bad-address", "bad-address", "bad-address"],
  );
  assert.equal(lookup.hasSeparateAddresses, false);
  assert.equal(lookup.matchingFingerprintOnSeparateAddresses, false);
  assert.deepEqual(lookup.distinctAddresses, [url]);

  const html = renderPage(impact.view);
  assert.doesNotMatch(html, /not a URL|npm:lookup@latest|npm:lookup@1\.0\.0/);
  assert.match(html, /invalid \(invalid address, .*blocked \(bad-address\)/);
  assert.match(html, /unpinned \(invalid address, .*blocked \(bad-address\)/);
  assert.match(
    html,
    /ambiguous \(ambiguous address, .*blocked \(bad-address\)/,
  );

  const conflict = explainServerChoiceImpact({
    belt: makeBelt([...items, urlServer("conflict", other, tools)]),
    known,
  });
  const [split] = conflict.stillPresentTools;
  assert.equal(split.blockedEntries.at(-1).excludedReason, "name-in-use");
  assert.deepEqual(split.distinctAddresses, [url, other]);
  assert.equal(split.hasSeparateAddresses, true);
  assert.equal(split.matchingFingerprintOnSeparateAddresses, true);
});

test("package locations use the exact specification including version", () => {
  const pkg = "npm:lookup@1.0.0";
  const tools = [{ name: "lookup", fingerprint: hash("a") }];
  for (const other of [pkg, "npm:lookup@1.0.1", "oci:lookup@1.0.0"]) {
    const impact = explainServerChoiceImpact({
      belt: makeBelt([
        npmServer("alpha", pkg, tools),
        npmServer("beta", other, tools),
      ]),
      known: [{ server: "alpha", package: pkg }],
      answers: { beta: "refuse" },
    });
    const [lookup] = impact.stillPresentTools;
    assert.equal(lookup.hasSeparateAddresses, other !== pkg);
    assert.equal(lookup.matchingFingerprintOnSeparateAddresses, other !== pkg);
  }
});

test("reversing a choice updates coverage without mutating previous inputs or results", () => {
  const belt = makeBelt([
    skill("checklist"),
    npmServer("one", "npm:@example-org/one@1.0.0", [
      { name: "lint", fingerprint: hash("1") },
    ]),
    npmServer("two", "npm:@example-org/two@1.0.0", [
      { name: "format", fingerprint: hash("2") },
    ]),
  ]);
  const originalBelt = structuredClone(belt);
  const known = [];
  const answersRefused = { one: "refuse", two: "refuse" };

  const first = explainServerChoiceImpact({
    belt,
    known,
    answers: answersRefused,
  });
  const firstSnapshot = structuredClone({
    disappeared: first.disappearedTools.map((t) => t.tool),
    unresolved: first.unresolvedTools.map((t) => t.tool),
  });

  const reversed = explainServerChoiceImpact({
    belt,
    known,
    answers: new Map([
      ["one", "add"],
      ["two", "unanswered"],
    ]),
  });

  assert.deepEqual(
    first.disappearedTools.map((t) => t.tool),
    ["lint", "format"],
  );
  assert.deepEqual(first.unresolvedTools, []);
  assert.deepEqual(firstSnapshot, {
    disappeared: ["lint", "format"],
    unresolved: [],
  });

  assert.deepEqual(reversed.disappearedTools, []);
  assert.deepEqual(
    reversed.unresolvedTools.map((t) => t.tool),
    ["lint", "format"],
  );
  assert.equal(reversed.hasExplicitRefusals, false);
  assert.equal(reversed.hasUnresolvedChoices, true);
  assert.deepEqual(
    reversed.needsSetup.map((entry) => entry.server),
    ["one"],
  );
  assert.deepEqual(
    reversed.pendingOffers.map((entry) => entry.server),
    ["two"],
  );
  assert.deepEqual(
    reversed.unaffectedSkills.map((entry) => entry.name),
    ["checklist"],
  );
  assert.deepEqual(belt, originalBelt);
});

test("declining every offer removes all offered tools while keeping unaffected skills", () => {
  const beltWithSkills = makeBelt([
    skill("deploy-notes", { found_on: ["example-index"] }),
    npmServer("svc-a", "npm:@example-org/a@1.0.0", [
      { name: "tool_a", fingerprint: hash("3") },
    ]),
    urlServer("svc-b", "https://svc-b.example.test/mcp", [
      { name: "tool_b", fingerprint: hash("4") },
    ]),
  ]);

  const withSkills = explainServerChoiceImpact({
    belt: beltWithSkills,
    known: [],
    answers: { "svc-a": "refuse", "svc-b": "refuse" },
  });

  assert.equal(withSkills.emptyRemainder, false);
  assert.deepEqual(
    withSkills.disappearedTools.map((entry) => entry.tool),
    ["tool_a", "tool_b"],
  );
  assert.ok(
    withSkills.disappearedTools.every(
      (entry) => entry.status === "disappeared-refused",
    ),
  );
  assert.deepEqual(withSkills.stillPresentTools, []);
  assert.deepEqual(withSkills.unresolvedTools, []);
  assert.deepEqual(withSkills.unaffectedSkills, [
    {
      itemIndex: 0,
      name: "deploy-notes",
      repo: "github.com/example-org/skills",
      path: "skills/deploy-notes",
      commit: "0123456789abcdef0123456789abcdef01234567",
      found_on: ["example-index"],
    },
  ]);

  const toolOnlyBelt = makeBelt([
    npmServer("only-a", "npm:@example-org/only-a@1.0.0", [
      { name: "sole_tool", fingerprint: hash("5") },
    ]),
  ]);
  const withoutSkills = explainServerChoiceImpact({
    belt: toolOnlyBelt,
    known: [],
    answers: { "only-a": "refuse" },
  });

  assert.equal(withoutSkills.emptyRemainder, true);
  assert.deepEqual(withoutSkills.unaffectedSkills, []);
  assert.deepEqual(
    withoutSkills.disappearedTools.map((entry) => entry.tool),
    ["sole_tool"],
  );
  assert.match(
    renderPage(withoutSkills.view),
    /No skills or tools remain in this preview/,
  );
});

test("unresolved choices stay distinct from explicit refusals and blocked servers", () => {
  const belt = makeBelt([
    npmServer("refused-srv", "npm:@example-org/refused@1.0.0", [
      { name: "shared_pending", fingerprint: hash("6") },
      { name: "gone_only", fingerprint: hash("7") },
    ]),
    urlServer("pending-srv", "https://pending.example.test/mcp", [
      { name: "shared_pending", fingerprint: hash("8") },
      { name: "waiting_only", fingerprint: hash("9") },
    ]),
    npmServer("setup-srv", "npm:@example-org/setup@1.0.0", [
      { name: "setup_only", fingerprint: hash("e") },
    ]),
    {
      kind: "tool",
      server: "missing-origin",
      tools: [{ name: "blocked_only", fingerprint: hash("f") }],
    },
  ]);

  const impact = explainServerChoiceImpact({
    belt,
    known: [],
    answers: {
      "refused-srv": "refuse",
      "setup-srv": "add",
    },
  });

  assert.deepEqual(
    impact.disappearedTools.map((t) => [t.tool, t.status]),
    [
      ["gone_only", "disappeared-refused"],
      ["blocked_only", "disappeared-blocked"],
    ],
  );
  assert.deepEqual(
    impact.unresolvedTools.map((t) => [
      t.tool,
      t.hasExplicitRefusal,
      t.hasUnansweredOffer,
      t.hasNeedsSetup,
    ]),
    [
      ["shared_pending", true, true, false],
      ["waiting_only", false, true, false],
      ["setup_only", false, false, true],
    ],
  );
  assert.deepEqual(
    impact.explicitRefusals.map((entry) => entry.server),
    ["refused-srv"],
  );
  assert.deepEqual(
    impact.blockedServers.map((entry) => [entry.server, entry.reason]),
    [["missing-origin", "no-address"]],
  );
  assert.deepEqual(
    impact.pendingOffers.map((entry) => entry.server),
    ["pending-srv"],
  );
  assert.deepEqual(
    impact.needsSetup.map((entry) => [entry.server, entry.installed]),
    [["setup-srv", false]],
  );

  const html = renderPage(impact.view);
  assert.match(html, /Explicitly refused offers/);
  assert.match(html, /Blocked or conflicting servers/);
  assert.match(html, /Unresolved choices: unanswered offers/);
  assert.match(html, /Unresolved choices: awaiting separate setup/);
  assert.match(html, /distinct from explicit refusals/i);
});

test("rejects invalid answers and non-object options without mutating input", () => {
  const belt = makeBelt([
    npmServer("srv", "npm:@example-org/srv@1.0.0", [
      { name: "op", fingerprint: hash("0") },
    ]),
  ]);
  const snapshot = structuredClone(belt);

  assert.throws(
    () =>
      explainServerChoiceImpact({
        belt,
        known: [],
        answers: { srv: "approve" },
      }),
    RangeError,
  );
  assert.throws(() => explainServerChoiceImpact(null), TypeError);
  assert.deepEqual(belt, snapshot);
});
