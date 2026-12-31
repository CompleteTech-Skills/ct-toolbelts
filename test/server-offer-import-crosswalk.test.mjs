import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import { projectImportRows } from "../packages/core/src/import-preview.ts";
import { planServerOffers } from "../packages/core/src/missing-server-offer.ts";
import { renderPage } from "../packages/picker/src/picker-view.ts";
import {
  buildServerOfferImportCrosswalk,
  serverOfferImportCrosswalkSection,
  serverOfferImportCrosswalkView,
} from "../packages/picker/src/server-offer-import-crosswalk.ts";

const COMMIT = "0123456789abcdef0123456789abcdef01234567";
const FP = `sha256:${"a".repeat(64)}`;

function skillItem(name, repo = "github.com/example-org/skills") {
  return {
    kind: "skill",
    name,
    repo,
    path: `skills/${name}`,
    commit: COMMIT,
  };
}

function toolItem(server, tools, origin = {}) {
  return {
    kind: "tool",
    server,
    ...origin,
    tools: tools.map((name) => ({ name, fingerprint: FP })),
  };
}

function makePreview(items) {
  const belt = {
    format_version: 1,
    name: "synthetic-crosswalk",
    version: "1.0.0",
    items,
  };
  return {
    status: "preview",
    belt,
    text: "synthetic: true\n",
    description: null,
    rows: projectImportRows(belt),
  };
}

function planFor(preview, known) {
  return planServerOffers(
    preview.belt.items
      .filter((item) => item.kind === "tool")
      .map(({ server, package: pkg, url, tools }) => ({
        server,
        package: pkg,
        url,
        tools,
      })),
    known,
  );
}

test("joins interleaved skill and tool rows in import order with exact origins", () => {
  const preview = makePreview([
    skillItem("alpha-skill"),
    toolItem("existing-srv", ["read_file"], {
      package: "npm:@example-org/existing@1.0.0",
    }),
    skillItem("beta-skill"),
    toolItem("pkg-srv", ["check_links", "export_pdf"], {
      package: "npm:@example-org/site-tools@2.3.4",
    }),
    toolItem("url-srv", ["fetch_status"], {
      url: "https://tools.example.test/mcp",
    }),
    skillItem("gamma-skill"),
    toolItem("local-srv", ["local_note"]),
  ]);
  const known = [
    { server: "existing-srv", package: "npm:@example-org/existing@1.0.0" },
  ];
  const plan = planFor(preview, known);

  const crosswalk = buildServerOfferImportCrosswalk(preview, plan, known);
  assert.equal(crosswalk.proposedOnly, true);
  assert.equal(crosswalk.readOnly, true);
  assert.equal(crosswalk.approval, "none");
  assert.equal(crosswalk.exposesAction, false);
  assert.equal(crosswalk.requiresFreshReview, false);
  assert.deepEqual(crosswalk.issues, []);
  assert.deepEqual(crosswalk.counts, {
    totalRows: 8,
    skills: 3,
    tools: 5,
    present: 1,
    packageOffers: 2,
    addressOffers: 1,
    blocked: 1,
    inconsistent: 0,
  });

  assert.deepEqual(
    crosswalk.rows.map((row) => [
      row.rowIndex,
      row.rowNumber,
      row.kind,
      row.kind === "skill" ? row.name : row.tool,
      row.kind === "skill" ? row.status : row.status.kind,
    ]),
    [
      [0, 1, "skill", "alpha-skill", "skill"],
      [1, 2, "tool", "read_file", "present"],
      [2, 3, "skill", "beta-skill", "skill"],
      [3, 4, "tool", "check_links", "package-offer"],
      [4, 5, "tool", "export_pdf", "package-offer"],
      [5, 6, "tool", "fetch_status", "address-offer"],
      [6, 7, "skill", "gamma-skill", "skill"],
      [7, 8, "tool", "local_note", "blocked"],
    ],
  );

  const pkgRow = crosswalk.rows[3];
  assert.equal(pkgRow.kind, "tool");
  assert.deepEqual(pkgRow.status, {
    kind: "package-offer",
    server: "pkg-srv",
    offerIndex: 0,
    package: "@example-org/site-tools",
    version: "2.3.4",
    display: "npm:@example-org/site-tools@2.3.4",
  });

  const urlRow = crosswalk.rows[5];
  assert.equal(urlRow.kind, "tool");
  assert.deepEqual(urlRow.status, {
    kind: "address-offer",
    server: "url-srv",
    offerIndex: 1,
    url: "https://tools.example.test/mcp",
    host: "tools.example.test",
    display: "https://tools.example.test/mcp",
  });

  const localRow = crosswalk.rows[7];
  assert.equal(localRow.kind, "tool");
  assert.deepEqual(localRow.status, {
    kind: "blocked",
    server: "local-srv",
    reason: "no-address",
  });

  const html = renderPage(crosswalk.view);
  assert.match(html, /@example-org\/site-tools/);
  assert.match(html, /2\.3\.4/);
  assert.match(html, /https:\/\/tools\.example\.test\/mcp/);
  assert.match(html, /no package or HTTPS address supplied/);
  assert.match(html, /Skill item — no server setup required/);
  assert.doesNotMatch(html, /<form\b|<button\b|<input\b|<a\b/i);
});

