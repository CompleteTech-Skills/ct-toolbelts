import assert from "node:assert/strict";
import test from "node:test";
import { setImmediate as tick } from "node:timers/promises";
import { startReminderIdleDelivery } from "../packages/picker/src/reminder-idle-delivery.ts";
import { startPiIdleReminderActions } from "../packages/adapters/pi/src/pi-idle-reminder-actions.ts";

const reminder = {
  id: "reminder-1",
  text: "If this helped, consider starring the repository.",
  repo: "Example-Team/sample.tools",
};
const down = "\x1b[B";
const enter = "\r";
const escape = "\x1b";

function keys(screen, ...data) {
  for (const key of data) screen.handleInput(key);
}

// Exercise every way the terminal can group a short sequence of bytes.
function* chunkings(sequence) {
  if (!sequence) yield [];
  for (let i = 1; i <= sequence.length; i++) {
    for (const rest of chunkings(sequence.slice(i))) {
      yield [sequence.slice(0, i), ...rest];
    }
  }
}

function setup(t, overrides = {}, start = startPiIdleReminderActions) {
  const listeners = new Set();
  const screens = [];
  const actions = [];
  const errors = [];
  const state = {
    message: { ...reminder },
    presence: "present",
    busy: false,
    off: false,
  };
  const controller = start({
    adapter: {
      agent: "pi",
      rounds: {
        supported: true,
        use(listener) {
          listeners.add(listener);
          return () => listeners.delete(listener);
        },
      },
      presence: { supported: true, use: async () => state.presence },
      openPicker: { supported: true, use: () => actions.push("picker") },
      contextSize: { supported: true, use: () => actions.push("context") },
    },
    sessionId: "session",
    getMessage: () => state.message,
    isAgentWorking: () => state.busy,
    isTurnedOff: () => state.off,
    onScreenChange(screen) {
      screens.push(screen);
    },
    openDestination(url) {
      actions.push(["open", url]);
    },
    onNotNow(message) {
      actions.push(["not-now", message]);
    },
    onNever(message) {
      actions.push(["never", message]);
    },
    onError(error) {
      errors.push(error);
    },
    ...overrides,
  });
  t.after(() => controller.dispose());
  function round(sessionId = "session") {
    for (const listener of listeners) listener({ sessionId });
    return tick();
  }
  return { state, controller, round, listeners, screens, actions, errors };
}

test("only the next idle round with a person present delivers, once", async (t) => {
  const { state, controller, round, screens, actions, errors } = setup(t);
  assert.equal(controller.subscribed, true);
  await round("another-session");
  state.busy = true;
  controller.markWorkStarted();
  await round();
  state.busy = false;
  state.presence = "absent";
  await round();
  state.presence = "unknown";
  await round();
  state.presence = "present";
  state.off = true;
  await round();
  state.off = false;
  state.message.repo = "invalid";
  await round();
  state.message = { ...reminder };
  assert.deepEqual(screens, []);

  await Promise.all([round(), round()]);
  await round();
  assert.equal(screens.length, 1);
  assert.deepEqual(actions, []);
  assert.deepEqual(errors, []);
});

test("Star uses the full displayed destination, even after wrapping and source changes", async (t) => {
  const { state, round, screens, actions } = setup(t);
  const repo = `Team-${"a".repeat(30)}/Tools-${"b".repeat(75)}`;
  state.message.repo = repo;
  await round();
  const [screen] = screens;
  state.message.repo = "other/tools";
  const lines = screen.render(14);
  assert.ok(lines.every((line) => line.length <= 14));
  const text = lines.join("");
  assert.ok(text.includes(repo));
  assert.ok(text.includes(reminder.text));
  assert.ok(!text.includes(reminder.id));
  for (const label of ["Star on GitHub", "Not now", "Don't ask again"]) {
    assert.ok(screen.render(160).some((line) => line.trim() === label));
  }
  keys(screen, "other/tools", enter, "\t", " ", "\t", "paste\r");
  assert.deepEqual(actions, []);
  keys(screen, enter);
  await tick();
  assert.deepEqual(actions, [["open", `https://github.com/${repo}`]]);
});

for (const [answer, arrows] of [
  ["not-now", [down]],
  ["never", [down, down]],
]) {
  test(`${answer} answers only the displayed message once`, async (t) => {
    const { state, round, screens, actions } = setup(t);
    await round();
    const [screen] = screens;
    state.message.id = "different";
    keys(screen, "\t", "\t", ...arrows, enter, enter, escape);
    await tick();
    assert.deepEqual(actions, [[answer, reminder]]);
    assert.deepEqual(screens, [screen, null]);
    assert.deepEqual(screen.render(80), []);
  });
}

test("split bracketed pastes cannot open a link or answer the reminder", async (t) => {
  const { round, screens, actions } = setup(t);
  await round();
  const [screen] = screens;
  keys(screen, "\t", "\t");
  for (const move of [[], [down], [down]]) {
    keys(screen, ...move, "\x1b[200~", enter, "\x1b[201~");
    keys(screen, escape, "[20", "0~", escape, enter, "\x1b[20", "1~");
    assert.deepEqual(actions, []);
    assert.deepEqual(screens, [screen]);
  }
  keys(screen, enter);
  await tick();
  assert.deepEqual(actions, [["never", reminder]]);
  assert.deepEqual(screens, [screen, null]);
});

for (const [split, before, after] of [
  ["inside text", "\x1b[200~text", ""],
  ["inside the start marker", "\x1b[20", "0~text"],
  ["after Escape", "\x1b", "[200~text"],
]) {
  test(`a replacement discards a paste split ${split}`, async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const { state, round, screens, actions } = setup(t);
    await round();
    keys(screens[0], before);
    state.message = { ...reminder, id: "next", repo: "Other/Project" };
    await round();
    const second = screens[1];
    t.mock.timers.tick(50);
    keys(second, after, "\t", "\t", enter, down, down, enter, "\x1b[20");
    assert.deepEqual(actions, []);
    assert.equal(screens.length, 2);
    keys(second, "1~\t", "\t", enter);
    assert.deepEqual(actions, [["open", "https://github.com/Other/Project"]]);
  });
}

for (const [delay, phase] of [
  [1, "while its replacement waits"],
  [2, "during the second mount"],
]) {
  for (const delimiter of ["opener", "closer"]) {
    test(`a paste ${delimiter} reaches the host screen ${phase}`, async (t) => {
      const mount = Promise.withResolvers();
      let visible;
      const { state, round, screens, actions, controller } = setup(t, {
        async onScreenChange(screen) {
          screens.push(screen);
          if (delay === 2 && screens.length === 2) await mount.promise;
          visible = screen;
          if (delay === 1 && screens.length === 1) await mount.promise;
        },
      });
      await round();
      const first = visible;
      keys(first, "\t", "\t", down, down);
      if (delimiter === "closer") keys(first, "\x1b[200~");
      state.message = { ...reminder, id: "next" };
      await round();
      assert.equal(screens.length, delay);
      assert.equal(visible, first);
      if (delimiter === "opener") keys(visible, enter, "\x1b[200~");
      else keys(visible, "\x1b[201~", enter);
      assert.deepEqual(actions, []);

      mount.resolve();
      await controller.waitForScreenUpdates();
      if (delay === 1) assert.deepEqual(screens, [first, null, visible]);
      else assert.deepEqual(screens, [first, visible]);
      if (delimiter === "opener") {
        keys(visible, "\t", "\t", down, down, enter, "\x1b[201~");
        assert.deepEqual(actions, []);
      }
      keys(first, "\x1b[200~");
      keys(visible, "\t", "\t", down, enter);
      assert.deepEqual(actions, [["not-now", state.message]]);
    });
  }
}

for (const signal of ["explicit handoff", "first input"]) {
  test(`${signal} switches routing before the replacement mount finishes`, async (t) => {
    const mount = Promise.withResolvers();
    const { state, round, screens, actions } = setup(t, {
      onScreenChange(screen, takeInput) {
        screens.push(screen);
        if (screens.length === 2) {
          if (signal === "explicit handoff") takeInput();
          return mount.promise;
        }
      },
    });
    await round();
    state.message = { ...reminder, id: "next" };
    await round();
    if (signal === "first input") keys(screens[1], "\t");
    keys(screens[0], "\x1b[200~");
    if (signal === "explicit handoff") keys(screens[1], "\t");
    keys(screens[1], "\t", down, enter);
    mount.resolve();
    assert.deepEqual(actions, [["not-now", state.message]]);
  });
}

for (const [phase, before, rest, after] of [
  ["body", "\x1b[200~text", "\x1b[201~", ""],
  ["opener", "\x1b[20", "0~text\x1b[201~", "0~text"],
  ["closer", "\x1b[200~text\x1b[201", "~", ""],
]) {
  test(`Pi can finish a paste split in the ${phase} while it owns input`, async (t) => {
    const { state, controller, round, screens, actions } = setup(t);
    await round();
    keys(screens[0], before);
    controller.markWorkStarted();
    await controller.waitForScreenUpdates();
    assert.equal(screens[1], null);

    controller.observeTerminalInput(rest);
    state.message = { ...reminder, id: "next" };
    await round();
    keys(screens[2], after, "\t", "\t", down, enter);
    assert.deepEqual(actions, [["not-now", state.message]]);
    assert.equal(screens[3], null);
  });
}

