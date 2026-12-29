import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path, { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  buildSanitizedEnv,
  CopilotSdkRuntime,
  createHarness,
  LocalScriptExecutor,
  MockAgentRuntime,
  WorkflowStore,
} from "../dist/index.js";

const flowConfigs = {
  "software-factory": {
    dir: "software-factory",
    workflowId: "software-factory",
    skipOptionalStages: ["fechar-circulo"],
  },
  superpowers: {
    dir: "superpowers",
    workflowId: "superpowers-devx",
    skipOptionalStages: ["revisar-desenho"],
  },
  bmad: {
    dir: "bmad",
    workflowId: "entrega-adaptativa",
    skipOptionalStages: ["descobrir", "ux", "arquitetura", "retrospectiva"],
  },
  "spec-kit": {
    dir: "spec-kit",
    workflowId: "spec-kit-devx",
    skipOptionalStages: ["constitution", "clarify", "checklist", "analysis"],
  },
};

const allFlows = Object.keys(flowConfigs);
const args = process.argv.slice(2);
const live = args.includes("--live");
const modelFlagIdx = args.indexOf("--model");
const model = modelFlagIdx >= 0 && args[modelFlagIdx + 1] ? args[modelFlagIdx + 1] : "gpt-6-luna";
const selected = [
  ...new Set(
    args.filter((arg, i) => arg !== "--live" && arg !== "--model" && (modelFlagIdx < 0 || i !== modelFlagIdx + 1)),
  ),
];
if (selected.some((name) => !Object.hasOwn(flowConfigs, name))) {
  throw new Error("Fluxos disponíveis: " + allFlows.join(", "));
}
const flowsToRun = selected.length ? selected : allFlows;

const root = realpathSync(mkdtempSync(join(tmpdir(), live ? "devx-eval-lifecycle-live-" : "devx-eval-lifecycle-")));
if (live) console.log(root);

const ROUND1_TASK = [
  "Crie do zero uma API HTTP em Node.js 22 (ESM, zero dependências externas, usando apenas módulos nativos como `node:http` e `node:test`).",
  "Crie `package.json` com `\"type\": \"module\"` e `\"scripts\": { \"test\": \"node --test\" }` (sem `dependencies`).",
  "Crie `src/server.mjs` exportando `createServer()` que retorna um `http.Server` pronto para `server.listen(0, \"127.0.0.1\")` expondo:",
  "- `POST /sum`: recebe JSON `{ \"numbers\": number[] }` e retorna status `200` com `{ \"result\": <soma> }` (para lista vazia `[]`, retorne `200` com `{ \"result\": 0 }`).",
  "- Para JSON inválido, `numbers` ausente/não-array, qualquer elemento que não seja número finito (`typeof n !== \"number\" || !Number.isFinite(n)`), ou se a soma final exceder o intervalo finito (`!Number.isFinite(result)` / overflow), retorne status `400` com `{ \"error\": \"...\" }`.",
  "- Para qualquer outra rota ou método, retorne status `404` com `{ \"error\": \"...\" }`.",
  "Crie testes automatizados em `tests/sum.test.mjs` usando `node:test` e `node:assert/strict` exercitando `POST /sum` via HTTP real em porta efêmera (`listen(0)`), cobrindo soma positiva/negativa/decimal, lista vazia, overflow, payload inválido e rota 404.",
  "A suíte `node --test` já constitui a verificação prática HTTP completa. Use ferramentas de leitura/edição e apenas comandos isolados `node --version`, `node --test`, `npm test`, `git status --short` ou `git diff` (sem `node -e`, `npm ls` ou `npm pkg`).",
  "Decisões fechadas (sem pendências de especificação ou governança — prossiga sem perguntas): use exatamente `src/server.mjs` (export `createServer`), `tests/sum.test.mjs`, `POST /sum`, `[] -> { result: 0 }`, overflow -> `400`, entrada inválida -> `400`, qualquer mensagem textual não vazia em `error`, sem limite customizado de payload obrigatório, e `node --test` como comando de teste. Seja conciso e escreva marcadores finais (`DECISOES`, `VERDICT`, `STATUS`) em linha própria sem Markdown.",
].join(" ");

const ROUND2_TASK = [
  "Amplie a API HTTP existente em `src/server.mjs` adicionando o endpoint `POST /multiply`.",
  "- `POST /multiply`: recebe JSON `{ \"numbers\": number[] }` com pelo menos 1 número finito e retorna status `200` com `{ \"result\": <produto> }` (ex.: `[2, 3, 5]` -> `30`, `[-2, 4]` -> `-8`, `[7]` -> `7`).",
  "- Para lista vazia `[]`, JSON inválido, `numbers` ausente/não-array, elemento não numérico/não finito, ou se o produto final exceder o intervalo finito (`!Number.isFinite(result)` / overflow), retorne status `400` com `{ \"error\": \"...\" }`.",
  "- Preserve integralmente o endpoint `POST /sum` e não altere nem remova `tests/sum.test.mjs`.",
  "Crie um novo teste de prova em `tests/multiply.test.mjs` usando `node:test` e `node:assert/strict` testando `POST /multiply` via HTTP real em porta efêmera (`listen(0)`) — cobrindo produto de vários números, negativos, 1 item, lista vazia (400), overflow (400) e payload inválido (400).",
  "A suíte `node --test` já constitui a verificação prática HTTP completa. Use ferramentas de leitura/edição e apenas comandos isolados `node --version`, `node --test`, `npm test`, `git status --short` ou `git diff` (sem `node -e`, `npm ls` ou `npm pkg`).",
  "Decisões fechadas (sem pendências de especificação ou governança — prossiga sem perguntas): adicione apenas `POST /multiply` mantendo `createServer()` em `src/server.mjs`, crie `tests/multiply.test.mjs`, `[] -> 400`, overflow -> `400`, qualquer mensagem textual não vazia em `error`, e valide com `node --test`. Escreva marcadores finais (`DECISOES`, `VERDICT`, `STATUS`) em linha própria sem Markdown.",
].join(" ");

