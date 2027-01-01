import test from "node:test";
import assert from "node:assert/strict";
import { planServerOffers } from "../packages/core/src/missing-server-offer.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";
import {
  readServerOfferChoices,
  serverOfferDetailsView,
  serverOfferFieldName,
  serverOfferSourceIdentity,
  SERVER_OFFER_REVIEW_ACTION,
} from "../packages/picker/src/server-offer-details.ts";
import {
  parseOciPackageReference,
  serverOfferDetailsWithOciReferencesView,
  serverOfferOciReferenceReading,
} from "../packages/picker/src/server-offer-oci-reference-reading.ts";

test("maps nested image paths and prerelease tags while keeping literal declaration and movable-tag warning", () => {
  const plan = planServerOffers(
    [
      {
        server: "nested-oci",
        package: "oci:ghcr.io/example-org/team/sub/site-tools@1.4.2-rc.1",
        tools: [{ name: "create_page" }, { name: "check_page" }],
      },
    ],
    [],
  );

  const html = renderNodes([serverOfferOciReferenceReading(plan)]);

  assert.match(html, /Offer 1: nested-oci/);
  assert.match(
    html,
    /Literal belt declaration<\/dt><dd><code>oci:ghcr\.io\/example-org\/team\/sub\/site-tools@1\.4\.2-rc\.1<\/code><\/dd>/,
  );
  assert.match(
    html,
    /Mapped image reference<\/dt><dd><code>ghcr\.io\/example-org\/team\/sub\/site-tools:1\.4\.2-rc\.1<\/code><\/dd>/,
  );
  assert.match(
    html,
    /Image name<\/dt><dd><code>ghcr\.io\/example-org\/team\/sub\/site-tools<\/code><\/dd>/,
  );
  assert.match(html, /Version tag<\/dt><dd><code>1\.4\.2-rc\.1<\/code><\/dd>/);
  assert.match(
    html,
    /movable version tag is not a content digest and does not establish identical image contents/i,
  );
  assert.match(html, /Tools affected by declining:/);
  assert.match(html, /<code>create_page<\/code>/);
  assert.match(html, /<code>check_page<\/code>/);
  assert.doesNotMatch(html, /docker run|docker pull|npx|<button|<form|<input/i);
});

test("keeps identical tags on different registries distinct with full image names", () => {
  const plan = planServerOffers(
    [
      {
        server: "ghcr-tool",
        package: "oci:ghcr.io/example-org/tool@2.0.0",
        tools: [{ name: "run_ghcr" }],
      },
      {
        server: "quay-tool",
        package: "oci:quay.io/example-org/tool@2.0.0",
        tools: [{ name: "run_quay" }],
      },
      {
        server: "port-registry-tool",
        package: "oci:registry.example.test:5000/example-org/tool@2.0.0",
        tools: [{ name: "run_private" }],
      },
    ],
    [],
  );

  const html = renderNodes([serverOfferOciReferenceReading(plan)]);

  assert.match(html, /<code>ghcr\.io\/example-org\/tool:2\.0\.0<\/code>/);
  assert.match(html, /<code>quay\.io\/example-org\/tool:2\.0\.0<\/code>/);
  assert.match(
    html,
    /<code>registry\.example\.test:5000\/example-org\/tool:2\.0\.0<\/code>/,
  );
  assert.match(html, /<code>oci:ghcr\.io\/example-org\/tool@2\.0\.0<\/code>/);
  assert.match(html, /<code>oci:quay\.io\/example-org\/tool@2\.0\.0<\/code>/);
  assert.match(
    html,
    /<code>oci:registry\.example\.test:5000\/example-org\/tool@2\.0\.0<\/code>/,
  );
  assert.match(html, /<code>run_ghcr<\/code>/);
  assert.match(html, /<code>run_quay<\/code>/);
  assert.match(html, /<code>run_private<\/code>/);
});

