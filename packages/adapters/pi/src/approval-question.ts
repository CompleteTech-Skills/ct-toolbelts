export type PiAsk = {
  mode: string;
  confirm(title: string, message: string): Promise<unknown>;
};

export type PiQuestion =
  | { kind: "load"; name: string; version: string; items: readonly string[] }
  | {
      kind: "tool";
      server: string;
      tool: string;
      args: Record<string, unknown>;
      readOnlyLabel: boolean;
    };

export type PiAnswer = {
  answer: "approved" | "declined" | "waiting";
  reason: string;
};

const waiting = (reason: string): PiAnswer => ({ answer: "waiting", reason });
const cleanName = (value: string): string =>
  value
    .replace(/[\p{Cc}\p{Cf}\u202a-\u202e\u2066-\u2069]/giu, " ")
    .replace(/ {2,}/gu, " ")
    .trim();
const escapeFormatCharacters = (value: string): string =>
  value.replace(/[\p{Cf}\u007f-\u009f]/gu, (character) => {
    let escaped = "";
    for (let i = 0; i < character.length; i++) {
      escaped += `\\u${character.charCodeAt(i).toString(16).padStart(4, "0")}`;
    }
    return escaped;
  });

export function questionText(question: PiQuestion): {
  title: string;
  message: string;
} {
  if (question.kind === "load") {
    const title = `Load ${cleanName(question.name)} (${cleanName(question.version)})?`;
    const items = question.items
      .map((item) => `- ${cleanName(item)}`)
      .join("\n");
    return {
      title,
      message: `Tool Belts wants to load these items:\n${items}`,
    };
  }

  const server = cleanName(question.server);
  const tool = cleanName(question.tool);
  const title = `Approve ${server} / ${tool}?`;
  const rawSerialized = JSON.stringify(question.args, null, 2);
  if (rawSerialized === undefined) {
    throw new TypeError("Tool input cannot be written as JSON.");
  }
  const serialized = escapeFormatCharacters(rawSerialized);
  const shown = serialized.slice(0, 4000);
  const hidden = serialized.length - shown.length;
  const readOnly = question.readOnlyLabel
    ? "The server says this only reads. Tool Belts has not checked that.\n\n"
    : "";
  const hiddenNote = hidden > 0 ? `\n\n${hidden} characters hidden.` : "";
  return {
    title,
    message: `${readOnly}Server: ${server}\nTool: ${tool}\nInput:\n${shown}${hiddenNote}`,
  };
}

export async function askInPi(
  ask: PiAsk,
  question: PiQuestion,
  signal?: AbortSignal,
): Promise<PiAnswer> {
  if (ask.mode !== "tui" && ask.mode !== "rpc") {
    return waiting("Pi cannot ask in this mode.");
  }
  if (signal?.aborted) return waiting("The question was cancelled.");

  let text: { title: string; message: string };
  try {
    text = questionText(question);
  } catch {
    return waiting("The question could not be shown.");
  }

  if (!signal) {
    try {
      const response = await ask.confirm(text.title, text.message);
      if (response === true)
        return {
          answer: "approved",
          reason: "The person approved this question.",
        };
      if (response === false)
        return {
          answer: "declined",
          reason: "The person declined this question.",
        };
      return waiting("No clear answer was given.");
    } catch {
      return waiting("Pi could not get an answer.");
    }
  }

  return new Promise<PiAnswer>((resolve) => {
    let settled = false;
    const finish = (result: PiAnswer) => {
      if (settled) return;
      settled = true;
      signal.removeEventListener("abort", onAbort);
      resolve(result);
    };
    const onAbort = () => finish(waiting("The question was cancelled."));
    signal.addEventListener("abort", onAbort, { once: true });
    if (signal.aborted) {
      onAbort();
      return;
    }

    Promise.resolve()
      .then(() => {
        if (settled || signal.aborted) {
          onAbort();
          return undefined;
        }
        return ask.confirm(text.title, text.message);
      })
      .then((response) => {
        if (response === true) {
          finish({
            answer: "approved",
            reason: "The person approved this question.",
          });
        } else if (response === false) {
          finish({
            answer: "declined",
            reason: "The person declined this question.",
          });
        } else {
          finish(waiting("No clear answer was given."));
        }
      })
      .catch(() => finish(waiting("Pi could not get an answer.")));
  });
}