test("a paste can span the old screen, Pi and the next idle round", async (t) => {
  const { state, controller, round, screens, actions } = setup(t);
  await round();
  keys(screens[0], "\x1b[20");
  controller.markWorkStarted();
  await controller.waitForScreenUpdates();
  controller.observeTerminalInput("0~text");
  state.message = { ...reminder, id: "next" };
  await round();
  const next = screens[2];
  keys(next, "\t", "\t", enter, "\x1b[201~");
  assert.deepEqual(actions, []);
  keys(next, "\t", "\t", down, enter);
  assert.deepEqual(actions, [["not-now", state.message]]);
});

test("a split paste end survives a second replacement", async (t) => {
  const { state, round, screens, actions } = setup(t);
  await round();
  keys(screens[0], "\x1b[200~text");
  state.message = { ...reminder, id: "second" };
  await round();
  keys(screens[1], "\t", "\t", enter, "\x1b[201");
  state.message = { ...reminder, id: "third" };
  await round();
  keys(screens[2], "~\t", "\t", down, enter);
  assert.deepEqual(actions, [["not-now", state.message]]);
});

test("CSI-u Escape dismisses without answering at every input boundary", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  for (const chunks of [
    ...chunkings("\x1b[27u"),
    ["\x1b[27;1u"],
    ["\x1b[27;", "1:1u"],
    ["\x1b[27u" + enter],
  ]) {
    const { round, screens, actions } = setup(t);
    await round();
    const [screen] = screens;
    keys(screen, "\t\t", down, down);
    assert.ok(screen.render(80).includes("> Don't ask again"));
    keys(screen, ...chunks);
    t.mock.timers.tick(50);
    keys(screen, enter);
    assert.deepEqual(actions, [], JSON.stringify(chunks));
    assert.deepEqual(screens, [screen, null], JSON.stringify(chunks));
  }
});

for (const [lock, modifiers] of [
  ["Caps Lock", 65],
  ["Num Lock", 129],
  ["both locks", 193],
]) {
  test(`CSI-u Escape with ${lock} dismisses without answering at every split`, async (t) => {
    for (const event of ["", ":1"]) {
      const sequence = `\x1b[27;${modifiers}${event}u`;
      for (let split = 0; split < sequence.length; split++) {
        const { round, screens, actions } = setup(t);
        await round();
        const [screen] = screens;
        keys(screen, "\t\t", down, down);
        assert.ok(screen.render(80).includes("> Don't ask again"));
        keys(screen, sequence.slice(0, split), sequence.slice(split), enter);
        assert.deepEqual(actions, [], `split at ${split}`);
        assert.deepEqual(screens, [screen, null]);
      }
    }
  });
}

test("pasted, modified, repeated and released CSI-u keys cannot dismiss a reminder", async (t) => {
  const { round, screens, actions } = setup(t);
  await round();
  const [screen] = screens;
  keys(screen, "\t\t", down);
  keys(screen, "\x1b[200~\x1b[2", "7u\r\x1b[201~");
  keys(screen, "\x1b[27;5u", "\x1b[27;1:2u", "\x1b[27;1:", "3u");
  assert.deepEqual(screens, [screen]);
  assert.deepEqual(actions, []);
  keys(screen, enter);
  assert.deepEqual(actions, [["not-now", reminder]]);
});

for (const [kind, prefix, key] of [
  ["typing", "typed", enter],
  ["a paste", "\x1b[200~text\x1b[201~", enter],
  ["a paste followed by a non-marker", "\x1b[200~text\x1b[201~", "[text"],
]) {
  test(`Escape after ${kind} dismisses before the next key`, async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const { round, screens, actions } = setup(t);
    await round();
    const [screen] = screens;
    keys(screen, "\t", "\t", down, down, prefix + escape, key);
    t.mock.timers.tick(50);
    keys(screen, enter);
    assert.deepEqual(actions, []);
    assert.deepEqual(screens, [screen, null]);
  });
}

for (const [kind, chunk] of [
  ["in one chunk", escape + enter],
  ["after text", "typed" + escape + enter],
  ["between pastes", "\x1b[200~text\x1b[201~\x1b\r\x1b[200~text\x1b[201~"],
]) {
  test(`Escape and Return ${kind} dismiss before another Return`, async (t) => {
    const { round, screens, actions } = setup(t);
    await round();
    const [screen] = screens;
    keys(screen, "\t", "\t", down, down, "\x1b[200~\x1b\r\x1b[201~");
    assert.deepEqual(screens, [screen]);
    keys(screen, chunk);
    assert.deepEqual(screens, [screen, null]);
    keys(screen, enter);
    assert.deepEqual(actions, []);
  });
}

for (const [kind, chunks] of [
  ["a complete paste", ["typed\x1b\x1b[200~body\x1b[201~"]],
  ["a split opener", ["typed\x1b\x1b[20", "0~body\x1b[201~"]],
  [
    "another paste",
    ["\x1b[200~first\x1b[201~typed\x1b\x1b[200~second\x1b[201~"],
  ],
]) {
  test(`Escape after typing dismisses before ${kind} in the same chunk`, async (t) => {
    const { round, screens, actions } = setup(t);
    await round();
    const [screen] = screens;
    keys(screen, "\t", "\t", down, down, ...chunks, enter);
    assert.deepEqual(actions, []);
    assert.deepEqual(screens, [screen, null]);
  });
}

for (const chunks of [
  [escape, "[text"],
  [escape, "[", "text"],
  [escape, "[2", "0", "text"],
  ["\x1b[20", "abc"],
  ["\x1b[200done"],
  [enter + "\x1b[20", "text"],
  ["typed\x1b[20text"],
  ["\x1b[20", enter],
  ["typed\x1b[20", enter],
  ["typed\x1b[20\t"],
  ["\x1b[2\x7f"],
  ["\x1b[20\x85"],
  ["\x1b[200\x1b[200~text\x1b[201~"],
]) {
  test(`an invalid paste prefix dismisses before Return ${JSON.stringify(chunks)}`, async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const { round, screens, actions } = setup(t);
    await round();
    const [screen] = screens;
    keys(screen, "\t", "\t", down, down, ...chunks);
    t.mock.timers.tick(50);
    keys(screen, enter);
    assert.deepEqual(actions, []);
    assert.deepEqual(screens, [screen, null]);
  });
}

for (const prefix of [
  escape,
  "\x1b[",
  "\x1b[2",
  "\x1b[20",
  "\x1b[200",
  "\x1b[1",
  "\x1b[3",
  "\x1b[4",
  "\x1bO",
]) {
  testInterruptedKey(prefix, enter);
  if ("\x1b[200~".startsWith(prefix)) testInterruptedKey(prefix, "text");
}

function testInterruptedKey(prefix, interruption) {
  const kind = interruption === enter ? "Return" : "text";
  test(`${kind} interrupting ${JSON.stringify(prefix)} dismisses at every split`, async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const sequence = prefix + interruption;
    for (let split = 0; split < sequence.length; split++) {
      const { round, screens, actions } = setup(t);
      await round();
      const [screen] = screens;
      keys(screen, "\t\t", down, down);
      assert.ok(screen.render(80).includes("> Don't ask again"));
      keys(screen, sequence.slice(0, split), sequence.slice(split));
      if (interruption !== enter) t.mock.timers.tick(50);
      assert.deepEqual(screens, [screen, null], `split at ${split}`);
      keys(screen, enter);
      assert.deepEqual(actions, [], `split at ${split}`);
    }
  });
}

for (const [layout, chunks] of [
  ["separate", ["\t", "\t", down, down]],
  ["grouped", ["\t", "\t", down + down]],
  ["grouped CSI and SS3", ["\t\t" + down + "\x1bOA\x1bOB\x1bOB"]],
  ["split", ["\t\t\x1b", "[", "B" + down]],
  [
    "split Home and End",
    ["\t\t\x1b[1", "~" + down + escape, "[", "4", "~" + down],
  ],
  ["reversed", ["\x1b[Z" + down + "\x1b[A" + down + down]],
]) {
  test(`${layout} navigation keys select the same answer`, async (t) => {
    const { round, screens, actions } = setup(t);
    await round();
    const [screen] = screens;
    keys(screen, ...chunks);
    assert.ok(screen.render(80).includes("> Don't ask again"));
    assert.deepEqual(actions, []);
    keys(screen, enter);
    assert.deepEqual(actions, [["never", reminder]]);
  });
}

test("Ctrl+L followed by Up selects and submits Not now in every grouping", async (t) => {
  for (const chunks of chunkings("\x0c\x1b[A")) {
    const { round, screens, actions } = setup(t);
    await round();
    const [screen] = screens;
    keys(screen, "\t\t", down, down);
    assert.ok(screen.render(80).includes("> Don't ask again"));
    keys(screen, ...chunks);
    assert.ok(screen.render(80).includes("> Not now"), JSON.stringify(chunks));
    assert.deepEqual(actions, []);
    keys(screen, enter);
    assert.deepEqual(actions, [["not-now", reminder]]);
  }
});

