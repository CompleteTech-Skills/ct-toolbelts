import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import {
  checksumList,
  checkRelease,
  runtimeImports,
} from "../../packages/adapters/src/release-check.ts";

const enc = new TextEncoder();
const COMMIT_A = "a".repeat(40);
const COMMIT_B = "b".repeat(40);

function bytes(text) {
  return enc.encode(text);
}

function sha256(text) {
  return createHash("sha256").update(bytes(text)).digest("hex");
}

function cleanInput(overrides = {}) {
  return {
    tag: "v1.2.3",
    tagCommit: COMMIT_A,
    buildCommit: COMMIT_A,
    dirty: false,
    manifest: {
      name: "ct-toolbelts",
      version: "1.2.3",
      private: false,
      scripts: {
        test: "node --test",
        build: "tsc",
      },
      dependencies: {
        yaml: "2.9.1",
        "@scope/pkg": "1.0.0",
      },
      bin: {
        "ct-toolbelts": "dist/cli.js",
      },
    },
    files: [
      { path: "package.json", bytes: bytes('{"name":"ct-toolbelts"}\n') },
      {
        path: "dist/cli.js",
        bytes: bytes(
          [
            'import fs from "node:fs";',
            'import { helper } from "./helper.js";',
            'import yaml from "yaml";',
            'import thing from "@scope/pkg/sub/path";',
            'export { thing as exportedThing } from "@scope/pkg/other";',
            'export async function load() { return import("yaml/util"); }',
            "",
          ].join("\n"),
        ),
      },
      {
        path: "dist/helper.js",
        bytes: bytes("export const helper = () => 1;\n"),
      },
    ],
    ...overrides,
  };
}

test("a clean release has no problems", () => {
  assert.deepEqual(checkRelease(cleanInput()), []);
});

test("tag, version and commit must agree", () => {
  const wrongTag = checkRelease(cleanInput({ tag: "v1.2.4" }));
  assert.ok(wrongTag.some((p) => p.includes("tag") && p.includes("version")));

  const zeroVersion = checkRelease(
    cleanInput({
      tag: "v0.0.0",
      manifest: { ...cleanInput().manifest, version: "0.0.0" },
    }),
  );
  assert.ok(zeroVersion.some((p) => p.includes("0.0.0")));

  const missingVersion = checkRelease(
    cleanInput({
      manifest: { ...cleanInput().manifest, version: undefined },
    }),
  );
  assert.ok(missingVersion.some((p) => p.includes("version")));

  const diffCommits = checkRelease(cleanInput({ buildCommit: COMMIT_B }));
  assert.ok(
    diffCommits.some(
      (p) => p.includes("tagCommit") && p.includes("buildCommit"),
    ),
  );

  const upperCommit = checkRelease(
    cleanInput({
      tagCommit: "A".repeat(40),
      buildCommit: "A".repeat(40),
    }),
  );
  assert.ok(upperCommit.some((p) => p.includes("tagCommit")));
  assert.ok(upperCommit.some((p) => p.includes("buildCommit")));

  const shortCommit = checkRelease(
    cleanInput({
      tagCommit: "abc123",
      buildCommit: "abc123",
    }),
  );
  assert.ok(shortCommit.some((p) => p.includes("tagCommit")));
  assert.ok(shortCommit.some((p) => p.includes("buildCommit")));
});

test("a dirty checkout is refused", () => {
  const problems = checkRelease(cleanInput({ dirty: true }));
  assert.ok(problems.some((p) => p.includes("dirty")));
});

test("manifest name, private, and bin rules are enforced", () => {
  const wrongName = checkRelease(
    cleanInput({
      manifest: { ...cleanInput().manifest, name: "toolbelts" },
    }),
  );
  assert.ok(wrongName.some((p) => p.includes("name")));

  const isPrivate = checkRelease(
    cleanInput({
      manifest: { ...cleanInput().manifest, private: true },
    }),
  );
  assert.ok(isPrivate.some((p) => p.includes("private")));

  const badBin = checkRelease(
    cleanInput({
      manifest: {
        ...cleanInput().manifest,
        bin: { "ct-toolbelts": "dist/cli.js", toolbelts: "dist/cli.js" },
      },
    }),
  );
  assert.ok(badBin.some((p) => p.includes("bin") && p.includes("toolbelts")));

  const stringBin = checkRelease(
    cleanInput({
      manifest: { ...cleanInput().manifest, bin: "dist/cli.js" },
    }),
  );
  assert.deepEqual(stringBin, []);
});

