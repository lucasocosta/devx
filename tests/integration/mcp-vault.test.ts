import { spawn } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { once } from "node:events";
import os from "node:os";
import path from "node:path";
import { expect, it, onTestFinished, vi } from "vitest";
import { openVault } from "../../src/runtime/vault.js";

/** Biblioteca de cofre falsa, carregada pelo processo auxiliar como a verdadeira. */
async function library(body: string) {
  const root = await mkdtemp(path.join(os.tmpdir(), "devx-vault-"));
  onTestFinished(() => rm(root, { recursive: true, force: true, maxRetries: 5 }));
  const file = path.join(root, "cofre.cjs");
  await writeFile(file, `const fs = require("node:fs"); const root = ${JSON.stringify(root)};\n${body}`);
  return { root, file };
}

it("o segredo não passa por argumentos nem pelo ambiente do processo auxiliar", async () => {
  const { root, file } = await library(`
    exports.Entry = class {
      constructor(service, account) { this.file = root + "/" + service + "-" + account; }
      getPassword() { return fs.existsSync(this.file) ? fs.readFileSync(this.file, "utf8") : null; }
      setPassword(value) {
        fs.writeFileSync(this.file, value);
        fs.writeFileSync(root + "/visivel", JSON.stringify([process.argv, process.execArgv, process.env]));
      }
      deleteCredential() {
        if (fs.existsSync(root + "/recusa")) throw new Error("recusado");
        const found = fs.existsSync(this.file); fs.rmSync(this.file, { force: true }); return found;
      }
    };`);
  const vault = openVault("servico", "conta", { library: file });
  expect(await vault.getPassword()).toBeNull();
  const secret = `segredo çã "aspas" $HOME \n ${"x".repeat(200_000)}`;
  await vault.setPassword(secret);
  expect(await vault.getPassword()).toBe(secret);
  const visible = await readFile(path.join(root, "visivel"), "utf8");
  expect(visible).toContain("--input-type=commonjs");
  expect(visible).not.toContain("segredo");
  expect([await vault.deleteCredential(), await vault.deleteCredential()]).toEqual([true, false]);
  await writeFile(path.join(root, "recusa"), "");
  await expect(vault.deleteCredential()).rejects.toThrow("recusou");
});

/** Cofre com o limite por entrada do Windows. Registra o processo auxiliar de cada acesso. */
const limited = `
  const data = () => JSON.parse(fs.existsSync(root + "/dados") ? fs.readFileSync(root + "/dados", "utf8") : "{}");
  const save = (value) => fs.writeFileSync(root + "/dados", JSON.stringify(value));
  exports.Entry = class {
    constructor(service, account) { this.account = account; fs.appendFileSync(root + "/pids", process.pid + "\\n"); }
    getPassword() {
      // Recusa só a primeira consulta, como a biblioteca real sem um cofre acessível.
      if (fs.existsSync(root + "/bloqueado")) { fs.rmSync(root + "/bloqueado"); throw new Error("bloqueado"); }
      const all = data();
      if (this.account.endsWith(".1") && fs.existsSync(root + "/troca")) {
        // Outro processo publica a credencial nova e apaga as partes da anterior.
        fs.rmSync(root + "/troca"); save({ conta: "nova" }); return null;
      }
      return all[this.account] ?? null;
    }
    setPassword(value) {
      if (value.length > 1280) throw new Error("limite");
      if (this.account.endsWith(".2") && fs.existsSync(root + "/cheio")) throw new Error("cheio");
      save({ ...data(), [this.account]: value });
    }
    deleteCredential() {
      const all = data(); const found = this.account in all; delete all[this.account]; save(all); return found;
    }
  };`;