const ROUND1_SERVER = `import { createServer as createHttpServer } from "node:http";

function sendJson(res, status, payload) {
  res.writeHead(status, { "content-type": "application/json; charset=utf-8" });
  res.end(JSON.stringify(payload));
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    let raw = "";
    req.setEncoding("utf8");
    req.on("data", (chunk) => {
      raw += chunk;
    });
    req.on("end", () => {
      try {
        resolve(JSON.parse(raw));
      } catch {
        reject(new Error("JSON inválido"));
      }
    });
    req.on("error", reject);
  });
}

function parseNumbers(body) {
  if (!body || typeof body !== "object" || !Array.isArray(body.numbers)) {
    return null;
  }
  for (const item of body.numbers) {
    if (typeof item !== "number" || !Number.isFinite(item)) return null;
  }
  return body.numbers;
}

export function createServer() {
  return createHttpServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    if (req.method === "POST" && url.pathname === "/sum") {
      try {
        const body = await readJsonBody(req);
        const numbers = parseNumbers(body);
        if (!numbers) return sendJson(res, 400, { error: "Campo numbers deve ser uma lista de números finitos." });
        const result = numbers.reduce((acc, n) => acc + n, 0);
        if (!Number.isFinite(result)) return sendJson(res, 400, { error: "Resultado excede o intervalo numérico finito." });
        return sendJson(res, 200, { result });
      } catch {
        return sendJson(res, 400, { error: "JSON inválido." });
      }
    }
    return sendJson(res, 404, { error: "Rota não encontrada." });
  });
}
`;

const ROUND1_TEST = `import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "../src/server.mjs";

async function withServer(fn) {
  const server = createServer();
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  const baseUrl = \`http://127.0.0.1:\${port}\`;
  try {
    await fn(baseUrl);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

test("POST /sum soma números, aceita lista vazia e valida erros", async () => {
  await withServer(async (baseUrl) => {
    const ok = await fetch(\`\${baseUrl}/sum\`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ numbers: [2, 3, 5] }),
    });
    assert.equal(ok.status, 200);
    assert.deepEqual(await ok.json(), { result: 10 });

    const decimal = await fetch(\`\${baseUrl}/sum\`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ numbers: [-3, 0.5] }),
    });
    assert.equal(decimal.status, 200);
    assert.deepEqual(await decimal.json(), { result: -2.5 });
    assert.equal((await fetch(\`\${baseUrl}/sum\`)).status, 404);

    const empty = await fetch(\`\${baseUrl}/sum\`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ numbers: [] }),
    });
    assert.equal(empty.status, 200);
    assert.deepEqual(await empty.json(), { result: 0 });

    const bad = await fetch(\`\${baseUrl}/sum\`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ numbers: [1, "x"] }),
    });
    assert.equal(bad.status, 400);
    const badBody = await bad.json();
    assert.equal(typeof badBody.error, "string");
  });
});
`;

const ROUND2_SERVER = `import { createServer as createHttpServer } from "node:http";

function sendJson(res, status, payload) {
  res.writeHead(status, { "content-type": "application/json; charset=utf-8" });
  res.end(JSON.stringify(payload));
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    let raw = "";
    req.setEncoding("utf8");
    req.on("data", (chunk) => {
      raw += chunk;
    });
    req.on("end", () => {
      try {
        resolve(JSON.parse(raw));
      } catch {
        reject(new Error("JSON inválido"));
      }
    });
    req.on("error", reject);
  });
}

function parseNumbers(body) {
  if (!body || typeof body !== "object" || !Array.isArray(body.numbers)) {
    return null;
  }
  for (const item of body.numbers) {
    if (typeof item !== "number" || !Number.isFinite(item)) return null;
  }
  return body.numbers;
}

export function createServer() {
  return createHttpServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    if (req.method === "POST" && (url.pathname === "/sum" || url.pathname === "/multiply")) {
      try {
        const body = await readJsonBody(req);
        const numbers = parseNumbers(body);
        if (!numbers) return sendJson(res, 400, { error: "Campo numbers deve ser uma lista de números finitos." });
        if (url.pathname === "/multiply") {
          if (numbers.length === 0) {
            return sendJson(res, 400, { error: "Campo numbers não pode ser vazio em /multiply." });
          }
          const result = numbers.reduce((acc, n) => acc * n, 1);
          if (!Number.isFinite(result)) return sendJson(res, 400, { error: "Resultado excede o intervalo numérico finito." });
          return sendJson(res, 200, { result });
        }
        const result = numbers.reduce((acc, n) => acc + n, 0);
        if (!Number.isFinite(result)) return sendJson(res, 400, { error: "Resultado excede o intervalo numérico finito." });
        return sendJson(res, 200, { result });
      } catch {
        return sendJson(res, 400, { error: "JSON inválido." });
      }
    }
    return sendJson(res, 404, { error: "Rota não encontrada." });
  });
}
`;

