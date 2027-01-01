import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import Ajv2020 from "ajv/dist/2020.js";
import addFormats from "ajv-formats";
import { previewImport } from "../packages/core/src/import-preview.ts";
import { readBelt } from "../packages/core/src/belt-reader.ts";

const schema = JSON.parse(
  await readFile(
    new URL("../packages/core/src/belt.schema.json", import.meta.url),
    "utf8",
  ),
);
const ajv = new Ajv2020({ allErrors: true, strict: true });
addFormats(ajv);
const validateLocalSchema = ajv.compile(schema);
const validatePortableSchema = ajv.compile({
  $ref: `${schema.$id}#/$defs/portableBelt`,
});

const COMMIT_40 = "0123456789abcdef0123456789abcdef01234567";
const COMMIT_64 =
  "abcdef0123456789abcdef0123456789abcdef0123456789abcdef0123456789";
const fingerprint = (letter) => `sha256:${letter.repeat(64)}`;

function makeDocument() {
  return {
    format_version: 1,
    name: "preview-boundary",
    version: "1.2.3",
    description: "Offline preview fixture",
    items: [
      {
        kind: "skill",
        name: "root-skill",
        repo: "github.com/example-org/skills",
        path: ".",
        commit: COMMIT_40,
        found_on: ["skills.sh", "new-site.example"],
      },
      {
        kind: "skill",
        name: "nested-skill",
        repo: "github.com/example-org/other-skills",
        path: "skills/nested",
        commit: COMMIT_64,
      },
      {
        kind: "tool",
        server: "package-tools",
        package: "npm:@example-org/tools@2.3.4",
        tools: [
          { name: "check_links", fingerprint: fingerprint("a") },
          { name: "audit_page", fingerprint: fingerprint("b") },
        ],
      },
      {
        kind: "tool",
        server: "remote-tools",
        url: "https://mcp.example.org/tools/v1?mode=read",
        tools: [
          { name: "inspect_site", fingerprint: fingerprint("c") },
          { name: "summarize", fingerprint: fingerprint("d") },
        ],
      },
    ],
  };
}

function clone(value) {
  return structuredClone(value);
}

function validateWithUrlCheck(value, validateSchema) {
  if (!validateSchema(value)) return false;
  for (const item of value.items) {
    if (item.kind === "tool" && item.url !== undefined) {
      try {
        new URL(item.url);
      } catch {
        return false;
      }
    }
  }
  return true;
}

function fileDeps(text) {
  const bytes = new TextEncoder().encode(text);
  return {
    async openFile() {
      return {
        isFile: true,
        chunks: (async function* () {
          yield bytes;
        })(),
      };
    },
    async fetch() {
      throw new Error("file preview must not fetch a link");
    },
  };
}

async function preview(value) {
  const text = JSON.stringify(value);
  return previewImport(
    { kind: "file", path: "/fixture/preview-boundary.json" },
    fileDeps(text),
  );
}

function expectedRows(document) {
  const rows = [];
  for (const item of document.items) {
    if (item.kind === "skill") {
      rows.push({
        kind: "skill",
        name: item.name,
        provider: item.repo.split("/")[1],
        repo: item.repo,
        path: item.path,
        commit: item.commit,
      });
    } else {
      const address = item.package ?? item.url ?? null;
      for (const tool of item.tools) {
        rows.push({
          kind: "tool",
          server: item.server,
          tool: tool.name,
          fingerprint: tool.fingerprint,
          address,
        });
      }
    }
  }
  return rows;
}

function setAt(document, path, value) {
  let target = document;
  for (const key of path.slice(0, -1)) target = target[key];
  target[path.at(-1)] = value;
}

