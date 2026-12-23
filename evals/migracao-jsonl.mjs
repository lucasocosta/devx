// Prova diferencial da conversão JSON -> JSON Lines.
//   node evals/migracao-jsonl.mjs <raiz-compilada-da-v1.1.0>
// A versão antiga gera o histórico e os cassettes. A atual converte e deve responder o mesmo.
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { isDeepStrictEqual } from "node:util";

const CURRENT = fileURLToPath(new URL("..", import.meta.url));
const OLD = resolve(process.argv[2] ?? "");
if (!process.argv[2] || !existsSync(join(OLD, "dist/cli.js")) || existsSync(join(OLD, "dist/core/jsonl.js"))) {
  console.error("Uso: node evals/migracao-jsonl.mjs <raiz da v1.1.0 com dist/ e node_modules/>");
  process.exit(2);
}
const { SESSION_JSONL, decodeJsonl, parseCassette } = await import(join(CURRENT, "dist/index.js"));

const root = mkdtempSync(join(tmpdir(), "devx-migracao-"));
const home = join(root, "home");
const project = join(root, "projeto");
const sessions = join(home, ".devx", "sessions");
mkdirSync(project, { recursive: true });
mkdirSync(home);

const cli = (version, args) => new Promise((done) => {
  const child = spawn(process.execPath, [join(version, "dist/cli.js"), ...args], {
    cwd: project, env: { ...process.env, HOME: home, USERPROFILE: home }, stdio: ["ignore", "pipe", "pipe"],
  });
  let stdout = "", stderr = "";
  // Sem isto, um caractere acentuado dividido entre dois blocos da saída seria lido errado.
  child.stdout.setEncoding("utf8");
  child.stderr.setEncoding("utf8");
  child.stdout.on("data", (chunk) => { stdout += chunk; });
  child.stderr.on("data", (chunk) => { stderr += chunk; });
  child.on("close", (code) => done({ code, stdout, stderr }));
});
const checks = [];
const check = (name, ok, detail) => {
  checks.push({ name, ok, detail });
  console.log(`${ok ? "ok  " : "FALHA"} ${name}: ${detail}`);
};
const names = (ext) => readdirSync(sessions).filter((name) => name.endsWith(ext) && !name.startsWith("index.")).sort();
const sha = (value) => createHash("sha256").update(JSON.stringify(value)).digest("hex").slice(0, 16);
const bytes = (dir, list) => list.reduce((sum, name) => sum + statSync(join(dir, name)).size, 0);