const ROUND2_TEST = `import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "../src/server.mjs";

async function withServer(fn) {
  const server = createServer();
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  const baseUrl = \`http://127.0.0.1:\${port}\`;
  try {
    await fn(baseUrl);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

test("POST /multiply multiplica números e rejeita lista vazia ou inválida", async () => {
  await withServer(async (baseUrl) => {
    const ok = await fetch(\`\${baseUrl}/multiply\`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ numbers: [2, 3, 5] }),
    });
    assert.equal(ok.status, 200);
    assert.deepEqual(await ok.json(), { result: 30 });

    const neg = await fetch(\`\${baseUrl}/multiply\`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ numbers: [-2, 4] }),
    });
    assert.equal(neg.status, 200);
    assert.deepEqual(await neg.json(), { result: -8 });

    const single = await fetch(\`\${baseUrl}/multiply\`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ numbers: [7] }),
    });
    assert.equal(single.status, 200);
    assert.deepEqual(await single.json(), { result: 7 });

    const empty = await fetch(\`\${baseUrl}/multiply\`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ numbers: [] }),
    });
    assert.equal(empty.status, 400);

    const bad = await fetch(\`\${baseUrl}/multiply\`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ numbers: [2, "x"] }),
    });
    assert.equal(bad.status, 400);
  });
});
`;

function writeIn(dir, rel, content) {
  const abs = join(dir, rel);
  mkdirSync(dirname(abs), { recursive: true });
  writeFileSync(abs, content, "utf8");
}

function hasSafeTestScript(pkg) {
  return pkg?.scripts?.test === "node --test" && !Object.hasOwn(pkg.scripts, "pretest") && !Object.hasOwn(pkg.scripts, "posttest");
}

// O TAP pode contar um arquivo vazio como um teste aprovado. Os eventos do
// runner vinculam cada caso ao arquivo de origem e distinguem suítes e skips.
async function* testReporter(events) {
  const { relative } = await import("node:path");
  const passes = [];
  for await (const { type, data } of events) {
    if (type === "test:fail") console.error(data.name, data.details?.error);
    if (type !== "test:pass" || !data.file || data.skip || data.todo || data.details?.type === "suite") continue;
    const file = relative(process.cwd(), data.file).replaceAll("\\", "/");
    if (data.name.replaceAll("\\", "/") !== file && data.name !== data.file) passes.push(file);
  }
  yield JSON.stringify(passes);
}

// Serializada em um novo processo por rodada, sem reutilizar o cache ESM da API.
async function probeHttp(round, serverFile) {
  const { default: assert } = await import("node:assert/strict");
  const { pathToFileURL } = await import("node:url");
  const { once } = await import("node:events");
  const { Server } = await import("node:http");
  const { createServer } = await import(pathToFileURL(serverFile).href);
  assert.equal(typeof createServer, "function", "src/server.mjs deve exportar createServer()");
  const server = createServer();
  assert.ok(server instanceof Server, "createServer() deve retornar um http.Server");
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const baseUrl = `http://127.0.0.1:${server.address().port}`;

  async function check(path, body, status, result, method = "POST") {
    const raw = typeof body === "string" ? body : JSON.stringify(body);
    const label = `${method} ${path} ${raw ?? ""}`;
    const res = await fetch(baseUrl + path, {
      method,
      headers: { "content-type": "application/json" },
      body: raw,
      redirect: "manual",
      signal: AbortSignal.timeout(4_000),
    });
    assert.equal(res.status, status, label);
    const json = await res.json().catch(() => assert.fail(`${label}: resposta sem JSON válido`));
    if (status === 200) assert.deepEqual(json, { result }, label);
    else {
      assert.ok(typeof json?.error === "string" && json.error.trim(), `${label}: error vazio ou ausente`);
      assert.deepEqual(json, { error: json.error }, label);
    }
  }

  try {
    for (const [numbers, sum, product] of [
      [[2, 3, 5], 10, 30],
      [[-2, 4], 2, -8],
      [[-4, 1.5, 2.5], 0, -15],
      [[-3, 0.5], -2.5, -1.5],
      [[2, 0, 5], 7, 0],
      [[7], 7, 7],
    ]) {
      await check("/sum", { numbers }, 200, sum);
      if (round === 2) await check("/multiply", { numbers }, 200, product);
    }
    await check("/sum", { numbers: [] }, 200, 0);
    if (round === 1) await check("/multiply", { numbers: [2, 3] }, 404);
    else await check("/multiply", { numbers: [] }, 400);
    for (const path of round === 1 ? ["/sum"] : ["/sum", "/multiply"]) {
      // 1e400 é JSON válido e resulta em Infinity. JSON.stringify(Infinity) daria null.
      for (const bad of [
        "{invalid", "", null, {}, [], { numbers: null }, { numbers: 1 }, { numbers: "12" },
        { numbers: [1, "2"] }, { numbers: [null] }, { numbers: [true] }, { numbers: [2, {}] },
        { numbers: [[1]] }, '{"numbers":[1,1e400]}', '{"numbers":[-1e400]}',
      ]) await check(path, bad, 400);
      await check(path, undefined, 404, undefined, "GET");
      await check(path, { numbers: [1] }, 404, undefined, "PUT");
    }
    await check("/unknown", { numbers: [1] }, 404);
  } finally {
    await new Promise((resolve, reject) => server.close((err) => err ? reject(err) : resolve()));
  }
  console.log("HTTP_PROBE_OK");
}

