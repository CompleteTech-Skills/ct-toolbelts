import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import Ajv2020 from "ajv/dist/2020.js";
import addFormats from "ajv-formats";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import {
  answerBeltUpdate,
  beltUpdateDestination,
  offerBeltUpdate,
} from "../packages/core/src/belt-update-offer.ts";

const schema = JSON.parse(
  await readFile(
    new URL("../packages/core/src/belt.schema.json", import.meta.url),
    "utf8",
  ),
);
assert.equal(schema.$schema, "https://json-schema.org/draft/2020-12/schema");
const ajv = new Ajv2020({ strict: true, allErrors: true });
addFormats(ajv);
const validators = {
  local: ajv.compile(schema),
  portable: ajv.compile({ $ref: `${schema.$id}#/$defs/portableBelt` }),
};

const docs = await readFile(
  new URL("../docs/belt-format.md", import.meta.url),
  "utf8",
);
const example = docs.match(/```js belt-validation\r?\n([\s\S]*?)\r?\n```/)?.[1];
assert.ok(example, "the belt format documents the mandatory URL check");
const { validateBelt } = await import(
  `data:text/javascript,${encodeURIComponent(example)}`
);

function checkDocument(text, expected, { localOnly, overflow = false }) {
  const doc = JSON.parse(text);
  assert.deepEqual(doc, expected);

  for (const [mode, validate] of Object.entries(validators)) {
    const missingOrigin = localOnly && mode === "portable";
    const valid = !overflow && !missingOrigin;
    const accepted = validateBelt(doc, validate);
    const errors = validate.errors ?? [];
    assert.equal(accepted, valid, `${mode} ${JSON.stringify(errors)}`);

    const versionErrors = errors.filter((e) => e.instancePath === "/version");
    assert.deepEqual(
      versionErrors.map((e) => [e.keyword, e.params.limit]),
      overflow ? [["maxLength", 64]] : [],
      mode,
    );
    const other = errors.filter((e) => e.instancePath !== "/version");
    if (missingOrigin) {
      // The portable anyOf also tries this server as a skill.
      for (const error of other) {
        assert.match(error.instancePath, /^\/items\/1(?:\/kind)?$/);
      }
      for (const property of ["package", "url"]) {
        assert.ok(
          other.some(
            (e) =>
              e.instancePath === "/items/1" &&
              e.keyword === "required" &&
              e.params.missingProperty === property,
          ),
          `missing portable ${property} error`,
        );
      }
    } else {
      assert.deepEqual(other, []);
    }

    const result = readBelt(text, mode);
    assert.equal(
      result.ok,
      valid,
      `${mode} ${JSON.stringify(result.problems)}`,
    );
    if (valid) {
      assert.deepEqual(result.belt, expected);
    } else {
      const fields = [];
      if (missingOrigin) fields.push("items[1]");
      if (overflow) fields.push("version");
      assert.deepEqual(
        result.problems.map((p) => p.field).sort(),
        fields,
        mode,
      );
    }
  }
}

function skill(name, commit) {
  return {
    kind: "skill",
    name,
    repo: "github.com/example-org/skills",
    path: `skills/${name}`,
    commit,
  };
}

function fixture(version, localOnly) {
  const belt = {
    format_version: 1,
    name: "site-checks",
    version,
    items: [
      skill("audit", "a".repeat(40)),
      {
        kind: "tool",
        server: "site-tools",
        ...(localOnly ? {} : { package: "npm:site-tools@1.2.3" }),
        tools: [
          { name: "check_links", fingerprint: `sha256:${"1".repeat(64)}` },
        ],
      },
    ],
  };
  const added = [
    skill("review", "b".repeat(64)),
    {
      kind: "tool",
      server: "preview-tools",
      url: "https://mcp.example.org/preview",
      tools: [{ name: "preview", fingerprint: `sha256:${"2".repeat(64)}` }],
    },
  ];
  const entry = {
    id: "original",
    name: belt.name,
    version,
    origin: localOnly ? "saved" : "imported",
    storedAt: "2026-12-30T00:00:00.000Z",
    text: JSON.stringify(belt),
  };
  return { belt, added, entry };
}

