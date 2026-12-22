import React from "react";
import { Box } from "ink";
import { render } from "ink-testing-library";
import stringWidth from "string-width";
import { afterEach, expect, it, vi } from "vitest";
import { HeldDraft, InteractiveComposer } from "../../src/tui/components/InteractiveComposer.js";
import { UserInputPrompt } from "../../src/tui/components/UserInputPrompt.js";

let app: ReturnType<typeof render>;
afterEach(() => app.unmount());

const samples = {
  "acento decomposto": "ação é já".normalize("NFD"),
  "hangul decomposto": "한국".normalize("NFD"),
  "caractere largo": "你好 🚀",
  "tabulação": "a\tb",
};
/** Larguras das linhas que têm borda dos dois lados. */
const boxed = (frame: string) => frame.split("\n").filter((line) => /^\s*[│╭╰]/.test(line)).map((line) => stringWidth(line.trim()));

it.each(Object.entries(samples))("mantém a borda do composer alinhada com %s", (_name, value) => {
  for (const text of [value, value.repeat(30)]) {
    app = render(<Box width={60}><InteractiveComposer mode="running" value={text} /></Box>);
    expect(new Set(boxed(app.lastFrame()!)), app.lastFrame()).toEqual(new Set([60]));
    app.unmount();
  }
  app = render(<Box width={60} borderStyle="round"><HeldDraft value={value} /></Box>);
  expect(new Set(boxed(app.lastFrame()!)), app.lastFrame()).toEqual(new Set([60]));
});

it.each(Object.entries(samples))("mantém a borda da resposta ao agente com %s e envia o texto original", async (_name, value) => {
  const onResolve = vi.fn();
  app = render(<UserInputPrompt onResolve={onResolve} request={{ workflowId: "w", stageId: "s", stageTitle: "Etapa",
    agentId: "dev", attempt: 1, id: "u1", question: "Qual?", allowFreeform: true } as never} />);
  const empty = new Set(boxed(app.lastFrame()!));
  await vi.waitFor(() => expect(app.stdin.listenerCount("readable")).toBeGreaterThan(0));
  app.stdin.write(value);
  await vi.waitFor(() => expect(app.lastFrame()).toContain("❯ " + value.normalize("NFC").replace("\t", "    ")));
  expect(new Set(boxed(app.lastFrame()!)), app.lastFrame()).toEqual(empty);
  app.stdin.write("\r");
  await vi.waitFor(() => expect(onResolve).toHaveBeenCalledWith(expect.objectContaining({ answer: value })));
});
