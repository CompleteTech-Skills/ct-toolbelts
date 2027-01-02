import assert from "node:assert/strict";
import test from "node:test";
import { stringify } from "yaml";
import { readBelt } from "../packages/core/src/belt-reader.ts";

function server(id, origin, name = "run") {
  return {
    kind: "tool",
    server: id,
    ...origin,
    tools: [{ name, fingerprint: `sha256:${"a".repeat(64)}` }],
  };
}

const belt = {
  format_version: 1,
  name: "Review_1.0",
  version: "1.0.0",
  items: [
    {
      kind: "skill",
      name: "9site-check",
      repo: "github.com/example/skills",
      path: ".",
      commit: "b".repeat(40),
      found_on: ["skills.sh", "2new-site.example"],
    },
    server(
      "Site_tools",
      { package: "npm:@example/check@1.2.3+build.5" },
      "_check",
    ),
    server("images", {
      package: "oci:registry.example.org/team/image@2.0.0-rc.1",
    }),
    server("remote", { url: "https://tools.example.org/site%20check" }),
  ],
};

function rejected(text, mode) {
  const result = readBelt(text, mode);
  assert.equal(result.ok, false);
  assert.equal("belt" in result, false);
  return result.problems;
}

const [skill, npm, oci, remote] = belt.items;
const nameRules = [
  /1 to 64/,
  /start.*ASCII letter or digit/i,
  /dot/i,
  /underscore/i,
  /hyphen/i,
];
const repairs = [
  {
    field: "name",
    bad: "_review",
    good: belt.name,
    hints: [/belt name/i, ...nameRules],
  },
  {
    field: "items[0].name",
    bad: "_skill",
    good: skill.name,
    hints: [/skill name/i, ...nameRules],
  },
  {
    field: "items[0].found_on[1]",
    bad: "New_Source",
    good: skill.found_on[1],
    hints: [
      /discovery/i,
      /lowercase ASCII letter or digit/i,
      /dot/i,
      /hyphen/i,
      /64/,
    ],
  },
  {
    field: "items[1].server",
    bad: ".site-tools",
    good: npm.server,
    hints: [/server name/i, ...nameRules],
  },
  {
    field: "items[1].package",
    bad: "npm:@example/check@^1.2.3",
    good: npm.package,
    hints: [/npm:/, /npm:@/, /lowercase/i, /exact SemVer/i, /range/i, /tag/i],
  },
  {
    field: "items[1].tools[0].name",
    bad: "check site",
    good: npm.tools[0].name,
    hints: [
      /tool name/i,
      /128/,
      /ASCII/i,
      /dot/i,
      /underscore/i,
      /hyphen/i,
      /first/i,
    ],
  },
  {
    field: "items[2].package",
    bad: "oci:registry.example.org/team/image@2.0.0+build.5",
    good: oci.package,
    hints: [/oci:.*@/, /SemVer/, /128/, /without build metadata/i],
  },
  {
    field: "items[3].url",
    bad: "http://tools.example.org/site check",
    good: remote.url,
    hints: [
      /https:\/\//,
      /DNS/,
      /bracketed.*IPv6/i,
      /credentials/i,
      /65535/,
      /percent-encode/i,
    ],
  },
];

for (const [format, source] of [
  ["JSON", JSON.stringify(belt, null, 2)],
  ["YAML", stringify(belt, { lineWidth: 0 }).replaceAll("\n", "\r\n")],
]) {
  test(`${format} gives a correction at each remaining field until the whole belt loads`, () => {
    let text = source;
    for (const { good, bad } of repairs) text = text.replace(good, bad);

    for (const [step, { bad, good }] of repairs.entries()) {
      const remaining = repairs.slice(step);
      const lines = text.split(/\r?\n/);
      const problems = rejected(text, "portable");
      assert.deepEqual(rejected(text, "local"), problems);
      assert.deepEqual(
        problems.map(({ field, line }) => [field, line]),
        remaining.map(({ field, bad }) => [
          field,
          lines.findIndex((line) => line.includes(bad)) + 1,
        ]),
      );
      const diagnostics = JSON.stringify(problems);
      for (const [i, problem] of problems.entries()) {
        assert.match(problem.message, /does not match the belt format/i);
        assert.doesNotMatch(problem.fix, /documented belt format/i);
        for (const hint of remaining[i].hints) assert.match(problem.fix, hint);
        assert.equal(
          diagnostics.includes(remaining[i].bad),
          false,
          problem.field,
        );
      }
      text = text.replace(bad, good);
    }
    for (const mode of ["local", "portable"])
      assert.deepEqual(readBelt(text, mode), { ok: true, belt });
  });
}

