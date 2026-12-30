import { createHash } from "node:crypto";
import type { Belt, SkillItem } from "./belt-reader.ts";
import type { ScanReport, ScanSeverity } from "./scan-runner.ts";
import { findingKey, identifyFinding } from "./finding-identity.ts";

export type RescanEvidence = {
  kind: "finding";
  repo: string;
  path: string;
  commit: string;
  scanner: string;
  severity: ScanSeverity;
  key: string;
  observedAt: string;
};
export type RescanBelt = {
  belt: Belt;
  knownFindingKeys: readonly string[] | null;
};
export type RescanResult = {
  belt: string;
  version: string;
  status: "no-skills" | "no-new-findings" | "sent-to-hold" | "failed";
  totalFindings: number;
  newFindings: number | null;
  failures: { skill: string; scanner: string; reason: string }[];
};

export async function rescanBelts(o: {
  belts: readonly RescanBelt[];
  scanSkill(item: SkillItem): Promise<ScanReport>;
  putOnHold(belt: Belt, evidence: readonly RescanEvidence[]): Promise<void>;
  now: () => Date;
}): Promise<{ ok: boolean; results: RescanResult[] }> {
  const results: RescanResult[] = [];

  for (const entry of o.belts) {
    const { belt } = entry;
    const failures: RescanResult["failures"] = [];
    const evidence: RescanEvidence[] = [];
    let totalFindings = 0;
    let newFindingsUnknown = false;
    const seen = new Set<string>();
    const skills = belt.items.filter(
      (item): item is SkillItem => item.kind === "skill",
    );

    if (skills.length === 0) {
      results.push({
        belt: belt.name,
        version: belt.version,
        status: "no-skills",
        totalFindings,
        newFindings: 0,
        failures,
      });
      continue;
    }

    for (const item of skills) {
      let report: ScanReport;
      try {
        report = await o.scanSkill(item);
      } catch {
        failures.push({
          skill: item.name,
          scanner: "scan",
          reason: "Scan could not complete.",
        });
        continue;
      }

      if (report.evidence === "disabled") {
        failures.push({
          skill: item.name,
          scanner: "scanners",
          reason: "No scanners ran.",
        });
      }
      totalFindings += report.findings.length;
      for (const failure of report.failures) {
        failures.push({
          skill: item.name,
          scanner: failure.scanner,
          reason: failure.reason,
        });
      }
      if (report.failures.some((failure) => failure.scanner === "folder")) {
        if (
          report.findings.some(
            (finding) =>
              finding.severity === "high" || finding.severity === "critical",
          )
        ) {
          newFindingsUnknown = true;
        }
        continue;
      }
      const known =
        entry.knownFindingKeys === null
          ? null
          : new Set(entry.knownFindingKeys);
      if (known === null) {
        failures.push({
          skill: item.name,
          scanner: "known findings",
          reason: "Known finding keys are unavailable.",
        });
        if (
          report.findings.some(
            (finding) =>
              finding.severity === "high" || finding.severity === "critical",
          )
        ) {
          newFindingsUnknown = true;
        }
        continue;
      }

      for (const finding of report.findings) {
        if (finding.severity !== "high" && finding.severity !== "critical")
          continue;
        let key: string;
        try {
          key = findingKey(
            identifyFinding(
              {
                repository: item.repo,
                path: item.path,
                skillSha256: report.skillSha256,
              },
              finding,
            ),
          );
        } catch {
          newFindingsUnknown = true;
          failures.push({
            skill: item.name,
            scanner: finding.scanner || "scan",
            reason: "Finding identity could not be built.",
          });
          key = JSON.stringify([
            "fallback",
            item.repo,
            item.path,
            item.commit,
            report.skillSha256,
            finding.scanner,
            finding.rule,
            finding.file,
            createHash("sha256")
              .update(JSON.stringify(finding.matched), "utf8")
              .digest("hex"),
          ]);
        }
        if (known?.has(key) || seen.has(key)) continue;
        if (known === null) newFindingsUnknown = true;
        seen.add(key);
        evidence.push({
          kind: "finding",
          repo: item.repo,
          path: item.path,
          commit: item.commit,
          scanner: finding.scanner,
          severity: finding.severity,
          key,
          observedAt: o.now().toISOString(),
        });
      }
    }

    let status: RescanResult["status"] = "no-new-findings";
    if (evidence.length > 0) {
      try {
        await o.putOnHold(belt, evidence);
        status = "sent-to-hold";
      } catch {
        status = "failed";
        failures.push({
          skill: "belt",
          scanner: "hold",
          reason: "Evidence could not be sent to hold.",
        });
      }
    } else if (failures.length > 0) {
      status = "failed";
    }

    results.push({
      belt: belt.name,
      version: belt.version,
      status,
      totalFindings,
      newFindings: newFindingsUnknown ? null : evidence.length,
      failures,
    });
  }

  return {
    ok: results.every((result) => result.failures.length === 0),
    results,
  };
}

export function rescanText(results: readonly RescanResult[]): string {
  return results
    .map((result) => {
      const heading = `${result.belt} ${result.version}:`;
      const holdFailed = result.failures.some(
        (failure) => failure.scanner === "hold",
      );
      const summary =
        result.status === "no-skills"
          ? "no skills to scan"
          : result.totalFindings === 0 && result.failures.length === 0
            ? "no known patterns found"
            : `${result.totalFindings} finding(s) found; ${
                result.newFindings === null
                  ? "new count unknown"
                  : `${result.newFindings} new`
              }${
                result.status === "sent-to-hold"
                  ? " sent to hold"
                  : holdFailed
                    ? "; hold failed"
                    : ""
              }`;
      const scanners = [...new Set(result.failures.map((f) => f.scanner))];
      return scanners.length
        ? `${heading} ${summary}; failed scanners: ${scanners.join(", ")}`
        : `${heading} ${summary}`;
    })
    .join("\n");
}
