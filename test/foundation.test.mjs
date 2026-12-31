import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import ts from "typescript";
import { supportsNode } from "../packages/core/src/runtime.ts";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const skipDirs = new Set([".git", "node_modules"]);
const tsFilePattern = /\.(?:[cm]?ts)$/;
const mjsFilePattern = /\.mjs$/;
const testFilePattern = /\.test\.mjs$/;
const workflowYmlPattern = /^\.github\/workflows\/[^/]+\.yml$/;

function toPosixRelative(baseDir, filePath) {
  return relative(baseDir, filePath).split(sep).join("/");
}

async function walkFiles(dir, baseDir = dir) {
  const entries = await readdir(dir, { withFileTypes: true });
  const files = [];
  for (const entry of entries) {
    if (entry.isDirectory()) {
      if (skipDirs.has(entry.name)) continue;
      files.push(...(await walkFiles(join(dir, entry.name), baseDir)));
    } else if (entry.isFile()) {
      files.push(toPosixRelative(baseDir, join(dir, entry.name)));
    }
  }
  return files.sort();
}

function listTrackedFiles(repoRoot) {
  const output = execFileSync("git", ["-C", repoRoot, "ls-files", "-z"], {
    encoding: "utf8",
  });
  return output.split("\0").filter(Boolean).sort();
}

function expandBraces(pattern) {
  const match = pattern.match(/\{([^{}]+)\}/);
  if (!match) return [pattern];
  const prefix = pattern.slice(0, match.index);
  const suffix = pattern.slice(match.index + match[0].length);
  const alternatives = match[1].split(",");
  return alternatives.flatMap((part) => expandBraces(prefix + part + suffix));
}

function globToRegExp(pattern) {
  const escaped = pattern.replace(/[.+^$|()\\[\]]/g, "\\$&");
  let regex = "";
  for (let i = 0; i < escaped.length; i += 1) {
    if (escaped[i] === "*" && escaped[i + 1] === "*") {
      if (escaped[i + 2] === "/") {
        regex += "(?:.*/)?";
        i += 2;
      } else {
        regex += ".*";
        i += 1;
      }
    } else if (escaped[i] === "*") {
      regex += "[^/]*";
    } else if (escaped[i] === "?") {
      regex += "[^/]";
    } else {
      regex += escaped[i];
    }
  }
  return new RegExp(`^${regex}$`);
}

function compilePatterns(patterns) {
  return patterns.flatMap(expandBraces).map(globToRegExp);
}

function matchesAny(filePath, matchers) {
  return matchers.some((matcher) => matcher.test(filePath));
}

function parseCommandArgs(command) {
  const args = [];
  let current = "";
  let quote = null;
  for (let i = 0; i < command.length; i += 1) {
    const ch = command[i];
    if (quote) {
      if (ch === quote) {
        quote = null;
      } else {
        current += ch;
      }
    } else if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (/\s/.test(ch)) {
      if (current) {
        args.push(current);
        current = "";
      }
    } else {
      current += ch;
    }
  }
  if (current) args.push(current);
  return args;
}

function extractTargetGlobs(command, markerFlag) {
  const args = parseCommandArgs(command);
  const markerIndex = args.indexOf(markerFlag);
  if (markerIndex === -1) {
    throw new Error(`Expected flag ${markerFlag} in command: ${command}`);
  }
  return args.slice(markerIndex + 1).filter((arg) => !arg.startsWith("-"));
}

async function checkTypeScriptProject(projectRoot) {
  const configPath = join(projectRoot, "tsconfig.json");
  const readResult = ts.readConfigFile(configPath, ts.sys.readFile);
  if (readResult.error) {
    throw new Error(
      ts.flattenDiagnosticMessageText(readResult.error.messageText, "\n"),
    );
  }
  const parsed = ts.parseJsonConfigFileContent(
    readResult.config,
    ts.sys,
    projectRoot,
  );
  if (parsed.errors.length > 0) {
    throw new Error(
      parsed.errors
        .map((err) => ts.flattenDiagnosticMessageText(err.messageText, "\n"))
        .join("\n"),
    );
  }

  const strictChecks = {
    strict: parsed.options.strict === true,
    noEmit: parsed.options.noEmit === true,
    erasableSyntaxOnly: parsed.options.erasableSyntaxOnly === true,
    moduleNodeNext: parsed.options.module === ts.ModuleKind.NodeNext,
    moduleResolutionNodeNext:
      parsed.options.moduleResolution === ts.ModuleResolutionKind.NodeNext,
    allowImportingTsExtensions:
      parsed.options.allowImportingTsExtensions === true,
    verbatimModuleSyntax: parsed.options.verbatimModuleSyntax === true,
  };
  const failedOptions = Object.entries(strictChecks)
    .filter(([, ok]) => !ok)
    .map(([name]) => name);

  const projectFiles = new Set(
    parsed.fileNames.map((filePath) => toPosixRelative(projectRoot, filePath)),
  );
  const allFiles = await walkFiles(projectRoot);
  const sourceFiles = new Set(
    allFiles.filter((filePath) => tsFilePattern.test(filePath)),
  );

  const missing = [...sourceFiles].filter((f) => !projectFiles.has(f)).sort();
  const extra = [...projectFiles].filter((f) => !sourceFiles.has(f)).sort();

  return {
    failedOptions,
    missing,
    extra,
    projectCount: projectFiles.size,
    sourceCount: sourceFiles.size,
  };
}