for (const [name, key] of [
  ["Space", " "],
  ["Ctrl+A", "\x01"],
  ["Ctrl+N", "\x0e"],
  ["Ctrl+_", "\x1f"],
  ["Page Down", "\x1b[6~"],
  ["Page Up", "\x1b[5~"],
  ["Insert", "\x1b[2~"],
  ["F9", "\x1b[20~"],
  ["modified Left", "\x1b[1;5D"],
  ["SS3 F1", "\x1bOP"],
  ["SS3 keypad 4", "\x1bOt"],
  ["Linux console F1", "\x1b[[A"],
  ["rxvt Ctrl+Page Down", "\x1b[6^"],
  ["rxvt Shift+Up", "\x1b[a"],
  ["rxvt Shift+Down", "\x1b[b"],
  ["rxvt Shift+Right", "\x1b[c"],
  ["rxvt Shift+Left", "\x1b[d"],
  ["rxvt Shift+Clear", "\x1b[e"],
  ["Home", "\x1b[1~"],
  ["End", "\x1b[4~"],
  ["Delete", "\x1b[3~"],
  ["Backspace (BS)", "\b"],
  ["Backspace (DEL)", "\x7f"],
  ["CSI H", "\x1b[H"],
  ["CSI F", "\x1b[F"],
  ["SS3 Home", "\x1bOH"],
  ["SS3 End", "\x1bOF"],
  ["SS3 Right", "\x1bOC"],
  ["SS3 Left", "\x1bOD"],
]) {
  testNotNowAtEverySplit(`${name} followed by Up`, key + "\x1b[A", [
    down,
    down,
  ]);
}
testNotNowAtEverySplit("SS3 Up", "\x1bOA", [down, down]);
testNotNowAtEverySplit("SS3 Down", "\x1bOB", []);
for (const params of ["1", "1;1", "1;1:1", ";:1", "1;65", "1;129:1", "1;193"]) {
  testNotNowAtEverySplit(`CSI ${params} Up`, `\x1b[${params}A`, [down, down]);
  testNotNowAtEverySplit(`CSI ${params} Down`, `\x1b[${params}B`, []);
}
testNotNowAtEverySplit("Up between unsupported keys", "\x1b[2~\x1b[A\x1b[6~", [
  down,
  down,
]);

function testNotNowAtEverySplit(name, sequence, initialMoves) {
  test(`every split of ${name} selects Not now`, async (t) => {
    for (let split = 0; split < sequence.length; split++) {
      const { round, screens, actions } = setup(t);
      await round();
      const [screen] = screens;
      keys(screen, "\t\t", ...initialMoves);
      const initial = initialMoves.length
        ? "Don't ask again"
        : "Star on GitHub";
      assert.ok(screen.render(80).includes(`> ${initial}`));
      keys(screen, sequence.slice(0, split), sequence.slice(split));
      assert.ok(screen.render(80).includes("> Not now"), `split at ${split}`);
      assert.deepEqual(actions, []);
      keys(screen, enter);
      assert.deepEqual(actions, [["not-now", reminder]]);
    }
  });
}

for (const params of ["", ";1:1", ";65", ";129:1", ";193"]) {
  test(`CSI-u Tab${params} moves focus in grouped and split navigation`, async (t) => {
    const { round, screens, actions } = setup(t);
    await round();
    const [screen] = screens;
    const tab = `\x1b[9${params}u`;
    keys(screen, ...tab, tab + down);
    assert.ok(screen.render(80).includes("> Not now"));
    assert.deepEqual(actions, []);
    keys(screen, enter);
    assert.deepEqual(actions, [["not-now", reminder]]);
  });

  test(`standalone CSI-u Enter${params} submits once at every split`, async (t) => {
    const sequence = `\x1b[13${params}u`;
    for (let split = 0; split < sequence.length; split++) {
      const { round, screens, actions } = setup(t);
      await round();
      const [screen] = screens;
      keys(
        screen,
        "\t\t",
        down,
        sequence.slice(0, split),
        sequence.slice(split),
      );
      assert.deepEqual(actions, [["not-now", reminder]], `split at ${split}`);
      assert.deepEqual(screens, [screen, null]);
    }
  });
}

for (const sequence of [
  "\x1b[1;2Z",
  "\x1b[9;2u",
  "\x1b[1;130:1Z",
  "\x1b[9;66:1u",
  "\x1b[9;194u",
]) {
  test(`Shift+Tab ${JSON.stringify(sequence)} leaves the answer at every split`, async (t) => {
    for (let split = 0; split < sequence.length; split++) {
      const { round, screens, actions } = setup(t);
      await round();
      const [screen] = screens;
      keys(screen, "\t\t", down, down);
      assert.ok(screen.render(80).includes("> Don't ask again"));
      keys(screen, sequence.slice(0, split), sequence.slice(split), enter);
      assert.deepEqual(actions, [], `split at ${split}`);
      // One forward Tab from the repository returns to the same answer.
      keys(screen, "\t");
      assert.ok(screen.render(80).includes("> Don't ask again"));
    }
  });
}

test("shortcuts, repeats, releases and pasted Shift+Tab cannot move focus", async (t) => {
  const { round, screens, actions } = setup(t);
  await round();
  const [screen] = screens;
  keys(screen, "\t\t", down);
  for (const [code, ending] of [
    [1, "Z"],
    [9, "u"],
  ]) {
    for (const params of ["5", "6:1", "2:2", "2:3", "194:3"]) {
      keys(screen, `\x1b[${code};${params}${ending}`);
      assert.ok(screen.render(80).includes("> Not now"));
    }
    keys(screen, "\x1b[200~", `\x1b[${code};2${ending}`, "\x1b[201~");
    assert.ok(screen.render(80).includes("> Not now"));
  }
  keys(screen, enter);
  assert.deepEqual(actions, [["not-now", reminder]]);
});

test("lock bits never turn a shortcut, repeat, release or pasted key into a press", async (t) => {
  const { round, screens, actions } = setup(t);
  await round();
  const [screen] = screens;
  keys(screen, "\t\t", down);
  for (const [code, ending] of [
    [27, "u"],
    [9, "u"],
    [13, "u"],
    [1, "A"],
    [1, "B"],
  ]) {
    const key = (params) => `\x1b[${code};${params}${ending}`;
    // Shift+Tab is navigation, so use Ctrl+Shift+Tab for the shortcut.
    const shortcut = code === 9 ? "70" : "66";
    for (const params of [
      shortcut,
      "131",
      "197:1",
      "65:2",
      "129:3",
      "0",
      "257",
    ]) {
      keys(screen, ...key(params));
      assert.ok(screen.render(80).includes("> Not now"), key(params));
      assert.deepEqual(actions, []);
    }
    keys(screen, "\x1b[200~", ...key("193:1"), "\x1b[201~");
    assert.ok(screen.render(80).includes("> Not now"));
    assert.deepEqual(actions, []);
  }
  keys(screen, enter);
  assert.deepEqual(actions, [["not-now", reminder]]);
});

test("Down mixed with CSI-u Enter waits for the whole segment at every split", async (t) => {
  const sequence = down + "\x1b[13u";
  for (let split = 0; split < sequence.length; split++) {
    const { round, screens, actions } = setup(t);
    await round();
    const [screen] = screens;
    keys(screen, "\t\t", down, sequence.slice(0, split));
    if (split === down.length) {
      // Two complete, separately delivered keys are genuine navigation and Enter.
      assert.ok(screen.render(80).includes("> Don't ask again"));
      keys(screen, sequence.slice(split));
      assert.deepEqual(actions, [["never", reminder]]);
      continue;
    }
    assert.ok(screen.render(80).includes("> Not now"), `split at ${split}`);
    keys(screen, sequence.slice(split));
    assert.deepEqual(actions, []);
    assert.ok(screen.render(80).includes("> Not now"));
    keys(screen, enter);
    assert.deepEqual(actions, [["not-now", reminder]]);
  }
});

for (const [press, release] of [
  ["\x1b[13;1:1u", "\x1b[13;1:3u"],
  ["\x1b[13u", "\x1b[13;1:3u"],
  [enter, "\x1b[13;1:3u"],
  ["\x1b[13;193:1u", "\x1b[13;193:3u"],
]) {
  test(`one Enter ${JSON.stringify(press)} and its release submit once at every split`, async (t) => {
    const sequence = press + release;
    for (let split = 0; split < sequence.length; split++) {
      const { round, screens, actions } = setup(t);
      await round();
      const [screen] = screens;
      keys(
        screen,
        "\t\t",
        down,
        sequence.slice(0, split),
        sequence.slice(split),
      );
      assert.deepEqual(actions, [["not-now", reminder]], `split at ${split}`);
      assert.deepEqual(screens, [screen, null]);
    }
  });
}

