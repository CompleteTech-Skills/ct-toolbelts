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

// Only paste framing survives a session. Never retain a keyboard or its
// callbacks on a long-lived terminal.
type PasteState = { marker: string; prefix: string };
const terminalPastes = new WeakMap<object, PasteState>();

type PendingKey = {
  keyboard: PiIdleReminderScreen;
  buffer: string;
  mixed: boolean;
  timer?: ReturnType<typeof setTimeout>;
};

function createReminderInput(terminal: object) {
  const start = "\x1b[200~";
  const end = "\x1b[201~";
  const escape = "\x1b";
  // CSI-u defaults to no modifiers (1) and a key press (1).
  const csiEscapePress = /^\x1b\[27(?:;1?(?::1)?)?u$/u;
  // Split C0 controls and DEL individually. Escape can start a sequence,
  // and Return must stay standalone to prevent accidental submissions.
  // Recognize CSI (including Linux console function keys) and SS3 keys
  // independently of which ones the screen uses. Restrict CSI endings to
  // keyboard codes so text after a prefix isn't read as a control command.
  const terminalKey =
    /[\x00-\x0c\x0e-\x1a\x1c-\x1f\x7f]|\x1b(?:\[\[[A-E]|\[[0-?]*[A-Z~u^$@]|O[0-?]*[A-Za-z])?/gu;
  const partialKey = /^\x1b(?:\[\[|(?:\[|O)[0-?]*)$/u;

  // Take a copy so even a retained observer or a failed clear from the
  // previous session can no longer change the new session's framing.
  const paste = { marker: start, prefix: "", ...terminalPastes.get(terminal) };
  terminalPastes.set(terminal, paste);
  let pendingKey: PendingKey | undefined;

  function detach() {
    clearTimeout(pendingKey?.timer);
    pendingKey = undefined;
  }

  function handleInput(keyboard: PiIdleReminderScreen | null, data: string) {
    let key = pendingKey?.keyboard === keyboard ? pendingKey : undefined;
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
      const keys: string[] = segment.match(terminalKey) ?? [];
      // Trailing prefixes are buffered separately. A bare Escape here was
      // interrupted. Both it and a CSI-u Escape close before any Return.
      if (
        keys.some((token) => token === escape || csiEscapePress.test(token))
      ) {
        keyboard.handleInput(escape);
        return;
      }
      const onlyKeys = keys.join("") === segment;
      if (suffix) {
        // Reassemble a standalone Return with its possible paste opener on
        // this keyboard only. A confirmed opener will separate them again.
        const holdReturn = segment === "\r";
        pendingKey = {
          keyboard,
          buffer: holdReturn ? segment + suffix : suffix,
          mixed: key?.mixed || (!onlyKeys && !holdReturn),
        };
        if (suffix === escape) {
          pendingKey.timer = setTimeout(() => keyboard.handleInput(escape), 30);
        }
        if (holdReturn) return;
      }
      if (!segment || key?.mixed) return;
      // Never extract a movement or Return from mixed text.
      if (!onlyKeys) {
        keyboard.handleInput(segment);
        return;
      }
      for (const token of keys) {
        // The screen expects CSI for Up and Down in either cursor key mode.
        keyboard.handleInput(token.replace(/^\x1bO([AB])$/u, "\x1b[$1"));
      }
    }

    // Skip paste bodies, including complete pastes between ordinary keys.
    let index;
    while ((index = remaining.indexOf(paste.marker)) >= 0) {
      if (paste.marker === start) forward(remaining.slice(0, index));
      key = undefined;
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

  return { handleInput, detach };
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
  let inputScreen: PiIdleReminderScreen | null = null;
  let handoff: (() => void) | undefined;
  let changing = false;
  const waiting: (() => void)[] = [];
  const settled: (() => void)[] = [];

  async function changeScreen(
    mount: {
      screen: PiIdleReminderScreen;
      cancelled: Promise<void>;
      recheck: () => Promise<boolean>;
    } | null,
  ): Promise<void> {
    const next = mount?.screen ?? null;
    const clearTarget = hostScreen;
    const queued = changing;
    if (queued) await new Promise<void>((resume) => waiting.push(resume));
    changing = true;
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
      const takeInput = () => {
        if (handoff !== takeInput) return;
        handoff = undefined;
        inputScreen = next;
        if (next && active === next) pending = undefined;
      };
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
    // The host may dispose synchronously when it unmounts the screen.
    if (values) void delivery.handleAnswer(values).catch(report);
    void changeScreen(null).catch(report);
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
      const screen: PiIdleReminderScreen = {
        render: (width) => (active === screen ? keyboard.render(width) : []),
        handleInput(data) {
          // Until handoff the host still routes paste delimiters here.
          // Only the active screen can act on the resulting events.
          if (!data) return;
          if (hostScreen === screen) handoff?.();
          if (inputScreen === screen)
            input.handleInput(active === screen ? keyboard : null, data);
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
      await changeScreen({ screen, cancelled, recheck });
    },
  });

  return {
    subscribed: delivery.subscribed,
    ...(!delivery.subscribed && { reason: delivery.reason }),
    /** Observe paste delimiters on Pi's input route between screens. */
    observeTerminalInput(data: string) {
      if (!inputScreen && data) input.handleInput(null, data);
    },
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