test("extensionless Node bin scripts are checked for runtime dependencies", () => {
  const problems = checkRelease(
    cleanInput({
      manifest: {
        ...cleanInput().manifest,
        dependencies: {},
        bin: "bin/ct-toolbelts",
      },
      files: [
        {
          path: "bin/ct-toolbelts",
          bytes: bytes('#!/usr/bin/env node\nimport yaml from "yaml";\n'),
        },
      ],
    }),
  );

  assert.deepEqual(problems, [
    'file "bin/ct-toolbelts" imports an undeclared dependency',
  ]);
});

test("undeclared dependency messages do not include source text", () => {
  const secretToken = "TOP_SECRET_FILE_CONTENT_12345";
  const lowercaseToken = "sk0live9x2k4d8f7h1j3k5l";
  const problems = checkRelease(
    cleanInput({
      files: [
        {
          path: "dist/index.mjs",
          bytes: bytes(
            [
              `// ${secretToken}`,
              'import "missing-static";',
              'export * from "@missing/scoped/deep";',
              'const load = () => import("missing-dynamic");',
              'const hidden = require("TOP_SECRET_MODULE_TOKEN_98765");',
              'import "TOP_SECRET_STATIC_TOKEN_98765";',
              `import "${lowercaseToken}";`,
              "",
            ].join("\n"),
          ),
        },
      ],
    }),
  );
  assert.ok(
    problems.some(
      (p) =>
        p.includes("dist/index.mjs") &&
        p.includes("imports an undeclared dependency"),
    ),
  );
  assert.ok(
    runtimeImports('require("TOP_SECRET_MODULE_TOKEN_98765")').includes(
      "TOP_SECRET_MODULE_TOKEN_98765",
    ),
  );
  assert.ok(
    runtimeImports('import "TOP_SECRET_STATIC_TOKEN_98765"').includes(
      "TOP_SECRET_STATIC_TOKEN_98765",
      lowercaseToken,
    ),
  );
  for (const problem of problems) {
    for (const content of [
      secretToken,
      "TOP_SECRET_MODULE_TOKEN_98765",
      "TOP_SECRET_STATIC_TOKEN_98765",
    ]) {
      assert.equal(problem.includes(content), false);
    }
  }
});

test("regex quotes and template strings do not hide later imports", () => {
  const cases = [
    [
      'const esc = (s) => s.replace(/"/g, "&quot;");\nimport fs from "missing-double-regex";',
      "missing-double-regex",
    ],
    [
      'const esc = (s) => s.replace(/\'/g, "&apos;");\nimport fs from "missing-single-regex";',
      "missing-single-regex",
    ],
    [
      'const s = `${"{"}`;\nimport fs from "missing-template-string";',
      "missing-template-string",
    ],
  ];

  for (const [source, missingPackage] of cases) {
    const problems = checkRelease(
      cleanInput({
        manifest: { ...cleanInput().manifest, dependencies: {} },
        files: [{ path: "dist/a.js", bytes: bytes(source) }],
      }),
    );
    assert.ok(
      problems.some((problem) =>
        problem.includes("imports an undeclared dependency"),
      ),
      `expected an undeclared dependency to be reported, got: ${JSON.stringify(problems)}`,
    );
    assert.ok(runtimeImports(source).includes(missingPackage));
  }
});

test("imports in template expressions are checked without scanning template text", () => {
  const cases = [
    [
      'const text = `${await import("missing-template-dynamic")}`;',
      "missing-template-dynamic",
    ],
    [
      'const text = `${`{`}`;\nimport "missing-after-nested-template";',
      "missing-after-nested-template",
    ],
    [
      'const text = `${/{/.test(value) ? 1 : 0}`;\nimport "missing-after-template-regex";',
      "missing-after-template-regex",
    ],
  ];

  for (const [source, missingPackage] of cases) {
    assert.ok(runtimeImports(source).includes(missingPackage));
    const problems = checkRelease(
      cleanInput({
        manifest: { ...cleanInput().manifest, dependencies: {} },
        files: [{ path: "dist/template.js", bytes: bytes(source) }],
      }),
    );
    assert.ok(
      problems.some((problem) =>
        problem.includes("imports an undeclared dependency"),
      ),
    );
  }
  assert.deepEqual(
    runtimeImports('const text = `${"import(\\"ignored\\")"}`;'),
    [],
  );
});

