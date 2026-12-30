import type { RunProgram, SkillScanner } from "./scan-runner.ts";

export type ScannerInfo = {
  id: string;
  name: string;
  needs: string;
  sendsDataOut: boolean;
  needsAccount: boolean;
  looksFor: string;
  install: string | null;
};

export const BUILT_IN_SCANNERS: readonly ScannerInfo[] = Object.freeze([
  Object.freeze({
    id: "cisco-skill-scanner",
    name: "Cisco AI Skill Scanner",
    needs: "Python 3.11 to 3.14",
    sendsDataOut: false,
    needsAccount: false,
    looksFor:
      "Known malicious patterns, prompt injection, and unsafe tool instructions in skills.",
    install: "uv tool install cisco-ai-skill-scanner==2.3.4",
  }),
  Object.freeze({
    id: "skillspector",
    name: "Skillspector",
    needs: "Python 3.12 or 3.13",
    sendsDataOut: false,
    needsAccount: false,
    looksFor: "Suspicious scripts, hidden instructions, and risky behaviors.",
    install: "uv tool install --python 3.13 skillspector==2.14.0",
  }),
  Object.freeze({
    id: "razin",
    name: "Razin",
    needs: "Python 3.12+",
    sendsDataOut: false,
    needsAccount: false,
    looksFor:
      "Insecure configurations, credential exposure, and policy violations.",
    install: "uv tool install razin==2.0.0",
  }),
  Object.freeze({
    id: "snyk-agent-scan",
    name: "Snyk Agent Scan",
    needs: "Snyk account and network access",
    sendsDataOut: true,
    needsAccount: true,
    looksFor: "Remote security checks for agent skills and MCP definitions.",
    install: null,
  }),
]);

export type ScannerChoice = {
  readonly enabled: readonly string[];
  readonly allOffConfirmedAt: string | null;
};

export const defaultScannerChoice: ScannerChoice = Object.freeze({
  enabled: Object.freeze(["cisco-skill-scanner"]),
  allOffConfirmedAt: null,
});

export type ScannerCheck = {
  status: "ready" | "missing" | "wrong-version" | "no-isolation" | "failed";
  message: string;
};

function validOutput(stdout: string, stderr: string): boolean {
  return !stdout.includes("\ufffd") && !stderr.includes("\ufffd");
}

function installHint(info: ScannerInfo): string {
  return info.install ? ` Install with: ${info.install}` : "";
}

export async function checkScanner(
  scanner: SkillScanner,
  run: RunProgram,
): Promise<ScannerCheck> {
  try {
    const version = await run({
      program: scanner.program,
      args: scanner.versionArgs,
      timeoutMs: scanner.timeoutMs,
      blockNetwork: scanner.offline,
    });
    if (scanner.offline && !version.networkBlocked) {
      return {
        status: "no-isolation",
        message: "Version check lacked network isolation.",
      };
    }
    if (version.timedOut) {
      return { status: "failed", message: "Version check timed out." };
    }
    if (!validOutput(version.stdout, version.stderr)) {
      return { status: "failed", message: "Version output is unreadable." };
    }
    if (version.exitCode === null) {
      const missing = /ENOENT|not found/i.test(version.stderr);
      return missing
        ? { status: "missing", message: "Scanner program is missing." }
        : { status: "failed", message: "Scanner version check crashed." };
    }
    if (!scanner.okExitCodes.includes(version.exitCode)) {
      return {
        status: "failed",
        message: `Scanner version check exited with code ${version.exitCode}.`,
      };
    }
    const actual = `${version.stdout}${version.stderr}`.trim();
    if (actual !== scanner.version) {
      return {
        status: "wrong-version",
        message: `Scanner version did not match the pinned exact version (${scanner.version}).`,
      };
    }
    return {
      status: "ready",
      message: `Scanner ${scanner.id} ${scanner.version} is ready.`,
    };
  } catch (error) {
    return {
      status: "failed",
      message:
        error instanceof Error
          ? `Scanner check failed: ${error.message}`
          : "Scanner check failed.",
    };
  }
}

export function changeScannerChoice(
  current: ScannerChoice,
  wanted: readonly string[],
  o: {
    actor: "user" | "agent" | "skill" | "belt-file";
    known: readonly ScannerInfo[];
    checks: Readonly<Record<string, ScannerCheck>>;
    sendingAccepted: readonly string[];
    confirmAllOff: boolean;
    now: () => Date;
  },
):
  | { status: "changed"; choice: ScannerChoice }
  | { status: "refused" | "needs-confirmation"; reason: string } {
  if (o.actor !== "user") {
    return {
      status: "refused",
      reason: "Only the user can change scanner choices.",
    };
  }

  const knownById = new Map<string, ScannerInfo>();
  for (const entry of o.known) {
    knownById.set(entry.id, entry);
  }

  const seen = new Set<string>();
  for (const id of wanted) {
    if (seen.has(id)) {
      return { status: "refused", reason: `Duplicate scanner id: ${id}.` };
    }
    if (!knownById.has(id)) {
      return { status: "refused", reason: `Unknown scanner id: ${id}.` };
    }
    seen.add(id);
  }

  if (wanted.length === 0) {
    if (!o.confirmAllOff) {
      return {
        status: "needs-confirmation",
        reason:
          'Turning every scanner off means items are marked "not scanned" and every new version asks first.',
      };
    }
    return {
      status: "changed",
      choice: { enabled: [], allOffConfirmedAt: o.now().toISOString() },
    };
  }

  const alreadyEnabled = new Set(current.enabled);
  const accepted = new Set(o.sendingAccepted);

  for (const id of wanted) {
    if (alreadyEnabled.has(id)) continue;
    const info = knownById.get(id)!;
    const check = Object.hasOwn(o.checks, id) ? o.checks[id] : undefined;
    if (!check || check.status !== "ready") {
      return {
        status: "refused",
        reason: check
          ? `Scanner ${id} is not ready (${check.status}: ${check.message}).${installHint(info)}`
          : `Scanner ${id} has not been checked and must be ready before turning it on.${installHint(info)}`,
      };
    }
    if (info.sendsDataOut && !accepted.has(id)) {
      return {
        status: "needs-confirmation",
        reason: `Scanner ${id} sends data out and needs confirmation before turning it on.${installHint(info)}`,
      };
    }
  }

  return {
    status: "changed",
    choice: { enabled: [...wanted], allOffConfirmedAt: null },
  };
}

export function selectScanners(
  choice: ScannerChoice,
  available: readonly SkillScanner[],
): SkillScanner[] {
  if (choice.enabled.length === 0) {
    if (!choice.allOffConfirmedAt) {
      throw new Error("All scanners are turned off without confirmation.");
    }
    return [];
  }

  const availableById = new Map<string, SkillScanner>();
  for (const scanner of available) {
    availableById.set(scanner.id, scanner);
  }

  const selected: SkillScanner[] = [];
  const seen = new Set<string>();
  for (const id of choice.enabled) {
    if (seen.has(id)) {
      throw new Error(`Duplicate enabled scanner id: ${id}.`);
    }
    seen.add(id);
    const scanner = availableById.get(id);
    if (!scanner) {
      throw new Error(`Enabled scanner is unavailable: ${id}.`);
    }
    selected.push(scanner);
  }
  return selected;
}
