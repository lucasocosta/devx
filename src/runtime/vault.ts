import { spawn, type ChildProcess } from "node:child_process";
import { createRequire } from "node:module";
import { setTimeout as delay } from "node:timers/promises";
import { CredentialTooLargeError, IncompleteCredentialError, windowsMcpStore } from "./windows-mcp-store.js";

/** Inclui o tempo para a pessoa desbloquear o cofre. */
const VAULT_TIMEOUT_MS = 60_000;
/** Um cofre que já esgotou o tempo não atrasa de novo cada etapa da mesma execução. */
const MUTE_VAULT_TIMEOUT_MS = 5_000;

const safeCodes = [
  "EACCES", "EPERM", "EROFS", "ENOSPC", "EMFILE", "ENOENT", "EBUSY",
  "ERR_DLOPEN_FAILED", "MODULE_NOT_FOUND", "ERR_MODULE_NOT_FOUND",
];

const WORKER = `
const { parentPort, workerData } = require("node:worker_threads");
parentPort.on("message", ({ id, account, method, args }) => {
  try {
    const { Entry } = require(workerData.library);
    const entry = new Entry(workerData.service, account);
    parentPort.postMessage({ id, value: entry[method](...args) });
  } catch (error) {
    const code = ${JSON.stringify(safeCodes)}.find(candidate => candidate === error?.code);
    parentPort.postMessage({ id, failed: true, ...(code ? { code } : {}) });
  }
});`;

/**
 * A biblioteca do cofre bloqueia a thread que a chama e, presa, impede até o encerramento normal do
 * processo. Por isso ela roda em uma thread do processo auxiliar, que se mata se o devx sumir. Só o devx
 * decide o que fazer com o Ctrl+C: no Windows, o do terminal chega aos dois.
 */
const HELPER = `
const { Worker } = require("node:worker_threads");
process.on("SIGINT", () => {});
process.on("disconnect", () => process.kill(process.pid, "SIGKILL"));
process.once("message", (workerData) => {
  const worker = new Worker(${JSON.stringify(WORKER)}, { eval: true, workerData });
  worker.on("message", (reply) => process.send(reply));
  worker.once("error", () => process.kill(process.pid, "SIGKILL"));
  process.on("message", (request) => worker.postMessage(request));
});`;

type Method = "getPassword" | "setPassword" | "deleteCredential";
type Request = { id: number; account: string; method: Method; args: string[] };
type Reply = { id: number; value?: unknown; failed?: boolean; code?: string };
type Entry = ReturnType<typeof windowsMcpStore>;
export type VaultOptions = { library?: string; timeoutMs?: number; platform?: NodeJS.Platform };

/** Código de saída de um processo encerrado por Ctrl+C no Windows (STATUS_CONTROL_C_EXIT). */
const WINDOWS_CTRL_C = 0xc000013a;
/**
 * Vezes em que um auxiliar morto por Ctrl+C ao nascer é refeito, com pausa crescente a cada RESTART_BURST. As
 * outras são imediatas: logo depois de um sinal é quando há mais tempo até o próximo.
 */
const MAX_RESTARTS = 40;
const RESTART_BURST = 5;
const RESTART_PAUSE_MS = 2;
/** Pausa entre as leituras de uma credencial em troca por outro processo. */
const REREAD_PAUSE_MS = 50;

class VaultRefusal extends Error {}
class VaultTimeout extends Error {}
class VaultInterrupted extends Error {}

/** Só devolve texto definido aqui, mesmo quando a origem do erro é externa. */
export function vaultFailureDetail(error: unknown): string | undefined {
  const code = (error as NodeJS.ErrnoException | null)?.code;
  if (code && safeCodes.includes(code)) return code;
  if (error instanceof VaultRefusal) return "o cofre recusou a operação";
  if (error instanceof VaultTimeout) return "o cofre não respondeu a tempo";
  if (error instanceof VaultInterrupted) return "acesso ao cofre interrompido";
  if (error instanceof IncompleteCredentialError) return "credencial incompleta";
  if (error instanceof CredentialTooLargeError) return "credencial muito grande";
  return undefined;
}

let mute = false;

/**
 * Executa a operação com um só processo auxiliar, mesmo que ela use várias entradas do cofre.
 * O segredo só passa pelo canal IPC: nunca por argumentos, ambiente ou arquivo.
 */