async function checkManifestCoverage(projectRoot, files) {
  const manifestPath = join(projectRoot, "package.json");
  const manifest = JSON.parse(await readFile(manifestPath, "utf8"));
  const scripts = manifest.scripts ?? {};

  const formatTargets = extractTargetGlobs(
    scripts["format:check"] ?? "",
    "--check",
  );
  const formatMatchers = compilePatterns(formatTargets);
  const requiredFormatFiles = files.filter(
    (filePath) =>
      filePath === "package.json" ||
      filePath === "tsconfig.json" ||
      workflowYmlPattern.test(filePath) ||
      ((filePath.startsWith("packages/") ||
        filePath.startsWith("experiments/")) &&
        tsFilePattern.test(filePath)) ||
      ((filePath.startsWith("test/") || filePath.startsWith("bin/")) &&
        mjsFilePattern.test(filePath)),
  );
  const missingFormat = requiredFormatFiles.filter(
    (filePath) => !matchesAny(filePath, formatMatchers),
  );

  const testTargets = extractTargetGlobs(scripts.test ?? "", "--test");
  const testMatchers = compilePatterns(testTargets);
  const requiredTestFiles = files.filter(
    (filePath) =>
      filePath.startsWith("test/") && testFilePattern.test(filePath),
  );
  const missingTests = requiredTestFiles.filter(
    (filePath) => !matchesAny(filePath, testMatchers),
  );

  return {
    formatTargets,
    testTargets,
    requiredFormatCount: requiredFormatFiles.length,
    requiredTestCount: requiredTestFiles.length,
    missingFormat,
    missingTests,
  };
}

async function createSyntheticRepo(overrides = {}) {
  const tempDir = await realpath(
    await mkdtemp(join(tmpdir(), "ct-toolbelts-foundation-")),
  );
  const defaultTsconfig = {
    compilerOptions: {
      target: "ES2023",
      lib: ["ES2023"],
      module: "NodeNext",
      moduleResolution: "NodeNext",
      allowImportingTsExtensions: true,
      verbatimModuleSyntax: true,
      strict: true,
      noEmit: true,
      erasableSyntaxOnly: true,
      types: ["node"],
      skipLibCheck: true,
    },
    include: ["packages/**/*.ts", "experiments/**/*.ts"],
  };
  const defaultManifest = {
    name: "synthetic-toolbelts",
    type: "module",
    scripts: {
      "format:check":
        'prettier --check package.json tsconfig.json ".github/workflows/*.yml" "{packages,experiments}/**/*.ts" "{test,bin}/**/*.mjs"',
      typecheck: "tsc --project tsconfig.json --noEmit",
      test: 'node --experimental-strip-types --test "test/**/*.test.mjs"',
      check: "npm run format:check && npm run typecheck && npm test",
    },
  };
  const defaultFiles = {
    "package.json": JSON.stringify(
      overrides.manifest ?? defaultManifest,
      null,
      2,
    ),
    "tsconfig.json": JSON.stringify(
      overrides.tsconfig ?? defaultTsconfig,
      null,
      2,
    ),
    ".github/workflows/checks.yml": "name: Checks\n",
    "bin/ct-toolbelts.mjs": "export {};\n",
    "packages/core/src/runtime.ts": "export const ok = true;\n",
    "packages/adapters/claude-code/src/index.ts": "export const cc = true;\n",
    "packages/adapters/pi/src/index.ts": "export const pi = true;\n",
    "experiments/top-level.ts": "export const exp = true;\n",
    "experiments/nested/probe.ts": "export const nested = true;\n",
    "test/top-level.test.mjs":
      'import test from "node:test"; test("ok", () => {});\n',
    "test/release/check-01.test.mjs":
      'import test from "node:test"; test("ok", () => {});\n',
    "test/fixtures/helper.mjs": "export const helper = true;\n",
  };
  for (const [relPath, content] of Object.entries(defaultFiles)) {
    const fullPath = join(tempDir, relPath);
    await mkdir(dirname(fullPath), { recursive: true });
    await writeFile(fullPath, content, "utf8");
  }
  return tempDir;
}