test("CommonJS literal requires are checked and built-ins are ignored", () => {
  const source = [
    'const yaml = require("missing-require/subpath");',
    'const fs = require("node:fs");',
    'import fs from "fs";',
    'import path from "path";',
    'const bareFs = require("fs");',
    'const promises = require("fs/promises");',
    'const barePath = import("path");',
    'const posix = import("path/posix");',
    'const nested = require("@scope/missing/deep");',
    'const text = "require(\\"ignored\\")";',
  ].join("\n");
  assert.deepEqual(runtimeImports(source), [
    "@scope/missing",
    "missing-require",
  ]);
  const problems = checkRelease(
    cleanInput({
      manifest: { ...cleanInput().manifest, dependencies: {} },
      files: [{ path: "dist/index.cjs", bytes: bytes(source) }],
    }),
  );
  assert.equal(
    problems.filter((problem) =>
      problem.includes("imports an undeclared dependency"),
    ).length,
    2,
  );
});

test("regex starts after default, operators, and for-await headers", () => {
  const cases = [
    ['export default /\'/.test(x); import "hidden-default";', "hidden-default"],
    ['const b = a < /\'/.test(x); import "hidden-lt";', "hidden-lt"],
    ['const b = a ^ /\'/.test(x); import "hidden-caret";', "hidden-caret"],
    ['const b = ~ /\'/.test(x); import "hidden-tilde";', "hidden-tilde"],
    [
      'async function f(){ for await (const x of y) /\'/.test(x); import("hidden-for-await"); }',
      "hidden-for-await",
    ],
  ];

  for (const [source, missingPackage] of cases) {
    assert.ok(runtimeImports(source).includes(missingPackage));
    const problems = checkRelease(
      cleanInput({
        manifest: { ...cleanInput().manifest, dependencies: {} },
        files: [{ path: "dist/regex.js", bytes: bytes(source) }],
      }),
    );
    assert.ok(
      problems.some((problem) =>
        problem.includes("imports an undeclared dependency"),
      ),
    );
  }
});

for (const [source, expected] of [
  ['var a={}/2;import "missing-min";', "missing-min"],
  ['const a = {} / 2; import "missing-A";', "missing-A"],
  [
    'const ñdefault = 4; const h = ñdefault / 2; import "missing-B";',
    "missing-B",
  ],
  ['var a={}/2;import "x";x=/y/', "x"],
  ['const n = {} / 2; export * from "missing-export/sub";', "missing-export"],
  ['const n = {} / 2; require("@scope/missing/sub");', "@scope/missing"],
  [
    'const text = `${{} / 2 + (await import("missing-nested")).value}`;',
    "missing-nested",
  ],
]) {
  test(`division leaves the dependency ${expected} visible`, () => {
    assert.deepEqual(runtimeImports(source), [expected]);
    const input = cleanInput({
      manifest: { ...cleanInput().manifest, dependencies: {} },
      files: [{ path: "dist/division.js", bytes: bytes(source) }],
    });
    assert.deepEqual(checkRelease(input), [
      'file "dist/division.js" imports an undeclared dependency',
    ]);
    input.manifest.dependencies[expected] = "1.0.0";
    assert.deepEqual(checkRelease(input), []);
  });
}

test("literal calls use decoded names and ignore unrelated methods and regex text", () => {
  const source = [
    'const pattern = /require("ignored")/;',
    'obj.require("ignored"); obj.import("ignored");',
    'require(("pkg/sub"),);',
    'import(("\\x64ecoded/other"), { with: { type: "json" } });',
    "require(`@org/lib/sub`,);",
    'import("computed" + suffix);',
  ].join("\n");
  assert.deepEqual(runtimeImports(source), ["@org/lib", "decoded", "pkg"]);
});

