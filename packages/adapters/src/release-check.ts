import { createHash } from "node:crypto";
import { isBuiltin } from "node:module";
import ts from "typescript";

export type ReleaseFile = { path: string; bytes: Uint8Array };

export type ReleaseInput = {
  tag: string; // "v1.2.3"
  tagCommit: string;
  buildCommit: string;
  dirty: boolean;
  manifest: {
    name?: unknown;
    version?: unknown;
    private?: unknown;
    scripts?: unknown;
    dependencies?: unknown;
    bin?: unknown;
  };
  files: readonly ReleaseFile[];
};

const COMMIT_HEX = /^[0-9a-f]{40}$/;
const INSTALL_SCRIPTS = [
  "preinstall",
  "install",
  "postinstall",
  "prepare",
] as const;
const PACKAGE_NAME = "ct-toolbelts";
const JS_EXT = /\.(?:js|mjs|cjs)$/i;
const TS_EXT = /\.(?:ts|mts|cts|tsx)$/i;
const TEST_FILE = /\.(?:test|spec)\.(?:js|mjs|cjs|ts|mts|cts|tsx)$/i;
const TEST_DIR = new Set(["test", "tests", "__tests__"]);
const WINDOWS_ABS = /^[a-zA-Z]:/;

function compareCodeUnits(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function packageNameFromSpecifier(specifier: string): string | null {
  if (
    specifier.length === 0 ||
    isBuiltin(specifier) ||
    specifier.startsWith(".") ||
    specifier.startsWith("/") ||
    specifier.startsWith("#")
  ) {
    return null;
  }
  if (specifier.startsWith("@")) {
    const slash = specifier.indexOf("/");
    if (slash === -1) return specifier;
    const secondSlash = specifier.indexOf("/", slash + 1);
    return secondSlash === -1 ? specifier : specifier.slice(0, secondSlash);
  }
  const slash = specifier.indexOf("/");
  return slash === -1 ? specifier : specifier.slice(0, slash);
}

function unparenthesize(expression: ts.Expression): ts.Expression {
  while (ts.isParenthesizedExpression(expression)) {
    expression = expression.expression;
  }
  return expression;
}

/** Release tooling uses the development compiler to inspect JavaScript without executing it. */
export function runtimeImports(source: string): string[] {
  const file = ts.createSourceFile(
    "release.js",
    source,
    ts.ScriptTarget.Latest,
    false,
    ts.ScriptKind.JS,
  );
  const packages = new Set<string>();

  function visit(node: ts.Node): void {
    let specifier: ts.Expression | undefined;
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) {
      specifier = node.moduleSpecifier;
    } else if (ts.isCallExpression(node) && node.arguments.length > 0) {
      const callee = unparenthesize(node.expression);
      if (
        callee.kind === ts.SyntaxKind.ImportKeyword ||
        (ts.isIdentifier(callee) && callee.text === "require")
      ) {
        specifier = unparenthesize(node.arguments[0]);
      }
    }

    if (specifier && ts.isStringLiteralLike(specifier)) {
      const pkg = packageNameFromSpecifier(specifier.text);
      if (pkg !== null) packages.add(pkg);
    }
    ts.forEachChild(node, visit);
  }

  visit(file);
  return [...packages].sort(compareCodeUnits);
}