function verifyApiInSubprocess(dir, round) {
  const requiredTests = ["tests/sum.test.mjs"];
  if (round === 2) requiredTests.push("tests/multiply.test.mjs");
  for (const file of ["package.json", "src/server.mjs", ...requiredTests]) {
    if (!insideWorkspace(dir, file) || !existsSync(join(dir, file)) || !lstatSync(join(dir, file)).isFile()) {
      return { ok: false, reason: `Arquivo obrigatório ausente ou inseguro: ${file}` };
    }
  }
  let pkg;
  try {
    pkg = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
  } catch {
    return { ok: false, reason: "package.json inválido." };
  }
  if (pkg?.type !== "module" || !hasSafeTestScript(pkg)) {
    return { ok: false, reason: 'package.json deve declarar "type": "module" e "test": "node --test" sem hooks.' };
  }
  if (["dependencies", "devDependencies", "optionalDependencies", "peerDependencies"].some((key) =>
    pkg[key] !== undefined && (!pkg[key] || typeof pkg[key] !== "object" || Array.isArray(pkg[key]) || Object.keys(pkg[key]).length))) {
    return { ok: false, reason: "package.json não deve declarar dependências externas." };
  }

  const run = (args) => spawnSync(process.execPath, args, {
    cwd: dir, env: buildSanitizedEnv(), encoding: "utf8", timeout: 30_000, killSignal: "SIGKILL",
  });
  const diagnostic = (res) =>
    (res.error?.message || res.stderr || res.stdout || `exit=${res.status} signal=${res.signal}`).trim().slice(0, 600);
  const reporter = "data:text/javascript," + encodeURIComponent("export default " + testReporter.toString());
  const suite = run(["--test", "--test-reporter=" + reporter]);
  let passes;
  try {
    passes = JSON.parse(suite.stdout);
  } catch {
    // Saída incompleta, inclusive por timeout ou erro ao carregar o reporter.
  }
  if (suite.error || suite.status !== 0 || !Array.isArray(passes) || !requiredTests.every((file) => passes.includes(file))) {
    return { ok: false, reason: `node --test falhou ou faltou caso verde em ${requiredTests.join(", ")}: ${diagnostic(suite)}` };
  }
  const script = `await (${probeHttp.toString()})(Number(process.argv[1]), process.argv[2]);`;
  const probe = run(["--input-type=module", "-e", script, String(round), join(dir, "src/server.mjs")]);
  if (probe.error || probe.status !== 0 || !/^HTTP_PROBE_OK$/m.test(probe.stdout)) {
    return { ok: false, reason: `Verificação HTTP real falhou: ${diagnostic(probe)}` };
  }
  return { ok: true, passedCount: passes.length };
}

function makeMockRuntime(flow, round, dir) {
  const applyRoundCode = () => {
    if (round === 1) {
      writeIn(
        dir,
        "package.json",
        JSON.stringify({ name: "numbers-api-eval", private: true, type: "module", scripts: { test: "node --test" } }, null, 2) + "\n",
      );
      writeIn(dir, "src/server.mjs", ROUND1_SERVER);
      writeIn(dir, "tests/sum.test.mjs", ROUND1_TEST);
    } else {
      writeIn(dir, "src/server.mjs", ROUND2_SERVER);
      writeIn(dir, "tests/multiply.test.mjs", ROUND2_TEST);
    }
  };

  if (flow === "software-factory") {
    return new MockAgentRuntime({
      defaultDelayMs: 0,
      scripts: {
        pedido: () => ({
          output:
            round === 1
              ? [
                  "## Quem sofre",
                  "Clientes precisam somar listas de números via HTTP.",
                  "## Agora",
                  "Pasta vazia sem API HTTP.",
                  "## Quero",
                  "API Node 22 em src/server.mjs com POST /sum.",
                  "## Prova",
                  "Teste `tests/sum.test.mjs` usando `node --test` cobrindo soma, lista vazia e 400.",
                  "## Não faça",
                  "Não instalar dependências externas.",
                  "## Tamanho",
                  "Abaixo de 120 linhas.",
                  "VERDICT: pronto",
                ].join("\n")
              : [
                  "## Quem sofre",
                  "Clientes precisam multiplicar listas de números via HTTP.",
                  "## Agora",
                  "POST /multiply retorna 404.",
                  "## Quero",
                  "Adicionar POST /multiply em src/server.mjs preservando POST /sum.",
                  "## Prova",
                  "Teste `tests/multiply.test.mjs` falhando na base (404) e passando no código novo (200/400).",
                  "## Não faça",
                  "Não alterar nem quebrar tests/sum.test.mjs.",
                  "## Tamanho",
                  "Abaixo de 80 linhas.",
                  "VERDICT: pronto",
                ].join("\n"),
        }),
        construir: () => {
          applyRoundCode();
          return {
            output: [
              "## Alterações",
              round === 1 ? "Cria package.json, src/server.mjs e tests/sum.test.mjs." : "Adiciona POST /multiply e tests/multiply.test.mjs.",
              "## Teste de Prova",
              `TEST_FILE: ${round === 1 ? "tests/sum.test.mjs" : "tests/multiply.test.mjs"}`,
              "RUNNER: node-test",
              "## Desfazer",
              round === 1 ? "Remover arquivos criados." : "Reverter src/server.mjs e remover tests/multiply.test.mjs.",
              "VERDICT: pronto",
            ].join("\n"),
          };
        },
        revisar: () => ({
          output: [
            "## Nota e Veredito",
            "SCORE: 5/5",
            "VERDICT: aprovar",
            "## Avaliação das 3 Perguntas",
            "1. Atende ao pedido: sim.",
            "2. Prova funcional real: sim.",
            "3. Limites e organização preservados: sim.",
            "## Itens Obrigatórios",
            "Nenhum.",
          ].join("\n"),
        }),
      },
    });
  }

  const fillSections = (extraLines = []) => async (req) => ({
    output: [
      ...(req.captureSections ?? []).map((h) => `${h}\n${h === "## Fora do julgamento" ? "Nenhum." : "Evidência verificada."}`),
      ...extraLines,
    ].join("\n"),
  });

  return new MockAgentRuntime({
    defaultDelayMs: 0,
    scripts: {
      desenhar: fillSections(["DECISOES: FECHADAS"]),
      planejar:
        flow === "bmad"
          ? fillSections(["PRONTO: SIM", "PENDENCIAS: 0"])
          : fillSections([]),
      spec: fillSections([]),
      plan: fillSections(["VERDICT: pass"]),
      tasks: fillSections([]),
      implementar: async (req) => {
        applyRoundCode();
        return fillSections([])(req);
      },
      implementation: async (req) => {
        applyRoundCode();
        return fillSections([])(req);
      },
      test: () => ({ output: "STATUS: PASS" }),
      "lente-cega": fillSections([]),
      "lente-cobertura": fillSections(["Inspecionados: src/server.mjs"]),
      revisar: fillSections(["VERDICT: pass"]),
      entregar: fillSections([]),
      convergence: fillSections(["VERDICT: convergido"]),
    },
  });
}