test("preserves an OCI registry named oci through planning and display", () => {
  const plan = planServerOffers(
    [
      {
        server: "oci-registry-tool",
        package: "oci:oci:5000/maps@1.0.0",
        tools: [{ name: "map_tiles" }],
      },
    ],
    [],
  );

  assert.equal(plan.offers[0].package, "oci:5000/maps");
  assert.equal(plan.offers[0].version, "1.0.0");
  assert.deepEqual(plan.offers[0].command, [
    "docker",
    "run",
    "--rm",
    "-i",
    "oci:5000/maps:1.0.0",
  ]);

  const html = renderNodes([serverOfferOciReferenceReading(plan)]);

  assert.match(
    html,
    /Literal belt declaration<\/dt><dd><code>oci:oci:5000\/maps@1\.0\.0<\/code><\/dd>/,
  );
  assert.match(
    html,
    /Mapped image reference<\/dt><dd><code>oci:5000\/maps:1\.0\.0<\/code><\/dd>/,
  );
  assert.match(html, /Image name<\/dt><dd><code>oci:5000\/maps<\/code><\/dd>/);
});

test("rejects unsupported OCI declarations without producing an image reference", () => {
  const tooLongTag = `1.0.0-${"a".repeat(123)}`;
  assert.equal(tooLongTag.length, 129);

  const unsupported = [
    ["oci:ghcr.io/example-org/tool@1.0.0+build.1", /build metadata/i],
    [`oci:ghcr.io/example-org/tool@${tooLongTag}`, /128-character/i],
    ["oci:ghcr.io/example-org/tool@latest", /SemVer/i],
    ["oci:ghcr.io/example-org/tool@^1.0.0", /SemVer/i],
    ["oci:ghcr.io/example-org/tool@sha256:abcdef", /SemVer/i],
    ["oci:ghcr.io/example-org/tool", /both an image name and an exact/i],
    ["oci:GHCR.IO/example-org/tool@1.0.0", /SemVer/i],
    ["npm:@example-org/tool@1.0.0", /oci: prefix/i],
  ];

  for (const [declaration, pattern] of unsupported) {
    const result = parseOciPackageReference(declaration);
    assert.equal(result.ok, false, `expected unsupported: ${declaration}`);
    assert.match(result.reason, pattern, `reason for ${declaration}`);
  }

  const badPlan = {
    present: [],
    offers: [
      {
        server: "bad-oci",
        tools: ["affected_tool"],
        kind: "runs-program",
        package: "ghcr.io/example-org/tool",
        version: "1.0.0+build.7",
        command: ["docker", "run", "--rm", "-i", "ignored"],
      },
    ],
    blocked: [],
  };

  const html = renderNodes([serverOfferOciReferenceReading(badPlan)]);
  assert.match(html, /Unsupported OCI declaration; no image reference mapped/);
  assert.match(
    html,
    /<code>oci:ghcr\.io\/example-org\/tool@1\.0\.0\+build\.7<\/code>/,
  );
  assert.match(html, /build metadata/i);
  assert.match(html, /<code>affected_tool<\/code>/);
  assert.doesNotMatch(html, /Mapped image reference/);
  assert.doesNotMatch(html, /ghcr\.io\/example-org\/tool:1\.0\.0\+build\.7/);
  assert.doesNotMatch(html, /docker run/i);
});

test("handles mixed OCI, npm, and HTTPS offers without treating non-OCI entries as OCI images", () => {
  const plan = planServerOffers(
    [
      {
        server: "oci-server",
        package: "oci:ghcr.io/example-org/oci-server@1.2.3-alpha.1",
        tools: [{ name: "oci_tool" }],
      },
      {
        server: "npm-server",
        package: "npm:@example-org/npm-server@3.4.5",
        tools: [{ name: "npm_tool" }],
      },
      {
        server: "https-server",
        url: "https://mcp.example.test/tools",
        tools: [{ name: "https_tool" }],
      },
    ],
    [],
  );

  const html = renderNodes([serverOfferOciReferenceReading(plan)]);

  assert.match(
    html,
    /<code>oci:ghcr\.io\/example-org\/oci-server@1\.2\.3-alpha\.1<\/code>/,
  );
  assert.match(
    html,
    /<code>ghcr\.io\/example-org\/oci-server:1\.2\.3-alpha\.1<\/code>/,
  );
  assert.match(html, /<code>oci_tool<\/code>/);
  assert.match(html, /Non-OCI offers \(no OCI image reference mapping\)/);
  assert.match(
    html,
    /Offer 2: <strong>npm-server<\/strong> \(npm package; tools affected by declining: npm_tool\)/,
  );
  assert.match(
    html,
    /Offer 3: <strong>https-server<\/strong> \(HTTPS address; tools affected by declining: https_tool\)/,
  );
  assert.doesNotMatch(html, /docker run|npx/i);
});