test("only the matching Enter release can accompany a single press", async (t) => {
  const { round, screens, actions } = setup(t);
  await round();
  const [screen] = screens;
  const press = "\x1b[13;1:1u";
  const release = "\x1b[13;1:3u";
  keys(screen, "\t\t", down);
  for (const data of [
    release,
    release + press,
    press + press + release,
    press + "\x1b[13;1:2u",
    press + "\x1b[9;1:3u",
    press + "\x1b[13;2:3u",
    press + "\x1b[13;65:3u",
    press + release + release,
    press + release + enter,
    "text" + press + release,
    press + " " + release,
    press + release + "text",
    down + press + release,
    press + release + down,
    "\x1b[200~" + press + release + "\x1b[201~",
  ]) {
    keys(screen, data);
    assert.deepEqual(actions, [], JSON.stringify(data));
    assert.ok(screen.render(80).includes("> Not now"));
  }
  keys(screen, press + release + "\x1b[20", "0~", enter, "\x1b[201~");
  assert.deepEqual(actions, [["not-now", reminder]]);
});

test("CSI-u Enter stays inert with text or other keys, even when split", async (t) => {
  const { round, screens, actions } = setup(t);
  await round();
  const [screen] = screens;
  const submit = "\x1b[13u";
  keys(screen, "\t\t", down);
  for (const chunks of [
    ["text" + submit, submit + "text"],
    ["text\x1b[1", "3u"],
    [down + submit, submit + down],
    [submit + submit, submit + enter, enter + submit],
    [submit + "\x1b[", "1;1B"],
    ["\x1b[6~\x1b[", "13u"],
    ["\x1b[200~", submit, "\x1b[201~"],
  ]) {
    keys(screen, ...chunks);
    assert.deepEqual(actions, [], JSON.stringify(chunks));
    assert.ok(screen.render(80).includes("> Not now"));
  }
  keys(screen, submit + "\x1b[20", "0~", down, submit, "\x1b[201~");
  assert.deepEqual(actions, [["not-now", reminder]]);
});

test("a partial navigation key cannot move the next keyboard", async (t) => {
  const { state, round, screens, actions } = setup(t);
  await round();
  keys(screens[0], "\x1b[1");
  state.message = { ...reminder, id: "next" };
  await round();
  keys(screens[1], "~\t\t" + down, enter);
  assert.deepEqual(actions, []);
  keys(screens[1], "\t\t", down, enter);
  assert.deepEqual(actions, [["not-now", state.message]]);
});

test("navigation mixed with text or pasted Returns cannot select or run an action", async (t) => {
  const { round, screens, actions } = setup(t);
  await round();
  const [screen] = screens;
  keys(screen, "\t", "\t", down);
  for (const chunks of [
    ["text" + down + enter, down + "text", down + enter],
    ["text \x1b[A", " \x1b[Atext", " \x1b[A\r"],
    ["\x1b[200~ \x1b[", "A\r\x1b[201~"],
    [down + "\x1b[", "Atext"],
    ["text\x0c\x1b[A", "\x0c\x1b[Atext", "\x0c\x1b[A\r"],
    ["text\x0c\x1b[", "A"],
    ["\x1b[200~\x0c\x1b[", "A\r\x1b[201~"],
    [enter + "\x1b[", "1~" + down],
    [enter + "\x1b[1", "~" + down],
    ["text\x1b[", "4~" + down],
    ["\x1b[4", "~text" + down],
    ["\x1bO", "H" + down + enter],
    ["text\x1b[3", "~\x1bOA"],
    ["text\x1b[6", "~\x1b[A"],
    ["\x1b[1;", "5Dtext" + down],
    ["\x1b[2~" + down + enter],
    ["\x1b[200~\x1b[6~\x1b[A\r\x1b[201~"],
    ["\x1bOB" + enter, "\x1bOAtext"],
    ["\x1b[200~\x1b[20\r\x1b[3~\x1bOA\r\x1b[201~"],
    ["\x1b[200~", down + down, "\x1b[1", "~" + down, enter, "\x1b[201~"],
  ]) {
    keys(screen, ...chunks);
    assert.ok(screen.render(80).includes("> Not now"), JSON.stringify(chunks));
    assert.deepEqual(actions, []);
  }
  keys(screen, enter);
  assert.deepEqual(actions, [["not-now", reminder]]);
});

test("Return before a paste answers once at every split of the opener", async (t) => {
  const opener = "\x1b[200~";
  for (let split = 0; split <= opener.length; split++) {
    const { round, screens, actions } = setup(t);
    await round();
    const [screen] = screens;
    keys(screen, "\t\t", down, enter + opener.slice(0, split));
    if (split > 0 && split < opener.length) assert.deepEqual(actions, []);
    keys(screen, opener.slice(split) + down + enter + "\x1b[201~");
    assert.deepEqual(actions, [["not-now", reminder]], `split at ${split}`);
    assert.deepEqual(screens, [screen, null]);
  }
});

test("only a confirmed paste opener releases a waiting Return", async (t) => {
  const { round, screens, actions } = setup(t);
  await round();
  const [screen] = screens;
  keys(screen, "\t\t", enter + escape, "[", "2", "~" + down);
  keys(screen, "text\r\x1b[20", "0~", down, enter, "\x1b[201~");
  assert.deepEqual(actions, []);
  assert.ok(screen.render(80).includes("> Star on GitHub"));
  keys(screen, enter + escape, "[", "2", "0", "0");
  assert.deepEqual(actions, []);
  keys(screen, "~", down, enter, "\x1b[201~");
  assert.deepEqual(actions, [["open", `https://github.com/${reminder.repo}`]]);
  keys(screen, down, enter);
  assert.deepEqual(actions.at(-1), ["not-now", reminder]);
});

test("a replacement inherits the paste but never the preceding Return", async (t) => {
  const { round, screens, actions, state } = setup(t);
  await round();
  keys(screens[0], "\t\t", down, down, enter + "\x1b[20");
  state.message = { ...reminder, id: "next" };
  await round();
  const next = screens[1];
  keys(next, "0~", "\t\t", down, down, enter, "\x1b[201~");
  assert.deepEqual(actions, []);
  keys(next, "\t\t", down, enter);
  assert.deepEqual(actions, [["not-now", state.message]]);
});

test("a split navigation key just before a paste still moves the selection", async (t) => {
  const { round, screens, actions } = setup(t);
  await round();
  keys(screens[0], "\t", "\t", escape, "[B\x1b[200~body\x1b[201~", enter);
  assert.deepEqual(actions, [["not-now", reminder]]);
});

test("a split navigation key after a paste still moves the selection", async (t) => {
  const { round, screens, actions } = setup(t);
  await round();
  keys(screens[0], "\t", "\t", "\x1b[200~text\x1b[201~\x1b", "[B", enter);
  assert.deepEqual(actions, [["not-now", reminder]]);
});

test("extending a paste prefix on a replacement keeps the original Escape owner", async (t) => {
  const { state, round, screens, actions } = setup(t);
  await round();
  keys(screens[0], escape);
  state.message = { ...reminder, id: "next" };
  await round();
  keys(screens[1], "[", "text", "\t", "\t", down, enter);
  assert.deepEqual(actions, [["not-now", state.message]]);
});

test("a delayed Escape from a replaced screen cannot close the new one", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { state, round, screens, actions } = setup(t);
  await round();
  const [first] = screens;
  keys(first, escape);
  state.message = { ...reminder, id: "next" };
  await round();
  t.mock.timers.tick(50);
  await tick();
  assert.equal(screens.length, 2);
  keys(screens[1], "\t", "\t", down, enter);
  assert.deepEqual(actions, [["not-now", state.message]]);
});

test("Escape dismisses without an answer or a repeat delivery", async (t) => {
  const { round, screens, actions } = setup(t);
  await round();
  const [screen] = screens;
  keys(screen, "\t", "\t", down, down, escape, enter);
  await round();
  assert.deepEqual(screens, [screen, null]);
  assert.deepEqual(actions, []);
});

test("a delayed dismissal finishes before the next reminder mounts", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const clear = Promise.withResolvers();
  let visible;
  const { state, round, screens, actions } = setup(t, {
    async onScreenChange(screen) {
      screens.push(screen);
      if (!screen) await clear.promise;
      visible = screen;
    },
  });
  await round();
  const first = visible;
  keys(first, escape);
  t.mock.timers.tick(50);
  assert.deepEqual(first.render(80), []);
  keys(first, "\t", "\t", down, down, enter);
  state.message = { ...reminder, id: "next" };
  await round();
  assert.deepEqual(screens, [first, null]);
  clear.resolve();
  await round();
  assert.equal(screens.length, 3);
  assert.equal(visible, screens[2]);
  keys(visible, "\t", "\t", down, enter);
  assert.deepEqual(actions, [["not-now", state.message]]);
});

