import { spawnSync } from "node:child_process";
import { describe, expect, it, vi } from "vitest";
import { DISABLE_MOUSE_TRACKING, ENABLE_MOUSE_TRACKING } from "../../src/tui/mouse.js";
import { enterFullScreen } from "../../src/tui/run-tui.js";
import { CHILD_LIMIT_MS } from "./wait.js";

describe("tela alternativa do Ink", () => {
  it("ignora saídas redirecionadas e restaura uma única vez", () => {
    const write = vi.fn();
    enterFullScreen({ isTTY: false, write } as unknown as NodeJS.WriteStream)();
    expect(write).not.toHaveBeenCalled();
    const restore = enterFullScreen({ isTTY: true, write } as unknown as NodeJS.WriteStream);
    restore();
    restore();
    expect(write.mock.calls.flat()).toEqual(["\x1b[?1049h\x1b[2J\x1b[H", "\x1b[?1049l"]);
  });

  it.each(["SIGINT", "SIGTERM", "SIGHUP", "normal", "erro", "Esc", "Ctrl+C"])("restaura a tela no encerramento por %s", (reason) => {
    // Isolate Ink's process-wide console and signal handlers from Vitest.
    const child = spawnSync(process.execPath, ["--import", "tsx", "--input-type=module", "-e", `
      import { renderTui } from "./src/tui/run-tui.tsx";
      import React from "react";
      import { PassThrough } from "node:stream";
      import { HarnessApp } from "./src/tui/App.tsx";
      import { createHarness } from "./src/index.ts";
      Object.defineProperties(process.stdout, {isTTY: {value: true}, columns: {value: 80}, rows: {value: 24}});
      const reason = ${JSON.stringify(reason)};
      try {
        await renderTui((finish) => {
          if (reason === "erro") throw Error("falha de montagem");
          const stdin = Object.assign(new PassThrough(), { isTTY: true, setRawMode() {}, ref() {}, unref() {} });
          Object.defineProperty(process, "stdin", {value: stdin});
          const { engine } = createHarness({ workingDirectory: process.cwd(), mock: true });
          if (reason === "normal") finish();
          else if (reason.startsWith("SIG")) setTimeout(() => process.emit(reason), 100);
          else setTimeout(() => stdin.write(reason === "Esc" ? "\\x1b" : "\\x03"), 100);
          return React.createElement(HarnessApp, {
            engine, runtimeName: "mock", sandboxKind: "local", interactiveLoop: true,
            fullScreen: true, runOptions: { workingDirectory: process.cwd() },
          });
        }, true);
      } catch (error) {
        if (error.message !== "falha de montagem") throw error;
        process.stdout.write("falha capturada");
      }
    `], { encoding: "utf8", timeout: CHILD_LIMIT_MS });
    expect(child.status, child.stderr).toBe(reason === "SIGINT" ? 130 : reason === "SIGTERM" ? 143 : reason === "SIGHUP" ? 129 : 0);
    expect(child.stdout).toContain("\x1b[?1049h");
    expect(child.stdout.split("\x1b[2J")).toHaveLength(2);
    expect(child.stdout.split("\x1b[?1049l")).toHaveLength(2);
    if (reason !== "erro") expect(child.stdout).toContain(ENABLE_MOUSE_TRACKING);
    const disable = child.stdout.indexOf(DISABLE_MOUSE_TRACKING);
    expect(disable).toBeGreaterThan(child.stdout.lastIndexOf(ENABLE_MOUSE_TRACKING));
    expect(disable).toBeLessThan(child.stdout.indexOf("\x1b[?1049l"));
    if (reason === "erro") expect(child.stdout).toContain("\x1b[?1049lfalha capturada");
  });
});