function withHelper<T>(
  service: string, signal: AbortSignal | undefined, options: VaultOptions,
  operation: (entry: (account: string) => Entry) => Promise<T>,
) {
  return new Promise<T>((resolve, reject) => {
    signal?.throwIfAborted();
    const library = options.library ?? createRequire(import.meta.url).resolve("@napi-rs/keyring");
    const pending = new Map<number, { request: Request; resolve: (value: unknown) => void; reject: (reason: unknown) => void }>();
    let ended: { reason: unknown } | undefined;
    let requests = 0;
    let restarts = 0;
    let restart: NodeJS.Timeout | undefined;
    let child: ChildProcess | undefined;
    const settle = (reason: unknown, finish: () => void) => {
      if (ended) return;
      ended = { reason };
      clearTimeout(timer);
      clearTimeout(restart);
      signal?.removeEventListener("abort", abort);
      child?.kill("SIGKILL");
      if (child?.connected) child.disconnect();
      child?.unref();
      finish();
      for (const { reject: refuse } of pending.values()) refuse(reason);
    };
    const fail = (reason: unknown) => settle(reason, () => reject(reason));
    const abort = () => fail(signal!.reason);
    const timer = setTimeout(() => {
      mute = true;
      fail(new VaultTimeout("O cofre não respondeu a tempo."));
    }, options.timeoutMs ?? (mute ? MUTE_VAULT_TIMEOUT_MS : VAULT_TIMEOUT_MS));
    signal?.addEventListener("abort", abort, { once: true });
    // Uma falha de envio significa que o auxiliar morreu, e "exit" diz como.
    const send = (message: object) => child?.send?.(message, () => {});
    const launch = () => {
      try {
        child = spawn(process.execPath, ["--input-type=commonjs", "-e", HELPER], {
          stdio: ["ignore", "ignore", "ignore", "ipc"],
          env: { ...process.env, NODE_OPTIONS: "" },
          windowsHide: true,
          // Fora do grupo do terminal: um Ctrl+C antes de o auxiliar tratar o sinal interromperia uma gravação.
          detached: process.platform !== "win32",
        });
      } catch (error) {
        // Falta de memória ou de permissão: sem auxiliar, o cofre está indisponível.
        return fail(error);
      }
      child.on("error", fail);
      child.once("exit", (code, killedBy) => {
        // O auxiliar ignora o Ctrl+C desde que começa: morrer por ele é ter nascido durante um, sem executar nada.
        if ((killedBy === "SIGINT" || code === WINDOWS_CTRL_C) && !ended && restarts < MAX_RESTARTS) {
          if (++restarts % RESTART_BURST) launch();
          else restart = setTimeout(launch, restarts * RESTART_PAUSE_MS);
        } else fail(new VaultInterrupted("O acesso ao cofre foi interrompido."));
      });
      child.on("message", ({ id, value, failed, code }: Reply) => {
        mute = false;
        const request = pending.get(id);
        pending.delete(id);
        if (failed) request?.reject(Object.assign(new VaultRefusal("O cofre recusou a operação."), code ? { code } : {}));
        else request?.resolve(value);
      });
      send({ library, service });
      for (const { request } of pending.values()) send(request);
    };
    launch();
    const entry = (account: string): Entry => {
      const call = <R>(method: Method, ...args: string[]) => new Promise<R>((done, refuse) => {
        if (ended) return refuse(ended.reason);
        const request = { id: requests++, account, method, args };
        pending.set(request.id, { request, resolve: done as (value: unknown) => void, reject: refuse });
        send(request);
      });
      return {
        getPassword: () => call<string | null>("getPassword"),
        setPassword: (value) => call<void>("setPassword", value),
        deleteCredential: () => call<boolean>("deleteCredential"),
      };
    };
    operation(entry).then((value) => settle(undefined, () => resolve(value)), fail);
  });
}

/**
 * Mesmos serviço, contas, biblioteca e divisão das versões 1.2.0 e 1.2.1. O binário também é o mesmo, do que
 * depende o acesso no macOS.
 */
export function openVault(service: string, account: string, options: VaultOptions = {}) {
  const split = (options.platform ?? process.platform) === "win32";
  const run = <T>(signal: AbortSignal | undefined, operation: (store: Entry) => Promise<T>, published?: () => void) =>
    withHelper(service, signal, options, (entry) =>
      operation(split ? windowsMcpStore((suffix) => entry(account + suffix), published) : entry(account)));
  return {
    getPassword: (signal?: AbortSignal) => run(signal, async (store) => {
      if (!split) return store.getPassword();
      for (let attempt = 0; attempt < 3; attempt++) {
        if (attempt) await delay(REREAD_PAUSE_MS);
        try {
          return await store.getPassword();
        } catch (error) {
          // Qualquer outro erro, tratado como falta de credencial, esconderia um cofre indisponível.
          if (!(error instanceof IncompleteCredentialError)) throw error;
          // Outro processo pode ter trocado a credencial entre a leitura do índice e a das partes.
        }
      }
      // Um logout interrompido deixou só o índice. O próximo login grava outra e remove as partes restantes.
      return null;
    }),
    setPassword: async (value: string, signal?: AbortSignal) => {
      let published = false;
      await run(signal, (store) => store.setPassword(value), () => { published = true; }).catch((error) => {
        if (!published) throw error;
      });
    },
    deleteCredential: (signal?: AbortSignal) => run(signal, (store) => store.deleteCredential()),
  };
}
