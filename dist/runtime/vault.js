import { spawn } from "node:child_process";
import { createRequire } from "node:module";
/** Inclui o tempo para a pessoa desbloquear o cofre. */
const VAULT_TIMEOUT_MS = 60_000;
/** Um cofre que já esgotou o tempo não atrasa de novo cada etapa da mesma execução. */
const MUTE_VAULT_TIMEOUT_MS = 5_000;
const WORKER = `
const { parentPort, workerData } = require("node:worker_threads");
try {
  const { Entry } = require(workerData.library);
  const entry = new Entry(workerData.service, workerData.account);
  parentPort.postMessage({ value: entry[workerData.method](...workerData.args) });
} catch {
  parentPort.postMessage({ failed: true });
}`;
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
  worker.once("message", (reply) => process.send(reply));
  worker.once("error", () => process.send({ failed: true }));
});`;
let mute = false;
/** O segredo só passa pelo canal IPC: nunca por argumentos, ambiente ou arquivo. */
function call(service, account, method, args, signal, options) {
    return new Promise((resolve, reject) => {
        signal?.throwIfAborted();
        const library = options.library ?? createRequire(import.meta.url).resolve("@napi-rs/keyring");
        const child = spawn(process.execPath, ["--input-type=commonjs", "-e", HELPER], {
            stdio: ["ignore", "ignore", "ignore", "ipc"],
            env: { ...process.env, NODE_OPTIONS: "" },
            windowsHide: true,
            // Fora do grupo do terminal: um Ctrl+C antes de o auxiliar tratar o sinal interromperia uma gravação.
            detached: process.platform !== "win32",
        });
        const settle = (finish) => {
            clearTimeout(timer);
            signal?.removeEventListener("abort", abort);
            child.kill("SIGKILL");
            if (child.connected)
                child.disconnect();
            child.unref();
            finish();
        };
        const fail = (reason) => settle(() => reject(reason));
        const abort = () => fail(signal.reason);
        const timer = setTimeout(() => {
            mute = true;
            fail(new Error("O cofre não respondeu a tempo."));
        }, options.timeoutMs ?? (mute ? MUTE_VAULT_TIMEOUT_MS : VAULT_TIMEOUT_MS));
        signal?.addEventListener("abort", abort, { once: true });
        child.on("error", fail);
        child.once("exit", () => fail(new Error("O acesso ao cofre foi interrompido.")));
        child.once("message", (reply) => {
            mute = false;
            if (reply.failed)
                fail(new Error("O cofre recusou a operação."));
            else
                settle(() => resolve(reply.value));
        });
        child.send({ library, service, account, method, args }, (error) => { if (error)
            fail(error); });
    });
}
/** Mesmos serviço, conta e biblioteca da v1.2.0. O binário também é o mesmo, do que depende o acesso no macOS. */
export function openVault(service, account, options = {}) {
    return {
        getPassword: (signal) => call(service, account, "getPassword", [], signal, options),
        setPassword: async (value, signal) => {
            await call(service, account, "setPassword", [value], signal, options);
        },
        deleteCredential: (signal) => call(service, account, "deleteCredential", [], signal, options),
    };
}
//# sourceMappingURL=vault.js.map