import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import Ajv2020 from "ajv/dist/2020.js";
import addFormats from "ajv-formats";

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
const validationBlock = docs.match(
  /```js belt-validation\r?\n([\s\S]*?)\r?\n```/,
)?.[1];
assert.ok(
  validationBlock,
  "docs/belt-format.md contains the documented URL validation step",
);
const { validateBelt } = await import(
  `data:text/javascript,${encodeURIComponent(validationBlock)}`
);

const ajv = new Ajv2020({ allErrors: true, strict: true });
addFormats(ajv);
const validateLocalSchema = ajv.compile(schema);
const validatePortableSchema = ajv.compile({
  $ref: `${schema.$id}#/$defs/portableBelt`,
});

const HOSTS = [
  { label: "DNS without path", origin: "https://mcp.example.org", path: "" },
  {
    label: "DNS with path",
    origin: "https://mcp.example.org",
    path: "/tools/check",
  },
  { label: "IPv6 loopback without path", origin: "https://[::1]", path: "" },
  {
    label: "IPv6 loopback with path",
    origin: "https://[::1]",
    path: "/tools/check",
  },
  {
    label: "IPv6 doc without path",
    origin: "https://[2001:db8::1]",
    path: "",
  },
  {
    label: "IPv6 doc with path",
    origin: "https://[2001:db8::1]",
    path: "/tools/check",
  },
];

// Independent decimal range table covering:
// - all five alternatives of the 5-digit pattern:
//   [0-5][0-9]{4} (00000-59999)
//   6[0-4][0-9]{3} (60000-64999)
//   65[0-4][0-9]{2} (65000-65499)
//   655[0-2][0-9]  (65500-65529)
//   6553[0-5]      (65530-65535)
// - transitions between alternatives
// - leading zeros and shorter spellings (1-4 digits)
// - rejected values: empty, 6+ digits, out-of-range, non-digit
const PORT_CASES = [
  // Shorter spellings (1-4 digits)
  { port: "0", group: "shorter-1-digit" },
  { port: "1", group: "shorter-1-digit" },
  { port: "9", group: "shorter-1-digit" },
  { port: "00", group: "shorter-leading-zero" },
  { port: "01", group: "shorter-leading-zero" },
  { port: "80", group: "shorter-2-digit" },
  { port: "080", group: "shorter-leading-zero" },
  { port: "443", group: "shorter-3-digit" },
  { port: "000", group: "shorter-leading-zero" },
  { port: "0443", group: "shorter-leading-zero" },
  { port: "0000", group: "shorter-leading-zero" },
  { port: "8443", group: "shorter-4-digit" },
  { port: "9999", group: "transition-4-to-5-digit" },

  // Alternative 1: [0-5][0-9]{4} (00000..59999)
  { port: "00000", group: "alt1-leading-zero-min" },
  { port: "00001", group: "alt1-leading-zero" },
  { port: "00080", group: "alt1-leading-zero" },
  { port: "00443", group: "alt1-leading-zero" },
  { port: "09999", group: "alt1-leading-zero" },
  { port: "10000", group: "transition-4-to-5-digit" },
  { port: "32768", group: "alt1-mid" },
  { port: "59999", group: "transition-alt1-to-alt2" },

  // Alternative 2: 6[0-4][0-9]{3} (60000..64999)
  { port: "60000", group: "transition-alt1-to-alt2" },
  { port: "62345", group: "alt2-mid" },
  { port: "64999", group: "transition-alt2-to-alt3" },

  // Alternative 3: 65[0-4][0-9]{2} (65000..65499)
  { port: "65000", group: "transition-alt2-to-alt3" },
  { port: "65250", group: "alt3-mid" },
  { port: "65499", group: "transition-alt3-to-alt4" },

  // Alternative 4: 655[0-2][0-9] (65500..65529)
  { port: "65500", group: "transition-alt3-to-alt4" },
  { port: "65515", group: "alt4-mid" },
  { port: "65529", group: "transition-alt4-to-alt5" },

  // Alternative 5: 6553[0-5] (65530..65535)
  { port: "65530", group: "transition-alt4-to-alt5" },
  { port: "65534", group: "alt5-near-max" },
  { port: "65535", group: "alt5-max-valid" },

  // Out-of-range five-digit values (parser also rejects these)
  { port: "65536", group: "out-of-range-alt5-boundary" },
  { port: "65539", group: "out-of-range-alt5" },
  { port: "65540", group: "out-of-range-alt4" },
  { port: "65599", group: "out-of-range-alt4" },
  { port: "65600", group: "out-of-range-alt3" },
  { port: "65999", group: "out-of-range-alt3" },
  { port: "66000", group: "out-of-range-alt2" },
  { port: "69999", group: "out-of-range-alt2" },
  { port: "70000", group: "out-of-range-alt1" },
  { port: "99999", group: "out-of-range-5-digit-max" },

  // Six-digit and leading-zero overflows
  { port: "000000", group: "overflow-6-digit-leading-zero" },
  { port: "000443", group: "overflow-6-digit-leading-zero" },
  { port: "065535", group: "overflow-6-digit-leading-zero" },
  { port: "100000", group: "overflow-6-digit" },

  // Empty and non-numeric spellings
  { port: "", group: "empty-port" },
  { port: "abc", group: "non-digit" },
  { port: "44a", group: "non-digit" },
  { port: "+443", group: "signed" },
  { port: "-1", group: "signed" },
];

