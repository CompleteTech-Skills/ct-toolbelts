import type { ActionValues } from "../../../picker/src/picker-view.ts";
import {
  startReminderIdleDelivery,
  type ReminderIdleDeliveryOptions,
} from "../../../picker/src/reminder-idle-delivery.ts";
import {
  repoPage,
  type ReminderMessage,
} from "../../../picker/src/star-reminder-view.ts";
import { createScreen, type ScreenView } from "./screen.ts";

export type PiIdleReminderScreen = Pick<
  ReturnType<typeof createScreen>,
  "render" | "handleInput"
>;

export type PiIdleReminderOptions = Omit<
  ReminderIdleDeliveryOptions,
  "show" | "cancelQueuedDisplay"
> & {
  /**
   * Reuse one object per terminal input stream across sessions. This defaults
   * to onScreenChange, so supply it if that callback changes or is shared.
   */
  terminal?: object;
  /**
   * Mount in the Pi terminal only. A null screen dismisses the reminder.
   * If routing switches before an async mount or clear finishes, call
   * takeInput at the switch. First input to a screen also signals handoff.
   * If a clear fails, call its takeInput when Pi regains input. It can
   * only release the screen that owned input when the clear started.
   * While Pi owns input, pass chunks to observeTerminalInput, switching to
   * the new controller when the next session starts.
   */
  onScreenChange(
    screen: PiIdleReminderScreen | null,
    takeInput: () => void,
  ): void | Promise<void>;
  openDestination(url: string): void | Promise<void>;
};

function reminderView(title: string, message: ReminderMessage): ScreenView {
  return {
    title,
    query: "",
    notices: [message.text],
    rows: [
      {
        id: "repository",
        text: message.repo,
        detail: "Opens separately on GitHub",
        selected: false,
      },
    ],
    actions: [
      { id: "star", label: title, enabled: true, confirm: false },
      { id: "not-now", label: "Not now", enabled: true, confirm: false },
      {
        id: "never",
        label: "Don't ask again",
        enabled: true,
        confirm: false,
      },
    ],
  };
}

// Route tokens keep the terminal from retaining keyboards or their callbacks.
type PasteState = {
  marker: string;
  prefix: string;
  observer: symbol;
  screen?: symbol;
};
const terminalPastes = new WeakMap<object, PasteState>();

type PendingKey = {
  keyboard: PiIdleReminderScreen;
  buffer: string;
  timer?: ReturnType<typeof setTimeout>;
};

