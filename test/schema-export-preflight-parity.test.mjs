import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import Ajv2020 from "ajv/dist/2020.js";
import addFormats from "ajv-formats";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import { reviewExportPortability } from "../packages/picker/src/export-portability-preflight.ts";

const schema = JSON.parse(
  await readFile(
    new URL("../packages/core/src/belt.schema.json", import.meta.url),
    "utf8",
  ),
);
const docs = await readFile(
  new URL("../docs/belt-format.md", import.meta.url),
  "utf8",
);
const validationExample = docs.match(
  /```js belt-validation\r?\n([\s\S]*?)\r?\n```/,
)?.[1];
assert.ok(
  validationExample,
  "docs/belt-format.md contains the mandatory validateBelt helper",
);
const { validateBelt } = await import(
  `data:text/javascript,${encodeURIComponent(validationExample)}`
);

const ajv = new Ajv2020({ allErrors: true, strict: true });
addFormats(ajv);
const validateLocalSchema = ajv.compile(schema);
const validatePortableSchema = ajv.compile({
  $ref: `${schema.$id}#/$defs/portableBelt`,
});

const validateLocal = (belt) => validateBelt(belt, validateLocalSchema);
const validatePortable = (belt) => validateBelt(belt, validatePortableSchema);

const COMMIT = "0123456789abcdef0123456789abcdef01234567";
const hash = (digit) => `sha256:${digit.repeat(64)}`;

function skill(name, repo = "github.com/example-org/skills") {
  return {
    kind: "skill",
    name,
    repo,
    path: `skills/${name}`,
    commit: COMMIT,
  };
}

function server(name, origin, tools) {
  const entry = {
    kind: "tool",
    server: name,
    tools,
  };
  if (origin.package !== undefined) entry.package = origin.package;
  if (origin.url !== undefined) entry.url = origin.url;
  return entry;
}

function makeBelt(items, name = "parity-fixture") {
  return {
    format_version: 1,
    name,
    version: "1.0.0",
    items,
  };
}

function makeEntry(belt, id = "lib-parity-1") {
  return {
    id,
    origin: "local",
    name: belt.name,
    version: belt.version,
    storedAt: "2026-12-31T00:00:00.000Z",
    belt,
  };
}

function serverGroups() {
  return {
    skillA: skill("site-check", "github.com/example-org/site-skills"),
    pkgGroup: server(
      "pkg-group",
      { package: "npm:@example-org/pkg-group@1.2.3" },
      [
        { name: "pkg_read", fingerprint: hash("1") },
        { name: "pkg_write", fingerprint: hash("2") },
      ],
    ),
    urlGroup: server(
      "url-group",
      { url: "https://mcp.example.org/url-group" },
      [{ name: "remote_fetch", fingerprint: hash("3") }],
    ),
    ociGroup: server(
      "oci-group",
      { package: "oci:ghcr.io/example-org/oci-group@2.0.1" },
      [{ name: "oci_inspect", fingerprint: hash("4") }],
    ),
    localOnly: server("local-only", {}, [
      { name: "local_run", fingerprint: hash("5") },
      { name: "local_status", fingerprint: hash("6") },
    ]),
  };
}

const ALL_PUBLIC = {
  "github.com/example-org/site-skills": "public",
};

function assertParity(belt, { localValid, portableValid }) {
  const localSchemaOk = validateLocal(belt);
  const portableSchemaOk = validatePortable(belt);
  assert.equal(localSchemaOk, localValid, "Ajv + URL local validity");
  assert.equal(portableSchemaOk, portableValid, "Ajv + URL portable validity");

  const localRead = readBelt(JSON.stringify(belt), "local");
  const portableRead = readBelt(JSON.stringify(belt), "portable");
  assert.equal(localRead.ok, localValid, "readBelt local validity");
  assert.equal(portableRead.ok, portableValid, "readBelt portable validity");

  return { localRead, portableRead };
}

