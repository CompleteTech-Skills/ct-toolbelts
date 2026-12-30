import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import type { CachedSkillFolder } from "./skill-folder-cache.ts";
import type { ScanEvidence } from "./approval-decisions.ts";

export type ScanSeverity = "info" | "low" | "medium" | "high" | "critical";
export type ScanFinding = {
  scanner: string;
  severity: ScanSeverity;
  type: string;
  rule: string;
  file: string | null;
  line: number | null;
  matched: string | null;
  message: string;
};
export type ProgramResult = {
  exitCode: number | null;
  stdout: string;
  stderr: string;
  timedOut: boolean;
  networkBlocked: boolean;
};
export type RunProgram = (r: {
  program: string;
  args: readonly string[];
  timeoutMs: number;
  blockNetwork: boolean;
}) => Promise<ProgramResult>;
export type SkillScanner = {
  id: string;
  version: string;
  versionArgs: readonly string[];
  program: string;
  offline: boolean;
  timeoutMs: number;
  okExitCodes: readonly number[];
  args(folder: string): readonly string[];
  parse(r: ProgramResult): Omit<ScanFinding, "scanner">[];
};
export type ScanReport = {
  evidence: ScanEvidence;
  summary: string;
  findings: ScanFinding[];
  failures: { scanner: string; reason: string }[];
  skillSha256: string;
};

const severities = new Set<ScanSeverity>([
  "info",
  "low",
  "medium",
  "high",
  "critical",
]);

async function folderDigest(folder: CachedSkillFolder): Promise<string> {
  const hash = createHash("sha256");
  const paths = [...folder.files].sort();
  for (const path of paths) {
    const bytes = await readFile(`${folder.path}/${path}`);
    const fileHash = createHash("sha256").update(bytes).digest("hex");
    hash.update(`${Buffer.byteLength(path)}:${path}:${fileHash}\n`);
  }
  return hash.digest("hex");
}

function validOutput(result: ProgramResult): boolean {
  return !result.stdout.includes("\ufffd") && !result.stderr.includes("\ufffd");
}

export async function runScanners(
  folder: CachedSkillFolder,
  scanners: readonly SkillScanner[],
  run: RunProgram,
): Promise<ScanReport> {
  const findings: ScanFinding[] = [];
  const failures: ScanReport["failures"] = [];
  let initialDigest: string;
  try {
    initialDigest = await folderDigest(folder);
  } catch {
    return {
      evidence: "failed",
      summary: "scanner failed",
      findings,
      failures: [
        { scanner: "folder", reason: "Skill files could not be read." },
      ],
      skillSha256: "",
    };
  }
  if (scanners.length === 0)
    return {
      evidence: "disabled",
      summary: "not scanned",
      findings,
      failures,
      skillSha256: initialDigest,
    };

  const seen = new Set<string>();
  for (const scanner of scanners) {
    if (seen.has(scanner.id)) {
      failures.push({ scanner: scanner.id, reason: "Duplicate scanner id." });
      continue;
    }
    seen.add(scanner.id);
    try {
      const version = await run({
        program: scanner.program,
        args: scanner.versionArgs,
        timeoutMs: scanner.timeoutMs,
        blockNetwork: scanner.offline,
      });
      if (version.timedOut) {
        failures.push({
          scanner: scanner.id,
          reason: "Version check timed out.",
        });
        continue;
      }
      if (!validOutput(version)) {
        failures.push({
          scanner: scanner.id,
          reason: "Version output is unreadable.",
        });
        continue;
      }
      if (
        version.exitCode === null ||
        !scanner.okExitCodes.includes(version.exitCode) ||
        `${version.stdout}${version.stderr}`.trim() !== scanner.version
      ) {
        const missing =
          version.exitCode === null && /ENOENT|not found/i.test(version.stderr);
        failures.push({
          scanner: scanner.id,
          reason: missing
            ? "Scanner program is missing."
            : version.exitCode === null
              ? "Scanner version check crashed."
              : "Scanner version did not match the pinned exact version.",
        });
        continue;
      }
      const result = await run({
        program: scanner.program,
        args: scanner.args(folder.path),
        timeoutMs: scanner.timeoutMs,
        blockNetwork: scanner.offline,
      });
      if (result.timedOut) {
        failures.push({ scanner: scanner.id, reason: "Scan timed out." });
        continue;
      }
      if (!validOutput(result)) {
        failures.push({
          scanner: scanner.id,
          reason: "Scanner output is unreadable.",
        });
        continue;
      }
      if (result.exitCode === null) {
        failures.push({
          scanner: scanner.id,
          reason: /ENOENT|not found/i.test(result.stderr)
            ? "Scanner program is missing."
            : "Scanner crashed.",
        });
        continue;
      }
      if (!scanner.okExitCodes.includes(result.exitCode)) {
        failures.push({
          scanner: scanner.id,
          reason: `Scanner exited with code ${result.exitCode}.`,
        });
        continue;
      }
      const parsed = scanner.parse(result);
      for (const finding of parsed) {
        if (!severities.has(finding.severity as ScanSeverity)) {
          failures.push({
            scanner: scanner.id,
            reason: "Scanner returned an unknown severity.",
          });
          break;
        }
        findings.push({ ...finding, scanner: scanner.id });
      }
    } catch (error) {
      failures.push({
        scanner: scanner.id,
        reason:
          error instanceof Error
            ? `Scanner failed: ${error.message}`
            : "Scanner failed.",
      });
    }
  }

  let finalDigest = "";
  try {
    finalDigest = await folderDigest(folder);
    if (finalDigest !== initialDigest)
      failures.push({
        scanner: "folder",
        reason: "Skill files changed during scanning.",
      });
  } catch {
    failures.push({
      scanner: "folder",
      reason: "Skill files could not be read after scanning.",
    });
  }
  const failed =
    failures.length > 0 ||
    findings.some((f) => f.severity === "high" || f.severity === "critical");
  return {
    evidence: failed ? "failed" : "passed",
    summary: failed
      ? "scan failed"
      : findings.length
        ? "known patterns found"
        : "no known patterns found",
    findings,
    failures,
    skillSha256: initialDigest,
  };
}