test("keeps repeated tool names separate by server identity", () => {
  const preview = makePreview([
    toolItem("srv-present", ["search"], { package: "npm:srv-present@1.0.0" }),
    toolItem("srv-package", ["search"], { package: "npm:srv-package@1.2.3" }),
    toolItem("srv-url", ["search"], {
      url: "https://search.example.test/mcp",
    }),
    toolItem("srv-local", ["search"]),
  ]);
  const known = [{ server: "srv-present", package: "npm:srv-present@1.0.0" }];
  const plan = planFor(preview, known);

  const crosswalk = buildServerOfferImportCrosswalk(preview, plan, known);
  assert.equal(crosswalk.requiresFreshReview, false);
  assert.deepEqual(
    crosswalk.toolRows.map((row) => [row.server, row.tool, row.status.kind]),
    [
      ["srv-present", "search", "present"],
      ["srv-package", "search", "package-offer"],
      ["srv-url", "search", "address-offer"],
      ["srv-local", "search", "blocked"],
    ],
  );
  assert.equal(crosswalk.toolRows[1].status.version, "1.2.3");
  assert.equal(
    crosswalk.toolRows[2].status.url,
    "https://search.example.test/mcp",
  );
  assert.equal(crosswalk.toolRows[3].status.reason, "no-address");
});

test("handles local server lacking an address and conflicting existing name", () => {
  const preview = makePreview([
    toolItem("local-missing", ["note_read"]),
    toolItem("local-present", ["note_write"]),
    toolItem("conflict-srv", ["run_check"], {
      package: "npm:@example-org/checker@2.0.0",
    }),
    toolItem("bad-srv", ["bad_tool"], {
      url: "http://insecure.example.test/mcp",
    }),
  ]);
  const known = [
    { server: "local-present" },
    { server: "conflict-srv", package: "npm:@example-org/checker@1.0.0" },
  ];
  const plan = planFor(preview, known);

  const crosswalk = buildServerOfferImportCrosswalk(preview, plan, known);
  assert.equal(crosswalk.requiresFreshReview, false);
  assert.deepEqual(
    crosswalk.toolRows.map((row) => [
      row.server,
      row.status.kind,
      row.status.kind === "blocked" ? row.status.reason : null,
    ]),
    [
      ["local-missing", "blocked", "no-address"],
      ["local-present", "present", null],
      ["conflict-srv", "blocked", "name-in-use"],
      ["bad-srv", "blocked", "bad-address"],
    ],
  );

  const html = renderPage(serverOfferImportCrosswalkView(preview, plan, known));
  assert.match(html, /no package or HTTPS address supplied/);
  assert.match(html, /existing server already uses this name/);
  assert.match(html, /invalid or ambiguous package or HTTPS address/);
});

test("matches oci package offers and normalized HTTPS URLs", () => {
  const preview = makePreview([
    toolItem("oci-srv", ["scan"], {
      package: "oci:ghcr.io/example-org/scanner@1.4.0",
    }),
    toolItem("root-url-srv", ["ping"], {
      url: "https://ping.example.test",
    }),
  ]);
  const plan = planFor(preview, []);

  const crosswalk = buildServerOfferImportCrosswalk(preview, plan);
  assert.equal(crosswalk.requiresFreshReview, false);
  assert.deepEqual(crosswalk.toolRows[0].status, {
    kind: "package-offer",
    server: "oci-srv",
    offerIndex: 0,
    package: "ghcr.io/example-org/scanner",
    version: "1.4.0",
    display: "oci:ghcr.io/example-org/scanner@1.4.0",
  });
  assert.deepEqual(crosswalk.toolRows[1].status, {
    kind: "address-offer",
    server: "root-url-srv",
    offerIndex: 1,
    url: "https://ping.example.test/",
    host: "ping.example.test",
    display: "https://ping.example.test/",
  });
});