test("accepts inclusive limits and reports the bound for each overlong field", () => {
  const boundary = {
    ...belt,
    name: "A._-".padEnd(64, "0"),
    items: [
      {
        ...skill,
        name: "9".repeat(64),
        found_on: ["a", "1.-".padEnd(64, "z")],
      },
      server(
        "1".repeat(64),
        { package: "npm:check@1.2.3+".padEnd(256, "b") },
        "_".padEnd(128, "."),
      ),
      server("o", { package: `oci:image@${"2.0.0-".padEnd(128, "a")}` }, "-"),
      server(
        "u",
        { url: "https://[2001:db8::1]:65535/".padEnd(2048, "a") },
        ".",
      ),
    ],
  };
  for (const mode of ["local", "portable"])
    assert.deepEqual(readBelt(JSON.stringify(boundary), mode), {
      ok: true,
      belt: boundary,
    });

  const [maxSkill, maxNpm, maxOci, maxRemote] = boundary.items;
  boundary.name += "b";
  maxSkill.name += "c";
  maxSkill.found_on[1] += "d";
  maxNpm.server += "e";
  maxNpm.package += "f";
  maxNpm.tools[0].name += "g";
  maxOci.package += "h";
  maxRemote.url += "i";
  const problems = rejected(JSON.stringify(boundary), "portable");
  const bounds = [
    ["name", /1 to 64 Unicode code points/],
    ["items[0].name", /1 to 64 Unicode code points/],
    ["items[0].found_on[1]", /1 to 64/],
    ["items[1].server", /1 to 64 Unicode code points/],
    ["items[1].package", /256 Unicode code points/],
    ["items[1].tools[0].name", /1 to 128/],
    ["items[2].package", /128/],
    ["items[3].url", /2048 Unicode code points/],
  ];
  assert.deepEqual(
    problems.map((p) => p.field),
    bounds.map(([field]) => field),
  );
  for (const [index, problem] of problems.entries())
    assert.match(problem.fix, bounds[index][1]);
});

test("empty names and discovery IDs need at least one character", () => {
  const text = JSON.stringify({
    ...belt,
    name: "",
    items: [
      { ...skill, name: "", found_on: [""] },
      server("", { package: npm.package }, ""),
    ],
  });
  const problems = rejected(text, "portable");
  assert.deepEqual(
    problems.map((p) => p.field),
    [
      "name",
      "items[0].name",
      "items[0].found_on[0]",
      "items[1].server",
      "items[1].tools[0].name",
    ],
  );
  for (const problem of problems.slice(0, 4))
    assert.match(problem.fix, /1 to 64/);
  assert.match(problems[4].fix, /1 to 128/);
});

test("a numeric host that passes the pattern still fails the URL parser", () => {
  const text = JSON.stringify({
    ...belt,
    items: [server("remote", { url: "https://256.1.1.1/" })],
  });
  for (const mode of ["local", "portable"]) {
    const problems = rejected(text, mode);
    assert.equal(problems.length, 1);
    assert.equal(problems[0].field, "items[0].url");
    assert.equal(problems[0].message, "URL cannot be parsed.");
    assert.match(problems[0].fix, /HTTPS/);
  }
});

test("keeps missing and conflicting origins separate from a malformed reference", () => {
  const items = [
    server("local", {}),
    server("both", { package: npm.package, url: remote.url }),
    server("unknown", { package: "other:sample@latest" }),
  ];
  const text = JSON.stringify({ ...belt, items }, null, 2);
  const local = rejected(text, "local");
  const [missing, ...rest] = rejected(text, "portable");
  assert.deepEqual(rest, local);
  assert.equal(missing.field, "items[0]");
  assert.match(missing.fix, /add exactly one package or URL origin/i);
  assert.deepEqual(
    local.map((p) => p.field),
    ["items[1]", "items[2].package"],
  );
  assert.match(local[0].fix, /keep exactly one origin/i);
  assert.match(local[1].fix, /npm:/);
  assert.match(local[1].fix, /oci:/);

  items[2].package = "npm:sample@1.0.0";
  const oneRepair = JSON.stringify({ ...belt, items }, null, 2);
  assert.deepEqual(rejected(oneRepair, "local"), [local[0]]);
  assert.deepEqual(rejected(oneRepair, "portable"), [missing, local[0]]);

  delete items[1].url;
  const repaired = { ...belt, items };
  assert.deepEqual(readBelt(JSON.stringify(repaired), "local"), {
    ok: true,
    belt: repaired,
  });
  assert.deepEqual(rejected(JSON.stringify(repaired, null, 2), "portable"), [
    missing,
  ]);

  items[0].url = remote.url;
  assert.deepEqual(readBelt(JSON.stringify(repaired), "portable"), {
    ok: true,
    belt: repaired,
  });
});
