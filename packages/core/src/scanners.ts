import type {
  ProgramResult,
  ScanFinding,
  SkillScanner,
} from "./scan-runner.ts";

type SkillSpectorIssue = {
  id: string;
  category?: unknown;
  pattern?: unknown;
  severity: string;
  location?: { file?: unknown; start_line?: unknown } | null;
  finding?: unknown;
  explanation?: unknown;
  code_snippet?: unknown;
};

export const skillSpectorSetupNote =
  "In a small test, SkillSpector flagged more good skills than Cisco's scanner. It needs Python 3.12 or 3.13 in practice.";

export const skillSpectorInstall =
  "uv tool install --python 3.13 skillspector==2.14.0";

function record(value: unknown): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value))
    throw new Error("SkillSpector returned an invalid report.");
  return value as Record<string, unknown>;
}

function nonblank(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value : null;
}

function safeFile(value: unknown): string | null {
  const file = nonblank(value);
  if (!file) return null;
  const normalized = file.replaceAll("\\", "/");
  if (
    normalized.startsWith("/") ||
    /^[A-Za-z]:/.test(normalized) ||
    normalized.split("/").includes("..")
  )
    return null;
  return normalized;
}

function parseIssue(value: unknown): Omit<ScanFinding, "scanner"> {
  const issue = record(value);
  const id = nonblank(issue.id);
  const severity = issue.severity;
  if (!id || typeof severity !== "string")
    throw new Error("SkillSpector returned an issue without id or severity.");

  const severities = {
    LOW: "low",
    MEDIUM: "medium",
    HIGH: "high",
    CRITICAL: "critical",
  } as const;
  if (!Object.hasOwn(severities, severity))
    throw new Error(`SkillSpector returned unknown severity: ${severity}`);

  const category = nonblank(issue.category);
  const type = category
    ? category.toLowerCase() === "yara match"
      ? "malware"
      : category.toLowerCase().replaceAll(" ", "-")
    : "security";
  const location =
    issue.location === undefined || issue.location === null
      ? {}
      : record(issue.location);
  const line = location.start_line;

  return {
    severity: severities[severity as keyof typeof severities],
    type,
    rule: id,
    file: safeFile(location.file),
    line:
      typeof line === "number" && Number.isInteger(line) && line > 0
        ? line
        : null,
    matched: nonblank(issue.finding) ?? nonblank(issue.code_snippet),
    message: nonblank(issue.explanation) ?? nonblank(issue.pattern) ?? id,
  };
}

function parseSkillSpector(
  result: ProgramResult,
): Omit<ScanFinding, "scanner">[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(result.stdout);
  } catch {
    throw new Error("SkillSpector returned invalid JSON.");
  }
  const report = record(parsed);
  const completeness = record(report.analysis_completeness);
  const metadata = record(report.metadata);
  if (
    report.execution_successful !== true ||
    completeness.is_complete !== true ||
    metadata.llm_requested !== false ||
    !Array.isArray(report.issues)
  )
    throw new Error(
      "SkillSpector report was unsuccessful, incomplete, or used an LLM.",
    );
  return report.issues.map(parseIssue);
}

export const skillSpector: SkillScanner = {
  id: "skillspector",
  program: "skillspector",
  versionArgs: ["--version"],
  version: "SkillSpector v2.14.0",
  // SkillSpector has no switch for OSV.dev; the runner must block its network.
  offline: true,
  timeoutMs: 180000,
  okExitCodes: [0, 1],
  args: (folder) => ["scan", "--no-llm", "--format", "json", "--", folder],
  parse: parseSkillSpector,
};