test("composes with serverOfferDetailsView without changing decisions or form fields", () => {
  const plan = planServerOffers(
    [
      {
        server: "oci-server",
        package: "oci:ghcr.io/example-org/oci-server@1.2.3",
        tools: [{ name: "inspect_image" }],
      },
      {
        server: "https-server",
        url: "https://mcp.example.test/api",
        tools: [{ name: "query_api" }],
      },
    ],
    [],
  );

  const choices = [
    {
      index: 0,
      server: "oci-server",
      kind: "runs-program",
      source: serverOfferSourceIdentity(plan.offers[0]),
      decision: "refuse",
    },
    {
      index: 1,
      server: "https-server",
      kind: "contacts-address",
      source: serverOfferSourceIdentity(plan.offers[1]),
      decision: "add",
    },
  ];

  const baseView = serverOfferDetailsView(plan, {
    choices,
    previewId: "preview-1",
    notice: "Review before deciding.",
  });
  const composedView = serverOfferDetailsWithOciReferencesView(plan, {
    choices,
    previewId: "preview-1",
    notice: "Review before deciding.",
  });

  assert.equal(composedView.title, baseView.title);
  assert.equal(composedView.announcement, baseView.announcement);
  assert.equal(composedView.body.length, baseView.body.length + 1);
  assert.deepEqual(
    composedView.body.slice(0, baseView.body.length),
    baseView.body,
  );

  const html = renderNodes(composedView.body);
  assert.match(html, /OCI image reference mappings/);
  assert.match(html, /<code>ghcr\.io\/example-org\/oci-server:1\.2\.3<\/code>/);

  const submitted = readServerOfferChoices(
    {
      action: [SERVER_OFFER_REVIEW_ACTION],
      [serverOfferFieldName(0)]: ["refuse"],
      [serverOfferFieldName(1)]: ["add"],
    },
    plan,
  );
  assert.equal(submitted.status, "proposed");
  assert.equal(submitted.proposedOnly, true);
  assert.deepEqual(
    submitted.choices.map((entry) => entry.decision),
    ["refuse", "add"],
  );
});

test("strips unsafe control characters and escapes HTML in rendered OCI fields", () => {
  const plan = {
    present: [],
    offers: [
      {
        server: "safe\u202e-server",
        tools: ["tool\u0007-<script>"],
        kind: "runs-program",
        package: "ghcr.io/example-org/tool\u0000",
        version: "1.0.0",
        command: ["docker", "run", "--rm", "-i", "ignored"],
      },
    ],
    blocked: [],
  };

  const html = renderNodes([serverOfferOciReferenceReading(plan)]);
  assert.equal(html.includes("\u202e"), false);
  assert.equal(html.includes("\u0007"), false);
  assert.equal(html.includes("\u0000"), false);
  assert.match(html, /&lt;script&gt;/);
});

test("reports no OCI package offers cleanly for npm-only and HTTPS-only plans", () => {
  const plan = planServerOffers(
    [
      {
        server: "npm-only",
        package: "npm:@example-org/pkg@1.0.0",
        tools: [{ name: "do_work" }],
      },
    ],
    [],
  );

  const html = renderNodes([serverOfferOciReferenceReading(plan)]);
  assert.match(html, /No OCI package offers in this review\./);
  assert.match(html, /npm-only/);
});
