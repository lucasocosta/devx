import { readFileSync, readlinkSync } from "node:fs";
import path from "node:path";
import { isatty } from "node:tty";
/** O processo pai ignora SIGHUP, como um shell iniciado por nohup ou depois de `trap '' HUP`. */
function parentIgnoresHangup() {
    const mask = /^SigIgn:\s*([0-9a-f]+)$/m.exec(readFileSync(`/proc/${process.ppid}/status`, "utf8"))?.[1];
    return mask !== undefined && (BigInt(`0x${mask}`) & 1n) === 1n;
}
/** O nohup do GNU troca a entrada do terminal por /dev/null aberto só para escrita. */
function inputClosedByNohup() {
    const flags = /^flags:\s*([0-7]+)$/m.exec(readFileSync("/proc/self/fdinfo/0", "utf8"))?.[1];
    return flags !== undefined && (Number.parseInt(flags, 8) & 3) === 1 && readlinkSync("/proc/self/fd/0") === "/dev/null";
}
/**
 * Indica se a execução deve sobreviver ao SIGHUP, como sob nohup. O Node restaura a ação padrão do
 * sinal ao iniciar: o SigIgn do próprio processo nunca o mostra, e é preciso procurar outros sinais.
 */
export function isHangupIgnored() {
    // O nohup nunca deixa a saída no terminal. Com ela no terminal, a execução termina junto.
    if (process.platform === "win32" || process.stdout.isTTY || process.stderr.isTTY)
        return false;
    // Bash e zsh exportam em "_" o caminho do comando digitado.
    if (path.basename(process.env._ ?? "") === "nohup")
        return true;
    if (process.platform !== "linux")
        return !isatty(0);
    return [parentIgnoresHangup, inputClosedByNohup].some(check => {
        try {
            return check();
        }
        catch {
            return false;
        }
    });
}
//# sourceMappingURL=hangup.js.map