import assert from "node:assert/strict";
import test from "node:test";
import { planServerOffers } from "../packages/core/src/missing-server-offer.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";
import {
  readServerOfferChoices,
  SERVER_OFFER_REVIEW_ACTION,
  serverOfferDetailsView,
  serverOfferSourceIdentity,
} from "../packages/picker/src/server-offer-details.ts";
import {
  parsePackageVersion,
  reviewServerOfferPackageVariants,
  serverOfferPackageVariantsSection,
} from "../packages/picker/src/server-offer-package-variants.ts";

function program(server, spec, ...tools) {
  return { server, package: spec, tools: tools.map((name) => ({ name })) };
}

function remote(server, url, ...tools) {
  return { server, url, tools: tools.map((name) => ({ name })) };
}

function choiceFor(plan, index, decision) {
  const offer = plan.offers[index];
  return {
    index,
    server: offer.server,
    kind: offer.kind,
    source: serverOfferSourceIdentity(offer),
    decision,
  };
}

function text(node) {
  return typeof node === "string" ? node : node.children.map(text).join("");
}

const forbiddenClaims =
  /\b(equivalent|equivalence|identical|same release|same behavior|upgrade|downgrade|newer|older|latest|recommended|preferred|higher|lower|supersedes|replaces|better|worse)\b/i;

test("parsePackageVersion splits numeric core, prerelease, and build metadata without altering literals", () => {
  assert.deepEqual(parsePackageVersion("1.2.3"), {
    literal: "1.2.3",
    core: "1.2.3",
    prerelease: null,
    build: null,
    parsed: true,
  });
  assert.deepEqual(parsePackageVersion("2.0.0-rc.1"), {
    literal: "2.0.0-rc.1",
    core: "2.0.0",
    prerelease: "rc.1",
    build: null,
    parsed: true,
  });
  assert.deepEqual(parsePackageVersion("1.0.0+build.20260101"), {
    literal: "1.0.0+build.20260101",
    core: "1.0.0",
    prerelease: null,
    build: "build.20260101",
    parsed: true,
  });
  assert.deepEqual(parsePackageVersion("3.4.5-beta.2+sha.abc123"), {
    literal: "3.4.5-beta.2+sha.abc123",
    core: "3.4.5",
    prerelease: "beta.2",
    build: "sha.abc123",
    parsed: true,
  });
  assert.deepEqual(parsePackageVersion("custom-tag"), {
    literal: "custom-tag",
    core: null,
    prerelease: null,
    build: null,
    parsed: false,
  });
});

test("scoped npm builds with the same numeric core explain build metadata difference without equivalence claims", () => {
  const plan = planServerOffers(
    [
      program("alpha-a", "npm:@north/maps@1.4.0+build.1", "route", "lookup"),
      program("alpha-b", "npm:@north/maps@1.4.0+build.2", "route"),
      program("other-scope", "npm:@south/maps@1.4.0+build.1", "draw"),
    ],
    [],
  );
  const before = structuredClone(plan);
  const review = reviewServerOfferPackageVariants(plan);
  assert.deepEqual(plan, before);
  assert.equal(review.proposedOnly, true);
  assert.equal(review.readOnly, true);

  assert.equal(review.groups.length, 2);
  const north = review.groups.find((g) => g.key === "npm:@north/maps");
  const south = review.groups.find((g) => g.key === "npm:@south/maps");
  assert.ok(north);
  assert.ok(south);

  assert.equal(north.ecosystem, "npm");
  assert.equal(north.packageName, "@north/maps");
  assert.deepEqual(
    north.entries.map((entry) => ({
      offerIndex: entry.offerIndex,
      server: entry.server,
      version: entry.version,
      tools: entry.tools,
    })),
    [
      {
        offerIndex: 0,
        server: "alpha-a",
        version: "1.4.0+build.1",
        tools: ["route", "lookup"],
      },
      {
        offerIndex: 1,
        server: "alpha-b",
        version: "1.4.0+build.2",
        tools: ["route"],
      },
    ],
  );
  assert.equal(north.variantNotes.length, 1);
  assert.equal(north.variantNotes[0].kind, "build-metadata-only");
  assert.equal(north.variantNotes[0].core, "1.4.0");
  assert.deepEqual(north.variantNotes[0].versions, [
    "1.4.0+build.1",
    "1.4.0+build.2",
  ]);
  assert.match(north.variantNotes[0].summary, /build metadata/i);
  assert.doesNotMatch(north.variantNotes[0].summary, forbiddenClaims);

  assert.equal(south.entries.length, 1);
  assert.equal(south.variantNotes.length, 0);

  const html = renderNodes([review.view]);
  assert.match(html, /npm:@north\/maps/);
  assert.match(html, /npm:@south\/maps/);
  assert.match(html, /1\.4\.0\+build\.1/);
  assert.match(html, /1\.4\.0\+build\.2/);
  assert.match(html, /alpha-a/);
  assert.match(html, /alpha-b/);
  assert.match(html, /route, lookup/);
  assert.doesNotMatch(html, forbiddenClaims);
  assert.doesNotMatch(html, /<form|<input|<button|<select|<a\b/i);
});