const fieldCases = [
  {
    label: "root skill name",
    path: ["items", 0, "name"],
    valid: "root-skill-renamed",
    invalid: "bad name",
  },
  {
    label: "skill repository",
    path: ["items", 0, "repo"],
    valid: "github.com/example-org/renamed-skills",
    invalid: "github.com/example-org/..",
  },
  {
    label: "root skill path",
    path: ["items", 0, "path"],
    valid: "skills/root",
    invalid: "skills/../escape",
  },
  {
    label: "root skill commit",
    path: ["items", 0, "commit"],
    valid: COMMIT_64,
    invalid: "0123456789abcdef",
  },
  {
    label: "optional discovery sites",
    path: ["items", 0, "found_on"],
    valid: ["skillsmp", "new-site.example"],
    invalid: ["skills.sh", "skills.sh"],
  },
  {
    label: "tool server name",
    path: ["items", 2, "server"],
    valid: "renamed-package-tools",
    invalid: "bad server",
  },
  {
    label: "package origin",
    path: ["items", 2, "package"],
    valid: "npm:@example-org/new-tools@3.4.5",
    invalid: "npm:@example-org/new-tools@latest",
  },
  {
    label: "tool name",
    path: ["items", 2, "tools", 0, "name"],
    valid: "check_headers",
    invalid: "bad tool",
  },
  {
    label: "tool fingerprint",
    path: ["items", 2, "tools", 0, "fingerprint"],
    valid: fingerprint("e"),
    invalid: "sha256:short",
  },
  {
    label: "URL origin",
    path: ["items", 3, "url"],
    valid: "https://mcp.example.org/new-tools",
    invalid: "https://user:secret@mcp.example.org/tools",
  },
  {
    label: "later tool beside valid siblings",
    path: ["items", 3, "tools", 1, "fingerprint"],
    valid: fingerprint("f"),
    invalid: "sha256:also-short",
  },
];

test("strict local and portable validators agree with file preview projection", async (t) => {
  const document = makeDocument();
  const text = JSON.stringify(document);
  const parsedLocal = readBelt(text, "local");
  const parsedPortable = readBelt(text, "portable");
  assert.equal(validateWithUrlCheck(document, validateLocalSchema), true);
  assert.equal(validateWithUrlCheck(document, validatePortableSchema), true);
  assert.equal(parsedLocal.ok, true);
  assert.equal(parsedPortable.ok, true);

  const result = await preview(document);
  assert.equal(result.status, "preview");
  assert.deepEqual(result.rows, expectedRows(document));
  assert.deepEqual(result.belt, parsedLocal.belt);
  assert.equal(result.rows.length, 6);
  assert.deepEqual(
    result.rows.map((row) =>
      row.kind === "skill" ? row.name : `${row.server}/${row.tool}`,
    ),
    [
      "root-skill",
      "nested-skill",
      "package-tools/check_links",
      "package-tools/audit_page",
      "remote-tools/inspect_site",
      "remote-tools/summarize",
    ],
  );

  for (const field of fieldCases) {
    await t.test(
      `${field.label} valid edit is projected in order`,
      async () => {
        const edited = clone(document);
        setAt(edited, field.path, field.valid);
        assert.equal(validateWithUrlCheck(edited, validateLocalSchema), true);
        assert.equal(
          validateWithUrlCheck(edited, validatePortableSchema),
          true,
        );
        assert.equal(readBelt(JSON.stringify(edited), "local").ok, true);
        assert.equal(readBelt(JSON.stringify(edited), "portable").ok, true);
        const previewed = await preview(edited);
        assert.equal(previewed.status, "preview");
        assert.deepEqual(previewed.rows, expectedRows(edited));
      },
    );

    await t.test(
      `${field.label} invalid edit rejects without partial rows`,
      async () => {
        const edited = clone(document);
        setAt(edited, field.path, field.invalid);
        assert.equal(validateWithUrlCheck(edited, validateLocalSchema), false);
        assert.equal(
          validateWithUrlCheck(edited, validatePortableSchema),
          false,
        );
        assert.equal(readBelt(JSON.stringify(edited), "local").ok, false);
        assert.equal(readBelt(JSON.stringify(edited), "portable").ok, false);
        const previewed = await preview(edited);
        assert.equal(previewed.status, "invalid");
        assert.equal(Object.hasOwn(previewed, "rows"), false);
      },
    );
  }
});

test("addressless servers remain local-only at the portable boundary", async () => {
  const document = makeDocument();
  delete document.items[2].package;
  const localText = JSON.stringify(document);
  assert.equal(validateWithUrlCheck(document, validateLocalSchema), true);
  assert.equal(validateWithUrlCheck(document, validatePortableSchema), false);
  assert.equal(readBelt(localText, "local").ok, true);
  assert.equal(readBelt(localText, "portable").ok, false);

  const previewed = await preview(document);
  assert.equal(previewed.status, "preview");
  assert.deepEqual(
    previewed.rows.slice(2, 4).map((row) => row.address),
    [null, null],
  );
});
