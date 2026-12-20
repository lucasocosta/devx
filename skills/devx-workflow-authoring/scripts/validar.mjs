// Execute com Node.js 22+ em qualquer plataforma. Não altera o ambiente do processo pai.
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const rawArgs = process.argv.slice(2);
let stdinPayload;
const positional = [];
for (let i = 0; i < rawArgs.length; i++) {
  if (rawArgs[i] === "--stdin" && i + 1 < rawArgs.length) {
    stdinPayload = rawArgs[++i].replace(/\\n/g, "\n");
  } else {
    positional.push(rawArgs[i]);
  }
}
const [cli, pacote, id, ...opcionais] = positional;
if (!cli || !pacote || !id || id === "auto" || !/^[a-z0-9][a-z0-9-]{0,63}$/.test(id)) {
  throw new Error('Uso: node validar.mjs caminho/dist/cli.js pasta-do-pacote|--embutido id [--stdin "a\\na\\n"] [etapas-opcionais...]');
}
const raiz = mkdtempSync(join(tmpdir(), "devx-validacao-"));
try {
  const perfil = join(raiz, "perfil");
  mkdirSync(perfil);
  const env = { ...process.env, HOME: perfil, USERPROFILE: perfil };
  const teste = spawnSync(process.execPath, ["-p", "require('node:os').homedir()"], {
    cwd: perfil, env, encoding: "utf8",
  });
  if (teste.status !== 0 || teste.stdout.trim() !== perfil) {
    throw new Error("Não foi possível confirmar o isolamento do perfil.");
  }
  let indice = 0;
  function executar(args, opts = {}) {
    const cwd = join(raiz, String(++indice));
    mkdirSync(cwd);
    console.log("devx", ...args);
    const instalando = args[0] === "workflow";
    const hasInput = opts.input !== undefined;
    const resultado = spawnSync(process.execPath, [resolve(cli), ...args], {
      cwd,
      env,
      encoding: "utf8",
      ...(hasInput ? { input: opts.input } : {}),
      stdio: [hasInput ? "pipe" : "ignore", instalando ? "pipe" : "inherit", "inherit"],
    });
    if (instalando && resultado.stdout) process.stdout.write(resultado.stdout);
    if (resultado.error) throw resultado.error;
    console.log("Código de saída:", resultado.status);
    if (resultado.status !== 0) throw new Error("Validação interrompida.");
    if (instalando && !resultado.stdout.includes(`Workflow "${id}" (`)) {
      throw new Error("O ID instalado não corresponde ao workflow solicitado.");
    }
  }
  if (pacote !== "--embutido") executar(["workflow", "add", resolve(pacote)]);
  executar(["validate"]);
  executar(["doctor", "-w", id, "--mock"]);
  const simular = (...flags) =>
    stdinPayload !== undefined
      ? executar(["run", "Teste simulado", "-w", id, "--mock", "--headless", ...flags], { input: stdinPayload })
      : executar(["run", "Teste simulado", "-w", id, "--mock", "--headless", "-y", ...flags]);
  simular();
  if (opcionais.length) {
    for (const flag of ["--run-optional", "--skip-optional"]) {
      simular(...opcionais.flatMap(etapa => [flag, etapa]));
    }
  }
} finally {
  rmSync(raiz, { recursive: true, force: true });
}