test("prerelease versus final version on same numeric core reports prerelease-only difference", () => {
  const plan = planServerOffers(
    [
      program("preview", "npm:@north/tools@2.1.0-rc.1", "check_links"),
      program("release", "npm:@north/tools@2.1.0", "check_links", "export_pdf"),
    ],
    [],
  );
  const review = reviewServerOfferPackageVariants(plan);
  assert.equal(review.groups.length, 1);
  const group = review.groups[0];
  assert.equal(group.variantNotes.length, 1);
  assert.equal(group.variantNotes[0].kind, "prerelease-only");
  assert.equal(group.variantNotes[0].core, "2.1.0");
  assert.deepEqual(group.variantNotes[0].versions, ["2.1.0-rc.1", "2.1.0"]);
  assert.match(group.variantNotes[0].summary, /prerelease/i);
  assert.match(group.variantNotes[0].summary, /no prerelease suffix/i);
  assert.doesNotMatch(group.variantNotes[0].summary, forbiddenClaims);

  const html = renderNodes([review.view]);
  assert.match(html, /2\.1\.0-rc\.1/);
  assert.match(html, /2\.1\.0/);
  assert.match(html, /check_links, export_pdf/);
  assert.doesNotMatch(html, forbiddenClaims);
});

test("valid OCI tags group separately from npm packages of the same name", () => {
  const plan = planServerOffers(
    [
      program("npm-rc", "npm:maps@1.0.0-alpha.1", "route"),
      program("npm-build", "npm:maps@1.0.0+build.9", "route"),
      program("oci-rc", "oci:maps@1.0.0-alpha.1", "render"),
      program("oci-final", "oci:maps@1.0.0", "render", "tile"),
    ],
    [],
  );
  const review = reviewServerOfferPackageVariants(plan);
  assert.deepEqual(
    review.groups.map((g) => g.key),
    ["npm:maps", "oci:maps"],
  );

  const npmGroup = review.groups[0];
  assert.equal(npmGroup.ecosystem, "npm");
  assert.equal(npmGroup.variantNotes[0].kind, "prerelease-and-build");
  assert.match(npmGroup.variantNotes[0].summary, /prerelease/i);
  assert.match(npmGroup.variantNotes[0].summary, /build metadata/i);

  const ociGroup = review.groups[1];
  assert.equal(ociGroup.ecosystem, "oci");
  assert.equal(ociGroup.variantNotes[0].kind, "prerelease-only");
  assert.deepEqual(ociGroup.variantNotes[0].versions, [
    "1.0.0-alpha.1",
    "1.0.0",
  ]);
  assert.match(
    renderNodes([review.view]),
    /docker run --rm -i maps:1\.0\.0-alpha\.1/,
  );
  assert.match(renderNodes([review.view]), /docker run --rm -i maps:1\.0\.0/);
});

test("OCI registry names followed by ports stay part of the exact image name", () => {
  const plan = planServerOffers(
    [
      program("oci-registry", "oci:oci:5000/maps@1.0.0-rc.1", "route"),
      program("plain", "oci:5000/maps@1.0.0", "route"),
      program("npm-registry", "oci:npm:5000/maps@1.0.0", "route"),
    ],
    [],
  );
  const { groups } = reviewServerOfferPackageVariants(plan);
  assert.deepEqual(
    groups.map((group) => group.key),
    ["oci:oci:5000/maps", "oci:5000/maps", "oci:npm:5000/maps"],
  );
  for (const [index, group] of groups.entries()) {
    const offer = plan.offers[index];
    assert.equal(group.ecosystem, "oci");
    assert.equal(group.packageName, offer.package);
    assert.equal(group.entries.length, 1);
    assert.equal(group.entries[0].server, offer.server);
    assert.equal(group.entries[0].fullPackage, group.key);
    assert.deepEqual(group.variantNotes, []);
  }
});