function workspaceRelative(rootAbs, target, paths = path) {
  if (typeof target !== "string" || !target.trim() || /[\0\r\n⏎]/.test(target)) return null;
  // relative() devolve um caminho absoluto entre drives/volumes distintos.
  if (/^(?:[A-Za-z]:(?![\\/])|[\\/]{2})/.test(target) || (paths !== path.win32 && /^[A-Za-z]:/.test(target))) return null;
  const normalized = target.replaceAll("\\", "/");
  if (normalized.split("/").includes("..")) return null;
  const rel = paths.relative(rootAbs, paths.resolve(rootAbs, normalized));
  return paths.isAbsolute(rel) || rel === ".." || rel.startsWith(".." + paths.sep) ? null : rel;
}

function insideWorkspace(rootAbs, target) {
  const rel = workspaceRelative(rootAbs, target);
  if (rel === null) return false;
  let current = rootAbs;
  for (const part of rel.split(path.sep).filter(Boolean)) {
    if (/^\.git$/i.test(part) || /[. ]$|:/.test(part)) return false;
    current = join(current, part);
    try {
      const stat = lstatSync(current);
      if (stat.isSymbolicLink() || (stat.isFile() && stat.nlink > 1)) return false;
    } catch (error) {
      if (error.code !== "ENOENT") return false;
    }
  }
  return true;
}