function recordingLibrary(source) {
  const entries = new Map([[source.id, structuredClone(source)]]);
  const writes = [];
  function store(id, text, origin) {
    const { name, version } = JSON.parse(text);
    const entry = { ...source, id, name, version, text, origin };
    entries.set(id, entry);
    return { status: "stored", entry };
  }
  return {
    writes,
    async get(id) {
      return entries.get(id);
    },
    async replaceIfUnchanged(id, expectedText, text, origin) {
      writes.push({ method: "replaceIfUnchanged", text, origin });
      if (entries.get(id)?.text !== expectedText) return { status: "changed" };
      return store(id, text, origin);
    },
    async put(text, origin) {
      writes.push({ method: "put", text, origin });
      return store("copy", text, origin);
    },
  };
}

const nines = "9".repeat(59);
for (const [minor, nextMinor, length] of [
  [nines, `1${"0".repeat(59)}`, 64],
  [`${nines}8`, `${nines}9`, 64],
  [`${nines}9`, `1${"0".repeat(60)}`, 65],
]) {
  const version = `1.${minor}.7`;
  const nextVersion = `1.${nextMinor}.0`;
  const overflow = length > 64;
  for (const localOnly of [false, true]) {
    const label = localOnly ? "local-only" : "portable";
    const action = overflow ? "blocks" : "allows";
    test(`${label} belt with a ${minor.length}-digit minor ${action} a ${length}-character update and saves a renamed copy`, async () => {
      assert.equal(nextVersion.length, length);
      const { belt, added, entry } = fixture(version, localOnly);
      checkDocument(entry.text, belt, { localOnly });

      // Snapshot both old and gained pins before the offer can change them.
      const original = structuredClone(entry);
      const items = structuredClone([...belt.items, ...added]);
      const offer = offerBeltUpdate(entry, belt, added);
      assert.ok(offer);
      assert.equal(offer.nextVersion, nextVersion);
      assert.equal(offer.choices.includes("update"), !overflow);
      assert.ok(offer.choices.includes("save-as-new"));

      const update = beltUpdateDestination(offer, belt);
      assert.equal(update.origin, entry.origin);
      checkDocument(
        update.text,
        { ...belt, version: nextVersion, items },
        { localOnly, overflow },
      );

      const library = recordingLibrary(original);
      const result = await answerBeltUpdate({
        offer,
        belt,
        library,
        answer: { choice: "update" },
      });
      if (overflow) {
        assert.deepEqual(library.writes, []);
        assert.deepEqual(await library.get(original.id), original);
        assert.match(offer.updateUnavailableReason, /64/);
        assert.deepEqual(result, {
          status: "invalid",
          problems: [offer.updateUnavailableReason],
        });
      } else {
        assert.equal(result.status, "updated");
        assert.deepEqual(library.writes, [
          { method: "replaceIfUnchanged", ...update },
        ]);
      }

      const name = "site-checks-copy";
      const copy = beltUpdateDestination(offer, belt, name);
      assert.equal(copy.origin, "saved");
      checkDocument(
        copy.text,
        { ...belt, name, version: "1.0.0", items },
        { localOnly },
      );
      const saved = await answerBeltUpdate({
        offer,
        belt,
        library,
        answer: { choice: "save-as-new", name },
      });
      assert.equal(saved.status, "saved");
      assert.equal(library.writes.length, overflow ? 1 : 2);
      assert.deepEqual(library.writes.at(-1), { method: "put", ...copy });
      assert.notEqual(saved.entry.id, original.id);
      assert.equal(saved.entry.text, copy.text);
      assert.deepEqual(
        await library.get(original.id),
        overflow ? original : result.entry,
      );
      assert.deepEqual(entry, original);
      assert.deepEqual(belt, JSON.parse(original.text));
    });
  }
}
