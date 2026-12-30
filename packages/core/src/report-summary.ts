export type SummaryCase = {
  id: string;
  belt: string;
  version: string;
  onHold: boolean;
  evidence: readonly string[];
  actions: readonly { at: string; text: string }[];
  draftReply: string;
  openedAt: string;
  decision: CaseDecision | null;
};

export type CaseDecision = {
  choice: "release" | "remove" | "ask-for-more";
  by: string;
  at: string;
};

const choices = ["release", "remove", "ask-for-more"] as const;
type Choice = (typeof choices)[number];

function cleanLines(value: string): string[] {
  return value
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .map((line) => line.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, " "));
}

function indented(value: string): string {
  return cleanLines(value)
    .map((line) => `  ${line}`)
    .join("\n");
}

/** Render a plain text case summary with all supplied text kept below its label. */
export function renderCaseSummary(c: SummaryCase): string {
  const evidence = c.evidence.length
    ? c.evidence.map(indented).join("\n")
    : "  No evidence";
  const actions = c.actions.length
    ? c.actions
        .map((action) => indented(`${action.at}: ${action.text}`))
        .join("\n")
    : "  No actions";
  const decision = c.decision
    ? `${indented(c.decision.choice)}\n${indented(`By: ${c.decision.by}`)}\n${indented(`At: ${c.decision.at}`)}`
    : "  None";

  return [
    `Case:\n${indented(c.id)}`,
    `Belt:\n${indented(c.belt)}`,
    `Version:\n${indented(c.version)}`,
    `Hold: ${c.onHold ? "on" : "off"}`,
    `Opened:\n${indented(c.openedAt)}`,
    `Evidence:\n${evidence}`,
    `Agent actions:\n${actions}`,
    `Draft, not sent:\n${indented(c.draftReply)}`,
    `Decision:\n${decision}`,
    `Choices:\n${choices.map((choice) => `  ${choice}`).join("\n")}`,
  ].join("\n");
}

/** Record a maintainer's choice without taking any action on the belt or report. */
export async function decideCase(
  c: SummaryCase,
  request: { choice: unknown; login: string },
  o: { isMaintainer(login: string): Promise<boolean>; now: Date },
): Promise<
  | { status: "decided"; case: SummaryCase }
  | { status: "refused" | "already-decided" }
> {
  if (c.decision?.choice === "release" || c.decision?.choice === "remove") {
    return { status: "already-decided" };
  }
  if (!choices.some((choice) => choice === request.choice)) {
    return { status: "refused" };
  }
  try {
    if ((await o.isMaintainer(request.login)) !== true) {
      return { status: "refused" };
    }
  } catch {
    return { status: "refused" };
  }

  const choice = request.choice as Choice;
  const decision: CaseDecision = {
    choice,
    by: request.login,
    at: o.now.toISOString(),
  };
  return { status: "decided", case: { ...c, decision } };
}

/** Build one oldest-first reminder for all cases without a final decision. */
export function reminderDue(
  cases: readonly SummaryCase[],
  o: { lastReminderAt: string | null; intervalMs: number; now: Date },
): { text: string; caseIds: string[] } | null {
  if (!Number.isFinite(o.intervalMs) || o.intervalMs <= 0) {
    throw new TypeError("intervalMs must be positive");
  }
  const now = o.now.getTime();
  if (!Number.isFinite(now)) return null;
  if (o.lastReminderAt !== null) {
    const last = Date.parse(o.lastReminderAt);
    if (!Number.isFinite(last) || now - last < o.intervalMs) return null;
  }

  const open = cases
    .filter(
      (c) =>
        c.decision?.choice !== "release" && c.decision?.choice !== "remove",
    )
    .map((c, index) => ({ c, index, opened: Date.parse(c.openedAt) }))
    .sort((a, b) => {
      const aTime = Number.isFinite(a.opened)
        ? a.opened
        : Number.POSITIVE_INFINITY;
      const bTime = Number.isFinite(b.opened)
        ? b.opened
        : Number.POSITIVE_INFINITY;
      return aTime - bTime || a.index - b.index;
    });
  if (open.length === 0) return null;

  const caseIds = open.map(({ c }) => c.id);
  return {
    text: `Unanswered cases need review:\n${caseIds.map((id) => indented(id)).join("\n")}\nHeld belts stay on hold. Silence never decides.`,
    caseIds,
  };
}
