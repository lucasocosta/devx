import { spawn, spawnSync } from "node:child_process";
import { access, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { withFileLock } from "../../src/core/file-lock.js";
import { SessionStore, WorkflowStore } from "../../src/index.js";

let project: string;
let home: string;
beforeEach(async () => {
  project = await mkdtemp(path.join(os.tmpdir(), "devx-cli-saida-"));
  home = await mkdtemp(path.join(os.tmpdir(), "devx-cli-saida-home-"));
});
afterEach(async () => {
  await rm(project, { recursive: true, force: true, maxRetries: 3 });
  await rm(home, { recursive: true, force: true, maxRetries: 3 });
});

const env = () => ({ ...process.env, HOME: home, USERPROFILE: home, DEVX_HOME: "", CI: "" });
const cli = (...args: string[]) => ["--import", "tsx", "src/cli.ts", ...args, "--cwd", project];

async function workflow(id: string, toml: string) {
  const dir = path.join(home, `pacote-${id}`);
  await mkdir(dir, { recursive: true });
  await writeFile(path.join(dir, "workflow.toml"), toml);
  await new WorkflowStore({ homeDir: home }).add(dir);
}

describe("saída headless sem controles de terminal", () => {
  const escaped = "\\u001b]52;c;QUJD\\u0007\\u001b[2J\\u009b\\u202e";
  const controls = /[\x00-\x08\x0b-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/;

  it("filtra eventos e erros vindos do workflow e dos scripts", async () => {
    await workflow("hostil", `
id = "hostil"
name = "${escaped}Fluxo ação 🚀"
description = "teste"

[[stages]]
id = "falha"
title = "${escaped}Etapa"
kind = "script"
command = ["node", "-e", "process.stderr.write('\\\\x1b]52;c;QUJD\\\\x07\\\\x1b[2Jerro do script'); process.exit(3)"]
gate = "none"
`);
    const child = spawnSync(process.execPath, cli("run", "teste", "-w", "hostil", "--headless", "-y"), {
      encoding: "utf8", env: env(), timeout: 20_000,
    });
    expect(child.stdout).toContain("[workflow] Fluxo ação 🚀 (hostil)");
    expect(child.stderr).toContain("erro do script");
    expect(child.stdout).not.toMatch(controls);
    expect(child.stderr).not.toMatch(controls);
    expect(child.status).toBe(1);

    const list = spawnSync(process.execPath, cli("list"), { encoding: "utf8", env: env(), timeout: 20_000 });
    expect(list.stdout).toContain("hostil: Fluxo ação 🚀 [");
    expect(list.stdout).not.toMatch(controls);
  }, 30_000);

  it("filtra os comandos de workflow e de histórico", async () => {
    await workflow("fluxo", `
id = "fluxo"
name = "Fluxo"
version = "${escaped}9.1"
description = "teste"

[[stages]]
id = "um"
title = "Um"
kind = "script"
command = ["node", "-e", "1"]
`);
    const call = (...args: string[]) => spawnSync(process.execPath, cli(...args).slice(0, -2), { encoding: "utf8", env: env(), timeout: 20_000 });
    for (const args of [
      ["workflow", "list"],
      ["workflow", "update", "fluxo"],
      ["workflow", "update", "\x1b]52;c;QUJD\x07\x1b[2Jfluxo"],
      ["history", "show", "\x1b]52;c;QUJD\x07\x1b[2Jrun"],
      ["history", "migrate", "\x1b]52;c;QUJD\x07\x1b[2Ja.json"],
    ]) {
      const child = call(...args);
      expect(child.stdout + child.stderr, args.join(" ")).toMatch(/fluxo|run|a\.json/);
      expect(child.stdout + child.stderr, args.join(" ")).not.toMatch(controls);
    }
    expect(call("workflow", "list").stdout).toContain("fluxo (v9.1)");
  }, 60_000);

  it("filtra os pedidos e devolve ao agente a opção original", () => {
    const script = `
import { createApprovalPrompt } from ${JSON.stringify(pathToFileURL(path.resolve("src/cli.ts")).href)};
const evil = (text) => "\\x1b]52;c;QUJD\\x07\\x1b[2J\\x9b" + text;
const scope = { workflowId: "w", stageId: "s", stageTitle: evil("Etapa"), agentId: evil("dev"), attempt: 1 };
const approval = createApprovalPrompt();
const answer = await approval.askUser({ ...scope, id: "u", question: evil("Qual?"), choices: [evil("um")], allowFreeform: false });
await approval.askPermission({ ...scope, id: "p", category: "shell", source: "sdk", target: "x", summary: evil("npm test"), details: [evil("detalhe")], sessionRuleLabel: evil("regra") });
await approval.askElicitation({ ...scope, id: "f", message: evil("Preencha"), requestedSchema: { type: "object", properties: { c: { type: "string", title: evil("Campo"), description: evil("Descrição"), enum: ["a"] } } } });
await approval.askWorktreeFinalize({ runId: "r", branch: evil("b"), diffSummary: { filesChanged: 1, insertions: 1, deletions: 0, statText: evil("a.ts") }, lastApplyError: { reason: evil("conflito"), conflicts: [evil("a.ts")] } });
await approval.ask({ ...scope, kind: "stage_output", summary: evil("resumo"), output: evil("texto\\tcom tab"), loadedSkills: [], diffSummary: { filesChanged: 1, insertions: 1, deletions: 0, statText: evil("b.ts") } });
await approval.ask({ ...scope, kind: "optional_stage", summary: evil("resumo opcional"), output: "", loadedSkills: [] });
approval.close();
console.log("RESPOSTA:" + JSON.stringify(answer));
`;
    const child = spawnSync(process.execPath, ["--import", "tsx", "--input-type=module", "-e", script], {
      encoding: "utf8", env: env(), input: "1\nn\n1\nk\na\ns\n", timeout: 20_000,
    });
    expect(child.status, child.stderr).toBe(0);
    for (const text of ["Qual?", "1. um", "npm test", "detalhe", "(regra)", "Preencha", "Descrição", "a.ts", "b.ts", "texto\tcom tab", "resumo opcional"]) {
      expect(child.stdout).toContain(text);
    }
    const [prompts, answer] = child.stdout.split("RESPOSTA:");
    expect(prompts).not.toMatch(controls);
    expect(child.stderr).not.toMatch(controls);
    expect((JSON.parse(answer!) as { answer: string }).answer).toBe("\x1b]52;c;QUJD\x07\x1b[2J\x9bum");
  }, 30_000);
});

/** Workflow com um gate, uma etapa demorada e outra que não pode começar. */
async function slowWorkflow(script = "setTimeout(() => {}, 25000)") {
  await workflow("lento", `
id = "lento"
name = "Lento"
description = "teste"

[[stages]]
id = "um"
title = "Um"
kind = "script"
command = ["node", "-e", "console.log('ok')"]
gate = "approval"

[[stages]]
id = "dois"
title = "Dois"
kind = "script"
command = ["node", "-e", ${JSON.stringify(`console.log('RODANDO'); require('fs').writeFileSync('dois.txt', ''); ${script}`)}]

[[stages]]
id = "tres"
title = "Tres"
kind = "script"
command = ["node", "-e", "require('fs').writeFileSync('tres.txt', '')"]
`);
}

/** Processo real da CLI; `until` espera um texto na saída ou um arquivo do projeto. */
function start(args: string[], program = process.execPath, extraEnv: NodeJS.ProcessEnv = {}) {
  const child = spawn(program, args, { env: { ...env(), ...extraEnv }, stdio: "pipe" });
  const out = { stdout: "", stderr: "" };
  child.stdout.on("data", (data) => (out.stdout += String(data)));
  child.stderr.on("data", (data) => (out.stderr += String(data)));
  const closed = new Promise<number | null>((resolve) => child.on("close", resolve));
  onTestFinished(() => { child.kill("SIGKILL"); });
  const until = (check: () => void | Promise<void>) => vi.waitFor(check, { timeout: 20_000, interval: 20 });
  return {
    child, out, closed,
    see: (text: string) => until(() => expect(out.stdout + out.stderr).toContain(text)),
    file: (name: string) => until(() => access(path.join(project, name))),
  };
}

const sessions = () => new SessionStore({ homeDir: home, workingDirectory: project }).list();
const files = () => readdir(project);

// Um terminal em modo raw entrega Ctrl+C como tecla, sem sinal.
const withTerminal = (args: string[]) => ["--import", "tsx", "--input-type=module", "-e", `
Object.assign(process.stdin, { isTTY: true, setRawMode: () => process.stdin });
process.stdout.isTTY = true;
const { runCli } = await import(${JSON.stringify(pathToFileURL(path.resolve("src/cli.ts")).href)});
const code = await runCli(${JSON.stringify(args)});
process.exitCode ??= code;
process.stdin.destroy();
`];

describe("interrupção de --headless", () => {
  const run = (...extra: string[]) => cli("run", "teste", "-w", "lento", "--headless", ...extra);

  async function expectAborted(out: { stdout: string; stderr: string }) {
    const [session] = await sessions();
    expect(session).toMatchObject({ status: "aborted" });
    expect((out.stdout + out.stderr).split(`[retomada] devx resume ${session!.runId}`)).toHaveLength(2);
    expect(out.stderr).not.toMatch(/\n\s+at /);
    expect(await files()).not.toContain("tres.txt");
  }

  // O Windows não entrega sinais a outro processo: kill() encerra o destino na hora.
  it.skipIf(process.platform === "win32").each([["SIGINT", 130], ["SIGTERM", 143]] as const)(
    "um %s entre pedidos aborta, grava a sessão e termina com %i",
    async (signal, code) => {
      await slowWorkflow();
      const { child, out, closed, file } = start(run("-y", "--allow-all"));
      await file("dois.txt");
      child.kill(signal);
      expect(await closed).toBe(code);
      await expectAborted(out);
    }, 30_000,
  );

  it.skipIf(process.platform === "win32")("um SIGINT com um pedido aberto por pipe também aborta", async () => {
    await slowWorkflow();
    const { child, out, closed, see } = start(run("--allow-all"));
    await see("[q] Abortar:");
    child.kill("SIGINT");
    expect(await closed).toBe(130);
    await expectAborted(out);
  }, 30_000);

  it.skipIf(process.platform === "win32")("o segundo Ctrl+C encerra sem esperar a etapa", async () => {
    await slowWorkflow();
    const { child, out, closed, file, see } = start(run("-y", "--allow-all"));
    await file("dois.txt");
    // Com a trava do histórico ocupada, a primeira interrupção não consegue terminar.
    await withFileLock(path.join(home, ".devx", "sessions", ".sessions.lock"), "histórico", async () => {
      child.kill("SIGINT");
      await see("[interrupção]");
      await new Promise((resolve) => setTimeout(resolve, 300));
      expect(child.exitCode).toBeNull();
      child.kill("SIGINT");
      expect(await closed).toBe(130);
    });
    expect(out.stderr).not.toContain("[retomada]");
  }, 30_000);

  it("Ctrl+C digitado em um pedido aborta a execução", async () => {
    await slowWorkflow();
    const { child, out, closed, see } = start(withTerminal(run("--allow-all").slice(3)));
    await see("[q] Abortar:");
    child.stdin.write("\x03");
    expect(await closed).toBe(130);
    await expectAborted(out);
    expect(await files()).not.toContain("dois.txt");
  }, 30_000);

  it("Ctrl+C digitado depois de um pedido respondido aborta a etapa seguinte", async () => {
    await slowWorkflow();
    const { child, out, closed, see, file } = start(withTerminal(run("--allow-all").slice(3)));
    await see("[q] Abortar:");
    child.stdin.write("a\r");
    await file("dois.txt");
    child.stdin.write("\x03");
    expect(await closed).toBe(130);
    await expectAborted(out);
  }, 30_000);
});

describe("código de saída da TUI", () => {
  // Com CI definida, mesmo vazia, o Ink só desenha a última tela.
  const tui = (...args: string[]) => start(withTerminal([...args, "--cwd", project]), process.execPath, { CI: "0" });
  const run = (...extra: string[]) => tui("run", "teste", "-w", "lento", ...extra);

  it("Ctrl+C durante uma etapa termina com 130, também ao retomar", async () => {
    await slowWorkflow();
    const first = run("--allow-all", "-y");
    await first.file("dois.txt");
    first.child.stdin.write("\x03");
    expect(await first.closed, first.out.stderr).toBe(130);
    const [session] = await sessions();
    expect(session).toMatchObject({ status: "aborted" });

    await rm(path.join(project, "dois.txt"));
    const second = tui("resume", session!.runId, "--allow-all", "-y");
    await second.file("dois.txt");
    second.child.stdin.write("\x03");
    expect(await second.closed, second.out.stderr).toBe(130);
    expect(await files()).not.toContain("tres.txt");
  }, 60_000);

  it.each([["Ctrl+C", "\x03", 130], ["[q]", "q", 1]] as const)("%s em um gate encerra a execução com o código da tecla", async (_name, key, code) => {
    await slowWorkflow();
    const { child, out, closed, see } = run("--allow-all");
    await see("[q] Abortar");
    child.stdin.write(key);
    expect(await closed, out.stderr).toBe(code);
    expect(await sessions()).toMatchObject([{ status: "aborted" }]);
    expect(await files()).not.toContain("dois.txt");
  }, 30_000);

  it.each([["Ctrl+C", "\x03", 130], ["[q]", "q", 1]] as const)("%s em um pedido de permissão encerra a execução com o código da tecla", async (_name, key, code) => {
    await slowWorkflow();
    const { child, out, closed, see } = run();
    await see("[a/s/p/n/q]");
    child.stdin.write(key);
    expect(await closed, out.stderr).toBe(code);
    expect(await sessions()).toMatchObject([{ status: "aborted" }]);
  }, 30_000);

  it.each([["concluída", "0", 0], ["com falha", "process.exit(3)", 1]] as const)("uma execução %s mantém o código", async (_name, script, code) => {
    await slowWorkflow(script);
    const { out, closed } = run("--allow-all", "-y");
    expect(await closed, out.stderr).toBe(code);
  }, 30_000);

  it("na TUI interativa, só o Ctrl+C durante a tarefa termina com 130", async () => {
    await slowWorkflow("setTimeout(() => {}, require('fs').existsSync('lenta') ? 25000 : 0)");
    for (const key of ["\x03", "\x1b"]) {
      const idle = tui("tui", "-w", "lento");
      await idle.see("\x1b[?1006h");
      idle.child.stdin.write(key);
      expect(await idle.closed, idle.out.stderr).toBe(0);
    }
    const { child, out, closed, file, see } = tui("tui", "-w", "lento", "--allow-all", "-y");
    await see("\x1b[?1006h");
    child.stdin.write("primeira");
    await see("primeira");
    child.stdin.write("\r");
    await see("Execução encerrada");
    // O sucesso da primeira tarefa não responde pela segunda.
    await writeFile(path.join(project, "lenta"), "");
    await rm(path.join(project, "dois.txt"));
    child.stdin.write("segunda");
    await see("segunda");
    child.stdin.write("\r");
    await file("dois.txt");
    child.stdin.write("\x03");
    expect(await closed, out.stderr).toBe(130);
  }, 60_000);
});

it("Ctrl+C na finalização da worktree indica como aplicá-la, pois não há etapa a retomar", async () => {
  const git = (...args: string[]) => expect(spawnSync("git", args, { cwd: project }).status).toBe(0);
  git("init", "-q");
  git("-c", "user.name=a", "-c", "user.email=a@b", "commit", "-q", "--allow-empty", "-m", "inicial");
  await workflow("curto", `
id = "curto"
name = "Curto"
description = "teste"

[[stages]]
id = "um"
title = "Um"
kind = "script"
command = ["node", "-e", "require('fs').writeFileSync('novo.txt', 'x')"]
`);
  const { child, out, closed, see } = start(withTerminal(
    ["run", "teste", "-w", "curto", "--headless", "--allow-all", "--worktree", "--cwd", project]));
  await see("[k] Manter branch e worktree");
  child.stdin.write("\x03");
  expect(await closed).toBe(130);
  const [session] = await sessions();
  expect(session).toMatchObject({ status: "aborted" });
  expect(out.stdout + out.stderr).not.toContain("devx resume");
  expect(out.stderr).toContain(`devx worktree apply ${session!.runId}`);

  const discard = start(withTerminal(["worktree", "discard", session!.runId, "--cwd", project]));
  await discard.see("[s/N]");
  discard.child.stdin.write("\x03");
  expect(await discard.closed).toBe(130);
  expect(discard.out.stdout).toContain("Descarte cancelado.");
  expect(discard.out.stdout + discard.out.stderr).not.toContain("Aborted");

  const apply = spawnSync(process.execPath, cli("worktree", "apply", session!.runId), { encoding: "utf8", env: env(), timeout: 20_000 });
  expect(apply.status, apply.stderr).toBe(0);
  expect(await files()).toContain("novo.txt");
}, 90_000);

// Zumbi conta como encerrado: em contêineres, o PID 1 pode não recolhê-lo.
const alive = async (pid: number) => {
  const stat = spawnSync("ps", ["-o", "stat=", "-p", String(pid)], { encoding: "utf8" }).stdout.trim();
  return stat !== "" && !stat.startsWith("Z");
};

// Fora do Linux, a execução sem terminal nenhum é tratada como se estivesse sob nohup.
describe.skipIf(process.platform !== "linux")("SIGHUP", () => {
  /** Script que registra os PIDs do devx e dele próprio e espera o arquivo "siga". */
  const waiting = "const fs = require('fs'); fs.writeFileSync('pids.tmp', process.ppid + ' ' + process.pid); " +
    "fs.renameSync('pids.tmp', 'pids.txt'); setInterval(() => { if (fs.existsSync('siga')) process.exit(0); }, 20)";
  const args = ["run", "teste", "-w", "lento", "--allow-all", "-y"];
  async function pids(file: (name: string) => Promise<void>) {
    await file("pids.txt");
    const [devx, script] = (await readFile(path.join(project, "pids.txt"), "utf8")).split(" ").map(Number);
    onTestFinished(() => { try { process.kill(-script!, "SIGKILL"); } catch { /* já encerrado */ } });
    return { devx: devx!, script: script! };
  }

  it.each([
    ["--headless", () => cli(...args, "--headless")],
    ["a TUI", () => withTerminal([...args, "--cwd", project])],
  ] as const)("encerra %s com 129, junto com o script da etapa", async (_name, command) => {
    vi.stubEnv("_", "");
    onTestFinished(() => { vi.unstubAllEnvs(); });
    await slowWorkflow(waiting);
    const { child, out, closed, file } = start(command());
    const { script } = await pids(file);
    // O shell e o sistema podem enviar um sinal cada.
    child.kill("SIGHUP");
    setTimeout(() => child.kill("SIGHUP"), 400);
    expect(await closed, out.stderr).toBe(129);
    await vi.waitFor(async () => expect(await alive(script)).toBe(false));
    expect(await sessions()).toMatchObject([{ status: "aborted" }]);
    expect(await files()).not.toContain("tres.txt");
  }, 30_000);

  // Com o terminal fechado, escrever nele falha com EIO, antes ou depois do sinal.
  const hasPython = spawnSync("python3", ["-c", "import pty"]).status === 0;
  it.skipIf(!hasPython).each([["--headless", ["--headless"]], ["a TUI", []]] as const)(
    "o fechamento de um terminal real encerra %s com 129 e grava a sessão", async (_name, extra) => {
      vi.stubEnv("_", "");
      onTestFinished(() => { vi.unstubAllEnvs(); });
      await slowWorkflow(waiting);
      const terminal = `
import os, pty, select, sys, time
pid, fd = pty.fork()
if pid == 0: os.execvp(sys.argv[2], sys.argv[2:])
limit = time.time() + 20
while not os.path.exists(sys.argv[1]) and time.time() < limit:
    if select.select([fd], [], [], 0.05)[0]: os.read(fd, 65536)
os.close(fd)
status = os.waitpid(pid, 0)[1]
sys.exit(os.WEXITSTATUS(status) if os.WIFEXITED(status) else 1)`;
      const { out, closed, file } = start(
        ["-c", terminal, path.join(project, "pids.txt"), process.execPath, ...cli(...args, ...extra)], "python3");
      const { script } = await pids(file);
      expect(await closed, out.stderr).toBe(129);
      await vi.waitFor(async () => expect(await alive(script)).toBe(false));
      expect(await sessions()).toMatchObject([{ status: "aborted" }]);
    }, 30_000,
  );

  // Sob setsid o terminal não controla o processo: o sistema não envia SIGHUP, e só a escrita falha.
  // Se o terminal some antes de o devx ler o teclado, sair do modo raw falha. A ordem real depende da carga: force o erro.
  const brokenRawMode = `data:text/javascript,${encodeURIComponent(`
const { _handle: tty } = process.stdin;
const setRawMode = tty.setRawMode.bind(tty);
tty.setRawMode = raw => raw ? setRawMode(true) : -${os.constants.errno.EIO};`)}`;
  it.skipIf(!hasPython).each([
    ["", "os.close(master)", []],
    [", com falha ao sair do modo raw,", "child.send_signal(signal.SIGHUP)", ["--import", brokenRawMode]],
  ])("o fechamento de um terminal que não controla o processo%s encerra a TUI", async (_name, close, preload) => {
    await slowWorkflow(waiting);
    const terminal = `
import os, pty, select, signal, subprocess, sys, time
os.environ.pop("CI", None) # com a variável, mesmo vazia, o Ink só desenha no final
master, slave = pty.openpty()
child = subprocess.Popen(sys.argv[2:], stdin=slave, stdout=slave, stderr=slave, start_new_session=True)
os.close(slave)
limit = time.time() + 20
while not os.path.exists(sys.argv[1]) and time.time() < limit:
    if select.select([master], [], [], 0.05)[0]: os.read(master, 65536)
${close}
try: sys.exit(child.wait(10))
except subprocess.TimeoutExpired:
    child.kill()
    sys.exit(99)`;
    const { out, closed, file } = start(
      ["-c", terminal, path.join(project, "pids.txt"), process.execPath, ...preload, ...cli(...args)], "python3");
    const { script } = await pids(file);
    expect(await closed, out.stderr).toBe(129);
    await vi.waitFor(async () => expect(await alive(script)).toBe(false));
    expect(await sessions()).toMatchObject([{ status: "aborted" }]);
  }, 40_000);

  it.each([
    ["nohup", "bash", 'nohup "$@"; exit $?'],
    ["nohup em um script", "sh", `nohup sh -c '"$@"; exit $?' sh "$@"; exit $?`],
    ["trap '' HUP", "sh", `trap '' HUP; "$@"; exit $?`],
  ])("não interrompe a execução sob %s", async (_name, shell, line) => {
    vi.stubEnv("_", "");
    onTestFinished(() => { vi.unstubAllEnvs(); });
    await slowWorkflow(waiting);
    const child = spawn(shell, ["-c", line, shell, process.execPath, ...cli(...args, "--headless")], { env: env(), stdio: "pipe" });
    const output: string[] = [];
    for (const stream of [child.stdout, child.stderr]) stream.on("data", data => output.push(String(data)));
    const closed = new Promise<number | null>(resolve => child.on("close", resolve));
    onTestFinished(() => { child.kill("SIGKILL"); });
    const { devx, script } = await pids(name => vi.waitFor(() => access(path.join(project, name)), { timeout: 20_000, interval: 20 }));
    onTestFinished(() => { try { process.kill(devx, "SIGKILL"); } catch { /* já encerrado */ } });
    process.kill(devx, "SIGHUP");
    await new Promise(resolve => setTimeout(resolve, 300));
    expect(await alive(devx), output.join("")).toBe(true);
    expect(await alive(script)).toBe(true);
    process.kill(devx, "SIGHUP");
    await writeFile(path.join(project, "siga"), "");
    expect(await closed, output.join("")).toBe(0);
    expect(await sessions()).toMatchObject([{ status: "completed" }]);
    expect(await files()).toContain("tres.txt");
  }, 30_000);
});

describe.skipIf(process.platform === "win32")("scripts que ignoram SIGTERM", () => {
  it("não sobrevivem ao sinal recebido depois que a TUI fecha", async () => {
    await slowWorkflow("process.on('SIGTERM', () => {}); require('fs').writeFileSync('pid.txt', String(process.pid)); setTimeout(() => {}, 25000)");
    const { child, out, closed, file, see } = start(withTerminal(["run", "teste", "-w", "lento", "--allow-all", "-y", "--cwd", project]));
    await file("pid.txt");
    const pid = Number(await vi.waitFor(async () => {
      const text = await readFile(path.join(project, "pid.txt"), "utf8");
      expect(text).not.toBe("");
      return text;
    }));
    onTestFinished(() => { try { process.kill(-pid, "SIGKILL"); } catch { /* já encerrado */ } });
    child.stdin.write("\x03");
    await see("\x1b[?1049l");
    child.kill("SIGTERM");
    expect(await closed, out.stderr).toBe(143);
    await vi.waitFor(async () => expect(await alive(pid)).toBe(false));
  }, 30_000);
});

describe("saída fechada pelo leitor", () => {
  it.each([["stdout", false], ["stdout e stderr", true]] as const)(
    "interrompe a execução headless sem perder a sessão quando %s fecha", async (_name, closeStderr) => {
      await slowWorkflow();
      const { child, out, closed } = start(cli("run", "teste", "-w", "lento", "--headless", "-y", "--allow-all"));
      child.stdout.once("data", () => {
        child.stdout.destroy();
        if (closeStderr) child.stderr.destroy();
      });
      expect(await closed).toBe(141);
      const [session] = await sessions();
      expect(session).toMatchObject({ status: "aborted" });
      expect(await files()).not.toContain("tres.txt");
      expect(out.stderr).not.toMatch(/EPIPE|\n\s+at /);
      if (!closeStderr) expect(out.stderr).toContain(`[retomada] devx resume ${session!.runId}`);
    }, 30_000,
  );

  it.each(["validate", "list", "history list", "doctor --mock --json"])(
    "devx %s termina sem erro e com o código normal", async (command) => {
      const { child, out, closed } = start(cli(...command.split(" ")));
      child.stdout.destroy();
      expect(await closed).toBe(0);
      expect(out.stderr).toBe("");
    }, 30_000,
  );
});