it("no Windows, divide credenciais grandes com um só processo auxiliar por operação", async () => {
  const { root, file } = await library(limited);
  const vault = openVault("servico", "conta", { library: file, platform: "win32" });
  const stored = async () => JSON.parse(await readFile(path.join(root, "dados"), "utf8")) as Record<string, string>;
  const helpers = async () => {
    const pids = (await readFile(path.join(root, "pids"), "utf8")).trim().split("\n");
    await rm(path.join(root, "pids"));
    return new Set(pids).size;
  };

  await writeFile(path.join(root, "dados"), JSON.stringify({ conta: "gravada pela v1.2.0" }));
  expect(await vault.getPassword()).toBe("gravada pela v1.2.0");
  const grant = JSON.stringify({ access_token: "🔐ç".repeat(1_500) });
  await helpers();
  await vault.setPassword(grant);
  expect(await helpers()).toBe(1);
  expect(Object.keys(await stored()).length).toBeGreaterThan(5);
  expect(await vault.getPassword()).toBe(grant);
  expect(await helpers()).toBe(1);

  // Uma gravação recusada no meio preserva a credencial anterior e não deixa partes.
  const before = await stored();
  await writeFile(path.join(root, "cheio"), "");
  await expect(vault.setPassword("y".repeat(9_000))).rejects.toThrow("recusou");
  expect(await stored()).toEqual(before);
  await rm(path.join(root, "cheio"));

  await writeFile(path.join(root, "troca"), "");
  expect(await vault.getPassword()).toBe("nova");
  await vault.setPassword(grant);

  // Um logout interrompido deixa o índice sem as partes: conta como falta de credencial, e um novo login a refaz.
  const partial = await stored();
  delete partial[Object.keys(partial).find((key) => key.endsWith(".0"))!];
  await writeFile(path.join(root, "dados"), JSON.stringify(partial));
  expect(await vault.getPassword()).toBeNull();
  await vault.setPassword(grant);
  expect(await vault.getPassword()).toBe(grant);
  expect(await vault.deleteCredential()).toBe(true);
  expect(await stored()).toEqual({});
  await writeFile(path.join(root, "bloqueado"), "");
  await expect(vault.getPassword()).rejects.toThrow("recusou");
  await expect(openVault("servico", "conta", { library: file, platform: "linux" }).setPassword(grant)).rejects.toThrow("recusou");
});

it("no Windows, só a falta de uma parte conta como falta de credencial, e a leitura espera uma troca em curso", async () => {
  const { root, file } = await library(`
    const index = "parts:00000000-0000-0000-0000-000000000000:1";
    let first;
    exports.Entry = class {
      constructor(service, account) { this.account = account; }
      getPassword() {
        first ??= Date.now();
        // Não é texto: um erro que o devx não previu.
        if (fs.existsSync(root + "/estranho")) return this.account === "conta" ? index : { toString: null, valueOf: null };
        if (this.account !== "conta") return null;
        return Date.now() - first >= 40 ? "nova" : index;
      }
    };`);
  const vault = openVault("servico", "conta", { library: file, platform: "win32" });
  expect(await vault.getPassword()).toBe("nova");
  await writeFile(path.join(root, "estranho"), "");
  await expect(vault.getPassword()).rejects.toThrow(TypeError);
});

it("no Windows, o fim do processo auxiliar durante a limpeza não informa que a credencial nova não foi salva", async () => {
  const { root, file } = await library(`${limited}
    exports.Entry.prototype.deleteCredential = () => process.kill(process.pid, "SIGKILL");`);
  const vault = openVault("servico", "conta", { library: file, platform: "win32" });
  await vault.setPassword("x".repeat(3_000));
  await vault.setPassword("nova");
  expect(await vault.getPassword()).toBe("nova");
  expect(JSON.parse(await readFile(path.join(root, "dados"), "utf8")).conta).toBe("nova");
  await vault.setPassword("x".repeat(3_000));
  await expect(vault.deleteCredential()).rejects.toThrow("interrompido");
});