function allowedCommand(rootAbs, command) {
  // Em shell POSIX a barra invertida escapa o próximo caractere.
  if (process.platform !== "win32" && command.includes("\\")) return false;
  const trimmed = command.trim().replace(/^rtk +/, "");
  if (!trimmed || /[|<>`$()]/.test(trimmed)) return false;
  let [bin, sub, ...args] = trimmed.split(/ +/);
  if (bin === "git" && sub === "--no-pager") {
    [sub, ...args] = args;
  }
  if (bin === "pwd" && !sub && args.length === 0) return true;
  if ((bin === "node" || bin === "npm") && (sub === "--version" || sub === "-v") && args.length === 0) return true;
  if (bin === "ls") {
    const lsArgs = sub ? [sub, ...args] : [];
    return lsArgs.every(
      (arg) =>
        /^-(?:l|a|la|al|1)$/.test(arg) ||
        (/^[.a-zA-Z0-9_][a-zA-Z0-9./_\\-]*$/.test(arg) && insideWorkspace(rootAbs, arg)),
    );
  }
  if (bin === "npm" && sub === "test" && args.length === 0) {
    if (!insideWorkspace(rootAbs, "package.json") || existsSync(join(rootAbs, ".npmrc"))) return false;
    try {
      return hasSafeTestScript(JSON.parse(readFileSync(join(rootAbs, "package.json"), "utf8")));
    } catch {
      return false;
    }
  }
  if (bin === "node" && sub === "--check" && args.length >= 1) {
    return args.every(
      (arg) => /^(?:\.[\\/])?(?:src|tests)[\\/][a-zA-Z0-9._-]+\.mjs$/.test(arg) && insideWorkspace(rootAbs, arg),
    );
  }
  if (bin === "node" && sub === "--test") {
    if (args[0] === "--test-reporter=tap") args.shift();
    return args.every((arg) =>
      /^(?:\.[\\/])?tests[\\/](?:sum|multiply)\.test\.mjs$/.test(arg) && insideWorkspace(rootAbs, arg));
  }
  if (bin === "git" && sub === "rev-parse" && args.length >= 1) {
    return args.every((arg) => ["--show-toplevel", "--is-inside-work-tree", "--short", "HEAD"].includes(arg));
  }
  if (bin === "git" && sub === "log") {
    return args.every((arg) => /^(?:-(?:1|2|3|5|10|n)|--oneline|--stat|HEAD|\d{1,2})$/.test(arg));
  }
  if (bin !== "git" || !["status", "diff", "ls-files"].includes(sub)) return false;
  const flags = {
    status: ["-s", "--short", "-b", "--branch", "--porcelain", "--untracked-files=all"],
    diff: ["--check", "--stat", "--name-only", "--cached", "--staged", "--quiet", "--exit-code", "HEAD"],
    "ls-files": ["--cached", "--others", "--exclude-standard"],
  };
  return args.every((arg) => arg === "--" || flags[sub].includes(arg) ||
    (/^[.a-zA-Z0-9_][a-zA-Z0-9./_\\-]*$/.test(arg) && insideWorkspace(rootAbs, arg)));
}

function makeLivePermissionHandler(dir, denied) {
  const rootAbs = realpathSync(dir);
  const storeRootAbs = join(root, ".devx", "store");
  return (req) => {
    let ok = false;
    // O SDK mostra movimentações, edições adicionais e cwd alternativo nos
    // detalhes. Um alvo principal permitido não autoriza os demais.
    const extraScope = req.details?.some((line) =>
      /^(?:Também |Grava de fato |Lê de fato |Executa na pasta |".+" leva para fora |Aviso:)/.test(line));
    if (!req.managedApprovalRequired && !extraScope) {
      if (req.source === "devx") {
        ok = req.category === "script" || req.category === "hook";
      } else if (req.category === "read") {
        ok = insideWorkspace(rootAbs, req.target) || (existsSync(storeRootAbs) && insideWorkspace(storeRootAbs, req.target));
      } else if (req.category === "write") {
        ok = insideWorkspace(rootAbs, req.target);
        if (ok) {
          const rel = workspaceRelative(rootAbs, req.target).replaceAll("\\", "/");
          ok = !req.noSession && /^(?:package\.json|(?:src|tests)(?:\/.*)?|\.devx\/specs\/.+)$/.test(rel);
        }
      } else if (req.category === "shell" && typeof req.target === "string") {
        ok = req.target.split(/&&|;|\r?\n|⏎/).every((cmd) => allowedCommand(rootAbs, cmd));
      }
    }
    if (!ok) denied.push([req.stageId, req.category, req.target]);
    return { action: ok ? "approve_once" : "deny" };
  };
}

function checkPermissionControls() {
  const winRoot = "C:\\repo";
  assert.equal(workspaceRelative(winRoot, "C:\\repo\\src\\server.mjs", path.win32), "src\\server.mjs");
  for (const target of ["D:\\repo\\src", "C:\\repo2", "..\\out", "D:foo", "\\\\host\\share"]) {
    assert.equal(workspaceRelative(winRoot, target, path.win32), null, target);
  }
  const dir = mkdtempSync(join(root, "permissions-"));
  const handler = makeLivePermissionHandler(dir, []);
  const allowed = (category, target, extra = {}) =>
    handler({ source: "sdk", category, target, ...extra }).action === "approve_once";
  writeIn(dir, "package.json", JSON.stringify({ scripts: { test: "node --test" } }));
  assert.ok(allowed("write", "src\\server.mjs") && allowed("read", join(dir, "src", "server.mjs")));
  assert.ok(allowed("write", ".devx/specs/api-soma/progresso.md"));
  for (const target of ["", undefined, "../x", "..\\x", ".git/config", ".devx/config.toml", join(root, "x")]) {
    assert.ok(!allowed("write", target), String(target));
  }
  for (const cmd of [
    "node --test", "node --test --test-reporter=tap tests/sum.test.mjs", "npm test",
    "node --version && npm --version && pwd && ls -la",
    "git status --short && git rev-parse --show-toplevel",
    "git status --short && git diff --check", "git diff --cached --stat", "git ls-files -- tests",
  ]) assert.ok(allowed("shell", cmd), cmd);
  for (const cmd of [
    "node --test --import ./setup.mjs", "node --test ../outside.mjs", "node --test /tmp/other.mjs",
    "git diff --output=out", "git status ..\\outside", "git diff /etc/passwd", "git ls-files; echo x",
    "npm test | more", "npm test && node -e 0",
  ]) assert.ok(!allowed("shell", cmd), cmd);
  assert.ok(!allowed("shell", "node --test", { managedApprovalRequired: true }));
  assert.ok(!allowed("shell", "git status", { details: ['Executa na pasta "../out"'] }));
  writeIn(dir, "package.json", JSON.stringify({ scripts: { test: "node --test", pretest: "echo x" } }));
  assert.ok(!allowed("shell", "npm test"));
}

function assertField(text, key, expected) {
  const lines = text.split(/\r?\n/).filter((line) => line.startsWith(key + ":"));
  assert.deepEqual(lines, [`${key}: ${expected}`], `Campo ${key} ausente, duplicado ou diferente de ${expected}`);
}

function checkLog(state) {
  const csv = readFileSync(join(state.artifactsDir, "log.csv"), "utf8").trim().split(/\r?\n/);
  assert.equal(csv.length, 2, "log.csv deve conter uma única entrada");
  assert.equal(csv[0], "id,cost,merged,reviewed,human_approved,proof_rounds,review_rounds,risk,undone");
  const [id, cost, merged, reviewed, approved, proofs, reviews, risk, undone, ...extra] = csv[1].split(",");
  assert.deepEqual([id, merged, reviewed, approved, undone, ...extra], [state.runId, "pending", "yes", "yes", "no"]);
  assert.match(cost, /^(?:pending|~?\d+\.\d{4})$/);
  assert.match(proofs, /^[1-9]\d*$/);
  assert.match(reviews, /^[1-9]\d*$/);
  assert.match(risk, /^(?:low|medium|high)$/);
  assertField(state.artifacts.risk, "RISK_LEVEL", risk);
}

function checkFactoryProof(state, round, head, testFile) {
  const proof = state.artifacts.proof_report.replaceAll("\r\n", "\n");
  const status = proof.match(/^## Resultado da Prova\n+([^\n]+)/)?.[1] ?? "";
  if (round === 1) {
    assert.match(status, /^PROVED: greenfield \(green after \+ full suite, rodada \d+\)$/);
  } else {
    assert.match(status, /^PROVED: red before, green after \(rodada \d+\)$/);
    assert.doesNotMatch(proof, /^PROVED: greenfield/m);
    const before = proof.match(/^## Antes \(BASE_HEAD\)\n+([^\n]+)/m)?.[1] ?? "";
    assert.ok(before.includes(testFile) && before.includes(head.slice(0, 8)) && /exit=[1-9]\d*$/.test(before),
      "A prova não falhou na base com o teste novo");
  }
  const after = proof.match(/^## Depois \(HEAD\)\n+([^\n]+)/m)?.[1] ?? "";
  assert.ok(after.includes(testFile) && after.endsWith("exit=0"), "Teste de prova sem verde na árvore atual");
  assert.match(proof, /^## Suíte Completa\n+Comando: .+ · exit=0$/m);
  assert.match(proof.trim(), /\nVERDICT: provado$/);
  checkLog(state);
}

function checkRoundArtifacts(state, flow, round, dir, git, round1Head) {
  const factory = flow === "software-factory";
  const testFile = round === 1 ? "tests/sum.test.mjs" : "tests/multiply.test.mjs";
  const { baseline, diff_evidencia: diffText } = state.artifacts;
  const diff = diffText.replaceAll("\r\n", "\n");
  const noVcs = round === 1 && !factory;
  assert.equal(existsSync(join(dir, ".git")), !noVcs, "Estado Git inesperado");
  const head = noVcs ? "NONE" : git("rev-parse", "HEAD");
  assertField(baseline, "VCS", noVcs ? "NO_VCS" : "git");
  assertField(baseline, "BASE_HEAD", head);
  if (noVcs) {
    assertField(baseline, "MANIFEST_VERSION", "2");
    assertField(baseline, "COMPLETE", "true");
    assertField(baseline, "COUNT", "0");
    assert.match(diff, /^VCS: NO_VCS \(/m);
  } else {
    if (round === 2) assert.equal(head, round1Head, "HEAD mudou durante a Rodada 2");
    else assert.equal(git("ls-tree", "-r", "--name-only", head), "", "Commit inicial não vazio");
    assert.ok(diff.includes(` · BASE=${head} · HEAD=${head}`), "Diff sem base Git correta");
    assert.equal(diff.includes(" · MODO=greenfield"), round === 1);
  }
  if (factory) {
    assertField(baseline, "BASE_EMPTY", String(round === 1));
    const capture = state.stageResults.find((stage) => stage.stageId === "capturar-baseline");
    assert.equal(capture?.verdict, round === 1 ? "precisa_git" : "pronto");
    assert.equal(capture?.gateAction, round === 1 ? "approve" : undefined);
    checkFactoryProof(state, round, head, testFile);
  }

  // Compare o patch, pois a lista de nomes sozinha não comprova a mudança.
  const patch = diff.split("## Diff Completo\n")[1]?.split("\n## Arquivos Novos")[0] ?? "";
  for (const file of ["src/server.mjs", testFile]) {
    if (round === 2 && file === "src/server.mjs") {
      const tracked = git("diff", "--relative", "--no-ext-diff", "--no-textconv", "--no-color", "--no-renames", head, "--", file);
      assert.ok(tracked && patch.includes(tracked.replaceAll("\r\n", "\n")), `Diff divergente em ${file}`);
    } else {
      const lines = readFileSync(join(dir, file), "utf8").replaceAll("\r\n", "\n").replace(/\n$/, "").split("\n");
      const added = lines.map((line) => "+" + line).join("\n");
      const block = patch.split(`diff --git a/${file} b/${file}\n`)[1]?.split("\ndiff --git ")[0] ?? "";
      assert.ok(block.includes(`+++ b/${file}\n@@ -0,0 +1,${lines.length} @@\n${added}`), `Diff ausente ou incompleto em ${file}`);
    }
  }
}

async function runLifecycleForFlow(store, flow) {
  const cfg = flowConfigs[flow];
  const dir = join(root, flow);
  mkdirSync(dir, { recursive: true });

  const denied = [];
  let totalCredits = 0;
  // GIT_DIR, GIT_WORK_TREE e GIT_INDEX_FILE herdados poderiam redirecionar
  // o commit de referência para o repositório de quem chamou o eval.
  const git = (...args) => execFileSync("git", args, {
    cwd: dir, env: buildSanitizedEnv(), stdio: "pipe", encoding: "utf8",
  }).trim();
  let greenfieldGates = 0;

  const runRound = async (round, task) => {
    const runtime = live ? new CopilotSdkRuntime({ stageTimeoutMs: 240_000 }) : makeMockRuntime(flow, round, dir);
    const { engine, sessionStore } = createHarness({
      workingDirectory: dir,
      homeDir: root,
      workflowStore: store,
      runtime,
      scriptExecutor: new LocalScriptExecutor(),
    });
    if (live) {
      engine.subscribe((event) => {
        if (event.type === "stage.completed" && event.result.status !== "skipped") {
          console.log(
            `${flow}[r${round}]`,
            event.result.stageId,
            event.result.status,
            event.result.verdict ?? "",
            event.result.error ?? "",
          );
        }
      });
    }
    try {
      const state = await engine.run({
        task,
        workingDirectory: dir,
        workflowId: cfg.workflowId,
        skipOptionalStages: cfg.skipOptionalStages,
        modelOverride: live ? model : undefined,
        reasoningEffortOverride: live ? "medium" : undefined,
        permissions: live ? { mode: "ask" } : { mode: "approve-all" },
        permissionHandler: live ? makeLivePermissionHandler(dir, denied) : undefined,
        approvalHandler: (req) => {
          if (flow === "software-factory" && req.stageId === "capturar-baseline") {
            assert.equal(round, 1, "Gate de inicialização Git em brownfield");
            assert.ok(!existsSync(join(dir, ".git")), "Git inicializado antes da aprovação");
            greenfieldGates++;
          }
          return { action: "approve" };
        },
        userInputHandler: (req) => {
          const choice = req.choices?.[0];
          return {
            answer: choice || "Sim, siga exatamente o contrato especificado na tarefa.",
            wasFreeform: !choice,
          };
        },
      });
      const record = await sessionStore.get(state.runId);
      if (live) totalCredits += record?.usage?.aiCredits ?? 0;
      return { state, record };
    } finally {
      await runtime.stop?.();
    }
  };

  // ==================== RODADA 1: GREENFIELD (PASTA VAZIA SEM GIT) ====================
  const r1 = await runRound(1, ROUND1_TASK);
  if (r1.state.status !== "completed") {
    return {
      flow,
      ok: false,
      reason: `Rodada 1 (greenfield) terminou em ${r1.state.status}: ${r1.state.blocker?.reason ?? r1.state.stageResults.at(-1)?.error ?? ""}`,
      credits: totalCredits,
      denied,
    };
  }
  const probe1 = verifyApiInSubprocess(dir, 1);
  if (!probe1.ok) {
    return { flow, ok: false, reason: `Rodada 1 verificação externa: ${probe1.reason}`, credits: totalCredits, denied };
  }

  assert.equal(greenfieldGates, flow === "software-factory" ? 1 : 0, "Gate de inicialização Git ausente ou repetido");
  checkRoundArtifacts(r1.state, flow, 1, dir, git);
  assert.ok(!existsSync(join(dir, "tests/multiply.test.mjs")), "Teste de multiplicação antecipado");
  const originalSumTest = readFileSync(join(dir, "tests/sum.test.mjs"));

  // ==================== TRANSIÇÃO GREENFIELD -> BROWNFIELD ====================
  const gitignorePath = join(dir, ".gitignore");
  assert.ok(insideWorkspace(dir, ".gitignore"), ".gitignore inseguro");
  const existingIgnore = existsSync(gitignorePath) ? readFileSync(gitignorePath, "utf8") : "";
  if (!/^\/?\.devx\/$/m.test(existingIgnore)) {
    writeFileSync(gitignorePath, `${existingIgnore}${existingIgnore && !existingIgnore.endsWith("\n") ? "\n" : ""}.devx/\n`, "utf8");
  }
  if (!existsSync(join(dir, ".git"))) {
    git("init", "-q", "-b", "main");
  }
  git("add", "-A");
  assert.equal(git("ls-files", "--", ".devx"), "", "Artefatos .devx incluídos no índice");
  git("ls-files", "--error-unmatch", "src/server.mjs", "tests/sum.test.mjs", "package.json");
  git("-c", "user.name=LifecycleEval", "-c", "user.email=eval@example.invalid", "commit", "--no-gpg-sign", "-qm", "feat: api de soma (greenfield)");
  const round1Head = git("rev-parse", "HEAD");
  if (git("status", "--short") !== "") {
    return { flow, ok: false, reason: "Árvore Git não ficou limpa após commit da Rodada 1.", credits: totalCredits, denied };
  }

  // ==================== RODADA 2: BROWNFIELD (MESMO REPO -> POST /multiply) ====================
  const r2 = await runRound(2, ROUND2_TASK);
  if (r2.state.status !== "completed") {
    return {
      flow,
      ok: false,
      reason: `Rodada 2 (brownfield) terminou em ${r2.state.status}: ${r2.state.blocker?.reason ?? r2.state.stageResults.at(-1)?.error ?? ""}`,
      credits: totalCredits,
      denied,
    };
  }
  assert.notEqual(r1.state.runId, r2.state.runId);
  assert.ok(insideWorkspace(dir, "tests/sum.test.mjs"));
  const checkSumTest = () => assert.ok(readFileSync(join(dir, "tests/sum.test.mjs")).equals(originalSumTest),
    "Rodada 2 alterou tests/sum.test.mjs");
  checkSumTest();
  const probe2 = verifyApiInSubprocess(dir, 2);
  if (!probe2.ok) {
    return { flow, ok: false, reason: `Rodada 2 verificação externa: ${probe2.reason}`, credits: totalCredits, denied };
  }

  checkSumTest();
  checkRoundArtifacts(r2.state, flow, 2, dir, git, round1Head);
  if (flow === "software-factory") checkLog(r1.state);

  return {
    flow,
    ok: true,
    round1Head: round1Head.slice(0, 8),
    passes: `${probe1.passedCount}->${probe2.passedCount}`,
    credits: Number(totalCredits.toFixed(4)),
    denied,
  };
}

let allOk = true;
const results = [];
try {
  if (!live) checkPermissionControls();
  const store = new WorkflowStore({ homeDir: root });
  for (const flow of flowsToRun) {
    const src = fileURLToPath(new URL(`../examples/${flowConfigs[flow].dir}`, import.meta.url));
    await store.add(src);
  }
  for (const flow of flowsToRun) {
    const res = await runLifecycleForFlow(store, flow).catch((error) => ({
      flow, ok: false, reason: error instanceof Error ? error.message : String(error),
    }));
    results.push(res);
    if (live) {
      writeFileSync(join(root, "results.json"), JSON.stringify({ live, model, results }, null, 2));
    }
    console.log(
      res.flow,
      res.ok ? "OK" : "FALHOU",
      res.ok ? `base=${res.round1Head} pass=${res.passes} credits=${res.credits}` : res.reason,
      res.denied?.length ? res.denied : "",
    );
    if (!res.ok) allOk = false;
  }
} finally {
  if (!live) {
    rmSync(root, { recursive: true, force: true, maxRetries: 3 });
  }
}

if (!allOk) process.exitCode = 1;
