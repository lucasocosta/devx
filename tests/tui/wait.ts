import { vi } from "vitest";
import type { WorkflowEngine } from "../../src/index.js";

/**
 * Limites compartilhados das esperas da TUI. O relógio só detecta travamentos, pois outros
 * processos podem ocupar a CPU. A lentidão da própria TUI aparece na CPU que este processo gasta,
 * que não depende da carga da máquina.
 */
const CLOCK_LIMIT_MS = 45_000;
const CPU_LIMIT_MS = 5_000;
/** Tempo de um processo filho que abre e fecha a TUI. */
export const CHILD_LIMIT_MS = 60_000;

vi.setConfig({ testTimeout: 120_000 });

const cpuMs = () => {
  const { user, system } = process.cpuUsage();
  return (user + system) / 1000;
};

/** Repete a verificação até ela passar; ao esgotar um limite, lança o último erro. */
export async function waitFor<T>(check: () => T | Promise<T>): Promise<T> {
  const clock = performance.now();
  const cpu = cpuMs();
  for (;;) {
    try {
      return await check();
    } catch (error) {
      const exceeded = performance.now() - clock > CLOCK_LIMIT_MS ? `${CLOCK_LIMIT_MS / 1000} s`
        : cpuMs() - cpu > CPU_LIMIT_MS ? `${CPU_LIMIT_MS / 1000} s de CPU` : undefined;
      if (exceeded) {
        if (error instanceof Error) error.message = `Tempo esgotado (${exceeded}). ${error.message}`;
        throw error;
      }
    }
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

export function waitForFrame(getFrame: () => string | undefined, predicate: (frame: string) => boolean): Promise<string> {
  return waitFor(() => {
    const frame = getFrame() ?? "";
    if (!predicate(frame)) throw new Error(`Último frame da TUI:\n${frame || "(vazio)"}`);
    return frame;
  });
}

/** Espera o Ink escutar o teclado: uma tecla enviada antes disso se perde. */
export function waitForKeyboard(app: { stdin: { listenerCount: (event: "readable") => number } }): Promise<void> {
  return waitFor(() => {
    if (!app.stdin.listenerCount("readable")) throw new Error("O teclado não foi ligado.");
  });
}

/**
 * A tela mostra o resultado pouco antes de a execução liberar o workflow instalado. Chame a função
 * devolvida depois de fechar a TUI: apagar a pasta nesse intervalo falha.
 */
export function trackRuns(engine: WorkflowEngine): () => Promise<void> {
  const run = vi.spyOn(engine, "run");
  return async () => {
    await Promise.allSettled(run.mock.results.map(({ value }) => value));
  };
}