for (const reason of ["Escape", "Not now", "work", "replacement"]) {
  test(`${reason} returns input to Pi before the queued presence recheck`, async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const mount = Promise.withResolvers();
    const presence = Promise.withResolvers();
    const { state, round, controller, screens, actions } = setup(t, {
      onScreenChange(screen, takeInput) {
        screens.push(screen);
        takeInput();
        if (screens.length === 1) return mount.promise;
      },
    });
    await round();
    const [first] = screens;
    if (reason === "work") controller.markWorkStarted();
    else if (reason === "Not now") keys(first, "\t\t", down, enter);
    else if (reason === "Escape") {
      keys(first, escape);
      t.mock.timers.tick(50);
    }
    const answers = reason === "Not now" ? [["not-now", reminder]] : [];
    state.message = { ...reminder, id: "next" };
    await round();
    assert.deepEqual(actions, answers);
    assert.deepEqual(first.render(80), []);
    assert.deepEqual(screens, [first]);
    const routes = [];
    Object.defineProperty(state, "presence", {
      get() {
        routes.push(screens.at(-1));
        return presence.promise;
      },
    });
    mount.resolve();
    await tick();
    assert.deepEqual(screens, [first, null]);
    assert.deepEqual(routes, [null]);

    controller.observeTerminalInput("\x1b[200~");
    presence.resolve("present");
    await controller.waitForScreenUpdates();
    const next = screens[2];
    keys(next, "\t\t", down, down, enter, "\x1b[201~");
    assert.deepEqual(actions, answers);
    keys(next, "\t\t", down, enter);
    assert.deepEqual(actions, [...answers, ["not-now", state.message]]);
  });
}

async function queueBehindClear(t, overrides = {}) {
  const clear = Promise.withResolvers();
  const session = setup(t, {
    ...overrides,
    onScreenChange(screen) {
      session.screens.push(screen);
      if (!screen && session.screens.length === 2) return clear.promise;
    },
  });
  await session.round();
  session.controller.markWorkStarted();
  session.state.message = { ...reminder, id: "queued" };
  await session.round();
  assert.deepEqual(session.screens, [session.screens[0], null]);
  return { ...session, clear };
}

for (const result of ["resolves", "rejects"]) {
  for (const [action, moves] of [
    ["Star", []],
    ["Don't ask again", [down, down]],
  ]) {
    test(`a paste begun during a clear that ${result} cannot trigger ${action} on the next screen`, async (t) => {
      const { controller, screens, actions, state, clear, errors } =
        await queueBehindClear(t);
      const failure = new Error("clear failed");
      const [old] = screens;
      keys(old, "\t", "\t", enter, "\x1b[200~");
      if (result === "rejects") clear.reject(failure);
      else clear.resolve();
      await controller.waitForScreenUpdates();
      assert.deepEqual(errors, result === "rejects" ? [failure] : []);

      const next = screens[2];
      keys(old, "\x1b[201~");
      keys(next, "\t", "\t", ...moves, enter, "\x1b[20", "1~");
      assert.deepEqual(actions, []);
      keys(next, "\t", "\t", down, enter);
      assert.deepEqual(actions, [["not-now", state.message]]);
    });
  }
}

test("a failed clear leaves the old route listening until the next mount takes input", async (t) => {
  const { controller, screens, actions, state, clear, errors } =
    await queueBehindClear(t);
  const failure = new Error("clear failed");
  const presence = Promise.withResolvers();
  state.presence = presence.promise;
  keys(screens[0], "\x1b[2");
  clear.reject(failure);
  await tick();
  assert.deepEqual(errors, [failure]);
  keys(screens[0], "00~");
  presence.resolve("present");
  await controller.waitForScreenUpdates();
  keys(screens[2], "\t", "\t", enter, "\x1b[201~");
  assert.deepEqual(actions, []);
  keys(screens[2], "\t", "\t", down, enter);
  assert.deepEqual(actions, [["not-now", state.message]]);
});

for (const session of ["same", "next"]) {
  for (const recovery of ["onError", "during mount", "after handoff"]) {
    test(`a failed clear can return input to Pi only before the ${session} session takes input (${recovery})`, async (t) => {
      const terminal = {};
      const failure = new Error("clear failed");
      const mount = Promise.withResolvers();
      let release;
      let visible;
      function onScreenChange(screen, takeInput) {
        visible = screen;
        if (!screen && !release) {
          release = takeInput;
          throw failure;
        }
        if (screen && release) return mount.promise;
      }
      const first = setup(t, {
        terminal,
        onScreenChange,
        onError(error) {
          first.errors.push(error);
          if (recovery === "onError") release();
        },
      });
      await first.round();
      const old = visible;
      if (session === "same") first.controller.markWorkStarted();
      else await first.controller.dispose();
      await first.controller.waitForScreenUpdates();
      await tick();
      assert.deepEqual(first.errors, [failure]);

      const next =
        session === "same" ? first : setup(t, { terminal, onScreenChange });
      next.state.message = { ...reminder, id: "next" };
      if (recovery === "onError")
        next.controller.observeTerminalInput("\x1b[200~");
      await next.round();
      const screen = visible;
      if (recovery === "during mount") {
        keys(old, "\x1b[20");
        release();
        next.controller.observeTerminalInput("0~");
      }
      mount.resolve();
      await next.controller.waitForScreenUpdates();
      if (recovery === "after handoff") {
        release();
        keys(screen, "\x1b[200~");
      }
      keys(old, "\x1b[201~");
      next.controller.observeTerminalInput("\x1b[201~");
      keys(screen, "\t\t", enter, down, down, enter, "\x1b[201~");
      assert.deepEqual(first.actions, []);
      assert.deepEqual(next.actions, []);
      keys(screen, "\t\t", down, enter);
      assert.deepEqual(next.actions, [["not-now", next.state.message]]);
    });
  }
}

test("an explicit clear handoff switches paste tracking to Pi before the clear settles", async (t) => {
  const clear = Promise.withResolvers();
  const { controller, screens, state, actions, round } = setup(t, {
    onScreenChange(screen, takeInput) {
      screens.push(screen);
      if (!screen) {
        takeInput();
        return clear.promise;
      }
    },
  });
  await round();
  keys(screens[0], "\x1b[200~");
  controller.markWorkStarted();
  keys(screens[0], "\x1b[201~");
  controller.observeTerminalInput("text");
  state.message = { ...reminder, id: "next" };
  await round();
  clear.resolve();
  await controller.waitForScreenUpdates();
  keys(screens[2], "\t", "\t", enter, "\x1b[201~");
  assert.deepEqual(actions, []);
  keys(screens[2], "\t", "\t", down, enter);
  assert.deepEqual(actions, [["not-now", state.message]]);
});

for (const [field, value] of [
  ["off", true],
  ["presence", "absent"],
  ["presence", "unknown"],
  ["busy", true],
]) {
  test(`a queued reminder is retired when ${field} becomes ${value} during a clear`, async (t) => {
    const { state, screens, clear, errors } = await queueBehindClear(t);
    state[field] = value;
    clear.resolve();
    await tick();
    assert.deepEqual(screens, [screens[0], null]);
    assert.deepEqual(errors, []);
  });
}

test("an unseen reminder can return after absence, but Escape keeps it dismissed", async (t) => {
  const { state, screens, clear, round, actions } = await queueBehindClear(t);
  state.presence = "absent";
  clear.resolve();
  await tick();
  assert.deepEqual(screens, [screens[0], null]);

  state.presence = "present";
  await round();
  assert.equal(screens.length, 3);
  const mounted = screens[2];
  keys(mounted, escape, enter);
  await round();
  assert.deepEqual(screens, [screens[0], null, mounted, null]);
  assert.deepEqual(actions, []);
});

for (const reason of ["work", "replacement"]) {
  test(`${reason} releases a queued ID before the previous clear finishes`, async (t) => {
    const { state, screens, clear, controller, round, actions } =
      await queueBehindClear(t);
    const retry = { ...state.message, repo: "fresh/tools" };
    if (reason === "work") {
      controller.markWorkStarted();
    } else {
      state.message = { ...reminder, id: "replacement" };
      await round();
    }
    state.message = retry;
    await round();
    // Another round with the same pending ID must keep the first snapshot.
    state.message = { ...retry, repo: "duplicate/tools" };
    await round();
    assert.equal(screens.length, 2);
    clear.resolve();
    await tick();
    assert.equal(screens.length, 3);
    keys(screens[2], "\t", "\t", down, enter);
    assert.deepEqual(actions, [["not-now", retry]]);
  });
}

for (const [field, retire] of [
  ["presence", "markWorkStarted"],
  ["off", "dispose"],
]) {
  test(`${retire} clears the terminal and finishes handoff while ${field} is pending`, async (t) => {
    const mount = Promise.withResolvers();
    const check = Promise.withResolvers();
    const { state, screens, round, controller, errors } = setup(t, {
      onScreenChange(screen) {
        screens.push(screen);
        if (screen) return mount.promise;
      },
    });
    await round();
    const [first] = screens;
    state.message = { ...reminder, id: "queued" };
    await round();
    state[field] = check.promise;
    mount.resolve();
    await tick();
    // Even a mount that took input only on completion must release it
    // before the queued eligibility check. Retirement must not clear twice.
    assert.deepEqual(screens, [first, null]);

    await controller[retire]();
    await tick();
    assert.deepEqual(screens, [first, null]);
    await controller.dispose();
    const handoff = controller.waitForScreenUpdates().then(() => true);
    assert.equal(await Promise.race([handoff, tick().then(() => false)]), true);

    check.resolve(field === "presence" ? "present" : false);
    await tick();
    assert.deepEqual(screens, [first, null]);
    assert.deepEqual(errors, []);
  });
}