function pagePreview(origin) {
  return makePreview([
    toolItem("example-mcp-server", ["create_page", "publish_page"], origin),
  ]);
}

const npmOrigin = { package: "npm:example@1.0.0" };
const ociOrigin = { package: "oci:example@1.0.0" };
const knownOci = [{ server: "example-mcp-server", ...ociOrigin }];

function assertBothToolsStale(preview, plan, known) {
  const crosswalk = buildServerOfferImportCrosswalk(preview, plan, known);
  assert.equal(crosswalk.requiresFreshReview, true);
  assert.equal(crosswalk.counts.inconsistent, 2);
  for (const row of crosswalk.toolRows) {
    assert.equal(row.status.kind, "inconsistent");
    assert.equal(row.requiresFreshReview, true);
  }
  assert.match(
    renderPage(serverOfferImportCrosswalkView(preview, plan, known)),
    /Fresh review required/,
  );
}

for (const [origin, other] of [
  [npmOrigin, ociOrigin],
  [ociOrigin, npmOrigin],
]) {
  test(`rejects a plan for ${other.package} when previewing ${origin.package}`, () => {
    assertBothToolsStale(
      pagePreview(origin),
      planFor(pagePreview(other), []),
      [],
    );
  });

  test(`shows the full origin for ${origin.package}`, () => {
    const preview = pagePreview(origin);
    const result = buildServerOfferImportCrosswalk(
      preview,
      planFor(preview, []),
      [],
    );
    assert.equal(result.requiresFreshReview, false);
    assert.ok(renderPage(result.view).includes(origin.package));
    assert.equal(result.toolRows[0].status.display, origin.package);
  });
}

test("a present OCI server cannot stand in for an npm name conflict", () => {
  const plan = planFor(pagePreview(ociOrigin), knownOci);
  assertBothToolsStale(pagePreview(npmOrigin), plan, knownOci);
});

test("a name conflict cannot stand in for a present addressless server", () => {
  const plan = planFor(pagePreview(npmOrigin), knownOci);
  assertBothToolsStale(pagePreview({}), plan, knownOci);
});

test("requires the current blocked reason even if setup is still blocked", () => {
  const plan = planFor(
    pagePreview({ url: "http://example.test/mcp" }),
    knownOci,
  );
  assertBothToolsStale(pagePreview(npmOrigin), plan, knownOci);
});

test("an old offer becomes stale when the server is now known", () => {
  const preview = pagePreview(ociOrigin);
  assertBothToolsStale(preview, planFor(preview, []), knownOci);
});

test("a present plan cannot cover rows with a different origin from the belt", () => {
  const preview = pagePreview(ociOrigin);
  const plan = planFor(preview, knownOci);
  assertBothToolsStale(
    { ...preview, rows: pagePreview(npmOrigin).rows },
    plan,
    knownOci,
  );
});

async function readmePreview() {
  const readme = await readFile(
    new URL("../README.md", import.meta.url),
    "utf8",
  );
  const text = readme
    .split("### A Belt File")[1]
    .match(/```yaml\r?\n([\s\S]*?)\r?\n```/)[1]
    .replace("<full commit id>", COMMIT)
    .replace("<hash of the tool's definition>", "b".repeat(64))
    .replace("<hash of the tool's definition>", "d".repeat(64));
  const parsed = readBelt(text, "portable");
  assert.equal(parsed.ok, true);
  return {
    status: "preview",
    rows: projectImportRows(parsed.belt),
    belt: parsed.belt,
    text,
    description: parsed.belt.description,
  };
}

for (const [change, index, patch] of [
  ["renamed tool", 1, { name: "delete_page" }],
  ["changed fingerprint", 0, { fingerprint: `sha256:${"c".repeat(64)}` }],
]) {
  test(`matching old rows and plan cannot hide a ${change} in the README belt`, async () => {
    const preview = await readmePreview();
    const plan = planFor(preview, []);
    assert.equal(
      buildServerOfferImportCrosswalk(preview, plan).requiresFreshReview,
      false,
    );
    Object.assign(preview.belt.items[1].tools[index], patch);

    const result = buildServerOfferImportCrosswalk(preview, plan);
    assert.equal(result.requiresFreshReview, true);
    assert.equal(result.counts.inconsistent, 1);
    assert.equal(result.toolRows[index].status.kind, "inconsistent");
    assert.equal(result.toolRows[index].requiresFreshReview, true);
    assert.equal(result.toolRows[1 - index].status.kind, "package-offer");
    assert.equal(result.issues[0].kind, "preview-row-mismatch");
    assert.equal(result.issues[0].rowIndex, index + 1);
    assert.equal(result.issues[0].tool, preview.rows[index + 1].tool);
    assert.match(
      renderPage(serverOfferImportCrosswalkView(preview, plan)),
      /Fresh review required/,
    );
  });
}

