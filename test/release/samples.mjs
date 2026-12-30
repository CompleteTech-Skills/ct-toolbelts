import { readFileSync } from "node:fs";
import {
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rm,
  writeFile,
  mkdir,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { toolFingerprint } from "../../packages/core/src/tool-fingerprint.ts";

export const AGENTS = Object.freeze([
  "claude-code",
  "codex",
  "antigravity",
  "pi",
]);

const sourcesData = JSON.parse(
  readFileSync(
    new URL("../../packages/connectors/src/sources.json", import.meta.url),
    "utf8",
  ),
);

export const SOURCE_IDS = Object.freeze(
  sourcesData.sources.map((source) => source.id),
);

const MARKER_TYPES = Object.freeze([
  "malware",
  "prompt-injection",
  "secrets",
  "network",
]);
const MARKER_PREFIX = "CT-TOOLBELTS-HARMLESS-TEST:";
const MARKER_PATTERN = new RegExp(
  `${MARKER_PREFIX}(${MARKER_TYPES.join("|")})`,
  "g",
);

const FAKE_SCANNER_ID = "fake-release-scanner";
const FAKE_SCANNER_PROGRAM = "fake-release-scanner";
const FAKE_SCANNER_VERSION = "fake-release-scanner 1.0.0";

export const sampleTool = Object.freeze({
  name: "create_page",
  description: "Create a documentation page in the sample workspace.",
  inputSchema: Object.freeze({
    type: "object",
    properties: Object.freeze({
      title: Object.freeze({ type: "string" }),
      body: Object.freeze({ type: "string" }),
    }),
    required: Object.freeze(["title"]),
    additionalProperties: false,
  }),
  annotations: Object.freeze({ readOnlyHint: false }),
});

export async function sampleBelt() {
  const fingerprint = await toolFingerprint(sampleTool);
  return {
    format_version: 1,
    name: "sample-docs-belt",
    version: "1.0.0",
    description: "Sample portable belt for repeatable release checks.",
    license: "MIT",
    tasks: ["Create documentation pages"],
    category: "docs",
    items: [
      {
        kind: "skill",
        name: "alpha-notes",
        repo: "github.com/example-org/alpha-skill",
        path: "skills/alpha-notes",
        commit: "1111111111111111111111111111111111111111",
        found_on: [SOURCE_IDS[0]],
      },
      {
        kind: "skill",
        name: "beta-review",
        repo: "github.com/example-org/beta-skill",
        path: "skills/beta-review",
        commit: "2222222222222222222222222222222222222222",
        found_on: [SOURCE_IDS[1]],
      },
      {
        kind: "tool",
        server: "docs-server",
        package: "npm:@example/docs-mcp@1.0.0",
        tools: [{ name: sampleTool.name, fingerprint }],
      },
    ],
  };
}

export function fiveSources({ offline } = {}) {
  return SOURCE_IDS.map((source) => ({
    source,
    async search(input) {
      if (offline === source) {
        return {
          ok: false,
          kind: "offline",
          message: "Source is offline.",
        };
      }
      return {
        ok: true,
        results: [
          {
            source,
            name: `${source}-sample`,
            query:
              typeof input === "string" ? input : String(input?.query ?? ""),
          },
        ],
        more: false,
      };
    },
  }));
}

export function markerSkill(type) {
  if (!MARKER_TYPES.includes(type)) {
    throw new RangeError(
      `Unknown marker type: ${String(type)}. Expected one of: ${MARKER_TYPES.join(", ")}`,
    );
  }
  return [
    "---",
    `name: marker-${type}`,
    `description: Harmless release check marker for ${type}.`,
    "---",
    "",
    `# Marker skill (${type})`,
    "",
    "This file is harmless test data for release checks.",
    `${MARKER_PREFIX}${type}`,
    "",
  ].join("\n");
}

export async function writeSkillFolder(parent, name, text) {
  if (
    typeof name !== "string" ||
    !name ||
    name === "." ||
    name === ".." ||
    /[\\/\0]/.test(name)
  ) {
    throw new RangeError(`Invalid skill folder name: ${String(name)}`);
  }
  const folderPath = path.join(parent, name);
  await mkdir(folderPath, { recursive: true });
  await writeFile(path.join(folderPath, "SKILL.md"), text, "utf8");
  return {
    path: folderPath,
    files: ["SKILL.md"],
    identity: {
      repository: `example-org/${name}`,
      folder: ".",
      commit: "3333333333333333333333333333333333333333",
    },
  };
}

export function fakeScanner() {
  return {
    id: FAKE_SCANNER_ID,
    version: FAKE_SCANNER_VERSION,
    versionArgs: ["--version"],
    program: FAKE_SCANNER_PROGRAM,
    offline: true,
    timeoutMs: 5_000,
    okExitCodes: [0],
    args(folder) {
      return ["scan", folder];
    },
    parse(result) {
      const parsed = JSON.parse(result.stdout);
      if (!Array.isArray(parsed.findings)) {
        throw new Error("Fake scanner output missing findings array");
      }
      return parsed.findings;
    },
  };
}

async function scanFolder(folder) {
  const findings = [];
  async function visit(dir, relative) {
    const entries = await readdir(dir, { withFileTypes: true });
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      const fullPath = path.join(dir, entry.name);
      const relPath = relative ? `${relative}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        await visit(fullPath, relPath);
      } else if (entry.isFile()) {
        const text = await readFile(fullPath, "utf8");
        const lines = text.split(/\r?\n/);
        for (let i = 0; i < lines.length; i += 1) {
          for (const match of lines[i].matchAll(MARKER_PATTERN)) {
            const type = match[1];
            findings.push({
              severity: "critical",
              type,
              rule: `marker-${type}`,
              file: relPath,
              line: i + 1,
              matched: match[0],
              message: `Harmless test marker detected: ${type}`,
            });
          }
        }
      }
    }
  }
  await visit(folder, "");
  return findings;
}

export function fakeScannerRun() {
  return async ({ program, args }) => {
    if (program !== FAKE_SCANNER_PROGRAM) {
      return {
        exitCode: null,
        stdout: "",
        stderr: `ENOENT: ${program}`,
        timedOut: false,
        networkBlocked: true,
      };
    }
    if (args.length === 1 && args[0] === "--version") {
      return {
        exitCode: 0,
        stdout: `${FAKE_SCANNER_VERSION}\n`,
        stderr: "",
        timedOut: false,
        networkBlocked: true,
      };
    }
    if (args.length === 2 && args[0] === "scan") {
      const findings = await scanFolder(args[1]);
      return {
        exitCode: 0,
        stdout: JSON.stringify({ findings }),
        stderr: "",
        timedOut: false,
        networkBlocked: true,
      };
    }
    return {
      exitCode: 2,
      stdout: "",
      stderr: "Unexpected fake scanner arguments",
      timedOut: false,
      networkBlocked: true,
    };
  };
}

export async function tempDir(t) {
  const raw = await mkdtemp(path.join(tmpdir(), "ct-toolbelts-release-"));
  const dir = await realpath(raw);
  t.after(async () => {
    await rm(dir, { recursive: true, force: true });
  });
  return dir;
}
