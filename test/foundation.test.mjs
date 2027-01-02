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
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { getFileInfo } from "prettier";
import ts from "typescript";
import YAML from "yaml";
import { supportsNode } from "../packages/core/src/runtime.ts";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const skipDirs = new Set([".git", "node_modules"]);
const tsFilePattern = /\.(?:[cm]?ts)$/;
const mjsFilePattern = /\.mjs$/;
const testFilePattern = /\.test\.mjs$/;
const workflowYmlPattern = /^\.github\/workflows\/[^/]+\.yml$/;

function toPosixPath(filePath) {
  return filePath.split(sep).join("/").replaceAll("\\", "/");
}

function toPosixRelative(baseDir, filePath) {
  return toPosixPath(relative(baseDir, filePath));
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

const strictFamilyOptions = [
  "alwaysStrict",
  "noImplicitAny",
  "noImplicitThis",
  "strictBindCallApply",
  "strictBuiltinIteratorReturn",
  "strictFunctionTypes",
  "strictNullChecks",
  "strictPropertyInitialization",
  "useUnknownInCatchVariables",
];
const disabledCliBooleanFlags = new Set([
  "noEmit",
  "strict",
  "erasableSyntaxOnly",
  "verbatimModuleSyntax",
  "allowImportingTsExtensions",
  ...strictFamilyOptions,
]);
const ineffectiveTypecheckFlags = new Set([
  "-v",
  "--version",
  "-h",
  "--help",
  "--init",
  "--showConfig",
  "--listFilesOnly",
  "-w",
  "--watch",
  "-b",
  "--build",
]);
const shellOperatorPattern = /&&|\|\||[;|&><`\r\n]|\$\(/;

function hasUnquotedShellOperator(command) {
  let quote = null;
  for (let i = 0; i < command.length; i += 1) {
    const ch = command[i];
    if (quote) {
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }
    const rest = command.slice(i);
    if (shellOperatorPattern.test(rest.slice(0, 2))) {
      return true;
    }
  }
  return false;
}

function validateTypecheckScript(command, projectRoot) {
  const problems = [];
  if (typeof command !== "string" || command.trim() === "") {
    return ["typecheck script is missing or empty"];
  }
  if (hasUnquotedShellOperator(command)) {
    problems.push(`typecheck script contains shell chaining: ${command}`);
  }
  const args = parseCommandArgs(command);
  if (args.length === 0) {
    return ["typecheck script is missing or empty"];
  }
  if (args[0] !== "tsc") {
    problems.push(`typecheck script must invoke tsc (found: ${args[0]})`);
  }

  let projectArg = null;
  for (let i = 1; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === "--project" || arg === "-p") {
      if (projectArg !== null) {
        problems.push("typecheck script specifies --project more than once");
      }
      const next = args[i + 1];
      if (!next || next.startsWith("-")) {
        problems.push("typecheck script --project flag is missing a path");
      } else {
        projectArg = next;
        i += 1;
      }
      continue;
    }
    if (arg.startsWith("--project=")) {
      if (projectArg !== null) {
        problems.push("typecheck script specifies --project more than once");
      }
      const value = arg.slice("--project=".length);
      if (!value) {
        problems.push("typecheck script --project flag is missing a path");
      } else {
        projectArg = value;
      }
      continue;
    }
    if (ineffectiveTypecheckFlags.has(arg)) {
      problems.push(`typecheck script uses ineffective flag ${arg}`);
      continue;
    }
    if (arg === "--noCheck") {
      const next = args[i + 1];
      if (next === "false") {
        i += 1;
      } else if (next === "true") {
        problems.push("typecheck script disables checking with --noCheck");
        i += 1;
      } else {
        problems.push("typecheck script disables checking with --noCheck");
      }
      continue;
    }
    if (arg.startsWith("--noCheck=")) {
      if (arg.slice("--noCheck=".length) !== "false") {
        problems.push("typecheck script disables checking with --noCheck");
      }
      continue;
    }
    if (arg.startsWith("--")) {
      const eqIndex = arg.indexOf("=");
      const flagName = eqIndex === -1 ? arg.slice(2) : arg.slice(2, eqIndex);
      if (disabledCliBooleanFlags.has(flagName)) {
        const value = eqIndex === -1 ? args[i + 1] : arg.slice(eqIndex + 1);
        if (eqIndex === -1 && (value === "true" || value === "false")) {
          i += 1;
        }
        if (value === "false") {
          problems.push(`typecheck script disables --${flagName}`);
        }
      }
      continue;
    }
    if (!arg.startsWith("-")) {
      problems.push(`typecheck script has unexpected argument: ${arg}`);
    }
  }

  if (projectArg === null) {
    problems.push("typecheck script must target tsconfig.json with --project");
  } else {
    const expectedConfig = resolve(projectRoot, "tsconfig.json");
    const actualConfig = resolve(projectRoot, projectArg);
    if (actualConfig !== expectedConfig) {
      problems.push(
        `typecheck script targets ${projectArg} instead of tsconfig.json`,
      );
    }
  }
  return problems;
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
    ...Object.fromEntries(
      strictFamilyOptions.map((name) => [name, parsed.options[name] !== false]),
    ),
    noCheck: parsed.options.noCheck !== true,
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

const prettierValueOptions = new Set([
  "--config",
  "--config-precedence",
  "--ignore-path",
  "--parser",
  "--plugin",
  "--cache-location",
  "--cache-strategy",
  "--log-level",
  "--stdin-filepath",
  "--range-start",
  "--range-end",
  "--print-width",
  "--tab-width",
  "--trailing-comma",
  "--end-of-line",
  "--prose-wrap",
  "--quote-props",
  "--html-whitespace-sensitivity",
  "--embedded-language-formatting",
  "--arrow-parens",
  "--object-wrap",
]);

function parseFormatCommand(command) {
  const args = parseCommandArgs(command);
  const markerIndex = args.indexOf("--check");
  if (markerIndex === -1) {
    throw new Error(`Expected flag --check in command: ${command}`);
  }
  const ignorePaths = [];
  const plugins = [];
  let withNodeModules = false;
  let resolveConfig = true;
  let parser;
  const targets = [];
  let afterDoubleDash = false;

  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (afterDoubleDash) {
      targets.push(arg);
      continue;
    }
    if (arg === "--") {
      afterDoubleDash = true;
      continue;
    }
    if (arg === "--check") continue;

    const eqIndex = arg.indexOf("=");
    const flag = eqIndex === -1 ? arg : arg.slice(0, eqIndex);
    const inlineValue = eqIndex === -1 ? undefined : arg.slice(eqIndex + 1);

    if (flag === "--ignore-path") {
      const value = inlineValue ?? args[++i];
      if (!value) {
        throw new Error(
          `Missing value for --ignore-path in command: ${command}`,
        );
      }
      ignorePaths.push(value);
    } else if (flag === "--plugin") {
      const value = inlineValue ?? args[++i];
      if (!value) {
        throw new Error(`Missing value for --plugin in command: ${command}`);
      }
      plugins.push(value);
    } else if (flag === "--parser") {
      const value = inlineValue ?? args[++i];
      if (!value) {
        throw new Error(`Missing value for --parser in command: ${command}`);
      }
      parser = value;
    } else if (flag === "--with-node-modules") {
      withNodeModules = true;
    } else if (flag === "--no-with-node-modules") {
      withNodeModules = false;
    } else if (flag === "--no-config") {
      resolveConfig = false;
    } else if (prettierValueOptions.has(flag)) {
      if (inlineValue === undefined) i += 1;
    } else if (arg.startsWith("-")) {
      continue;
    } else if (i > markerIndex) {
      targets.push(arg);
    }
  }

  return {
    targets,
    ignorePaths:
      ignorePaths.length > 0 ? ignorePaths : [".gitignore", ".prettierignore"],
    withNodeModules,
    resolveConfig,
    plugins,
    parser,
  };
}

async function checkPrettierCoverage(
  projectRoot,
  formatCommand,
  requiredFormatFiles,
) {
  const ignorePath = formatCommand.ignorePaths.map((ignoreFile) =>
    resolve(projectRoot, ignoreFile),
  );
  const plugins = formatCommand.plugins.map((plugin) =>
    plugin.startsWith(".") ? resolve(projectRoot, plugin) : plugin,
  );
  const fileInfoOptions = {
    ignorePath,
    withNodeModules: formatCommand.withNodeModules,
    resolveConfig: formatCommand.resolveConfig,
    ...(plugins.length > 0 ? { plugins } : {}),
  };
  const ignoredFormat = [];
  const unsupportedFormat = [];
  const batchSize = 16;

  for (let i = 0; i < requiredFormatFiles.length; i += batchSize) {
    const batch = requiredFormatFiles.slice(i, i + batchSize);
    const infos = await Promise.all(
      batch.map(async (relPath) => ({
        relPath: toPosixPath(relPath),
        info: await getFileInfo(join(projectRoot, relPath), fileInfoOptions),
      })),
    );
    for (const { relPath, info } of infos) {
      if (info.ignored) {
        ignoredFormat.push(relPath);
      } else if (!info.inferredParser && !formatCommand.parser) {
        unsupportedFormat.push(relPath);
      }
    }
  }

  return {
    ignoredFormat: ignoredFormat.sort(),
    unsupportedFormat: unsupportedFormat.sort(),
  };
}

async function checkManifestCoverage(projectRoot, files) {
  const manifestPath = join(projectRoot, "package.json");
  const manifest = JSON.parse(await readFile(manifestPath, "utf8"));
  const scripts = manifest.scripts ?? {};

  const formatCommand = parseFormatCommand(scripts["format:check"] ?? "");
  const formatTargets = formatCommand.targets;
  const formatMatchers = compilePatterns(formatTargets);
  const normalizedFiles = files.map(toPosixPath);
  const requiredFormatFiles = normalizedFiles.filter(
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
  const missingFormat = requiredFormatFiles
    .filter((filePath) => !matchesAny(filePath, formatMatchers))
    .sort();
  const { ignoredFormat, unsupportedFormat } = await checkPrettierCoverage(
    projectRoot,
    formatCommand,
    requiredFormatFiles,
  );

  const testTargets = extractTargetGlobs(scripts.test ?? "", "--test");
  const testMatchers = compilePatterns(testTargets);
  const requiredTestFiles = normalizedFiles.filter(
    (filePath) =>
      filePath.startsWith("test/") && testFilePattern.test(filePath),
  );
  const missingTests = requiredTestFiles
    .filter((filePath) => !matchesAny(filePath, testMatchers))
    .sort();

  const typecheckProblems = validateTypecheckScript(
    scripts.typecheck,
    projectRoot,
  );

  return {
    formatTargets,
    testTargets,
    requiredFormatCount: requiredFormatFiles.length,
    requiredTestCount: requiredTestFiles.length,
    missingFormat,
    ignoredFormat,
    unsupportedFormat,
    missingTests,
    typecheckProblems,
  };
}

async function checkToolchainConsistency(projectRoot) {
  const manifest = JSON.parse(
    await readFile(join(projectRoot, "package.json"), "utf8"),
  );
  const lock = JSON.parse(
    await readFile(join(projectRoot, "package-lock.json"), "utf8"),
  );
  const workflow = YAML.parse(
    await readFile(join(projectRoot, ".github/workflows/checks.yml"), "utf8"),
  );
  const problems = [];
  const declaredFloor = manifest.engines?.node?.match(
    /^>=(\d+)\.(\d+)\.(\d+)$/,
  );
  if (!declaredFloor) {
    problems.push(`manifest Node floor is invalid: ${manifest.engines?.node}`);
  } else {
    const floor = declaredFloor.slice(1).join(".");
    const [major, minor, patch] = declaredFloor.slice(1).map(Number);
    const previous =
      patch > 0 ? `${major}.${minor}.${patch - 1}` : `${major}.${minor - 1}.99`;
    if (!supportsNode(floor) || supportsNode(previous)) {
      problems.push(`runtime predicate does not match manifest floor ${floor}`);
    }
    const nodeVersions = workflow.jobs?.check?.strategy?.matrix?.node ?? [];
    const normalizedVersions = nodeVersions.map((version) => String(version));
    const lowest = normalizedVersions
      .map((version) => /^(\d+)\.(?:(\d+)\.(\d+)|x)$/.exec(version))
      .filter(Boolean)
      .sort(
        (a, b) =>
          Number(a[1]) - Number(b[1]) || Number(a[2] ?? 0) - Number(b[2] ?? 0),
      )[0];
    if (
      !lowest ||
      `${lowest[1]}.${lowest[2] ?? "0"}.${lowest[3] ?? "0"}` !== floor
    ) {
      problems.push(
        `workflow lowest Node entry does not match manifest floor ${floor}`,
      );
    }
  }

  const requiredOs = ["ubuntu-latest", "macos-latest", "windows-latest"];
  const requiredNodes = ["22.19.0", "24.x"];
  const matrix = workflow.jobs?.check?.strategy?.matrix ?? {};
  const matrixOs = (matrix.os ?? []).map(String);
  const matrixNodes = (matrix.node ?? []).map(String);
  for (const os of requiredOs) {
    for (const node of requiredNodes) {
      if (!matrixOs.includes(os) || !matrixNodes.includes(node)) {
        problems.push(`workflow missing pairing ${os} / Node ${node}`);
      }
    }
  }
  const checkStep = workflow.jobs?.check?.steps?.find(
    (step) => step.name === "Run checks",
  );
  if (checkStep?.run !== "npm run check") {
    problems.push("workflow is missing the Run checks step (npm run check)");
  }

  for (const [name, version] of [
    ["typescript", "5.9.3"],
    ["prettier", "3.10.3"],
  ]) {
    const declared = manifest.devDependencies?.[name];
    const locked = lock.packages?.[`node_modules/${name}`]?.version;
    const installedPath = join(
      projectRoot,
      "node_modules",
      name,
      "package.json",
    );
    let installed;
    try {
      installed = JSON.parse(await readFile(installedPath, "utf8")).version;
    } catch {
      installed = undefined;
    }
    if (declared !== version || locked !== version || installed !== version) {
      problems.push(
        `${name} pin mismatch (declared ${declared}, lock ${locked}, installed ${installed}; expected ${version})`,
      );
    }
  }
  return problems;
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
    engines: { node: ">=22.19.0" },
    devDependencies: { typescript: "5.9.3", prettier: "3.10.3" },
    scripts: {
      "format:check":
        'prettier --check package.json tsconfig.json ".github/workflows/*.yml" "{packages,experiments}/**/*.ts" "{test,bin}/**/*.mjs"',
      typecheck: "tsc --project tsconfig.json --noEmit",
      test: 'node --experimental-strip-types --test "test/**/*.test.mjs"',
      check: "npm run format:check && npm run typecheck && npm test",
    },
  };
  const defaultWorkflow = {
    name: "Checks",
    on: { pull_request: null },
    jobs: {
      check: {
        strategy: {
          matrix: {
            os: ["ubuntu-latest", "macos-latest", "windows-latest"],
            node: ["22.19.0", "24.x"],
          },
        },
        steps: [{ name: "Run checks", run: "npm run check" }],
      },
    },
  };
  const defaultLock = {
    packages: {
      "": { devDependencies: { typescript: "5.9.3", prettier: "3.10.3" } },
      "node_modules/typescript": { version: "5.9.3" },
      "node_modules/prettier": { version: "3.10.3" },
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
    ".github/workflows/checks.yml": YAML.stringify(
      overrides.workflow ?? defaultWorkflow,
    ),
    "package-lock.json": JSON.stringify(overrides.lock ?? defaultLock, null, 2),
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
  for (const [relPath, content] of Object.entries(overrides.files ?? {})) {
    const fullPath = join(tempDir, relPath);
    await mkdir(dirname(fullPath), { recursive: true });
    await writeFile(
      fullPath,
      typeof content === "string" ? content : JSON.stringify(content, null, 2),
      "utf8",
    );
  }
  for (const [name, version] of Object.entries(
    overrides.installed ?? { typescript: "5.9.3", prettier: "3.10.3" },
  )) {
    const installedPath = join(tempDir, "node_modules", name);
    await mkdir(installedPath, { recursive: true });
    await writeFile(
      join(installedPath, "package.json"),
      JSON.stringify({ name, version }),
      "utf8",
    );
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

test("toolchain pins and pull request matrix are consistent", async (t) => {
  const actualProblems = await checkToolchainConsistency(root);
  assert.deepEqual(actualProblems, [], actualProblems.join("\n"));

  await t.test("reports a missing OS and Node pairing", async () => {
    const workflow = {
      name: "Checks",
      on: { pull_request: null },
      jobs: {
        check: {
          strategy: {
            matrix: {
              os: ["ubuntu-latest", "windows-latest"],
              node: ["22.19.0", "24.x"],
            },
          },
          steps: [{ name: "Run checks", run: "npm run check" }],
        },
      },
    };
    const dir = await createSyntheticRepo({ workflow });
    try {
      const problems = await checkToolchainConsistency(dir);
      assert.ok(
        problems.some((problem) =>
          problem.includes("macos-latest / Node 22.19.0"),
        ),
        problems.join("\n"),
      );
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  await t.test("reports a shifted manifest floor", async () => {
    const dir = await createSyntheticRepo({
      manifest: {
        name: "synthetic-toolbelts",
        type: "module",
        engines: { node: ">=22.20.0" },
        devDependencies: { typescript: "5.9.3", prettier: "3.10.3" },
        scripts: {},
      },
    });
    try {
      const problems = await checkToolchainConsistency(dir);
      assert.ok(
        problems.some((problem) => problem.includes("runtime predicate")),
        problems.join("\n"),
      );
      assert.ok(
        problems.some((problem) => problem.includes("lowest Node entry")),
        problems.join("\n"),
      );
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  await t.test("reports an omitted checks workflow step", async () => {
    const dir = await createSyntheticRepo({
      workflow: {
        name: "Checks",
        on: { pull_request: null },
        jobs: {
          check: {
            strategy: {
              matrix: {
                os: ["ubuntu-latest", "macos-latest", "windows-latest"],
                node: ["22.19.0", "24.x"],
              },
            },
            steps: [{ name: "Install dependencies", run: "npm ci" }],
          },
        },
      },
    });
    try {
      const problems = await checkToolchainConsistency(dir);
      assert.ok(
        problems.some((problem) => problem.includes("Run checks step")),
        problems.join("\n"),
      );
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  await t.test("reports the package with mismatched lock data", async () => {
    const dir = await createSyntheticRepo({
      lock: {
        packages: {
          "": { devDependencies: { typescript: "5.9.3", prettier: "3.10.3" } },
          "node_modules/typescript": { version: "5.9.2" },
          "node_modules/prettier": { version: "3.10.3" },
        },
      },
    });
    try {
      const problems = await checkToolchainConsistency(dir);
      assert.ok(
        problems.some((problem) =>
          problem.startsWith("typescript pin mismatch"),
        ),
        problems.join("\n"),
      );
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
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
    result.ignoredFormat,
    [],
    `Tracked files ignored by Prettier format:check: ${result.ignoredFormat.join(", ")}`,
  );
  assert.deepEqual(
    result.unsupportedFormat,
    [],
    `Tracked files without a Prettier parser: ${result.unsupportedFormat.join(", ")}`,
  );
  assert.deepEqual(
    result.missingTests,
    [],
    `Tracked tests missing from test targets: ${result.missingTests.join(", ")}`,
  );
  assert.deepEqual(
    result.typecheckProblems,
    [],
    `Invalid typecheck script: ${result.typecheckProblems.join("; ")}`,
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
      assert.deepEqual(manifestResult.ignoredFormat, []);
      assert.deepEqual(manifestResult.unsupportedFormat, []);
      assert.deepEqual(manifestResult.missingTests, []);
      assert.deepEqual(manifestResult.typecheckProblems, []);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  await t.test("accepts valid inherited strict configuration", async () => {
    const dir = await createSyntheticRepo({
      files: {
        "tsconfig.base.json": {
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
        },
      },
      tsconfig: {
        extends: "./tsconfig.base.json",
        include: ["packages/**/*.ts", "experiments/**/*.ts"],
      },
    });
    try {
      const tsResult = await checkTypeScriptProject(dir);
      assert.deepEqual(tsResult.failedOptions, []);
      assert.deepEqual(tsResult.missing, []);
      assert.deepEqual(tsResult.extra, []);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  await t.test("detects inherited strict opt-outs in base config", async () => {
    const dir = await createSyntheticRepo({
      files: {
        "tsconfig.base.json": {
          compilerOptions: {
            target: "ES2023",
            lib: ["ES2023"],
            module: "NodeNext",
            moduleResolution: "NodeNext",
            allowImportingTsExtensions: true,
            verbatimModuleSyntax: true,
            strict: true,
            strictNullChecks: false,
            noEmit: true,
            erasableSyntaxOnly: true,
            types: ["node"],
            skipLibCheck: true,
          },
        },
      },
      tsconfig: {
        extends: "./tsconfig.base.json",
        include: ["packages/**/*.ts", "experiments/**/*.ts"],
      },
    });
    try {
      const tsResult = await checkTypeScriptProject(dir);
      assert.deepEqual(tsResult.failedOptions, ["strictNullChecks"]);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  await t.test(
    "detects explicit strictNullChecks and noImplicitAny opt-outs",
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
            strictNullChecks: false,
            noImplicitAny: false,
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
        assert.deepEqual(tsResult.failedOptions, [
          "noImplicitAny",
          "strictNullChecks",
        ]);
      } finally {
        await rm(dir, { recursive: true, force: true });
      }
    },
  );

  await t.test("detects noCheck enabled in tsconfig.json", async () => {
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
          noCheck: true,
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
      assert.deepEqual(tsResult.failedOptions, ["noCheck"]);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  await t.test(
    "detects typecheck script pointed at another config",
    async () => {
      const dir = await createSyntheticRepo({
        files: {
          "tsconfig.other.json": {
            compilerOptions: { noEmit: true },
          },
        },
        manifest: {
          name: "synthetic-toolbelts",
          type: "module",
          scripts: {
            "format:check":
              'prettier --check package.json tsconfig.json ".github/workflows/*.yml" "{packages,experiments}/**/*.ts" "{test,bin}/**/*.mjs"',
            typecheck: "tsc --project tsconfig.other.json --noEmit",
            test: 'node --experimental-strip-types --test "test/**/*.test.mjs"',
            check: "npm run format:check && npm run typecheck && npm test",
          },
        },
      });
      try {
        const files = await walkFiles(dir);
        const manifestResult = await checkManifestCoverage(dir, files);
        assert.ok(
          manifestResult.typecheckProblems.some((problem) =>
            problem.includes("tsconfig.other.json"),
          ),
          manifestResult.typecheckProblems.join("; "),
        );
      } finally {
        await rm(dir, { recursive: true, force: true });
      }
    },
  );

  await t.test(
    "detects missing, chained, or ineffective typecheck scripts",
    async () => {
      const cases = [
        {
          name: "missing script",
          typecheck: undefined,
          expected: "missing or empty",
        },
        {
          name: "non-tsc command",
          typecheck: "echo ok",
          expected: "must invoke tsc",
        },
        {
          name: "noCheck flag",
          typecheck: "tsc --project tsconfig.json --noEmit --noCheck",
          expected: "--noCheck",
        },
        {
          name: "shell chaining",
          typecheck: "tsc --project tsconfig.json --noEmit || true",
          expected: "shell chaining",
        },
        {
          name: "version flag",
          typecheck: "tsc --project tsconfig.json --version",
          expected: "--version",
        },
        {
          name: "missing --project flag",
          typecheck: "tsc --noEmit",
          expected: "--project",
        },
        {
          name: "CLI strict opt-out",
          typecheck:
            "tsc --project tsconfig.json --noEmit --strictNullChecks false",
          expected: "--strictNullChecks",
        },
      ];
      for (const testCase of cases) {
        const scripts = {
          "format:check":
            'prettier --check package.json tsconfig.json ".github/workflows/*.yml" "{packages,experiments}/**/*.ts" "{test,bin}/**/*.mjs"',
          test: 'node --experimental-strip-types --test "test/**/*.test.mjs"',
          check: "npm run format:check && npm run typecheck && npm test",
        };
        if (testCase.typecheck !== undefined) {
          scripts.typecheck = testCase.typecheck;
        }
        const dir = await createSyntheticRepo({
          manifest: {
            name: "synthetic-toolbelts",
            type: "module",
            scripts,
          },
        });
        try {
          const files = await walkFiles(dir);
          const manifestResult = await checkManifestCoverage(dir, files);
          assert.ok(
            manifestResult.typecheckProblems.some((problem) =>
              problem.includes(testCase.expected),
            ),
            `${testCase.name}: expected "${testCase.expected}" in ${JSON.stringify(manifestResult.typecheckProblems)}`,
          );
        } finally {
          await rm(dir, { recursive: true, force: true });
        }
      }
    },
  );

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

test("Prettier coverage catches ignored and unsupported targets beyond glob matching", async (t) => {
  await t.test("clean layout with unrelated ignored file passes", async () => {
    const dir = await createSyntheticRepo();
    try {
      await mkdir(join(dir, "scratch"), { recursive: true });
      await writeFile(join(dir, "scratch/ignored.txt"), "scratch\n", "utf8");
      await writeFile(join(dir, ".prettierignore"), "scratch/\n", "utf8");

      const files = await walkFiles(dir);
      const result = await checkManifestCoverage(dir, files);
      assert.deepEqual(result.missingFormat, []);
      assert.deepEqual(result.ignoredFormat, []);
      assert.deepEqual(result.unsupportedFormat, []);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  await t.test(
    "reports ignored nested test and subtree, respects re-inclusion, ignores unrelated files, and flags missing parser",
    async () => {
      const dir = await createSyntheticRepo();
      try {
        await writeFile(
          join(dir, "packages/adapters/pi/src/keep.ts"),
          "export const keep = true;\n",
          "utf8",
        );
        await writeFile(
          join(dir, "packages/core/src/notes.unknown"),
          "plain text\n",
          "utf8",
        );
        await mkdir(join(dir, "scratch"), { recursive: true });
        await writeFile(join(dir, "scratch/ignored.txt"), "scratch\n", "utf8");
        await writeFile(
          join(dir, ".prettierignore"),
          [
            "test/release/check-01.test.mjs",
            "packages/adapters/pi/**",
            "!packages/adapters/pi/src/",
            "!packages/adapters/pi/src/keep.ts",
            "scratch/",
            "",
          ].join("\n"),
          "utf8",
        );

        const files = await walkFiles(dir);
        const result = await checkManifestCoverage(dir, files);
        assert.deepEqual(result.missingFormat, []);
        assert.deepEqual(result.ignoredFormat, [
          "packages/adapters/pi/src/index.ts",
          "test/release/check-01.test.mjs",
        ]);
        assert.deepEqual(result.unsupportedFormat, []);

        const formatCommand = parseFormatCommand(
          JSON.parse(await readFile(join(dir, "package.json"), "utf8")).scripts[
            "format:check"
          ],
        );
        const parserResult = await checkPrettierCoverage(dir, formatCommand, [
          "packages/adapters/pi/src/keep.ts",
          "packages/core/src/notes.unknown",
          "packages/core/src/runtime.ts",
        ]);
        assert.deepEqual(parserResult.ignoredFormat, []);
        assert.deepEqual(parserResult.unsupportedFormat, [
          "packages/core/src/notes.unknown",
        ]);
      } finally {
        await rm(dir, { recursive: true, force: true });
      }
    },
  );

  await t.test("honors --ignore-path option from format:check", async () => {
    const dir = await createSyntheticRepo({
      manifest: {
        name: "synthetic-toolbelts",
        type: "module",
        engines: { node: ">=22.19.0" },
        devDependencies: { typescript: "5.9.3", prettier: "3.10.3" },
        scripts: {
          "format:check":
            'prettier --ignore-path .customignore --check package.json tsconfig.json ".github/workflows/*.yml" "{packages,experiments}/**/*.ts" "{test,bin}/**/*.mjs"',
          typecheck: "tsc --project tsconfig.json --noEmit",
          test: 'node --experimental-strip-types --test "test/**/*.test.mjs"',
          check: "npm run format:check && npm run typecheck && npm test",
        },
      },
    });
    try {
      await writeFile(join(dir, ".gitignore"), "bin/\n", "utf8");
      await writeFile(
        join(dir, ".customignore"),
        "experiments/nested/\n",
        "utf8",
      );

      const files = await walkFiles(dir);
      const result = await checkManifestCoverage(dir, files);
      assert.deepEqual(result.missingFormat, []);
      assert.deepEqual(result.ignoredFormat, ["experiments/nested/probe.ts"]);
      assert.deepEqual(result.unsupportedFormat, []);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
