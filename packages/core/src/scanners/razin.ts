import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { isAbsolute, join, relative, sep } from "node:path";
import type { RunProgram, ScanFinding, SkillScanner } from "../scan-runner.ts";

export type ReportFolder = {
  create(): Promise<string>;
  read(path: string): Promise<string>;
  remove(path: string): Promise<void>;
};

export const nodeReportFolder: ReportFolder = {
  create: () => mkdtemp(join(tmpdir(), "ct-toolbelts-razin-")),
  read: (path) => readFile(path, "utf8"),
  remove: (path) => rm(path, { recursive: true, force: true }),
};

const severities = new Set(["low", "medium", "high", "critical"]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function relativeEvidencePath(rawPath: string, root: string): string {
  if (!isAbsolute(rawPath)) return rawPath;
  const rel = relative(root, rawPath);
  if (
    rel === "" ||
    rel === ".." ||
    rel.startsWith(`..${sep}`) ||
    isAbsolute(rel)
  ) {
    return "";
  }
  return rel.split(sep).join("/");
}

function normalizeReportPaths(text: string, root: string): string {
  return text
    .split(/\r?\n/)
    .map((line) => {
      if (!line.trim()) return line;
      let record: unknown;
      try {
        record = JSON.parse(line);
      } catch {
        return line;
      }
      if (
        !isRecord(record) ||
        record.type !== "finding" ||
        !isRecord(record.data)
      ) {
        return line;
      }
      const evidence = record.data.evidence;
      if (!isRecord(evidence) || typeof evidence.path !== "string") {
        return line;
      }
      const nextPath = relativeEvidencePath(evidence.path, root);
      if (nextPath === evidence.path) return line;
      return JSON.stringify({
        ...record,
        data: {
          ...record.data,
          evidence: {
            ...evidence,
            path: nextPath,
          },
        },
      });
    })
    .join("\n");
}

function normalizeFindingFile(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const normalized = trimmed.replaceAll("\\", "/");
  if (normalized.startsWith("/") || /^[a-zA-Z]:/.test(normalized)) {
    return null;
  }
  if (normalized.split("/").includes("..")) return null;
  return normalized;
}

function findingType(signalKind: string): string {
  if (signalKind === "known_malicious_ioc") return "malware";
  return signalKind.replaceAll("_", "-");
}

function nonBlankString(value: unknown): string | null {
  return typeof value === "string" && value.trim().length > 0 ? value : null;
}

export function withRazinReport(
  run: RunProgram,
  reports: ReportFolder = nodeReportFolder,
): RunProgram {
  return async (request) => {
    if (request.program !== "razin" || request.args[0] !== "scan") {
      return run(request);
    }
    const rootIndex = request.args.indexOf("-r");
    const root =
      rootIndex >= 0 && rootIndex + 1 < request.args.length
        ? request.args[rootIndex + 1]
        : undefined;
    const folder = await reports.create();
    try {
      const reportPath = join(folder, "report.jsonl");
      const result = await run({
        ...request,
        args: [...request.args, "--quiet-output", reportPath],
      });
      if (result.exitCode !== 0) {
        return result;
      }
      let text: string;
      try {
        text = await reports.read(reportPath);
      } catch (error) {
        const detail = error instanceof Error ? error.message : String(error);
        return {
          exitCode: null,
          stdout: "",
          stderr: result.stderr ? `${result.stderr}\n${detail}` : detail,
          timedOut: result.timedOut,
          networkBlocked: result.networkBlocked,
        };
      }
      return {
        ...result,
        stdout: root ? normalizeReportPaths(text, root) : text,
      };
    } finally {
      await reports.remove(folder);
    }
  };
}

export const razin: SkillScanner = {
  id: "razin",
  version: "razin 2.0.0",
  versionArgs: ["--version"],
  program: "razin",
  offline: true,
  timeoutMs: 120_000,
  okExitCodes: [0],
  args: (folder) => ["scan", "-r", folder, "--no-cache"],
  parse(result): Omit<ScanFinding, "scanner">[] {
    const findings: Omit<ScanFinding, "scanner">[] = [];
    let summary: {
      totalFindings: number;
      writtenFindings: number;
      status: string;
    } | null = null;

    const lines = result.stdout
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line.length > 0);

    for (const line of lines) {
      let record: unknown;
      try {
        record = JSON.parse(line);
      } catch {
        throw new Error("Razin report contains invalid JSON.");
      }
      if (!isRecord(record) || !isRecord(record.data)) {
        throw new Error("Razin report line must be an object with data.");
      }
      const { type, data } = record;
      if (type === "summary") {
        if (summary !== null) {
          throw new Error("Razin report contains multiple summary lines.");
        }
        const totalFindings = data.total_findings;
        const writtenFindings = data.written_findings;
        const status = data.workspace_coverage_status;
        if (
          typeof totalFindings !== "number" ||
          !Number.isInteger(totalFindings) ||
          totalFindings < 0 ||
          typeof writtenFindings !== "number" ||
          !Number.isInteger(writtenFindings) ||
          writtenFindings < 0 ||
          typeof status !== "string"
        ) {
          throw new Error("Razin summary line has invalid fields.");
        }
        summary = { totalFindings, writtenFindings, status };
      } else if (type === "finding") {
        const ruleId = nonBlankString(data.rule_id);
        const rawSeverity = data.severity;
        const classification = nonBlankString(data.classification);
        const signalKind = nonBlankString(data.signal_kind);
        const evidence = data.evidence;
        if (
          !ruleId ||
          typeof rawSeverity !== "string" ||
          !severities.has(rawSeverity) ||
          !classification ||
          !signalKind ||
          !isRecord(evidence)
        ) {
          throw new Error("Razin finding line has invalid fields.");
        }
        const severity: ScanFinding["severity"] =
          classification === "informational" && rawSeverity === "low"
            ? "info"
            : (rawSeverity as ScanFinding["severity"]);
        const message =
          nonBlankString(data.title) ??
          nonBlankString(data.description) ??
          ruleId;
        const lineNumber =
          typeof evidence.line === "number" &&
          Number.isInteger(evidence.line) &&
          evidence.line > 0
            ? evidence.line
            : null;
        findings.push({
          severity,
          type: findingType(signalKind),
          rule: ruleId,
          file: normalizeFindingFile(evidence.path),
          line: lineNumber,
          matched: nonBlankString(evidence.snippet),
          message,
        });
      } else {
        throw new Error(`Unknown Razin report record type: ${String(type)}.`);
      }
    }

    if (summary === null) {
      throw new Error("Razin report is missing a summary line.");
    }
    if (summary.status !== "complete") {
      throw new Error(
        `Razin workspace coverage is incomplete: ${summary.status}.`,
      );
    }
    if (
      summary.writtenFindings !== summary.totalFindings ||
      summary.writtenFindings !== findings.length
    ) {
      throw new Error("Razin summary finding counts do not match findings.");
    }
    return findings;
  },
};
