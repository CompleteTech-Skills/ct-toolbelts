export const serverInstructions: string =
  "Find and load skills, tools and belts. Search when a tool is missing or the user may have a local way of working, not for everyday requests.";

export const searchDescription: string =
  "Search when a tool is missing, and before writing something the user or team may have their own way of doing, such as a house style or release notes. Do not search for everyday requests that need nothing. Results show a fitting belt first with single items beside it. A filter can hide a match, so leave it out when unsure.";

export const loadDescription: string =
  "Load an item by a name returned by search. A load may wait for the user.";

export const projectHint =
  "When you lack a tool or know-how for a job, search the ct-toolbelts MCP server first.";

function lastLineEnding(text: string): "\r\n" | "\n" | "\r" {
  for (let i = text.length - 1; i >= 0; i -= 1) {
    const ch = text[i];
    if (ch === "\n") {
      return i > 0 && text[i - 1] === "\r" ? "\r\n" : "\n";
    }
    if (ch === "\r") {
      return "\r";
    }
  }
  return "\n";
}

export function planProjectHint(
  current: string | null,
): { status: "present" } | { status: "offer"; line: string; result: string } {
  if (current !== null) {
    const withoutBom = current.startsWith("\uFEFF")
      ? current.slice(1)
      : current;
    if (
      withoutBom.split(/\r\n|\r|\n/).some((line) => line.trim() === projectHint)
    ) {
      return { status: "present" };
    }
  }

  const newline = current === null ? "\n" : lastLineEnding(current);
  let result: string;
  if (current === null || current === "") {
    result = `${current ?? ""}${projectHint}${newline}`;
  } else if (current.endsWith("\n") || current.endsWith("\r")) {
    result = `${current}${projectHint}${newline}`;
  } else {
    result = `${current}${newline}${projectHint}${newline}`;
  }

  return { status: "offer", line: projectHint, result };
}

export async function applyProjectHint(o: {
  answer: unknown;
  plan: ReturnType<typeof planProjectHint>;
  current: string | null;
  read(): Promise<string | null>;
  write(text: string): Promise<void>;
}): Promise<"written" | "not-written" | "changed"> {
  if (o.plan.status !== "offer" || o.answer !== "yes") {
    return "not-written";
  }

  const latest = await o.read();
  if (latest !== o.current) {
    return "changed";
  }

  await o.write(o.plan.result);
  return "written";
}
