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