test("a queued reminder checks opt-out again after waiting for presence", async (t) => {
  const { state, screens, clear } = await queueBehindClear(t);
  const presence = Promise.withResolvers();
  state.presence = presence.promise;
  clear.resolve();
  await tick();
  state.off = true;
  presence.resolve("present");
  await tick();
  assert.deepEqual(screens, [screens[0], null]);
});

for (const first of ["old", "new"]) {
  test(`a newer absent round cancels queued presence when the ${first} check finishes first`, async (t) => {
    const { state, screens, clear, round, actions } = await queueBehindClear(t);
    const queued = state.message;
    const old = Promise.withResolvers();
    const latest = Promise.withResolvers();
    state.presence = old.promise;
    clear.resolve();
    await tick();
    state.message = { ...reminder, id: "latest" };
    state.presence = latest.promise;
    await round();
    if (first === "old") old.resolve("present");
    else latest.resolve("absent");
    await tick();
    assert.deepEqual(screens, [screens[0], null]);
    old.resolve("present");
    latest.resolve("absent");
    await tick();
    assert.deepEqual(screens, [screens[0], null]);

    state.message = queued;
    state.presence = "present";
    await round();
    await round();
    assert.equal(screens.length, 3);
    keys(screens[2], "\t", "\t", down, enter);
    assert.deepEqual(actions, [["not-now", queued]]);
  });
}

test("a duplicate round refreshes pending presence and keeps the original snapshot", async (t) => {
  const { state, screens, clear, round, actions } = await queueBehindClear(t);
  const queued = state.message;
  const old = Promise.withResolvers();
  state.presence = old.promise;
  clear.resolve();
  await tick();
  state.message = { ...queued, repo: "duplicate/tools" };
  state.presence = "present";
  await Promise.all([round(), round()]);
  assert.equal(screens.length, 3);
  old.resolve("absent");
  await tick();
  assert.equal(screens.length, 3);
  keys(screens[2], "\t", "\t", down, enter);
  assert.deepEqual(actions, [["not-now", queued]]);
});

test("an absent duplicate releases the queued snapshot for a later retry", async (t) => {
  const { state, screens, clear, round, actions } = await queueBehindClear(t);
  const old = Promise.withResolvers();
  state.presence = old.promise;
  clear.resolve();
  await tick();
  state.presence = "absent";
  await round();
  old.resolve("present");
  await tick();
  assert.equal(screens.length, 2);
  state.message = { ...state.message, repo: "fresh/tools" };
  state.presence = "present";
  await round();
  keys(screens[2], "\t", "\t", down, enter);
  assert.deepEqual(actions, [["not-now", state.message]]);
});

for (const [name, start] of [
  ["picker", startReminderIdleDelivery],
  ["Pi", startPiIdleReminderActions],
]) {
  test(`${name} delivers once across idle rounds with two I/O-backed checks`, async (t) => {
    let pending = 0;
    async function read(value) {
      pending++;
      await tick();
      pending--;
      return value;
    }
    const { state, round, screens, errors } = setup(
      t,
      {
        isTurnedOff: () => read(false),
        show: (view) => screens.push(view),
      },
      start,
    );
    Object.defineProperty(state, "presence", { get: () => read("present") });
    const counts = [];
    for (let i = 0; i < 3; i++) {
      await round();
      // Let each round finish its reads before starting another.
      for (let turn = 0; pending && turn < 20; turn++) await tick();
      assert.equal(pending, 0);
      counts.push(screens.length);
    }
    assert.deepEqual(counts, [1, 1, 1]);
    assert.deepEqual(errors, []);
  });
}

test("a queued mount lets both I/O-backed checks finish", async (t) => {
  const { state, screens, clear, controller, actions } =
    await queueBehindClear(t);
  Object.defineProperties(state, {
    off: { get: () => tick(false) },
    presence: { get: () => tick("present") },
  });
  clear.resolve();
  await controller.waitForScreenUpdates();
  assert.equal(screens.length, 3);
  keys(screens[2], "\t", "\t", down, enter);
  assert.deepEqual(actions, [["not-now", state.message]]);
});

for (const queued of [false, true]) {
  for (const source of ["off", "presence"]) {
    test(`${queued ? "queued" : "immediate"} delivery discards a stale ${source} snapshot`, async (t) => {
      const { state, round, screens, clear, controller, errors } = queued
        ? await queueBehindClear(t)
        : setup(t);
      const before = screens.length;
      const read = Promise.withResolvers();
      state[source] = read.promise;
      if (queued) clear.resolve();
      else await round();
      await tick();
      // The provider has already captured a positive value. Even if
      // eligibility returns before the read finishes, this round is stale.
      state[source] = source === "off" ? true : "absent";
      controller.invalidateEligibility();
      await controller.waitForScreenUpdates();
      state[source] = source === "off" ? false : "present";
      read.resolve(state[source]);
      await tick();
      assert.equal(screens.length, before);
      assert.deepEqual(errors, []);
      await round();
      assert.equal(screens.length, before + 1);
    });
  }

  for (const [presence, outcome] of [
    ["absent", "stops when the person leaves"],
    ["pending", "skips a stale presence result"],
    ["present", "continues when the person stays"],
  ]) {
    test(`${queued ? "queued" : "immediate"} delivery ${outcome} after a delayed third preference read`, async (t) => {
      const off = Promise.withResolvers();
      const checks = [];
      const options = { isTurnedOff: () => checks.shift() ?? false };
      const { state, round, screens, clear, errors } = queued
        ? await queueBehindClear(t, options)
        : setup(t, options);
      const before = screens.length;
      checks.push(Promise.resolve(false), Promise.resolve(false), off.promise);
      if (queued) clear.resolve();
      else await round();
      await tick();
      assert.equal(checks.length, 0);
      assert.equal(screens.length, before);

      const late = Promise.withResolvers();
      state.presence = presence === "pending" ? late.promise : presence;
      off.resolve(false);
      await tick();
      if (presence === "pending") {
        // A late positive result cannot authorize a mount after an opt-out.
        checks.push(true);
        late.resolve("present");
        await tick();
        checks.length = 0;
      }
      assert.equal(
        screens.length,
        presence === "present" ? before + 1 : before,
      );
      assert.deepEqual(errors, []);

      // Only a screen handed to the host consumes this ID.
      state.presence = "present";
      await round();
      assert.equal(screens.length, before + 1);
    });
  }

  test(`${queued ? "queued" : "immediate"} delivery honors opt-out during the second presence check`, async (t) => {
    const { state, round, screens, clear, errors } = queued
      ? await queueBehindClear(t)
      : setup(t);
    const first = Promise.withResolvers();
    const second = Promise.withResolvers();
    state.off = Promise.resolve(false);
    state.presence = first.promise;
    if (queued) clear.resolve();
    else await round();
    await tick();
    state.presence = second.promise;
    first.resolve("present");
    await tick();
    assert.equal(screens.length, queued ? 2 : 0);

    state.off = Promise.resolve(true);
    second.resolve("present");
    await tick();
    assert.equal(screens.length, queued ? 2 : 0);
    assert.deepEqual(errors, []);

    state.off = Promise.resolve(false);
    state.presence = "present";
    await round();
    assert.equal(screens.length, queued ? 3 : 1);
  });

  test(`${queued ? "queued" : "immediate"} delivery refreshes presence after a delayed second opt-out read`, async (t) => {
    const { state, round, screens, clear } = queued
      ? await queueBehindClear(t)
      : setup(t);
    const presence = Promise.withResolvers();
    const off = Promise.withResolvers();
    state.presence = presence.promise;
    if (queued) clear.resolve();
    else await round();
    await tick();
    state.off = off.promise;
    presence.resolve("present");
    await tick();
    state.presence = "absent";
    off.resolve(false);
    await tick();
    assert.equal(screens.length, queued ? 2 : 0);
    state.presence = "present";
    await round();
    assert.equal(screens.length, queued ? 3 : 1);
  });
}

test("a replacement survives a stale presence check after a clear", async (t) => {
  const { state, screens, clear, round, actions } = await queueBehindClear(t);
  const presence = Promise.withResolvers();
  state.presence = presence.promise;
  clear.resolve();
  await tick();
  state.presence = "present";
  state.message = { ...reminder, id: "replacement" };
  await round();
  assert.equal(screens.length, 3);
  presence.resolve("absent");
  await tick();
  assert.equal(screens.length, 3);
  keys(screens[2], "\t", "\t", down, enter);
  assert.deepEqual(actions, [["not-now", state.message]]);
});

test("disposal during a queued opt-out check prevents mounting", async (t) => {
  const { state, screens, clear, controller } = await queueBehindClear(t);
  const off = Promise.withResolvers();
  state.off = off.promise;
  clear.resolve();
  await tick();
  await controller.dispose();
  off.resolve(false);
  await tick();
  assert.deepEqual(screens, [screens[0], null]);
});