function assertPortableOriginErrorAt(belt, expectedIndex) {
  assert.equal(validatePortable(belt), false);
  const errors = validatePortableSchema.errors ?? [];
  const anyOfErrors = errors.filter((error) => error.keyword === "anyOf");
  assert.equal(
    anyOfErrors.length,
    1,
    `expected exactly one anyOf origin error, got ${JSON.stringify(errors)}`,
  );
  assert.equal(
    anyOfErrors[0].instancePath,
    `/items/${expectedIndex}`,
    `expected portable error at /items/${expectedIndex}, got ${JSON.stringify(errors)}`,
  );
}

test("moving an addressless server between addressed groups keeps local valid, portable invalid, and preflight aligned", async (t) => {
  const positions = [
    { label: "before first addressed group", targetIndex: 1 },
    { label: "between package and url groups", targetIndex: 2 },
    { label: "between url and oci groups", targetIndex: 3 },
    { label: "after last addressed group", targetIndex: 4 },
  ];

  for (const { label, targetIndex } of positions) {
    await t.test(label, () => {
      const g = serverGroups();
      const ordered = [g.pkgGroup, g.urlGroup, g.ociGroup];
      ordered.splice(targetIndex - 1, 0, g.localOnly);
      const belt = makeBelt([g.skillA, ...ordered]);

      const { localRead } = assertParity(belt, {
        localValid: true,
        portableValid: false,
      });
      assertPortableOriginErrorAt(belt, targetIndex);
      assert.equal(localRead.ok, true);

      const review = reviewExportPortability({
        entry: makeEntry(localRead.belt),
        repositoryVisibility: ALL_PUBLIC,
      });
      assert.equal(review.status, "warnings");
      assert.equal(review.exported, false);
      assert.equal(review.hasWarnings, true);
      assert.equal(review.privateSkills.length, 0);
      assert.equal(review.unknownVisibilitySkills.length, 0);

      assert.deepEqual(
        review.servers.map((s) => ({
          server: s.server,
          originKind: s.originKind,
          portableOrigin: s.portableOrigin,
        })),
        ordered.map((item) => ({
          server: item.server,
          originKind:
            item.server === "local-only"
              ? "missing"
              : item.package !== undefined
                ? "package"
                : "url",
          portableOrigin: item.server !== "local-only",
        })),
      );

      assert.equal(review.warnings.length, 1);
      assert.equal(review.warnings[0].code, "non_portable_server_origin");
      assert.equal(review.warnings[0].server, "local-only");
      assert.equal(review.warnings[0].originKind, "missing");
      assert.deepEqual(review.warnings[0].affectedTools, [
        "local_run",
        "local_status",
      ]);
      assert.equal(review.warnings[0].toolCount, 2);
    });
  }
});