try {
  // 1. Histórico real da versão antiga: concluídas, com falha e gravadas em cassette.
  const flows = ["quick-fix", "feature", "architecture", "sdd", "verify-and-test"];
  const cassettes = flows.map((flow) => join(root, `${flow}.json`));
  const runs = flows.flatMap((flow, i) => [
    ["run", `Tarefa ${flow} \u2028 ação`, "-w", flow, "--mock", "--headless", "-y", "--record", cassettes[i]],
    ["run", `Limite ${flow}`, "-w", flow, "--mock", "--headless", "-y", "--max-calls", "1"],
  ]);
  for (let i = 0; i < runs.length; i += 3) await Promise.all(runs.slice(i, i + 3).map((args) => cli(OLD, args)));
  const generated = names(".json");
  check("sessões geradas pela v1.1.0", generated.length === runs.length, `${generated.length}/${runs.length}`);

  // 2. Escala: réplicas com IDs, datas e projetos distintos.
  const seeds = generated.map((name) => JSON.parse(readFileSync(join(sessions, name), "utf8")));
  for (let i = 0; i < 990; i++) {
    const copy = { ...seeds[i % seeds.length], runId: `run-escala${i}`, simulated: i % 2 === 0,
      startedAt: new Date(Date.UTC(2026, 0, 1) + i * 60_000).toISOString() };
    writeFileSync(join(sessions, `${copy.runId}.json`), `${JSON.stringify(copy, null, 2)}\n`, { mode: 0o600 });
  }
  const legacy = names(".json");
  const originals = new Map(legacy.map((name) => [name.slice(0, -5), JSON.parse(readFileSync(join(sessions, name), "utf8"))]));
  const oldBytes = bytes(sessions, legacy);

  // 3. Respostas da versão antiga.
  const queries = [
    ["history", "list", "--all", "--limit", "2000", "--json"],
    ["history", "list", "--all", "--status", "failed", "--json"],
    ["history", "list", "--all", "--real-only", "--json"],
    ["history", "stats", "--all", "--json"],
    ["history", "stats", "--all", "--include-simulated", "--json"],
    ["history", "stats", "--all"],
    ...generated.flatMap((name) => [["history", "show", name.slice(0, -5), "--json"], ["history", "show", name.slice(0, -5)]]),
  ];
  const ask = async (version) => {
    const answers = [await cli(version, queries[0])];
    for (let i = 1; i < queries.length; i += 4) answers.push(...await Promise.all(queries.slice(i, i + 4).map((q) => cli(version, q))));
    return answers;
  };
  const before = await ask(OLD);

  // 4. Conversão.
  const started = performance.now();
  const migration = await cli(CURRENT, ["history", "migrate", "--json"]);
  const elapsed = Math.round(performance.now() - started);
  const report = JSON.parse(migration.stdout);
  const converted = names(".jsonl");
  check("cardinalidade |JSON| = |JSONL|", migration.code === 0 && report.migrated.length === legacy.length &&
    converted.length === legacy.length && names(".json").length === 0 && report.failed.length === 0,
  `${legacy.length} -> ${converted.length}, ${report.failed.length} falhas, ${elapsed} ms`);

  let equal = 0, lines = 0;
  for (const name of converted) {
    const raw = readFileSync(join(sessions, name), "utf8");
    lines += raw.split("\n").length - 1;
    const original = originals.get(name.slice(0, -6));
    const back = decodeJsonl(raw, SESSION_JSONL);
    if (isDeepStrictEqual(back, original) && sha(back) === sha(original)) equal++;
  }
  check("bijeção decode(convertido) = original", equal === legacy.length, `${equal}/${legacy.length} documentos, ${lines} linhas`);
  const newBytes = bytes(sessions, converted);
  check("tamanho em disco", newBytes > 0, `${oldBytes} -> ${newBytes} bytes (${(100 * (newBytes / oldBytes - 1)).toFixed(1)}%)`);

  // 5. Conservação: as mesmas perguntas têm as mesmas respostas, byte a byte.
  const after = await ask(CURRENT);
  const same = before.filter((answer, i) => answer.code === after[i].code && answer.stdout === after[i].stdout).length;
  check("saída da CLI antes = depois", same === queries.length, `${same}/${queries.length} consultas idênticas`);

  // 6. Retomada, na versão atual, de uma falha gravada pela antiga.
  const failed = seeds.find((record) => record.workflowId === "feature" && record.status !== "completed");
  const resumed = await cli(CURRENT, ["resume", failed.runId, "--max-calls", "50", "--mock", "--headless", "-y"]);
  check("resume de sessão da v1.1.0", resumed.code === 0, `${failed.runId} (${failed.status}), saída ${resumed.code}`);

  // 7. Cassettes: conversão sem perdas e replay equivalente nos dois formatos.
  let sameCassette = 0, sameReplay = 0;
  const converting = await cli(CURRENT, ["history", "migrate", ...cassettes, "--json"]);
  for (const [i, file] of cassettes.entries()) {
    const target = file.replace(/\.json$/, ".jsonl");
    if (isDeepStrictEqual(parseCassette(readFileSync(target, "utf8")), JSON.parse(readFileSync(file, "utf8")))) sameCassette++;
    const replay = async (version, cassette) => {
      const own = mkdtempSync(join(root, "replay-"));
      cpSync(project, own, { recursive: true });
      const { code } = await cli(version, ["run", `Replay ${i}`, "-w", flows[i], "--replay", cassette, "--headless", "-y", "--cwd", own]);
      const [last] = JSON.parse((await cli(CURRENT, ["history", "list", "--cwd", own, "--json"])).stdout);
      return { code, status: last.status, usage: last.usage, stages: last.completedStages, tools: last.toolCalls };
    };
    const reference = await replay(CURRENT, file);
    if (isDeepStrictEqual(reference, await replay(CURRENT, target))) sameReplay++;
    if (reference.code !== 0) sameReplay = -Infinity;
  }
  check("cassettes convertidos", converting.code === 0 && sameCassette === flows.length, `${sameCassette}/${flows.length} idênticos`);
  check("replay JSON = replay JSONL", sameReplay === flows.length, `${sameReplay}/${flows.length} equivalentes`);
} finally {
  rmSync(root, { recursive: true, force: true });
}
const bad = checks.filter((item) => !item.ok).length;
console.log(`\n${checks.length - bad}/${checks.length} verificações aprovadas.`);
process.exit(bad ? 1 : 0);