test("detects a missing preview row even for a present server with no offer", () => {
  const preview = pagePreview(ociOrigin);
  const plan = planFor(preview, knownOci);
  preview.rows.pop();
  const result = buildServerOfferImportCrosswalk(preview, plan, knownOci);
  assert.equal(result.requiresFreshReview, true);
  assert.equal(result.issues[0].tool, "publish_page");
  assert.equal(result.rows.length, 1);
  assert.match(result.issues[0].message, /missing tool "publish_page"/);
  assert.match(renderPage(result.view), /Fresh review required/);
});

test("flags an extra tool row even when the server is blocked", () => {
  const preview = pagePreview({});
  const plan = planFor(preview, []);
  preview.belt.items[0].tools.pop();
  const result = buildServerOfferImportCrosswalk(preview, plan);
  assert.equal(result.requiresFreshReview, true);
  assert.match(result.issues[0].message, /extra tool "publish_page"/);
  assert.equal(result.toolRows[0].status.kind, "blocked");
  assert.equal(result.toolRows[1].status.kind, "inconsistent");
});

test("checks server identity in import order for otherwise identical tools", () => {
  const preview = makePreview([
    toolItem("first", ["search"]),
    toolItem("second", ["search"]),
  ]);
  const plan = planFor(preview, []);
  preview.belt.items.reverse();
  assertBothToolsStale(preview, plan, []);
});

test("a stale skill row also makes the import snapshot inconsistent", () => {
  const preview = makePreview([skillItem("docs")]);
  const plan = planFor(preview, []);
  preview.belt.items[0].commit = "b".repeat(40);
  const result = buildServerOfferImportCrosswalk(preview, plan);
  assert.equal(result.requiresFreshReview, true);
  assert.equal(result.issues[0].rowIndex, 0);
  assert.match(renderPage(result.view), /Fresh review required/);
});

for (const [origin, label, article] of [
  [npmOrigin, "package", "a"],
  [{ url: "https://example.test/mcp" }, "address", "an"],
]) {
  test(`announces both tools sharing one ${label} offer`, () => {
    const preview = pagePreview(origin);
    const plan = planFor(preview, []);
    assert.equal(plan.offers.length, 1);
    const result = buildServerOfferImportCrosswalk(preview, plan, []);
    assert.deepEqual(
      result.toolRows.map((row) => row.status.offerIndex),
      [0, 0],
    );
    assert.ok(
      result.view.announcement.includes(`2 tools with ${label} offers`),
    );
  });

  test(`announces a single tool with ${article} ${label} offer`, () => {
    const preview = makePreview([
      toolItem("example-mcp-server", ["create_page"], origin),
    ]);
    const view = serverOfferImportCrosswalkView(
      preview,
      planFor(preview, []),
      [],
    );
    assert.ok(
      view.announcement.includes(`1 tool with ${article} ${label} offer,`),
    );
  });
}