function screenKey(token: string): string {
  // Accept only presses (event 1 or omitted). The modifier field encodes
  // one plus a bit mask. Caps Lock and Num Lock do not make a shortcut.
  const press = /^\x1b(\[|O)(\d*)(?:;(\d*)(?::1)?)?([ABZu])$/u.exec(token);
  if (!press) return token;
  const [, prefix, code, modifier, ending] = press;
  const flags = Number(modifier || 1) - 1;
  const locks = flags & (64 | 128);
  const shift = flags === locks + 1;
  if (flags !== locks && !shift) return token;

  const defaultCode = code === "" || code === "1";
  if (prefix === "[" && ending === "Z" && defaultCode) return "\x1b[Z";
  if (prefix === "[" && ending === "u" && code === "9") {
    return shift ? "\x1b[Z" : "\t";
  }
  if (shift) return token;

  if (ending === "A" || ending === "B") {
    // Both cursor key modes can report an explicit default parameter.
    return defaultCode ? `\x1b[${ending}` : token;
  }
  if (prefix === "[" && ending === "u") {
    if (code === "27") return "\x1b";
    if (code === "13") return "\r";
  }
  return token;
}

function matchingEnterRelease(press: string, release: string): boolean {
  // The first token already decoded to Return. Its modifier defaults to 1.
  const up = /^\x1b\[13;(\d*):3u$/u.exec(release);
  if (!up) return false;
  const down = /;(\d*)/u.exec(press);
  return Number(up[1] || 1) === Number(down?.[1] || 1);
}

function createReminderInput(terminal: object) {
  const start = "\x1b[200~";
  const end = "\x1b[201~";
  const escape = "\x1b";
  // Split C0 controls, Space and DEL individually, except for Escape in
  // CSI and SS3 keys. Include Linux function keys and rxvt shifted cursors.
  // Keep rxvt's lowercase endings separate from numeric paste prefixes so
  // ordinary text interrupting a paste marker still dismisses the screen.
  const terminalKey =
    /[\x00-\x1a\x1c-\x20\x7f]|\x1b(?:\[\[[A-E]|\[[a-e]|\[[0-?]*[A-Z~u^$@]|O[0-?]*[A-Za-z])?/gu;
  const partialKey = /^\x1b(?:\[\[|(?:\[|O)[0-?]*)$/u;

  // Pi switches observers at session start. A screen still receiving input
  // after a failed clear keeps framing pastes until the host switches routes.
  const observer = Symbol();
  const paste: PasteState = terminalPastes.get(terminal) ?? {
    marker: start,
    prefix: "",
    observer,
  };
  paste.observer = observer;
  terminalPastes.set(terminal, paste);
  let pendingKey: PendingKey | undefined;

  function detach() {
    clearTimeout(pendingKey?.timer);
    pendingKey = undefined;
  }

  function handleInput(
    route: symbol,
    keyboard: PiIdleReminderScreen | null,
    data: string,
  ) {
    if (route !== (paste.screen ?? paste.observer) || !data) return;
    const key = pendingKey?.keyboard === keyboard ? pendingKey : undefined;
    detach();
    let remaining = (key?.buffer ?? paste.prefix) + data;
    if (
      !key &&
      paste.prefix &&
      paste.marker === start &&
      !remaining.startsWith(start)
    ) {
      // Across keyboards only a possible paste opener can continue.
      if (start.startsWith(remaining)) {
        paste.prefix = remaining;
        return;
      }
      remaining = data;
    }
    paste.prefix = "";

    function forward(segment: string, suffix = "") {
      if (!keyboard) return;
      const tokens: string[] = segment.match(terminalKey) ?? [];
      const keys = tokens.map(screenKey);
      // Trailing prefixes are buffered separately. A bare Escape here was
      // interrupted. Both it and a CSI-u Escape close before any Return.
      if (keys.includes(escape)) {
        keyboard.handleInput(escape);
        return;
      }
      if (suffix) {
        // The partial key could be Enter, a release or a paste opener.
        // Keep the entire segment on this keyboard until we know which.
        pendingKey = { keyboard, buffer: segment + suffix };
        if (suffix === escape) {
          pendingKey.timer = setTimeout(() => keyboard.handleInput(escape), 30);
        }
        return;
      }
      // Never extract a movement or Return from mixed text.
      if (tokens.join("") !== segment) {
        keyboard.handleInput(segment);
        return;
      }
      if (keys.includes("\r")) {
        const singlePress =
          keys[0] === "\r" &&
          (tokens.length === 1 ||
            (tokens.length === 2 &&
              matchingEnterRelease(tokens[0], tokens[1])));
        if (singlePress) keyboard.handleInput("\r");
        return;
      }
      for (const token of keys) keyboard.handleInput(token);
    }

    // Skip paste bodies, including complete pastes between ordinary keys.
    let index;
    while ((index = remaining.indexOf(paste.marker)) >= 0) {
      if (paste.marker === start) forward(remaining.slice(0, index));
      remaining = remaining.slice(index + paste.marker.length);
      paste.marker = paste.marker === start ? end : start;
    }

    const lastEscape = remaining.lastIndexOf(escape);
    const suffix = lastEscape < 0 ? "" : remaining.slice(lastEscape);
    if (paste.marker.startsWith(suffix)) paste.prefix = suffix;
    if (paste.marker === end || !keyboard) return;
    if (paste.prefix || partialKey.test(suffix)) {
      forward(remaining.slice(0, lastEscape), suffix);
    } else {
      forward(remaining);
    }
  }

  return {
    handleInput,
    detach,
    takeInput(route: symbol) {
      paste.screen = route;
    },
    clearHandoff() {
      // Recovery can outlive both the clear and this session. Only release
      // the captured route, even if another mount is already in progress.
      const previous = paste.screen;
      return () => {
        if (paste.screen === previous) paste.screen = undefined;
      };
    },
    observeTerminalInput(data: string) {
      handleInput(observer, null, data);
    },
  };
}

/** The host signals work resumption with markWorkStarted and disposes on exit. */
export function startPiIdleReminderActions(options: PiIdleReminderOptions) {
  const {
    onScreenChange,
    openDestination,
    getMessage,
    onError,
    isAgentWorking,
  } = options;
  const input = createReminderInput(options.terminal ?? onScreenChange);
  let active: PiIdleReminderScreen | null = null;
  let pending: { message: ReminderMessage; cancel(): void } | undefined;

  function report(error: unknown): void {
    try {
      onError?.(error);
    } catch {
      // An optional reminder must not interrupt the session.
    }
  }

  // Invalidate input immediately, but give the host only one change at a time.
  let hostScreen: PiIdleReminderScreen | null = null;
  let handoff: (() => void) | undefined;
  let changing = false;
  const waiting: (() => void)[] = [];
  const settled: (() => void)[] = [];

  async function changeScreen(
    mount: {
      screen: PiIdleReminderScreen;
      route: symbol;
      cancelled: Promise<void>;
      recheck: () => Promise<boolean>;
    } | null,
    answer?: ActionValues,
  ): Promise<void> {
    const next = mount?.screen ?? null;
    const clearTarget = hostScreen;
    const queued = changing
      ? new Promise<void>((resume) => waiting.push(resume))
      : undefined;
    changing = true;
    // The answer callback can wait for this clear. Dispatch immediately
    // after reserving it, before the host can dispose during unmount.
    if (answer) void delivery.handleAnswer(answer).catch(report);
    if (queued) await queued;
    try {
      // A queued replacement can be active before it owns input. Clear the
      // retired host screen before the replacement waits on eligibility.
      if (next === hostScreen) return;
      if (mount ? next !== active : hostScreen !== clearTarget) return;
      if (queued && mount) {
        // Only eligibility is interruptible. The host still owns the terminal
        // until its actual mount or clear callback settles.
        const eligible = await Promise.race([mount.recheck(), mount.cancelled]);
        if (next !== active) return;
        if (!eligible || (isAgentWorking && isAgentWorking() !== false)) {
          dismiss();
          return;
        }
      }
      // Keep the old input route through a pending or failed host change.
      // Only a handoff to the still-active mount ends its cancellation window.
      hostScreen = next;
      const takeInput = mount
        ? () => {
            if (handoff !== takeInput) return;
            handoff = undefined;
            input.takeInput(mount.route);
            if (active === next) pending = undefined;
          }
        : input.clearHandoff();
      handoff = takeInput;
      const update = onScreenChange(next, takeInput);
      if (update) await update;
      takeInput();
    } catch (error) {
      // Queue cleanup before releasing anyone waiting for the terminal.
      if (next && next === active) dismiss();
      throw error;
    } finally {
      handoff = undefined;
      const resume = waiting.shift();
      if (resume) resume();
      else {
        changing = false;
        for (const resolve of settled.splice(0)) resolve();
      }
    }
  }

  function retire(): void {
    active = null;
    input.detach();
    pending?.cancel();
    pending = undefined;
  }

  function dismiss(values?: ActionValues): void {
    if (!active) return;
    retire();
    void changeScreen(null, values).catch(report);
  }

  const delivery = startReminderIdleDelivery({
    ...options,
    cancelQueuedDisplay() {
      const queued = pending?.message;
      if (queued) dismiss();
      return queued;
    },
    async getMessage() {
      // Keep the destination and both answers bound to the same snapshot.
      const message = await getMessage();
      return message && { ...message };
    },
    async show(view, message, cancelBeforeDisplay, recheck) {
      const destination = repoPage(message.repo);
      let opening = false;
      async function open(): Promise<void> {
        if (opening) return;
        opening = true;
        try {
          await openDestination(destination);
        } catch (error) {
          report(error);
        } finally {
          opening = false;
        }
      }

      const keyboard = createScreen(
        reminderView(view.title, message),
        (event) => {
          // A retired keyboard may still receive input or a delayed Escape.
          if (active !== screen) return;
          if (event.type === "close") {
            dismiss();
          } else if (event.type === "action") {
            if (event.actionId === "star") {
              void open();
            } else {
              dismiss({ message: [message.id], answer: [event.actionId] });
            }
          }
        },
      );

      // A host may retain an old screen across dismissal or replacement.
      const route = Symbol();
      const screen: PiIdleReminderScreen = {
        render: (width) => (active === screen ? keyboard.render(width) : []),
        handleInput(data) {
          // Until handoff the host still routes paste delimiters here.
          // Only the active screen can act on the resulting events.
          if (!data) return;
          if (hostScreen === screen) handoff?.();
          input.handleInput(route, active === screen ? keyboard : null, data);
        },
      };
      // Direct replacements can switch in one step. When another host
      // change is pending, return input to Pi for the queued recheck.
      if (changing) dismiss();
      else retire();
      active = screen;
      const cancelled = new Promise<void>((resolve) => {
        pending = {
          message,
          cancel() {
            cancelBeforeDisplay();
            resolve();
          },
        };
      });
      await changeScreen({ screen, route, cancelled, recheck });
    },
  });

  return {
    subscribed: delivery.subscribed,
    ...(!delivery.subscribed && { reason: delivery.reason }),
    /** Observe paste delimiters on Pi's input route between screens. */
    observeTerminalInput: input.observeTerminalInput,
    /** Signal changes to either presence or the opt-out preference. */
    invalidateEligibility: delivery.invalidateEligibility,
    markWorkStarted() {
      delivery.markWorkStarted();
      dismiss();
    },
    /** Safe to await inside onScreenChange, even during dismissal. */
    dispose() {
      const disposed = delivery.dispose();
      dismiss();
      return disposed;
    },
    /** After dispose(), await this outside onScreenChange before reusing the terminal. */
    waitForScreenUpdates(): Promise<void> {
      if (!changing) return Promise.resolve();
      return new Promise((resolve) => settled.push(resolve));
    },
  };
}
