import type {
  ProgramResult,
  ScanFinding,
  ScanSeverity,
  SkillScanner,
} from "../scan-runner.ts";

const severities: Record<string, ScanSeverity> = {
  CRITICAL: "critical",
  HIGH: "high",
  MEDIUM: "medium",
  LOW: "low",
  INFO: "info",
  SAFE: "info",
};

function record(value: unknown): Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value))
    throw new Error("Cisco scanner output must be a JSON object.");
  return value as Record<string, unknown>;
}

function text(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function finding(value: unknown): Omit<ScanFinding, "scanner"> {
  const item = record(value);
  const rule = text(item.rule_id);
  const category = text(item.category);
  const severityName = text(item.severity);
  const severity = severities[severityName];
  if (!rule || !category || !severity)
    throw new Error("Cisco scanner finding is missing a required field.");

  const rawFile = text(item.file_path).replaceAll("\\", "/");
  const file =
    !rawFile ||
    rawFile.startsWith("/") ||
    /^[a-zA-Z]:/.test(rawFile) ||
    rawFile.split("/").includes("..")
      ? null
      : rawFile;
  const line =
    typeof item.line_number === "number" &&
    Number.isInteger(item.line_number) &&
    item.line_number > 0
      ? item.line_number
      : null;
  const snippet = item.snippet;

  return {
    severity,
    type: category.replaceAll("_", "-"),
    rule,
    file,
    line,
    matched: typeof snippet === "string" && snippet.trim() ? snippet : null,
    message: text(item.title) || text(item.description),
  };
}

function parse(result: ProgramResult): Omit<ScanFinding, "scanner">[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(result.stdout) as unknown;
  } catch {
    throw new Error("Cisco scanner output is not valid JSON.");
  }
  const output = record(parsed);
  if (!Array.isArray(output.findings))
    throw new Error("Cisco scanner output has no findings array.");
  if (output.analyzers_failed !== undefined) {
    if (!Array.isArray(output.analyzers_failed))
      throw new Error("Cisco scanner analyzers_failed must be an array.");
    if (output.analyzers_failed.length > 0)
      throw new Error("Cisco scanner reported failed analyzers.");
  }
  return output.findings.map(finding);
}

export const ciscoSkillScanner: SkillScanner = {
  id: "cisco-skill-scanner",
  program: "skill-scanner",
  versionArgs: ["--version"],
  version: "skill-scanner 2.3.4",
  offline: true,
  timeoutMs: 120000,
  okExitCodes: [0],
  args: (folder) => ["scan", folder, "--format", "json", "--compact"],
  parse,
};

export function ciscoInstallHelp(platform: string, arch: string): string {
  const install = "uv tool install cisco-ai-skill-scanner==2.3.4";
  const supported =
    (platform === "linux" && (arch === "x64" || arch === "arm64")) ||
    (platform === "darwin" && (arch === "x64" || arch === "arm64")) ||
    (platform === "win32" && arch === "x64");
  const requirements = "Cisco Skill Scanner 2.3.4 needs Python 3.11 to 3.14.";
  if (!supported)
    return `${requirements} There is no ready-made build for ${platform} ${arch}; use a supported platform or choose another scanner.`;
  const buildNote =
    platform === "darwin"
      ? " The ready-made macOS build needs macOS 14+."
      : platform === "linux"
        ? " The ready-made Linux build needs glibc."
        : "";
  return `${requirements}${buildNote} Install with: ${install}.`;
}