test("replacing an addressless origin restores portability until a different server address is removed", async (t) => {
  const replacements = [
    {
      label: "exact npm package origin",
      origin: { package: "npm:@example-org/local-only@1.4.2" },
      expectedKind: "package",
      removeFrom: "url-group",
      removeField: "url",
      removedTools: ["remote_fetch"],
    },
    {
      label: "exact oci package origin",
      origin: { package: "oci:ghcr.io/example-org/local-only@1.4.2" },
      expectedKind: "package",
      removeFrom: "pkg-group",
      removeField: "package",
      removedTools: ["pkg_read", "pkg_write"],
    },
    {
      label: "valid HTTPS origin",
      origin: { url: "https://mcp.example.org/local-only" },
      expectedKind: "url",
      removeFrom: "oci-group",
      removeField: "package",
      removedTools: ["oci_inspect"],
    },
  ];

  for (const spec of replacements) {
    await t.test(spec.label, () => {
      const g = serverGroups();
      const baseItems = [
        g.skillA,
        g.pkgGroup,
        g.localOnly,
        g.urlGroup,
        g.ociGroup,
      ];

      // Step 1: initial local belt with addressless local-only server.
      const initial = makeBelt(structuredClone(baseItems));
      const initialRead = assertParity(initial, {
        localValid: true,
        portableValid: false,
      }).localRead;
      assertPortableOriginErrorAt(initial, 2);

      const initialReview = reviewExportPortability({
        entry: makeEntry(initialRead.belt),
        repositoryVisibility: ALL_PUBLIC,
      });
      assert.equal(initialReview.status, "warnings");
      assert.equal(initialReview.nonPortableServers.length, 1);
      assert.equal(initialReview.nonPortableServers[0].server, "local-only");

      // Step 2: replace the addressless server with a valid origin.
      const replacedItems = structuredClone(baseItems);
      Object.assign(replacedItems[2], spec.origin);
      const replaced = makeBelt(replacedItems);
      const replacedRead = assertParity(replaced, {
        localValid: true,
        portableValid: true,
      }).localRead;

      const replacedReview = reviewExportPortability({
        entry: makeEntry(replacedRead.belt),
        repositoryVisibility: ALL_PUBLIC,
      });
      assert.equal(replacedReview.status, "clear");
      assert.equal(replacedReview.hasWarnings, false);
      assert.equal(replacedReview.warnings.length, 0);
      assert.equal(replacedReview.nonPortableServers.length, 0);
      assert.equal(
        replacedReview.servers.find((s) => s.server === "local-only")
          ?.originKind,
        spec.expectedKind,
      );
      assert.equal(
        replacedReview.servers.find((s) => s.server === "local-only")
          ?.portableOrigin,
        true,
      );

      // Step 3: remove a different server's address.
      const removedItems = structuredClone(replacedItems);
      const removedIndex = removedItems.findIndex(
        (item) => item.kind === "tool" && item.server === spec.removeFrom,
      );
      assert.ok(removedIndex > 0);
      delete removedItems[removedIndex][spec.removeField];

      const afterRemoval = makeBelt(removedItems);
      const afterRemovalRead = assertParity(afterRemoval, {
        localValid: true,
        portableValid: false,
      }).localRead;
      assertPortableOriginErrorAt(afterRemoval, removedIndex);

      const afterRemovalReview = reviewExportPortability({
        entry: makeEntry(afterRemovalRead.belt),
        repositoryVisibility: ALL_PUBLIC,
      });
      assert.equal(afterRemovalReview.status, "warnings");
      assert.equal(afterRemovalReview.hasWarnings, true);
      assert.equal(afterRemovalReview.warnings.length, 1);
      assert.equal(
        afterRemovalReview.warnings[0].code,
        "non_portable_server_origin",
      );
      assert.equal(afterRemovalReview.warnings[0].server, spec.removeFrom);
      assert.equal(afterRemovalReview.warnings[0].originKind, "missing");
      assert.deepEqual(
        afterRemovalReview.warnings[0].affectedTools,
        spec.removedTools,
      );
      assert.equal(
        afterRemovalReview.servers.find((s) => s.server === "local-only")
          ?.portableOrigin,
        true,
      );
    });
  }
});

