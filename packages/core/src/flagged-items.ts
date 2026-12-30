import { findingKey, identifyFinding } from "./finding-identity.ts";
import type { ScanEvidence } from "./approval-decisions.ts";
import type { ScanFinding, ScanReport } from "./scan-runner.ts";

export type FlaggedItem = {
  id: string;
  version: string;
  repository: string;
  path: string;
};
export type FindingGroup = {
  type: string;
  file: string | null;
  line: number | null;
  scanners: string[];
  findings: ScanFinding[];
};
export type PauseChoice = "remove" | "allow-once" | "override";
export type PauseScreen = {
  item: FlaggedItem;
  skillSha256: string;
  blocking: FindingGroup[];
  notes: FindingGroup[];
  failures: ScanReport["failures"];
  choices: PauseChoice[];
};
export type Overridden = (finding: ScanFinding) => boolean;
export type SessionAllowances = {
  allow(screen: PauseScreen): void;
  has(item: FlaggedItem, skillSha256: string, key: string): boolean;
};

function identityKey(
  item: FlaggedItem,
  skillSha256: string,
  finding: ScanFinding,
): string {
  return findingKey(
    identifyFinding(
      { repository: item.repository, path: item.path, skillSha256 },
      finding,
    ),
  );
}

function failureKey(failure: ScanReport["failures"][number]): string {
  return JSON.stringify(["failure", failure.scanner, failure.reason]);
}

function findingIdentity(
  item: FlaggedItem,
  skillSha256: string,
  finding: ScanFinding,
): string | null {
  try {
    return identityKey(item, skillSha256, finding);
  } catch {
    return null;
  }
}

export function createSessionAllowances(): SessionAllowances {
  const allowances = new Set<string>();
  const scopeKey = (item: FlaggedItem, skillSha256: string, key: string) =>
    JSON.stringify([item.id, item.version, skillSha256, key]);
  return {
    allow(screen) {
      for (const group of screen.blocking) {
        for (const finding of group.findings) {
          const key = findingIdentity(screen.item, screen.skillSha256, finding);
          if (key !== null)
            allowances.add(scopeKey(screen.item, screen.skillSha256, key));
        }
      }
      for (const failure of screen.failures)
        allowances.add(
          scopeKey(screen.item, screen.skillSha256, failureKey(failure)),
        );
    },
    has(item, skillSha256, key) {
      return allowances.has(scopeKey(item, skillSha256, key));
    },
  };
}

function sameGroup(group: FindingGroup, finding: ScanFinding): boolean {
  if (
    group.type !== finding.type ||
    group.file === null ||
    group.file !== finding.file
  )
    return false;
  return group.findings.some(
    (entry) =>
      (entry.line !== null &&
        finding.line !== null &&
        entry.line === finding.line) ||
      (entry.matched !== null &&
        finding.matched !== null &&
        entry.matched === finding.matched),
  );
}

export function groupFindings(
  findings: readonly ScanFinding[],
): FindingGroup[] {
  const groups: FindingGroup[] = [];
  for (const finding of findings) {
    const group = groups.find((candidate) => sameGroup(candidate, finding));
    if (group) {
      group.findings.push(finding);
      if (!group.scanners.includes(finding.scanner))
        group.scanners.push(finding.scanner);
      if (group.findings.some((entry) => entry.line !== group.line))
        group.line = null;
      continue;
    }
    groups.push({
      type: finding.type,
      file: finding.file,
      line: finding.line,
      scanners: [finding.scanner],
      findings: [finding],
    });
  }
  return groups;
}

function isBlocking(finding: ScanFinding): boolean {
  return finding.severity === "high" || finding.severity === "critical";
}

function isOverridden(overridden: Overridden, finding: ScanFinding): boolean {
  try {
    return overridden(finding);
  } catch {
    return false;
  }
}

function findingCovered(
  item: FlaggedItem,
  skillSha256: string,
  finding: ScanFinding,
  overridden: Overridden,
  session: SessionAllowances,
): boolean {
  const key = findingIdentity(item, skillSha256, finding);
  return (
    key !== null &&
    (isOverridden(overridden, finding) || session.has(item, skillSha256, key))
  );
}

function failureCovered(
  item: FlaggedItem,
  skillSha256: string,
  failure: ScanReport["failures"][number],
  session: SessionAllowances,
): boolean {
  return session.has(item, skillSha256, failureKey(failure));
}

export function effectiveScan(
  item: FlaggedItem,
  report: ScanReport,
  overridden: Overridden,
  session: SessionAllowances,
): ScanEvidence {
  if (report.evidence !== "failed") return report.evidence;
  const blockers = report.findings.filter(isBlocking);
  if (
    blockers.every((finding) =>
      findingCovered(item, report.skillSha256, finding, overridden, session),
    ) &&
    report.failures.every((failure) =>
      failureCovered(item, report.skillSha256, failure, session),
    )
  )
    return "passed";
  return "failed";
}

export function pauseScreen(
  item: FlaggedItem,
  report: ScanReport,
  overridden: Overridden,
  session: SessionAllowances,
): PauseScreen | null {
  if (effectiveScan(item, report, overridden, session) !== "failed")
    return null;

  const remaining = report.findings.filter(
    (finding) =>
      !findingCovered(item, report.skillSha256, finding, overridden, session),
  );
  const blockingFindings = remaining.filter(isBlocking);
  const notes = remaining.filter((finding) => !isBlocking(finding));
  const failures = report.failures.filter(
    (failure) => !failureCovered(item, report.skillSha256, failure, session),
  );
  const identifiable = blockingFindings.every(
    (finding) => findingIdentity(item, report.skillSha256, finding) !== null,
  );
  const hasFolderFailure = failures.some(
    (failure) => failure.scanner === "folder",
  );
  const choices: PauseChoice[] = ["remove"];
  if (report.skillSha256.length > 0 && !hasFolderFailure && identifiable)
    choices.push("allow-once");
  if (
    report.skillSha256.length > 0 &&
    !hasFolderFailure &&
    identifiable &&
    failures.length === 0 &&
    blockingFindings.length > 0
  )
    choices.push("override");

  return {
    item,
    skillSha256: report.skillSha256,
    blocking: groupFindings(blockingFindings),
    notes: groupFindings(notes),
    failures,
    choices,
  };
}

export function resolvePause(
  screen: PauseScreen,
  choice: PauseChoice,
  by: "person" | "agent",
  session: SessionAllowances,
): {
  status: "remove" | "allowed-once" | "override" | "refused";
  covers: ScanFinding[];
} {
  if (by !== "person" || !screen.choices.includes(choice))
    return { status: "refused", covers: [] };
  const covers = screen.blocking.flatMap((group) => group.findings);
  if (choice === "remove") return { status: "remove", covers };
  if (choice === "allow-once") {
    session.allow(screen);
    return { status: "allowed-once", covers };
  }
  return { status: "override", covers };
}