export function checkRelease(input: ReleaseInput): string[] {
  const problems: string[] = [];
  const { manifest } = input;

  // Version & tag
  const version =
    typeof manifest.version === "string" ? manifest.version : null;
  if (version === null || version.length === 0) {
    problems.push("manifest.version must be a non-empty string");
  } else {
    if (version === "0.0.0") {
      problems.push("manifest.version must not be 0.0.0");
    }
    if (input.tag !== `v${version}`) {
      problems.push("tag must match v plus manifest.version");
    }
  }

  // Commits
  const tagCommitValid =
    typeof input.tagCommit === "string" && COMMIT_HEX.test(input.tagCommit);
  const buildCommitValid =
    typeof input.buildCommit === "string" && COMMIT_HEX.test(input.buildCommit);
  if (!tagCommitValid) {
    problems.push("tagCommit must be 40 lower-case hex characters");
  }
  if (!buildCommitValid) {
    problems.push("buildCommit must be 40 lower-case hex characters");
  }
  if (
    tagCommitValid &&
    buildCommitValid &&
    input.tagCommit !== input.buildCommit
  ) {
    problems.push("tagCommit and buildCommit must match");
  }

  // Dirty checkout
  if (input.dirty === true) {
    problems.push("dirty checkout is not allowed");
  }

  // Package name
  if (manifest.name !== PACKAGE_NAME) {
    problems.push(`manifest.name must be ${PACKAGE_NAME}`);
  }

  // Private flag
  if (manifest.private === true) {
    problems.push("manifest.private must not be true");
  }

  // Bin entries
  if (manifest.bin !== undefined && manifest.bin !== null) {
    if (isRecord(manifest.bin)) {
      for (const binName of Object.keys(manifest.bin)) {
        if (binName !== PACKAGE_NAME) {
          problems.push(
            `manifest.bin.${binName} is not allowed; only ${PACKAGE_NAME} may be declared`,
          );
        }
      }
    } else if (typeof manifest.bin !== "string") {
      problems.push("manifest.bin must be a string or an object");
    }
  }

  // Install scripts
  if (isRecord(manifest.scripts)) {
    for (const scriptName of INSTALL_SCRIPTS) {
      if (Object.hasOwn(manifest.scripts, scriptName)) {
        problems.push(`manifest.scripts.${scriptName} is not allowed`);
      }
    }
  }

  // Declared runtime dependencies
  const declaredDependencies = new Set<string>(
    isRecord(manifest.dependencies) ? Object.keys(manifest.dependencies) : [],
  );

  // Files
  const seenPaths = new Set<string>();
  const decoder = new TextDecoder("utf-8", { fatal: false });

  for (const file of input.files) {
    const filePath = file.path;
    if (typeof filePath !== "string" || filePath.length === 0) {
      problems.push("file path must be a non-empty string");
      continue;
    }

    let skipImports = false;

    if (filePath.includes("\\")) {
      problems.push(`file "${filePath}" must not contain backslashes`);
    }
    if (filePath.startsWith("/") || WINDOWS_ABS.test(filePath)) {
      problems.push(`file "${filePath}" must not be an absolute path`);
    }

    const segments = filePath.split("/");
    if (segments.includes("..")) {
      problems.push(`file "${filePath}" must not contain ".."`);
    }

    const lowerPath = filePath.toLowerCase();
    if (seenPaths.has(lowerPath)) {
      problems.push(`file "${filePath}" is a duplicate path (ignoring case)`);
    } else {
      seenPaths.add(lowerPath);
    }

    const lowerSegments = segments.map((s) => s.toLowerCase());
    const baseName = lowerSegments[lowerSegments.length - 1] ?? "";

    if (baseName === ".env" || baseName.startsWith(".env.")) {
      problems.push(`file "${filePath}" is a forbidden .env file`);
      skipImports = true;
    }
    if (lowerSegments.includes("node_modules")) {
      problems.push(`file "${filePath}" must not be inside node_modules`);
      skipImports = true;
    }
    if (
      lowerSegments.some((seg) => TEST_DIR.has(seg)) ||
      TEST_FILE.test(baseName)
    ) {
      problems.push(`file "${filePath}" is a forbidden test file`);
      skipImports = true;
    }
    if (TS_EXT.test(baseName)) {
      problems.push(`file "${filePath}" is a forbidden TypeScript file`);
      skipImports = true;
    }

    if (!skipImports) {
      const source = decoder.decode(file.bytes);
      const extensionless = !baseName.includes(".");
      const hasNodeShebang = source.startsWith("#!");
      if (JS_EXT.test(baseName) || extensionless || hasNodeShebang) {
        for (const pkg of runtimeImports(source)) {
          if (!declaredDependencies.has(pkg)) {
            problems.push(
              `file "${filePath}" imports an undeclared dependency`,
            );
          }
        }
      }
    }
  }

  return problems;
}

export function checksumList(files: readonly ReleaseFile[]): string {
  const sorted = [...files].sort((a, b) => compareCodeUnits(a.path, b.path));
  let output = "";
  for (const file of sorted) {
    const hash = createHash("sha256").update(file.bytes).digest("hex");
    output += `${hash}  ${file.path}\n`;
  }
  return output;
}