test("work starting during the final opt-out check prevents mounting", async (t) => {
  const { state, screens, clear } = await queueBehindClear(t);
  const presence = Promise.withResolvers();
  const off = Promise.withResolvers();
  state.presence = presence.promise;
  clear.resolve();
  await tick();
  state.off = off.promise;
  presence.resolve("present");
  await tick();
  state.busy = true;
  off.resolve(false);
  await tick();
  assert.deepEqual(screens, [screens[0], null]);
});

test("a rejected opt-out recheck retires the replacement and clears the old mount", async (t) => {
  const mount = Promise.withResolvers();
  const failure = new Error("preferences unavailable");
  let fail = false;
  const { state, screens, round, errors } = setup(t, {
    async isTurnedOff() {
      if (fail) throw failure;
      return false;
    },
    onScreenChange(screen) {
      screens.push(screen);
      if (screen) return mount.promise;
    },
  });
  await round();
  state.message = { ...reminder, id: "queued" };
  await round();
  fail = true;
  mount.resolve();
  await tick();
  assert.deepEqual(screens, [screens[0], null]);
  assert.deepEqual(errors, [failure]);
  fail = false;
  await round();
  assert.equal(screens.length, 3);
});

for (const [change, field, value] of [
  ["opting out", "off", true],
  ["leaving", "presence", "absent"],
]) {
  test(`${change} before the mount takes input cancels the unseen reminder`, async (t) => {
    const mount = Promise.withResolvers();
    const { controller, state, round, screens, actions, errors } = setup(t, {
      async onScreenChange(screen, takeInput) {
        screens.push(screen);
        if (screens.length === 1) {
          await mount.promise;
          takeInput();
          keys(screen, "\t", "\t", enter, down, down, enter);
        }
      },
    });
    await round();
    const [unseen] = screens;
    const original = state[field];
    state[field] = value;
    controller.invalidateEligibility();
    assert.deepEqual(unseen.render(80), []);
    assert.deepEqual(screens, [unseen]);
    mount.resolve();
    await controller.waitForScreenUpdates();
    assert.deepEqual(screens, [unseen, null]);
    assert.deepEqual(unseen.render(80), []);
    assert.deepEqual(actions, []);
    assert.deepEqual(errors, []);

    state[field] = original;
    state.message = { ...reminder, repo: "fresh/tools" };
    await round();
    keys(screens[2], "\t", "\t", down, enter);
    assert.deepEqual(actions, [["not-now", state.message]]);
  });
}

test("a late handoff from a superseded mount leaves its replacement cancellable", async (t) => {
  const first = Promise.withResolvers();
  const second = Promise.withResolvers();
  const { controller, state, round, screens, actions } = setup(t, {
    onScreenChange(screen) {
      screens.push(screen);
      if (screen) return screens.length === 1 ? first.promise : second.promise;
    },
  });
  await round();
  state.message = { ...reminder, id: "next" };
  await round();
  first.resolve();
  await tick();
  const [old, , replacement] = screens;
  assert.deepEqual(screens, [old, null, replacement]);
  state.off = true;
  controller.invalidateEligibility();
  second.resolve();
  await controller.waitForScreenUpdates();
  keys(replacement, "\t", "\t", enter);
  assert.deepEqual(actions, []);
  assert.deepEqual(screens, [old, null, replacement, null]);
});

for (const signal of ["takeInput", "first input", "mount completion"]) {
  test(`invalidation after ${signal} preserves the displayed reminder and its answer`, async (t) => {
    const mount = Promise.withResolvers();
    const { controller, round, screens, actions } = setup(t, {
      onScreenChange(screen, takeInput) {
        screens.push(screen);
        if (!screen) return;
        if (signal === "takeInput") takeInput();
        if (signal === "first input") keys(screen, "\t");
        if (signal !== "mount completion") return mount.promise;
      },
    });
    await round();
    controller.invalidateEligibility();
    const [screen] = screens;
    if (signal !== "first input") keys(screen, "\t");
    keys(screen, "\t", down, enter);
    mount.resolve();
    await controller.waitForScreenUpdates();
    await round();
    assert.deepEqual(actions, [["not-now", reminder]]);
    assert.deepEqual(screens, [screen, null]);
  });
}

test("a slow mount cannot overwrite a replacement or show a superseded reminder", async (t) => {
  const mount = Promise.withResolvers();
  let visible;
  const { state, round, screens, actions } = setup(t, {
    async onScreenChange(screen) {
      screens.push(screen);
      if (screens.length === 1) await mount.promise;
      visible = screen;
    },
  });
  await round();
  const [first] = screens;
  state.message = { ...reminder, id: "skipped" };
  await round();
  state.message = { ...reminder, id: "latest" };
  await round();
  assert.deepEqual(first.render(80), []);
  assert.deepEqual(screens, [first]);
  mount.resolve();
  await tick();
  assert.deepEqual(screens, [first, null, visible]);
  keys(visible, "\t", "\t", down, enter);
  assert.deepEqual(actions, [["not-now", state.message]]);
});

for (const retire of ["markWorkStarted", "dispose"]) {
  test(`${retire} cancels a mount waiting for a failed dismissal`, async (t) => {
    const clear = Promise.withResolvers();
    const { controller, state, round, screens, errors } = setup(t, {
      onScreenChange(screen) {
        screens.push(screen);
        if (!screen) return clear.promise;
      },
    });
    await round();
    const [first] = screens;
    controller.markWorkStarted();
    state.message = { ...reminder, id: "next" };
    await round();
    await controller[retire]();
    const failure = new Error("dismissal failed");
    clear.reject(failure);
    await tick();
    assert.deepEqual(errors, [failure]);
    assert.deepEqual(screens, [first, null]);
  });
}

test("resuming work cancels pending presence and retires a visible screen", async (t) => {
  const { controller, state, round, screens, actions } = setup(t);
  const presence = Promise.withResolvers();
  state.presence = presence.promise;
  await round();
  controller.markWorkStarted();
  presence.resolve("present");
  await tick();
  assert.deepEqual(screens, []);
  await round();
  const [first] = screens;
  controller.markWorkStarted();
  assert.deepEqual(screens, [first, null]);
  state.message = { ...reminder, id: "next", repo: "second/tools" };
  await round();
  keys(first, "\t", "\t", enter, down, enter, escape);
  keys(screens.at(-1), "\t", "\t", down, enter);
  await tick();
  assert.deepEqual(actions, [["not-now", state.message]]);
});

test("disposal detaches, invalidates retained input and stops pending delivery", async (t) => {
  const { controller, state, round, screens, listeners, actions } = setup(t);
  await round();
  const [screen] = screens;
  const presence = Promise.withResolvers();
  state.message = { ...reminder, id: "next" };
  state.presence = presence.promise;
  await round();
  const disposed = controller.dispose();
  keys(screen, "\t", "\t", enter, down, enter, down, enter, escape);
  presence.resolve("present");
  await disposed;
  await controller.dispose();
  await round();
  assert.equal(listeners.size, 0);
  assert.deepEqual(screen.render(80), []);
  assert.deepEqual(screens, [screen, null]);
  assert.deepEqual(actions, []);
});

test("a failed link does not answer or block dismissal", async (t) => {
  const failure = new Error("destination unavailable");
  const { round, screens, actions, errors } = setup(t, {
    async openDestination() {
      throw failure;
    },
  });
  await round();
  keys(screens[0], "\t", "\t", enter, enter);
  await tick();
  assert.deepEqual(errors, [failure]);
  assert.deepEqual(actions, []);
  keys(screens[0], down, enter);
  await tick();
  assert.deepEqual(actions, [["not-now", reminder]]);
});

test("a late answer failure cannot dismiss a replacement reminder", async (t) => {
  const pending = Promise.withResolvers();
  const { state, round, screens, actions, errors } = setup(t, {
    onNotNow: () => pending.promise,
  });
  await round();
  keys(screens[0], "\t", "\t", down, enter);
  state.message = { ...reminder, id: "next" };
  await round();
  const second = screens.at(-1);
  const failure = new Error("answer failed");
  pending.reject(failure);
  await tick();
  assert.deepEqual(errors, [failure]);
  assert.equal(screens.at(-1), second);
  keys(second, "\t", "\t", down, down, enter);
  await tick();
  assert.deepEqual(actions, [["never", state.message]]);
});

test("the host can dispose on dismissal without losing the selected answer", async (t) => {
  let shown;
  const { controller, round, actions } = setup(t, {
    onScreenChange(screen) {
      if (screen) shown = screen;
      else return controller.dispose();
    },
  });
  await round();
  keys(shown, "\t", "\t", down, enter);
  await tick();
  assert.deepEqual(actions, [["not-now", reminder]]);
});

