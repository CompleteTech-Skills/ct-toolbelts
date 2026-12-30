import type { ProgramResult } from "./scan-runner.ts";

export type OnlineScanConsent = {
  scanner: string;
  destination: string;
  privateSkills: boolean;
  agreedAt: string;
};
export type OnlineScanItem = {
  kind: "skill" | "tool";
  id: string;
  visibility: "public" | "private" | "unknown";
  files: readonly { path: string; bytes: number }[];
};
export type OnlineScanPlan =
  | {
      status: "ask";
      scanner: string;
      destination: string;
      item: string;
      files: { path: string; bytes: number }[];
      totalBytes: number;
      text: string;
    }
  | { status: "send"; item: string }
  | { status: "not-sent"; item: string; reason: string };
export type OnlineScanner = {
  id: string;
  name: string;
  destination: string;
};

export function agreeToOnlineScans(
  scanner: OnlineScanner,
  o: {
    actor: "user" | "agent" | "skill" | "belt-file";
    privateSkills: boolean;
    now: () => Date;
  },
): OnlineScanConsent {
  if (o.actor !== "user")
    throw new Error("Only the user can agree to online scans.");
  return {
    scanner: scanner.id,
    destination: scanner.destination,
    privateSkills: o.privateSkills,
    agreedAt: o.now().toISOString(),
  };
}

export function planOnlineScan(
  scanner: OnlineScanner,
  item: OnlineScanItem,
  consent: OnlineScanConsent | null,
): OnlineScanPlan {
  if (item.kind === "tool")
    return {
      status: "not-sent",
      item: item.id,
      reason:
        "Tools are not scanned because the scanner could start the MCP servers it finds.",
    };

  if (item.visibility !== "public" && !consent?.privateSkills)
    return {
      status: "not-sent",
      item: item.id,
      reason: `This ${item.visibility} skill was not scanned by ${scanner.name}.`,
    };

  if (
    consent === null ||
    consent.scanner !== scanner.id ||
    consent.destination !== scanner.destination
  ) {
    const files = item.files.map(({ path, bytes }) => ({ path, bytes }));
    const totalBytes = files.reduce((total, file) => total + file.bytes, 0);
    const fileList = files.length
      ? files.map((file) => `- ${file.path}: ${file.bytes} bytes`).join("\n")
      : "- (no files listed)";
    return {
      status: "ask",
      scanner: scanner.name,
      destination: scanner.destination,
      item: item.id,
      files,
      totalBytes,
      text: `Send skill ${item.id} to ${scanner.name} at ${scanner.destination}?\nFiles (${totalBytes} bytes total):\n${fileList}`,
    };
  }

  return { status: "send", item: item.id };
}

export async function runOnlineScan<T>(
  plan: OnlineScanPlan,
  send: () => Promise<T>,
): Promise<{ sent: true; value: T } | { sent: false; reason: string }> {
  if (plan.status === "not-sent") return { sent: false, reason: plan.reason };
  if (plan.status === "ask")
    return { sent: false, reason: "Consent is required before scanning." };
  try {
    return { sent: true, value: await send() };
  } catch {
    return { sent: false, reason: "Online scan could not be completed." };
  }
}

export function onlineScanProblem(
  result: ProgramResult,
): { kind: "limit-reached"; pause: true; message: string } | null {
  if (!/daily usage limit reached/i.test(`${result.stdout}\n${result.stderr}`))
    return null;
  return {
    kind: "limit-reached",
    pause: true,
    message:
      "This item is paused until the scanner's daily limit resets or the user picks another scanner.",
  };
}