it("um cofre que bloqueia a própria thread não trava o devx, respeita o limite e o cancelamento", async () => {
  const { root, file } = await library(`
    exports.Entry = class {
      constructor() {
        fs.writeFileSync(root + "/pid", String(process.pid));
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0);
      }
    };`);
  const vault = openVault("servico", "conta", { library: file, timeoutMs: 1_500 });
  let ticks = 0;
  const clock = setInterval(() => ticks++, 10);
  onTestFinished(() => clearInterval(clock));
  await expect(vault.getPassword()).rejects.toThrow("a tempo");
  expect(ticks).toBeGreaterThan(10);

  await rm(path.join(root, "pid"));
  const controller = new AbortController();
  const pending = openVault("servico", "conta", { library: file }).getPassword(controller.signal);
  pending.catch(() => {});
  const pid = await vi.waitFor(async () => {
    const value = Number(await readFile(path.join(root, "pid"), "utf8"));
    expect(value).toBeGreaterThan(0);
    return value;
  }, 5_000);
  controller.abort(new Error("cancelado"));
  await expect(pending).rejects.toThrow("cancelado");
  await vi.waitFor(() => expect(() => process.kill(pid, 0)).toThrow(), 5_000);
});

it.runIf(process.platform === "linux")("um Ctrl+C encerra o devx com o D-Bus mudo", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "devx-dbus-"));
  onTestFinished(() => rm(root, { recursive: true, force: true }));
  const bus = createServer((socket) => {
    socket.on("error", () => {});
    socket.resume();
  }).listen(path.join(root, "bus"));
  await once(bus, "listening");
  onTestFinished(() => { bus.close(); });
  await mkdir(path.join(root, ".devx"));
  await writeFile(path.join(root, ".devx", "config.toml"),
    '[mcp_servers.demo]\ntype = "http"\nurl = "http://127.0.0.1:9/mcp"\n');
  const child = spawn(process.execPath, ["--import", "tsx", "src/cli.ts", "mcp", "login", "demo", "--cwd", root], {
    env: { ...process.env, HOME: root, DBUS_SESSION_BUS_ADDRESS: `unix:path=${path.join(root, "bus")}` },
    stdio: "pipe",
    // Grupo próprio: como no terminal, o Ctrl+C vai para o grupo do devx.
    detached: true,
  });
  let output = "";
  child.stdout.on("data", (chunk) => { output += chunk; });
  child.stderr.on("data", (chunk) => { output += chunk; });
  onTestFinished(() => { try { process.kill(-child.pid!, "SIGKILL"); } catch { /* já encerrou */ } });
  await once(bus, "connection");
  process.kill(-child.pid!, "SIGINT");
  const [code] = await once(child, "exit", { signal: AbortSignal.timeout(4_000) });
  expect(output).toContain("Login MCP cancelado.");
  expect(code).toBe(1);
}, 20_000);

/** Executa uma gravação em um processo cujo `spawn` foi trocado por `fake` e devolve o que ele imprimiu. */
async function saveWith(fake: string, library: string, platform: string = process.platform) {
  const module = new URL("../../src/runtime/vault.ts", import.meta.url).href;
  const child = spawn(process.execPath, ["--import", "tsx", "--input-type=module", "-e", `
    import cp from "node:child_process";
    import { syncBuiltinESMExports } from "node:module";
    const { spawn } = cp;
    let births = 0;
    cp.spawn = (...args) => { births++; ${fake} };
    syncBuiltinESMExports();
    const { openVault } = await import(${JSON.stringify(module)});
    const controller = new AbortController();
    const result = await openVault("servico", "conta", { library: ${JSON.stringify(library)}, timeoutMs: 8_000, platform: "${platform}" })
      .setPassword("novo", controller.signal).then(() => "gravou", (error) => error.message);
    controller.abort();
    console.log(result, births);
  `], { stdio: ["ignore", "pipe", "ignore"] });
  onTestFinished(() => { child.kill("SIGKILL"); });
  let output = "";
  child.stdout.on("data", (chunk) => { output += chunk; });
  const [code] = await once(child, "close", { signal: AbortSignal.timeout(15_000) });
  return `${output.trim()} ${code}`;
}

/** Os primeiros auxiliares terminam como no Windows quando um Ctrl+C os encerra. */
const interrupted = (times: number) => `const helper = spawn(...args);
  if (births <= ${times}) {
    const { emit } = helper;
    helper.emit = (name, ...rest) => emit.call(helper, name, ...(name === "exit" ? [0xc000013a, null] : rest));
    helper.kill("SIGKILL");
  }
  return helper;`;

const signaled = (times: number) =>
  `const helper = spawn(...args); if (births <= ${times}) helper.kill("SIGINT"); return helper;`;