test("an answer callback can wait for disposal and the pending clear together", async (t) => {
  const clear = Promise.withResolvers();
  const events = [];
  let visible;
  let handoff;
  async function onScreenChange(screen) {
    events.push(screen ? "mount" : "clear");
    if (!screen) await clear.promise;
    visible = screen;
  }
  const first = setup(t, {
    onScreenChange,
    async onNotNow(message) {
      events.push(["not-now", message]);
      handoff = Promise.all([
        first.controller.dispose(),
        first.controller.waitForScreenUpdates(),
      ]).then(async () => {
        const second = setup(t, { onScreenChange });
        await second.round();
        return second;
      });
      await handoff;
    },
  });
  await first.round();
  const original = visible;
  keys(original, "\t\t", down, enter);
  await tick();
  assert.deepEqual(events, ["mount", ["not-now", reminder], "clear"]);
  assert.equal(visible, original);
  clear.resolve();
  const second = await handoff;
  assert.ok(visible && visible !== original);
  keys(visible, "\t\t", down, enter);
  assert.deepEqual(second.actions, [["not-now", reminder]]);
});

test("a second session can wait for the first session's clear before reusing the terminal", async (t) => {
  const clear = Promise.withResolvers();
  let visible;
  async function onScreenChange(screen) {
    if (!screen) await clear.promise;
    visible = screen;
  }
  const first = setup(t, { onScreenChange });
  await first.round();
  const original = visible;
  await first.controller.dispose();
  const handoff = first.controller.waitForScreenUpdates().then(async () => {
    const second = setup(t, { onScreenChange });
    await second.round();
    return second;
  });
  await tick();
  assert.equal(visible, original);
  clear.resolve();
  const second = await handoff;
  assert.ok(visible && visible !== original);
  keys(visible, "\t", "\t", down, enter);
  assert.deepEqual(second.actions, [["not-now", reminder]]);
});

for (const clear of [
  "fails before takeInput",
  "fails after takeInput",
  "succeeds",
]) {
  test(`the routed input tracks a paste into a new session when clear ${clear}`, async (t) => {
    const terminal = {};
    const failure = new Error("clear failed");
    const first = setup(t, {
      terminal,
      async onScreenChange(screen, takeInput) {
        first.screens.push(screen);
        if (screen || clear === "succeeds") return;
        if (clear === "fails after takeInput") takeInput();
        throw failure;
      },
    });
    await first.round();
    const [old] = first.screens;
    await first.controller.dispose();
    await first.controller.waitForScreenUpdates();
    assert.deepEqual(first.errors, clear === "succeeds" ? [] : [failure]);

    const mount = Promise.withResolvers();
    const second = setup(t, {
      terminal,
      onScreenChange(screen) {
        second.screens.push(screen);
        if (screen) return mount.promise;
      },
    });
    await second.round();
    if (clear === "fails before takeInput") {
      keys(old, "\x1b[200~");
      second.controller.observeTerminalInput("\x1b[201~");
    } else {
      second.controller.observeTerminalInput("\x1b[200~");
      keys(old, "\x1b[201~");
    }
    first.controller.observeTerminalInput("\x1b[201~");
    mount.resolve();
    await second.controller.waitForScreenUpdates();
    const [next] = second.screens;
    keys(old, "\x1b[201~");
    keys(next, "\t", "\t", down, down, enter, "\x1b[201~");
    assert.deepEqual(first.actions, []);
    assert.deepEqual(second.actions, []);
    keys(next, "\t\t", down, enter);
    assert.deepEqual(second.actions, [["not-now", reminder]]);
  });
}

for (const signal of ["takeInput", "first input"]) {
  test(`${signal} detaches the previous session during a slow mount after a failed clear`, async (t) => {
    const mount = Promise.withResolvers();
    let takeInput;
    let old;
    let next;
    function onScreenChange(screen, handoff) {
      if (!screen && !next) throw new Error("clear failed");
      if (!old) old = screen;
      else if (screen) {
        next = screen;
        takeInput = handoff;
        return mount.promise;
      }
    }
    const first = setup(t, { onScreenChange });
    await first.round();
    keys(old, "\x1b[200~");
    await first.controller.dispose();
    await first.controller.waitForScreenUpdates();
    const second = setup(t, { onScreenChange });
    await second.round();
    keys(old, "\x1b[201");
    if (signal === "takeInput") {
      takeInput();
      // A stale chunk before the first key must not break the split closer.
      keys(old, "text");
    }
    keys(next, "~");
    keys(old, "\x1b[200~");
    keys(next, "\t\t", down, enter);
    mount.resolve();
    await second.controller.waitForScreenUpdates();
    assert.deepEqual(second.actions, [["not-now", reminder]]);
  });
}

for (const [phase, before, after] of [
  ["body", "\x1b[200~", ""],
  ["opener", "\x1b[20", "0~"],
  ["initial Escape", escape, "[200~"],
]) {
  test(`a paste split at the ${phase} stays inert across sessions on one terminal`, async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    let visible;
    function onScreenChange(screen) {
      visible = screen;
    }
    const first = setup(t, { onScreenChange });
    await first.round();
    const old = visible;
    keys(old, before);
    await first.controller.dispose();
    await first.controller.waitForScreenUpdates();
    assert.equal(visible, null);

    const second = setup(t, { onScreenChange, sessionId: "second" });
    second.state.message = { ...reminder, repo: "Other/Project" };
    await second.round("second");
    t.mock.timers.tick(50);
    // Neither of the old routes can end the new session's paste.
    keys(old, "\x1b[201~");
    first.controller.observeTerminalInput("\x1b[201~");
    keys(visible, after, "\t\t", enter, down, down, enter, "\x1b[201~");
    assert.deepEqual(first.actions, []);
    assert.deepEqual(second.actions, []);
    keys(visible, "\t\t", enter);
    assert.deepEqual(second.actions, [
      ["open", "https://github.com/Other/Project"],
    ]);
  });
}

test("terminal identity keeps a paste isolated even when mount callbacks are shared or replaced", async (t) => {
  const terminal = {};
  let visible;
  function onScreenChange(screen) {
    visible = screen;
  }
  const first = setup(t, { terminal, onScreenChange });
  await first.round();
  keys(visible, "\x1b[2");
  await first.controller.dispose();
  await first.controller.waitForScreenUpdates();
  first.controller.observeTerminalInput("00~");

  const other = setup(t, { terminal: {}, onScreenChange });
  await other.round();
  keys(visible, "\t\t", down, enter);
  assert.deepEqual(other.actions, [["not-now", reminder]]);

  const next = setup(t, { terminal });
  await next.round();
  keys(next.screens[0], "\t\t", down, enter, "\x1b[201~");
  assert.deepEqual(next.actions, []);
  keys(next.screens[0], "\t\t", down, enter);
  assert.deepEqual(next.actions, [["not-now", reminder]]);
});

test("a split closer survives a new session with a different mount callback", async (t) => {
  const terminal = {};
  const first = setup(t, { terminal });
  await first.round();
  keys(first.screens[0], "\x1b[200~text\x1b[201");
  await first.controller.dispose();
  await first.controller.waitForScreenUpdates();

  const second = setup(t, { terminal, sessionId: "second" });
  await second.round("second");
  keys(second.screens[0], "~\t\t", down, enter);
  assert.deepEqual(second.actions, [["not-now", reminder]]);
});

test("teardown waits through a pending mount and a reentrant clear", async (t) => {
  const mount = Promise.withResolvers();
  const clear = Promise.withResolvers();
  const { controller, round, screens } = setup(t, {
    async onScreenChange(screen) {
      screens.push(screen);
      if (screen) return mount.promise;
      await controller.dispose();
      await clear.promise;
    },
  });
  await round();
  await controller.dispose();
  let settled = false;
  const done = controller.waitForScreenUpdates().then(() => {
    settled = true;
  });
  mount.resolve();
  await tick();
  assert.deepEqual(screens, [screens[0], null]);
  assert.equal(settled, false);
  clear.resolve();
  await done;
  assert.equal(settled, true);
  await controller.waitForScreenUpdates();
});

test("a failed mount retires before waiters can reuse the terminal and releases its unseen ID", async (t) => {
  const mount = Promise.withResolvers();
  const clear = Promise.withResolvers();
  const { controller, round, screens, errors, actions } = setup(t, {
    onScreenChange(screen) {
      screens.push(screen);
      if (screens.length === 1) return mount.promise;
      if (!screen) return clear.promise;
    },
  });
  await round();
  const [failed] = screens;
  let finished = false;
  const done = controller.waitForScreenUpdates().then(() => {
    finished = true;
  });
  const failure = new Error("mount failed");
  mount.reject(failure);
  await tick();
  assert.deepEqual(screens, [failed, null]);
  assert.deepEqual(failed.render(80), []);
  assert.deepEqual(errors, [failure]);
  assert.equal(finished, false);
  clear.resolve();
  await done;
  await round();
  keys(screens[2], "\t", "\t", down, enter);
  assert.deepEqual(actions, [["not-now", reminder]]);
});

test("a screen that failed to mount cannot act", async (t) => {
  const failure = new Error("screen unavailable");
  let failed;
  const { round, actions, errors } = setup(t, {
    onScreenChange(screen) {
      if (screen) {
        failed = screen;
        throw failure;
      }
    },
  });
  await round();
  keys(failed, "\t", "\t", enter, down, enter);
  assert.deepEqual(failed.render(80), []);
  assert.deepEqual(errors, [failure]);
  assert.deepEqual(actions, []);
});