test("surfaces inconsistent snapshots as requiring a fresh review", async (t) => {
  await t.test("missing server in plan", () => {
    const preview = makePreview([
      toolItem("missing-srv", ["do_work"], {
        package: "npm:@example-org/work@1.0.0",
      }),
    ]);
    const crosswalk = buildServerOfferImportCrosswalk(preview, {
      present: [],
      offers: [],
      blocked: [],
    });
    assert.equal(crosswalk.requiresFreshReview, true);
    assert.equal(crosswalk.counts.inconsistent, 1);
    assert.equal(crosswalk.toolRows[0].status.kind, "inconsistent");
    assert.equal(crosswalk.toolRows[0].requiresFreshReview, true);
    assert.equal(crosswalk.issues[0].kind, "missing-server-in-plan");
    assert.match(renderPage(crosswalk.view), /Fresh review required/);
  });

  await t.test("ambiguous server status across plan buckets", () => {
    const preview = makePreview([
      toolItem("dup-srv", ["op"], { package: "npm:@example-org/dup@1.0.0" }),
    ]);
    const crosswalk = buildServerOfferImportCrosswalk(preview, {
      present: ["dup-srv"],
      offers: [
        {
          server: "dup-srv",
          tools: ["op"],
          kind: "runs-program",
          package: "@example-org/dup",
          version: "1.0.0",
          command: ["npx", "--yes", "@example-org/dup@1.0.0"],
        },
      ],
      blocked: [],
    });
    assert.equal(crosswalk.requiresFreshReview, true);
    assert.equal(crosswalk.issues[0].kind, "ambiguous-server-status");
  });

  await t.test("missing and duplicate tool in matching offer", () => {
    const preview = makePreview([
      toolItem("offer-srv", ["a", "b"], {
        package: "npm:@example-org/offer@1.0.0",
      }),
    ]);
    const crosswalk = buildServerOfferImportCrosswalk(preview, {
      present: [],
      offers: [
        {
          server: "offer-srv",
          tools: ["a", "a", "c"],
          kind: "runs-program",
          package: "@example-org/offer",
          version: "1.0.0",
          command: ["npx", "--yes", "@example-org/offer@1.0.0"],
        },
      ],
      blocked: [],
    });
    assert.equal(crosswalk.requiresFreshReview, true);
    assert.equal(crosswalk.counts.inconsistent, 2);
    assert.deepEqual(
      crosswalk.issues.map((issue) => issue.kind),
      [
        "duplicate-tool-in-offer",
        "missing-tool-in-offer",
        "extra-tool-in-offer",
      ],
    );
  });

  await t.test("duplicate tool in preview", () => {
    const preview = makePreview([
      toolItem("dup-preview", ["same", "same"], {
        package: "npm:@example-org/dup@1.0.0",
      }),
    ]);
    const plan = planFor(preview, []);
    const crosswalk = buildServerOfferImportCrosswalk(preview, plan);
    assert.equal(crosswalk.requiresFreshReview, true);
    assert.equal(crosswalk.counts.inconsistent, 2);
    assert.ok(
      crosswalk.issues.some(
        (issue) => issue.kind === "duplicate-tool-in-preview",
      ),
    );
  });

  await t.test("mismatched package version or HTTPS address", () => {
    const preview = makePreview([
      toolItem("pkg-mismatch", ["run"], {
        package: "npm:@example-org/tool@1.0.0",
      }),
      toolItem("url-mismatch", ["fetch"], {
        url: "https://one.example.test/mcp",
      }),
      toolItem("local-mismatch", ["note"], {
        package: "npm:@example-org/note@1.0.0",
      }),
    ]);
    const crosswalk = buildServerOfferImportCrosswalk(preview, {
      present: [],
      offers: [
        {
          server: "pkg-mismatch",
          tools: ["run"],
          kind: "runs-program",
          package: "@example-org/tool",
          version: "9.9.9",
          command: ["npx", "--yes", "@example-org/tool@9.9.9"],
        },
        {
          server: "url-mismatch",
          tools: ["fetch"],
          kind: "contacts-address",
          url: "https://two.example.test/mcp",
          host: "two.example.test",
        },
      ],
      blocked: [{ server: "local-mismatch", reason: "no-address" }],
    });
    assert.equal(crosswalk.requiresFreshReview, true);
    assert.equal(crosswalk.counts.inconsistent, 3);
    assert.deepEqual(
      crosswalk.issues.map((issue) => issue.kind),
      ["address-mismatch", "address-mismatch", "address-mismatch"],
    );
  });

  await t.test("extra server in plan with no preview rows", () => {
    const preview = makePreview([skillItem("only-skill")]);
    const crosswalk = buildServerOfferImportCrosswalk(preview, {
      present: ["stale-srv"],
      offers: [],
      blocked: [],
    });
    assert.equal(crosswalk.requiresFreshReview, true);
    assert.deepEqual(
      crosswalk.issues.map((i) => i.kind),
      ["extra-server-in-plan"],
    );
  });
});

test("handles empty preview and stays purely explanatory without side effects", async () => {
  const emptyPreview = makePreview([]);
  const emptyCrosswalk = buildServerOfferImportCrosswalk(emptyPreview, {
    present: [],
    offers: [],
    blocked: [],
  });
  assert.equal(emptyCrosswalk.requiresFreshReview, false);
  assert.equal(emptyCrosswalk.rows.length, 0);
  const emptyHtml = renderPage({
    title: "Crosswalk",
    body: [serverOfferImportCrosswalkSection(emptyCrosswalk)],
    announcement: null,
  });
  assert.match(emptyHtml, /No items listed in this import preview/);

  const source = await readFile(
    new URL(
      "../packages/picker/src/server-offer-import-crosswalk.ts",
      import.meta.url,
    ),
    "utf8",
  );
  assert.doesNotMatch(source, /\brunServerOffers\b/);
  assert.doesNotMatch(source, /\bactionForm\b/);
  assert.doesNotMatch(source, /\bfetch\s*\(/);
});