// Independent decimal oracle: does not reuse the schema regex.
function independentExpectation(port) {
  if (port === "") {
    // WHATWG URL treats a trailing empty port ("https://host:/") as omitted.
    return { schemaValid: false, parserValid: true };
  }
  if (!/^[0-9]+$/.test(port)) {
    return { schemaValid: false, parserValid: false };
  }
  const numeric = Number(port);
  const inRange = Number.isInteger(numeric) && numeric >= 0 && numeric <= 65535;
  return {
    schemaValid: port.length <= 5 && inRange,
    parserValid: inRange,
  };
}

function makeBelt(url) {
  return {
    format_version: 1,
    name: "port-range-parity",
    version: "1.0.0",
    items: [
      {
        kind: "tool",
        server: "remote-check",
        url,
        tools: [
          {
            name: "ping",
            fingerprint: `sha256:${"a".repeat(64)}`,
          },
        ],
      },
    ],
  };
}

function canParseUrl(url) {
  try {
    new URL(url);
    return true;
  } catch {
    return false;
  }
}

function hasUrlPatternError(errors) {
  return (errors ?? []).some(
    (error) =>
      error.instancePath === "/items/0/url" && error.keyword === "pattern",
  );
}

test("schema pattern exposes all five alternatives of the explicit five-digit port grammar", () => {
  const portClause =
    "(?::(?:[0-9]{1,4}|[0-5][0-9]{4}|6[0-4][0-9]{3}|65[0-4][0-9]{2}|655[0-2][0-9]|6553[0-5]))?";
  assert.ok(
    schema.$defs.toolServer.properties.url.pattern.includes(portClause),
    "belt schema contains the expected explicit HTTPS port grammar",
  );
});

test("saved and portable entry points match the independent decimal range table across DNS and IPv6 hosts", async (t) => {
  for (const host of HOSTS) {
    await t.test(host.label, () => {
      for (const { port, group } of PORT_CASES) {
        const url = `${host.origin}:${port}${host.path}`;
        const belt = makeBelt(url);
        const expected = independentExpectation(port);
        const parserResult = canParseUrl(url);

        assert.equal(
          parserResult,
          expected.parserValid,
          `${host.label} [${group}] parser result for ${url}`,
        );

        for (const [mode, validateSchema] of [
          ["local", validateLocalSchema],
          ["portable", validatePortableSchema],
        ]) {
          const schemaResult = validateSchema(belt);
          assert.equal(
            schemaResult,
            expected.schemaValid,
            `${mode} ${host.label} [${group}] schema result for ${url}`,
          );

          if (!expected.schemaValid) {
            assert.equal(
              hasUrlPatternError(validateSchema.errors),
              true,
              `${mode} ${host.label} [${group}] expected pattern error at /items/0/url for ${url}; got ${JSON.stringify(validateSchema.errors)}`,
            );
          }

          const combinedResult = validateBelt(belt, validateSchema);
          assert.equal(
            combinedResult,
            expected.schemaValid && expected.parserValid,
            `${mode} ${host.label} [${group}] combined result for ${url}`,
          );
        }
      }
    });
  }
});