test("supportsNode checks stable Node.js version boundaries", () => {
  assert.equal(supportsNode("22.18.99"), false);
  assert.equal(supportsNode("22.19.0"), true);
  assert.equal(supportsNode("22.19.1"), true);
  assert.equal(supportsNode("23.0.0"), true);
  assert.equal(supportsNode("24.0.0"), true);
  assert.equal(supportsNode("22.19.0-rc.1"), false);
  assert.equal(supportsNode("v22.19.0"), false);
  assert.equal(supportsNode("22.19"), false);
  assert.equal(supportsNode("022.19.0"), false);
  assert.equal(supportsNode("22.x.0"), false);
  assert.equal(supportsNode("22.19.9007199254740992"), false);
});

test("the current Node.js release meets the runtime predicate", () => {
  assert.equal(supportsNode(process.versions.node), true);
});

test("the manifest declares the supported Node.js floor", async () => {
  const manifestPath = join(root, "package.json");
  const manifestText = await readFile(manifestPath, "utf8");
  const manifest = JSON.parse(manifestText);
  assert.equal(manifest.engines.node, ">=22.19.0");
});

test("the documented repository layout is present", async () => {
  const paths = [
    "belts",
    "docs",
    "packages/core/src",
    "packages/connectors/src",
    "packages/server/src",
    "packages/picker/src",
    "packages/adapters/claude-code/src",
    "packages/adapters/codex/src",
    "packages/adapters/antigravity/src",
    "packages/adapters/pi/src",
  ];
  for (const path of paths) {
    const fullPath = join(root, path);
    let details;
    try {
      details = await stat(fullPath);
    } catch (error) {
      assert.fail(`Expected directory ${path} to exist: ${error.message}`);
    }
    assert.ok(details.isDirectory(), `Expected ${path} to be a directory`);
  }
});

test("strict TypeScript project file set matches repository TypeScript sources", async () => {
  const result = await checkTypeScriptProject(root);
  assert.deepEqual(
    result.failedOptions,
    [],
    `Expected strict TypeScript options, missing: ${result.failedOptions.join(", ")}`,
  );
  assert.ok(result.sourceCount > 0, "Expected at least one TypeScript source");
  assert.deepEqual(
    result.missing,
    [],
    `TypeScript sources missing from tsconfig.json: ${result.missing.join(", ")}`,
  );
  assert.deepEqual(
    result.extra,
    [],
    `Unexpected tsconfig.json entries not found by walk: ${result.extra.join(", ")}`,
  );

  // Cross-check against tsc --listFilesOnly for the real project file set.
  const tscPath = join(root, "node_modules", "typescript", "bin", "tsc");
  const output = execFileSync(
    process.execPath,
    [tscPath, "--project", "tsconfig.json", "--listFilesOnly", "--noEmit"],
    { cwd: root, encoding: "utf8" },
  );
  const cliTsFiles = output
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .map((filePath) => toPosixRelative(root, filePath))
    .filter(
      (relPath) =>
        !relPath.startsWith("node_modules/") &&
        !relPath.startsWith("../") &&
        tsFilePattern.test(relPath),
    )
    .sort();
  assert.equal(cliTsFiles.length, result.sourceCount);
});

test("manifest format:check, test, and check targets cover tracked locations", async () => {
  const manifest = JSON.parse(
    await readFile(join(root, "package.json"), "utf8"),
  );
  assert.equal(
    manifest.scripts.check,
    "npm run format:check && npm run typecheck && npm test",
  );
  const trackedFiles = listTrackedFiles(root);
  const result = await checkManifestCoverage(root, trackedFiles);
  assert.ok(result.requiredFormatCount > 0);
  assert.ok(result.requiredTestCount > 0);
  assert.deepEqual(
    result.missingFormat,
    [],
    `Tracked files missing from format:check targets: ${result.missingFormat.join(", ")}`,
  );
  assert.deepEqual(
    result.missingTests,
    [],
    `Tracked tests missing from test targets: ${result.missingTests.join(", ")}`,
  );
});