test("keyword-like property names followed by division keep imports visible", () => {
  const cases = [
    [
      'const half = stats.default / 2; import "missing-default-property";',
      "missing-default-property",
    ],
    [
      'const half = stats.in / 2; import "missing-in-property";',
      "missing-in-property",
    ],
    [
      'const half = stats.of / 2; import "missing-of-property";',
      "missing-of-property",
    ],
    [
      'const half = stats.return / 2; import "missing-return-property";',
      "missing-return-property",
    ],
    [
      "var a=o.default/2,b=import('missing-minified-property');",
      "missing-minified-property",
    ],
  ];

  for (const [source, missingPackage] of cases) {
    assert.ok(runtimeImports(source).includes(missingPackage));
    const problems = checkRelease(
      cleanInput({
        manifest: { ...cleanInput().manifest, dependencies: {} },
        files: [{ path: "dist/property-division.js", bytes: bytes(source) }],
      }),
    );
    assert.ok(
      problems.some((problem) =>
        problem.includes("imports an undeclared dependency"),
      ),
      `expected undeclared ${missingPackage} to be reported`,
    );
  }
});

test("regex-start operators inside template expressions retain imports", () => {
  const cases = [
    [
      'const t = `${a < /\'/.test(x)}`; import "hidden-template-lt";',
      "hidden-template-lt",
    ],
    [
      'const t = `${a ^ /\'/.test(x)}`; import "hidden-template-caret";',
      "hidden-template-caret",
    ],
    [
      'const t = `${~ /\'/.test(x)}`; import "hidden-template-tilde";',
      "hidden-template-tilde",
    ],
    [
      'const t = `${(async () => { for await (const x of y) /\'/.test(x); })()}`; import "hidden-template-for-await";',
      "hidden-template-for-await",
    ],
  ];

  for (const [source, missingPackage] of cases) {
    assert.ok(runtimeImports(source).includes(missingPackage));
  }
});

test("regex starts inside template expressions follow JavaScript context", () => {
  const cases = [
    [
      'const t = `${typeof /\'/ === "object"}`;\nimport "missing-after-typeof-regex";',
      "missing-after-typeof-regex",
    ],
    [
      'const t = `${(() => { return /\'/.test(x); })()}`;\nimport "missing-after-return-regex";',
      "missing-after-return-regex",
    ],
    [
      'const t = `${(() => { if (x) /\'/.test(y); })()}`;\nimport "missing-after-if-regex";',
      "missing-after-if-regex",
    ],
    [
      'const t = `${(() => { {} /\'/.test(x); })()}`;\nimport "missing-after-brace-regex";',
      "missing-after-brace-regex",
    ],
  ];

  for (const [source, missingPackage] of cases) {
    assert.ok(runtimeImports(source).includes(missingPackage));
    const problems = checkRelease(
      cleanInput({
        manifest: { ...cleanInput().manifest, dependencies: {} },
        files: [{ path: "dist/template-regex.js", bytes: bytes(source) }],
      }),
    );
    assert.ok(
      problems.some((problem) =>
        problem.includes("imports an undeclared dependency"),
      ),
    );
  }
});

test("postfix increments and decrements before division keep imports visible", () => {
  const cases = [
    [
      'let n = 4; const half = n++ / 2; import("missing-after-increment");',
      "missing-after-increment",
    ],
    [
      'let n = 4; const half = n-- / 2; import("missing-after-decrement");',
      "missing-after-decrement",
    ],
    [
      'let n = 4; const text = `${n++ / 2, import("missing-in-template-increment")}`;',
      "missing-in-template-increment",
    ],
    [
      'let n = 4; const text = `${n-- / 2, import("missing-in-template-decrement")}`;',
      "missing-in-template-decrement",
    ],
  ];

  for (const [source, missingPackage] of cases) {
    assert.ok(runtimeImports(source).includes(missingPackage));
    const problems = checkRelease(
      cleanInput({
        manifest: { ...cleanInput().manifest, dependencies: {} },
        files: [{ path: "dist/postfix.js", bytes: bytes(source) }],
      }),
    );
    assert.ok(
      problems.some((problem) =>
        problem.includes("imports an undeclared dependency"),
      ),
    );
  }
});