test("unrelated HTTPS offers and blocked servers remain separate and inert", () => {
  const plan = planServerOffers(
    [
      program("pkg-a", "npm:@org/tool@1.0.0+build.1", "run"),
      remote("remote-api", "https://api.example.org/mcp", "fetch_data"),
      { server: "missing-addr", tools: [{ name: "ignored" }] },
      program("oci-bad-build", "oci:maps@1.0.0+build.1", "blocked_tool"),
    ],
    [],
  );
  const review = reviewServerOfferPackageVariants(plan);
  assert.equal(review.groups.length, 1);
  assert.equal(review.httpsOffers.length, 1);
  assert.equal(review.httpsOffers[0].server, "remote-api");
  assert.equal(review.httpsOffers[0].url, "https://api.example.org/mcp");
  assert.deepEqual(review.httpsOffers[0].tools, ["fetch_data"]);
  assert.equal(review.blocked.length, 2);

  const html = renderNodes([review.view]);
  assert.match(html, /HTTPS server offers/);
  assert.match(html, /https:\/\/api\.example\.org\/mcp/);
  assert.match(html, /fetch_data/);
  assert.match(html, /missing-addr/);
  assert.match(html, /oci-bad-build/);
  assert.doesNotMatch(html, /ignored|blocked_tool/);
  assert.doesNotMatch(html, /<a\b|<form|<input|<button|<select/i);
});

test("preserves independent refusal, add proposal, and unanswered choices alongside offer details", () => {
  const plan = planServerOffers(
    [
      program("build-one", "npm:@north/maps@1.0.0+build.1", "lookup"),
      program("build-two", "npm:@north/maps@1.0.0+build.2", "lookup"),
      program("prerelease", "npm:@north/maps@1.0.0-beta.1", "lookup"),
      remote("docs", "https://docs.example.org/mcp", "search"),
    ],
    [],
  );

  const read = readServerOfferChoices(
    {
      action: [SERVER_OFFER_REVIEW_ACTION],
      "offer-0": ["refuse"],
      "offer-1": ["add"],
      "offer-3": ["refuse"],
    },
    plan,
  );
  assert.equal(read.status, "proposed");
  assert.equal(read.hasRefused, true);
  assert.equal(read.hasUnanswered, true);

  const detailsView = serverOfferDetailsView(plan, { choices: read.choices });
  const comparison = serverOfferPackageVariantsSection(plan, read.choices);
  const combinedHtml = renderNodes([...detailsView.body, comparison]);

  const review = reviewServerOfferPackageVariants(plan, read.choices);
  const entries = review.groups[0].entries;
  assert.equal(entries[0].decision, "refuse");
  assert.equal(entries[1].decision, "add");
  assert.equal(entries[2].decision, "unanswered");
  assert.equal(review.httpsOffers[0].decision, "refuse");

  // Choices only annotate; all offers remain visible.
  assert.match(combinedHtml, /build-one/);
  assert.match(combinedHtml, /build-two/);
  assert.match(combinedHtml, /prerelease/);
  assert.match(combinedHtml, /docs/);
  assert.match(text(comparison), /Do not add/);
  assert.match(text(comparison), /Propose adding/);
  assert.match(text(comparison), /Unanswered/);
});

test("mismatched choice metadata is ignored and treated as unanswered", () => {
  const plan = planServerOffers(
    [
      program("build-one", "npm:@north/maps@1.0.0+build.1", "lookup"),
      program("build-two", "npm:@north/maps@1.0.0+build.2", "lookup"),
    ],
    [],
  );
  const staleChoice = {
    ...choiceFor(plan, 0, "add"),
    source: serverOfferSourceIdentity(plan.offers[1]),
  };
  const review = reviewServerOfferPackageVariants(plan, [
    staleChoice,
    choiceFor(plan, 1, "refuse"),
  ]);
  assert.equal(review.groups[0].entries[0].decision, "unanswered");
  assert.equal(review.groups[0].entries[1].decision, "refuse");
});

test("escapes unsafe characters and strips bidi or control characters from labels", () => {
  const plan = planServerOffers(
    [program("srv\u202e<tag>", "npm:@north/maps@1.0.0+build.1", "a&b")],
    [],
  );
  const html = renderNodes([serverOfferPackageVariantsSection(plan)]);
  assert.doesNotMatch(html, /\u202e|<tag>/);
  assert.match(html, /srv&lt;tag&gt;/);
  assert.match(html, /a&amp;b/);
});

test("handles repeated literal versions and distinct numeric cores without hiding offers", () => {
  const plan = planServerOffers(
    [
      program("first", "npm:@north/maps@1.0.0+build.1", "read"),
      program("second", "npm:@north/maps@1.0.0+build.1", "write"),
      program("major", "npm:@north/maps@2.0.0", "admin"),
    ],
    [],
  );
  const review = reviewServerOfferPackageVariants(plan);
  const group = review.groups[0];
  assert.equal(group.entries.length, 3);
  assert.equal(group.hasRepeatedLiteralVersions, true);
  assert.equal(group.hasDifferentNumericCores, true);
  assert.deepEqual(group.distinctCores, ["1.0.0", "2.0.0"]);
  assert.equal(group.variantNotes.length, 0);
  const sectionText = text(review.view);
  assert.match(sectionText, /Multiple numeric cores/);
  assert.match(sectionText, /repeated.*literal version/i);
  assert.doesNotMatch(sectionText, forbiddenClaims);
});