test("synthetic configurations catch coverage gaps without running the suite", async (t) => {
  await t.test("valid synthetic layout passes all checks", async () => {
    const dir = await createSyntheticRepo();
    try {
      const tsResult = await checkTypeScriptProject(dir);
      assert.deepEqual(tsResult.failedOptions, []);
      assert.deepEqual(tsResult.missing, []);
      assert.deepEqual(tsResult.extra, []);

      const files = await walkFiles(dir);
      const manifestResult = await checkManifestCoverage(dir, files);
      assert.deepEqual(manifestResult.missingFormat, []);
      assert.deepEqual(manifestResult.missingTests, []);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  await t.test(
    "detects an omitted adapter in tsconfig and format:check",
    async () => {
      const dir = await createSyntheticRepo({
        tsconfig: {
          compilerOptions: {
            target: "ES2023",
            lib: ["ES2023"],
            module: "NodeNext",
            moduleResolution: "NodeNext",
            allowImportingTsExtensions: true,
            verbatimModuleSyntax: true,
            strict: true,
            noEmit: true,
            erasableSyntaxOnly: true,
            types: ["node"],
            skipLibCheck: true,
          },
          include: ["packages/**/*.ts", "experiments/**/*.ts"],
          exclude: ["packages/adapters/pi/**"],
        },
        manifest: {
          name: "synthetic-toolbelts",
          type: "module",
          scripts: {
            "format:check":
              'prettier --check package.json tsconfig.json ".github/workflows/*.yml" "packages/core/**/*.ts" "packages/adapters/claude-code/**/*.ts" "experiments/**/*.ts" "{test,bin}/**/*.mjs"',
            typecheck: "tsc --project tsconfig.json --noEmit",
            test: 'node --experimental-strip-types --test "test/**/*.test.mjs"',
            check: "npm run format:check && npm run typecheck && npm test",
          },
        },
      });
      try {
        const tsResult = await checkTypeScriptProject(dir);
        assert.deepEqual(tsResult.missing, [
          "packages/adapters/pi/src/index.ts",
        ]);

        const files = await walkFiles(dir);
        const manifestResult = await checkManifestCoverage(dir, files);
        assert.deepEqual(manifestResult.missingFormat, [
          "packages/adapters/pi/src/index.ts",
        ]);
        assert.deepEqual(manifestResult.missingTests, []);
      } finally {
        await rm(dir, { recursive: true, force: true });
      }
    },
  );

  await t.test("detects an excluded nested experiment", async () => {
    const dir = await createSyntheticRepo({
      tsconfig: {
        compilerOptions: {
          target: "ES2023",
          lib: ["ES2023"],
          module: "NodeNext",
          moduleResolution: "NodeNext",
          allowImportingTsExtensions: true,
          verbatimModuleSyntax: true,
          strict: true,
          noEmit: true,
          erasableSyntaxOnly: true,
          types: ["node"],
          skipLibCheck: true,
        },
        include: ["packages/**/*.ts", "experiments/*.ts"],
      },
      manifest: {
        name: "synthetic-toolbelts",
        type: "module",
        scripts: {
          "format:check":
            'prettier --check package.json tsconfig.json ".github/workflows/*.yml" "packages/**/*.ts" "experiments/*.ts" "{test,bin}/**/*.mjs"',
          typecheck: "tsc --project tsconfig.json --noEmit",
          test: 'node --experimental-strip-types --test "test/**/*.test.mjs"',
          check: "npm run format:check && npm run typecheck && npm test",
        },
      },
    });
    try {
      const tsResult = await checkTypeScriptProject(dir);
      assert.deepEqual(tsResult.missing, ["experiments/nested/probe.ts"]);

      const files = await walkFiles(dir);
      const manifestResult = await checkManifestCoverage(dir, files);
      assert.deepEqual(manifestResult.missingFormat, [
        "experiments/nested/probe.ts",
      ]);
      assert.deepEqual(manifestResult.missingTests, []);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  await t.test("detects test discovery narrowed to one directory", async () => {
    const dir = await createSyntheticRepo({
      manifest: {
        name: "synthetic-toolbelts",
        type: "module",
        scripts: {
          "format:check":
            'prettier --check package.json tsconfig.json ".github/workflows/*.yml" "{packages,experiments}/**/*.ts" "{test,bin}/**/*.mjs"',
          typecheck: "tsc --project tsconfig.json --noEmit",
          test: 'node --experimental-strip-types --test "test/release/*.test.mjs"',
          check: "npm run format:check && npm run typecheck && npm test",
        },
      },
    });
    try {
      const files = await walkFiles(dir);
      const manifestResult = await checkManifestCoverage(dir, files);
      assert.deepEqual(manifestResult.missingFormat, []);
      assert.deepEqual(manifestResult.missingTests, [
        "test/top-level.test.mjs",
      ]);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  await t.test("detects relaxed strictness in tsconfig.json", async () => {
    const dir = await createSyntheticRepo({
      tsconfig: {
        compilerOptions: {
          target: "ES2023",
          lib: ["ES2023"],
          module: "NodeNext",
          moduleResolution: "NodeNext",
          allowImportingTsExtensions: true,
          verbatimModuleSyntax: true,
          strict: false,
          noEmit: true,
          erasableSyntaxOnly: true,
          types: ["node"],
          skipLibCheck: true,
        },
        include: ["packages/**/*.ts", "experiments/**/*.ts"],
      },
    });
    try {
      const tsResult = await checkTypeScriptProject(dir);
      assert.deepEqual(tsResult.failedOptions, ["strict"]);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
