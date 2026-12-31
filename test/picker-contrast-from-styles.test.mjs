import test from "node:test";
import assert from "node:assert/strict";
import {
  contrastRatio,
  meetsContrast,
} from "../packages/picker/src/accessibility.ts";
import {
  PICKER_COLOURS,
  PICKER_STYLE,
} from "../packages/picker/src/picker-view.ts";

function declarationsFor(css, target, focused = false) {
  const result = {};
  for (const [, selectorText, body] of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const declarations = Object.fromEntries(
      body.split(";").flatMap((part) => {
        const colon = part.indexOf(":");
        return colon < 0
          ? []
          : [
              [
                part.slice(0, colon).trim().toLowerCase(),
                part.slice(colon + 1).trim(),
              ],
            ];
      }),
    );
    for (const rawSelector of selectorText.split(",")) {
      const selector = rawSelector.trim();
      const isFocus = selector.endsWith(":focus-visible");
      const base = isFocus
        ? selector.slice(0, -":focus-visible".length)
        : selector;
      if (isFocus && !focused) continue;
      if (
        base === target ||
        base === "*" ||
        (target === ":root" && base === ":root")
      ) {
        Object.assign(result, declarations);
      }
    }
  }
  return result;
}

function contrastProblems(css) {
  const root = declarationsFor(css, ":root");
  const body = declarationsFor(css, "body");
  const pageBackground = root.background ?? body.background;
  const bodyColor = body.color ?? root.color;
  const problems = [];

  function checkText(name, foreground, background) {
    if (
      !foreground ||
      !background ||
      !/^#[\da-f]{6}$/i.test(foreground) ||
      !/^#[\da-f]{6}$/i.test(background)
    ) {
      problems.push(`unsupported-colors:${name}`);
    } else if (!meetsContrast(foreground, background, "text")) {
      problems.push(`text:${name}`);
    }
  }

  checkText("body", bodyColor, pageBackground);
  const link = declarationsFor(css, "a");
  checkText("link", link.color ?? bodyColor, pageBackground);
  const error = declarationsFor(css, ".error");
  checkText("error", error.color ?? bodyColor, pageBackground);
  const live = declarationsFor(css, "[aria-live]");
  checkText("live", live.color ?? bodyColor, pageBackground);

  for (const tag of ["input", "select", "button"]) {
    const effective = declarationsFor(css, tag);
    checkText(
      tag,
      effective.color ?? bodyColor,
      effective.background ?? pageBackground,
    );
    const border = /(?:^|\s)(#[\da-f]{6})(?:\s|$)/i.exec(
      effective.border ?? "",
    )?.[1];
    if (
      !border ||
      !effective.background ||
      !meetsContrast(border, effective.background, "control")
    ) {
      problems.push(`border:${tag}`);
    }
  }

  const focus = declarationsFor(css, "", true);
  const outline = focus.outline;
  const outlineColor = /(?:^|\s)(#[\da-f]{6})(?:\s|$)/i.exec(
    outline ?? "",
  )?.[1];
  const offset = Number.parseFloat(focus["outline-offset"] ?? "0");
  if (!outlineColor || !Number.isFinite(offset)) {
    problems.push("focus:outline");
  } else {
    for (const tag of ["input", "select", "button"]) {
      const adjacent =
        offset >= 0
          ? pageBackground
          : (declarationsFor(css, tag).background ?? pageBackground);
      if (!adjacent || !meetsContrast(outlineColor, adjacent, "control")) {
        problems.push(`focus:contrast:${tag}`);
      }
    }
  }

  return problems;
}

test("checks text, controls, borders, and focus against the resolved picker styles", () => {
  assert.deepEqual(contrastProblems(PICKER_STYLE), ["border:button"]);
  assert.equal(contrastRatio("#0b4fa8", "#ffffff") >= 3, true);
});

test("detects a low contrast stylesheet override while palette tokens still pass", () => {
  const alteredStyle = PICKER_STYLE.replace(
    "button { color: #ffffff; background: #0b4fa8;",
    "button { color: #ffffff; background: #ffffff;",
  );

  assert.ok(
    PICKER_COLOURS.every(({ foreground, background, use }) =>
      meetsContrast(foreground, background, use),
    ),
  );
  assert.ok(contrastProblems(alteredStyle).includes("text:button"));
});