test("deliberately relaxing the port rule in an in-memory copy changes schema outcomes even when URL parsing rejects", () => {
  const originalClause =
    "(?::(?:[0-9]{1,4}|[0-5][0-9]{4}|6[0-4][0-9]{3}|65[0-4][0-9]{2}|655[0-2][0-9]|6553[0-5]))?";
  const relaxedClause =
    "(?::(?:[0-9]{1,4}|[0-5][0-9]{4}|6[0-4][0-9]{3}|65[0-4][0-9]{2}|655[0-2][0-9]|6553[0-9]))?";

  const relaxedSchema = structuredClone(schema);
  relaxedSchema.$id = "https://example.invalid/relaxed-belt.schema.json";
  const originalPattern = relaxedSchema.$defs.toolServer.properties.url.pattern;
  assert.ok(originalPattern.includes(originalClause));
  relaxedSchema.$defs.toolServer.properties.url.pattern =
    originalPattern.replace(originalClause, relaxedClause);

  const relaxedAjv = new Ajv2020({ allErrors: true, strict: true });
  addFormats(relaxedAjv);
  const validateRelaxedLocal = relaxedAjv.compile(relaxedSchema);
  const validateRelaxedPortable = relaxedAjv.compile({
    $ref: `${relaxedSchema.$id}#/$defs/portableBelt`,
  });

  for (const host of [HOSTS[0], HOSTS[3]]) {
    const outOfRangeUrl = `${host.origin}:65536${host.path}`;
    const belt = makeBelt(outOfRangeUrl);

    // The documented URL parser rejects port 65536, which would hide a widened schema
    // if only the combined validateBelt result were checked.
    assert.equal(canParseUrl(outOfRangeUrl), false);
    assert.equal(validateBelt(belt, validateRelaxedLocal), false);
    assert.equal(validateBelt(belt, validateRelaxedPortable), false);

    // Schema-only validation exposes the widened rule on both entry points.
    assert.equal(validateLocalSchema(belt), false);
    assert.equal(hasUrlPatternError(validateLocalSchema.errors), true);
    assert.equal(validatePortableSchema(belt), false);
    assert.equal(hasUrlPatternError(validatePortableSchema.errors), true);

    assert.equal(validateRelaxedLocal(belt), true);
    assert.equal(validateRelaxedPortable(belt), true);
  }

  // Also show a case where parser ACCEPTS (6-digit leading-zero 065535) so relaxing
  // the length guard changes both schema-only and combined results.
  const lengthRelaxedClause = "(?::[0-9]{1,6})?";
  const lengthRelaxedSchema = structuredClone(schema);
  lengthRelaxedSchema.$id =
    "https://example.invalid/length-relaxed-belt.schema.json";
  lengthRelaxedSchema.$defs.toolServer.properties.url.pattern =
    lengthRelaxedSchema.$defs.toolServer.properties.url.pattern.replace(
      originalClause,
      lengthRelaxedClause,
    );
  const lengthAjv = new Ajv2020({ allErrors: true, strict: true });
  addFormats(lengthAjv);
  const validateLengthRelaxedLocal = lengthAjv.compile(lengthRelaxedSchema);
  const validateLengthRelaxedPortable = lengthAjv.compile({
    $ref: `${lengthRelaxedSchema.$id}#/$defs/portableBelt`,
  });

  const leadingZeroOverflow = "https://mcp.example.org:065535/tools";
  const overflowBelt = makeBelt(leadingZeroOverflow);
  assert.equal(canParseUrl(leadingZeroOverflow), true);
  assert.equal(validateLocalSchema(overflowBelt), false);
  assert.equal(hasUrlPatternError(validateLocalSchema.errors), true);
  assert.equal(validatePortableSchema(overflowBelt), false);
  assert.equal(hasUrlPatternError(validatePortableSchema.errors), true);
  assert.equal(validateLengthRelaxedLocal(overflowBelt), true);
  assert.equal(validateLengthRelaxedPortable(overflowBelt), true);
  assert.equal(validateBelt(overflowBelt, validateLengthRelaxedLocal), true);
  assert.equal(validateBelt(overflowBelt, validateLengthRelaxedPortable), true);
});