const systems: [string, (times: number) => string, string][] = [
  // No Windows, o sinal não aparece no fim do processo, só o código.
  ...(process.platform === "win32" ? [] : [["Linux e macOS", signaled, "linux"] as [string, typeof signaled, string]]),
  ["Windows", interrupted, "win32"],
];

it.each(systems)("um Ctrl+C no instante em que o processo auxiliar nasce não perde a gravação (%s)", async (_system, fake, platform) => {
  const { root, file } = await library(`
    exports.Entry = class {
      getPassword() { return null; }
      setPassword(value) { fs.appendFileSync(root + "/gravado", value); }
    };`);
  expect(await saveWith(fake(1), file, platform)).toBe("gravou 2 0");
  expect(await readFile(path.join(root, "gravado"), "utf8")).toBe("novo");
  // Nem vários seguidos.
  expect(await saveWith(fake(12), file, platform)).toBe("gravou 13 0");
  expect(await readFile(path.join(root, "gravado"), "utf8")).toBe("novonovo");
}, 30_000);

it.each(systems)("um Ctrl+C que não cessa não cria processos auxiliares sem limite (%s)", async (_system, fake, platform) => {
  const [, message, births] = /^(.*) (\d+) 0$/.exec(await saveWith(fake(Infinity), "nenhuma", platform))!;
  expect(message).toBe("O acesso ao cofre foi interrompido.");
  expect(Number(births)).toBeLessThan(50);
}, 20_000);

it("não derruba o devx quando o sistema não consegue criar o processo auxiliar", async () => {
  const refuse = `throw new Error("spawn ENOMEM");`;
  expect(await saveWith(refuse, "nenhuma")).toBe("spawn ENOMEM 1 0");
  expect(await saveWith(`if (births > 1) ${refuse} ${interrupted(1)}`, "nenhuma")).toBe("spawn ENOMEM 2 0");
}, 20_000);

it.runIf(process.platform !== "win32")("Ctrl+C do terminal não interrompe uma gravação que o devx decidiu concluir", async () => {
  const { root, file } = await library(`
    exports.Entry = class { setPassword(value) { fs.writeFileSync(root + "/gravado", value); } };`);
  const module = new URL("../../src/runtime/vault.ts", import.meta.url).href;
  const child = spawn(process.execPath, ["--import", "tsx", "--input-type=module", "-e", `
    const { openVault } = await import(${JSON.stringify(module)});
    process.on("SIGINT", () => {});
    console.log("pronto");
    await openVault("servico", "conta", { library: ${JSON.stringify(file)} }).setPassword("novo")
      .then(() => console.log("gravou"), () => console.log("falhou"));
  `], { stdio: ["ignore", "pipe", "ignore"], detached: true });
  onTestFinished(() => { try { process.kill(-child.pid!, "SIGKILL"); } catch { /* já encerrou */ } });
  await once(child.stdout, "data");
  const interrupts = setInterval(() => { try { process.kill(-child.pid!, "SIGINT"); } catch { /* já encerrou */ } }, 5);
  onTestFinished(() => clearInterval(interrupts));
  const [result] = await once(child.stdout, "data", { signal: AbortSignal.timeout(10_000) });
  expect(String(result).trim()).toBe("gravou");
  expect(await readFile(path.join(root, "gravado"), "utf8")).toBe("novo");
}, 20_000);

it("o worker só devolve códigos de erro conhecidos e nunca a mensagem da biblioteca", async () => {
  const { file } = await library(`
    exports.Entry = class {
      setPassword(value) { throw Object.assign(new Error("tempoSECRET"), { code: value }); }
    };`);
  const vault = openVault("servico", "conta", { library: file, platform: "linux" });
  for (const code of ["EACCES", "ERR_DLOPEN_FAILED", "TOKEN_PRIVADO", "eacces"]) {
    const error = await vault.setPassword(code).catch(reason => reason);
    expect(error.message).toBe("O cofre recusou a operação.");
    expect(error.code).toBe(["EACCES", "ERR_DLOPEN_FAILED"].includes(code) ? code : undefined);
  }
});