test("repository visibility warnings do not change schema validity", async (t) => {
  const g = serverGroups();
  const portableBelt = makeBelt([g.skillA, g.pkgGroup, g.urlGroup, g.ociGroup]);
  const localBelt = makeBelt([
    g.skillA,
    g.pkgGroup,
    g.localOnly,
    g.urlGroup,
    g.ociGroup,
  ]);

  const cases = [
    {
      label: "public",
      facts: { "github.com/example-org/site-skills": "public" },
      skillWarningCode: null,
    },
    {
      label: "private",
      facts: { "github.com/example-org/site-skills": "private" },
      skillWarningCode: "private_repository_skill",
    },
    {
      label: "unknown",
      facts: {},
      skillWarningCode: "unknown_repository_visibility",
    },
  ];

  for (const { label, facts, skillWarningCode } of cases) {
    await t.test(`portable belt with ${label} skill visibility`, () => {
      const { localRead } = assertParity(portableBelt, {
        localValid: true,
        portableValid: true,
      });

      const review = reviewExportPortability({
        entry: makeEntry(localRead.belt),
        repositoryVisibility: facts,
      });
      assert.equal(review.exported, false);
      assert.equal(review.nonPortableServers.length, 0);

      if (skillWarningCode === null) {
        assert.equal(review.status, "clear");
        assert.equal(review.hasWarnings, false);
        assert.equal(review.warnings.length, 0);
      } else {
        assert.equal(review.status, "warnings");
        assert.equal(review.hasWarnings, true);
        assert.equal(review.warnings.length, 1);
        assert.equal(review.warnings[0].code, skillWarningCode);
        assert.equal(review.warnings[0].skillName, "site-check");
      }
    });

    await t.test(`local belt with ${label} skill visibility`, () => {
      const { localRead } = assertParity(localBelt, {
        localValid: true,
        portableValid: false,
      });

      const review = reviewExportPortability({
        entry: makeEntry(localRead.belt),
        repositoryVisibility: facts,
      });
      assert.equal(review.exported, false);
      assert.equal(review.status, "warnings");
      assert.equal(review.nonPortableServers.length, 1);
      assert.equal(review.nonPortableServers[0].server, "local-only");

      const expectedCodes = skillWarningCode
        ? [skillWarningCode, "non_portable_server_origin"]
        : ["non_portable_server_origin"];
      assert.deepEqual(
        review.warnings.map((w) => w.code),
        expectedCodes,
      );
    });
  }
});

test("malformed dual origins are rejected by schema and reader before preflight", async (t) => {
  const dualOriginCases = [
    {
      label: "valid package and valid HTTPS URL",
      origin: {
        package: "npm:@example-org/dual@1.0.0",
        url: "https://mcp.example.org/dual",
      },
    },
    {
      label: "floating package version and valid HTTPS URL",
      origin: {
        package: "npm:@example-org/dual@latest",
        url: "https://mcp.example.org/dual",
      },
    },
    {
      label: "valid package and URL with userinfo credentials",
      origin: {
        package: "npm:@example-org/dual@1.0.0",
        url: "https://user:secret@mcp.example.org/dual",
      },
    },
    {
      label: "valid package and numeric host rejected by URL parser",
      origin: {
        package: "npm:@example-org/dual@1.0.0",
        url: "https://256.1.1.1/dual",
      },
    },
    {
      label: "invalid OCI build metadata and HTTP URL",
      origin: {
        package: "oci:ghcr.io/example-org/dual@1.0.0+build.1",
        url: "http://mcp.example.org/dual",
      },
    },
  ];

  for (const { label, origin } of dualOriginCases) {
    await t.test(label, () => {
      const g = serverGroups();
      const dual = server("dual-server", origin, [
        { name: "dual_tool", fingerprint: hash("9") },
      ]);
      const belt = makeBelt([g.skillA, g.pkgGroup, dual, g.urlGroup]);

      const { localRead, portableRead } = assertParity(belt, {
        localValid: false,
        portableValid: false,
      });
      assert.equal(localRead.ok, false);
      assert.equal(portableRead.ok, false);
      assert.ok(localRead.problems.length > 0);
      assert.ok(portableRead.problems.length > 0);
    });
  }

  await t.test(
    "supplemental URL parser rejects numeric host that schema regex alone accepts",
    () => {
      const g = serverGroups();
      const badHost = server("bad-host", { url: "https://256.1.1.1/tools" }, [
        { name: "bad_host_tool", fingerprint: hash("8") },
      ]);
      const belt = makeBelt([g.skillA, g.pkgGroup, badHost]);

      assert.equal(validateLocalSchema(belt), true);
      assert.equal(validatePortableSchema(belt), true);
      assertParity(belt, { localValid: false, portableValid: false });
    },
  );
});