test("TypeScript and secret files are refused", () => {
  const secretContent = "DO_NOT_LEAK_ENV_VALUE";
  const input = cleanInput({
    files: [
      { path: "dist/index.ts", bytes: bytes("export const x: number = 1;\n") },
      { path: "dist/types.mts", bytes: bytes("export type X = 1;\n") },
      { path: "dist/types.cts", bytes: bytes("export type Y = 1;\n") },
      { path: ".env", bytes: bytes(`TOKEN=${secretContent}\n`) },
      {
        path: "config/.env.production",
        bytes: bytes(`KEY=${secretContent}\n`),
      },
      {
        path: "node_modules/yaml/index.js",
        bytes: bytes("export default {};\n"),
      },
      { path: "test/foo.test.mjs", bytes: bytes("import 'node:test';\n") },
      { path: "dist/helper.spec.js", bytes: bytes("export {};\n") },
      { path: "/abs/path.js", bytes: bytes("export {};\n") },
      { path: "../escape.js", bytes: bytes("export {};\n") },
      { path: "dist\\win.js", bytes: bytes("export {};\n") },
      { path: "dist/dup.js", bytes: bytes("export {};\n") },
      { path: "dist/DUP.js", bytes: bytes("export {};\n") },
    ],
  });
  const problems = checkRelease(input);
  for (const badPath of [
    "dist/index.ts",
    "dist/types.mts",
    "dist/types.cts",
    ".env",
    "config/.env.production",
    "node_modules/yaml/index.js",
    "test/foo.test.mjs",
    "dist/helper.spec.js",
    "/abs/path.js",
    "../escape.js",
    "dist\\win.js",
    "dist/DUP.js",
  ]) {
    assert.ok(
      problems.some((p) => p.includes(badPath)),
      `expected problem naming ${badPath}, got: ${JSON.stringify(problems)}`,
    );
  }
  for (const problem of problems) {
    assert.equal(problem.includes(secretContent), false);
  }
});

test("install scripts are refused", () => {
  for (const name of ["preinstall", "install", "postinstall", "prepare"]) {
    const problems = checkRelease(
      cleanInput({
        manifest: {
          ...cleanInput().manifest,
          scripts: { [name]: "echo hi" },
        },
      }),
    );
    assert.ok(
      problems.some((p) => p.includes(`scripts.${name}`)),
      `expected problem for scripts.${name}`,
    );
  }
});

test("runtimeImports extracts static, re-export, and literal dynamic imports", () => {
  const source = [
    "// import 'from-line-comment';",
    "/* import 'from-block-comment'; */",
    "const text = 'import \"from-string\"';",
    'import a from "pkg-a";',
    'import { b, c } from "pkg-b/sub";',
    'import * as ns from "@org/lib/deep/path";',
    'import "side-effect";',
    'import builtin from "node:path";',
    'import local from "./local.js";',
    'import parent from "../parent.js";',
    'export * from "reexport-all";',
    'export * as rx from "@org/reexport/sub";',
    'export { x } from "reexport-named";',
    "const d1 = import('dyn-single');",
    'const d2 = import(/* note */ "dyn-double");',
    "const d3 = import(`@org/dyn/sub`);",
    "const d4 = import(`./rel/${name}`);",
    "const d5 = import(variableName);",
    'const d6 = import("node:fs/promises");',
  ].join("\n");

  assert.deepEqual(runtimeImports(source), [
    "@org/dyn",
    "@org/lib",
    "@org/reexport",
    "dyn-double",
    "dyn-single",
    "pkg-a",
    "pkg-b",
    "reexport-all",
    "reexport-named",
    "side-effect",
  ]);
});

test("checksums are repeatable and in order", () => {
  const files = [
    { path: "dist/b.js", bytes: bytes("b") },
    { path: "dist/A.js", bytes: bytes("A") },
    { path: "dist/a.js", bytes: bytes("a") },
  ];
  const expected =
    `${sha256("A")}  dist/A.js\n` +
    `${sha256("a")}  dist/a.js\n` +
    `${sha256("b")}  dist/b.js\n`;

  const first = checksumList(files);
  const second = checksumList(files);
  assert.equal(first, expected);
  assert.equal(second, expected);
  assert.deepEqual(
    files.map((f) => f.path),
    ["dist/b.js", "dist/A.js", "dist/a.js"],
  );
  assert.equal(checksumList([]), "");
});
