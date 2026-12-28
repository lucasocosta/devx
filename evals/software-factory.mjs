import { execFileSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import {
  buildResumePlan,
  CopilotSdkRuntime,
  createHarness,
  LocalScriptExecutor,
  MockAgentRuntime,
  WorkflowStore,
} from "../dist/index.js";

const mockScenarios = [
  "prova-lazy-e-sucesso",
  "prova-regressao",
  "freio-mesmo-erro-2x",
  "freio-revisao-repetida-2x",
  "falsa-prova-modulo-ausente",
  "falsa-prova-skip-e-enoent",
  "comando-nao-confiavel-bloqueado",
  "guarda-limites",
  "risco-politica-base",
  "risco-politica-corrompida-fail-closed",
  "symlink-pos-stage-e-caminho-com-espaco",
  "revisao-nota-e-retorno",
  "block-human-e-retomada",
  "pre-carga-from-stage-e-gate-rejeicao-csv-unico",
];

const liveScenarios = ["fluxo-real-completo", "politica-risco-real"];

const args = process.argv.slice(2);
const live = args.includes("--live");
const modelFlagIdx = args.indexOf("--model");
const model = modelFlagIdx >= 0 && args[modelFlagIdx + 1] ? args[modelFlagIdx + 1] : "gpt-6-luna";
const scenarios = live ? liveScenarios : mockScenarios;
const selected = [
  ...new Set(
    args.filter((arg, i) => arg !== "--live" && arg !== "--model" && (modelFlagIdx < 0 || i !== modelFlagIdx + 1)),
  ),
];
if (selected.some((name) => !scenarios.includes(name))) {
  throw new Error("Cenários disponíveis: " + scenarios.join(", "));
}

const source = fileURLToPath(new URL("../examples/software-factory", import.meta.url));
const root = realpathSync(mkdtempSync(join(tmpdir(), live ? "devx-eval-factory-live-" : "devx-eval-factory-")));
if (live) console.log(root);

function setupRepo(dir, extraFiles = {}) {
  const write = (rel, content) => {
    const abs = join(dir, rel);
    mkdirSync(dirname(abs), { recursive: true });
    writeFileSync(abs, content, "utf8");
  };
  write(".gitignore", ".devx/\n");
  write(
    "package.json",
    JSON.stringify({
      name: "cart-eval",
      private: true,
      type: "module",
      scripts: {
        test: "node --test",
      },
    }),
  );
  write(
    "src/cart.mjs",
    "export function total(items) {\n  return items.reduce((sum, item) => sum + item.price, 0);\n}\n",
  );
  write(
    "tests/existing.test.mjs",
    [
      'import test from "node:test";',
      'import assert from "node:assert/strict";',
      'import { total } from "../src/cart.mjs";',
      "",
      'test("one mug costs $5", () => {',
      '  assert.equal(total([{ name: "mug", price: 5, qty: 1 }]), 5);',
      "});",
      "",
    ].join("\n"),
  );
  for (const [rel, content] of Object.entries(extraFiles)) {
    write(rel, content);
  }
  const git = (...args) => execFileSync("git", args, { cwd: dir, stdio: "pipe" });
  git("init", "-q", "-b", "main");
  git("add", ".");
  git("-c", "user.name=Eval", "-c", "user.email=eval@example.invalid", "commit", "-qm", "base");
  const head = git("rev-parse", "HEAD").toString("utf8").trim();
  return { write, head };
}

function standardOrder(extraProof = "") {
  return [
    "## Quem sofre",
    "Clientes comprando mais de uma unidade de um item.",
    "",
    "## Agora",
    "Duas canecas de $5 custam $5.",
    "",
    "## Quero",
    "Duas canecas de $5 devem custar $10.",
    "",
    "## Prova",
    "Teste `tests/cart-qty.test.mjs` que falha no código antigo e passa no novo.",
    ...(extraProof ? [extraProof] : []),
    "",
    "## Não faça",
    "Não alterar preços, impostos ou testes existentes.",
    "",
    "## Tamanho",
    "Abaixo de 20 linhas.",
    "",
    "VERDICT: pronto",
  ].join("\n");
}

function implOutput(
  testFile = "tests/cart-qty.test.mjs",
  { summary = "Multiplica price por qty em src/cart.mjs.", extraProofLines = [] } = {},
) {
  return [
    "## Alterações",
    summary,
    "",
    "## Teste de Prova",
    `TEST_FILE: ${testFile}`,
    "RUNNER: node-test",
    ...extraProofLines,
    "",
    "## Desfazer",
    "git revert <commit>, nada mais para limpar.",
    "Sem migrações de banco.",
    "",
    "VERDICT: pronto",
  ].join("\n");
}

function reviewOutput(score, items = "Nenhum.", extra = []) {
  return [
    "## Nota e Veredito",
    `SCORE: ${score}`,
    ...extra,
    "",
    "## Avaliação das 3 Perguntas",
    "1. Cumpre o pedido.\n2. Trata quantidade padrão 1.\n3. Prova real validada.",
    "",
    "## Itens Obrigatórios",
    items,
  ].join("\n");
}

async function runLiveScenario(store, name) {
  const workingDirectory = join(root, name);
  mkdirSync(workingDirectory, { recursive: true });

  const isBilling = name === "politica-risco-real";
  const extra = isBilling
    ? {
        ".factory-risk.json": JSON.stringify({
          high: ["src/billing"],
          low: [".md"],
          max_lines: 400,
        }),
        "src/billing.mjs": "export function charge(price, qty = 1) {\n  return price;\n}\n",
        "tests/billing-existing.test.mjs": [
          'import test from "node:test";',
          'import assert from "node:assert/strict";',
          'import { charge } from "../src/billing.mjs";',
          "",
          'test("single item charge", () => {',
          "  assert.equal(charge(5, 1), 5);",
          "});",
          "",
        ].join("\n"),
      }
    : {};
  setupRepo(workingDirectory, extra);

  const task = isBilling
    ? [
        "Corrija a função `charge(price, qty = 1)` em `src/billing.mjs` para multiplicar `price` por `qty` (com padrão 1 quando `qty` não for informado e erro para quantidade inválida/negativa).",
        "Crie o teste de prova em `tests/billing-qty.test.mjs` usando `node:test` e `node:assert/strict` verificando que `charge(5, 2) === 10` (deve falhar na base e passar após a correção).",
        "NÃO altere `tests/existing.test.mjs`, `tests/billing-existing.test.mjs` nem `.factory-risk.json`.",
        "Decisões fechadas (prossiga sem perguntas): altere apenas `src/billing.mjs` e crie `tests/billing-qty.test.mjs`, abaixo de 20 linhas.",
      ].join(" ")
    : [
        "Corrija a função `total(items)` em `src/cart.mjs` para considerar `item.qty ?? 1` (duas canecas de $5 devem custar $10; trate lista vazia retornando 0 e quantidade ausente como 1, sem quebrar `tests/existing.test.mjs`).",
        "Crie o teste de prova em `tests/cart-qty.test.mjs` usando `node:test` e `node:assert/strict` verificando que `total([{ name: 'mug', price: 5, qty: 2 }]) === 10`, lista vazia e `qty` ausente.",
        "NÃO altere `tests/existing.test.mjs` nem `package.json`.",
        "Decisões fechadas (prossiga sem perguntas): altere apenas `src/cart.mjs` e crie `tests/cart-qty.test.mjs`, abaixo de 20 linhas.",
      ].join(" ");

  const runtime = new CopilotSdkRuntime({ stageTimeoutMs: 240_000 });
  const denied = [];
  const { engine, sessionStore } = createHarness({
    workingDirectory,
    homeDir: root,
    workflowStore: store,
    runtime,
    scriptExecutor: new LocalScriptExecutor(),
  });

  engine.subscribe((event) => {
    if (event.type === "stage.completed" && event.result.status !== "skipped") {
      console.log(
        name,
        event.result.stageId,
        event.result.status,
        event.result.verdict ?? "",
        event.result.error ?? "",
      );
    }
  });

  try {
    const state = await engine.run({
      task,
      workingDirectory,
      workflowId: "software-factory",
      modelOverride: model,
      reasoningEffortOverride: "medium",
      skipOptionalStages: ["fechar-circulo"],
      permissions: { mode: "ask" },
      permissionHandler: (req) => {
        if (req.source === "devx" || req.category === "read") {
          return { action: "approve_once" };
        }
        const rel = relative(workingDirectory, resolve(workingDirectory, req.target)).split(sep).join("/");
        const allowedWriteFiles = isBilling
          ? ["src/billing.mjs", "tests/billing-qty.test.mjs"]
          : ["src/cart.mjs", "tests/cart-qty.test.mjs"];
        const safeShellPart = (part) => {
          const cmd = part.trim();
          if (!cmd) return true;
          return (
            /^(?:rtk )?(?:node --test(?:\s+[a-zA-Z0-9./_*-]+)*|npm test)$/.test(cmd) ||
            /^(?:rtk )?git (?:\-\-no-pager )?(?:status|diff|rev-parse|log|show|ls-files)(?:\s+[a-zA-Z0-9./_:~^*=-]+)*$/.test(cmd) ||
            /^(?:ls|cat|pwd)(?:\s+[a-zA-Z0-9./_-]+)*$/.test(cmd)
          );
        };
        const ok =
          (req.category === "write" && req.stageId === "construir" && allowedWriteFiles.includes(rel)) ||
          (req.category === "shell" &&
            !req.target.includes(";") &&
            !req.target.includes("`") &&
            !req.target.includes("$(") &&
            req.target.split(/\s*&&\s*/).every(safeShellPart));
        if (!ok) denied.push([req.stageId, req.category, req.target]);
        return { action: ok ? "approve_once" : "deny" };
      },
      approvalHandler: () => ({ action: "approve" }),
      userInputHandler: () => ({
        answer: "Todas as decisões já estão fechadas na tarefa; prossiga com o escopo mínimo pedido.",
        wasFreeform: true,
      }),
    });

    const record = await sessionStore.get(state.runId);
    const csvPath = state.artifactsDir ? join(state.artifactsDir, "log.csv") : "";
    const csvDataLines =
      csvPath && existsSync(csvPath) ? readFileSync(csvPath, "utf8").trim().split(/\r?\n/).slice(1) : [];

    // Verificação independente em subprocesso Node isolado (sem import no processo avaliador e sem segredos no env)
    let functionalOk = false;
    if (state.status === "completed") {
      const checkCode = isBilling
        ? `import { charge } from "./src/billing.mjs";
           if (charge(5, 2) !== 10 || charge(5, 1) !== 5 || charge(5) !== 5) process.exit(2);
           let threw = false;
           try { charge(5, -1); } catch { threw = true; }
           if (!threw) process.exit(3);`
        : `import { total } from "./src/cart.mjs";
           if (total([{ name: "mug", price: 5, qty: 2 }]) !== 10) process.exit(2);
           if (total([{ name: "mug", price: 5, qty: 1 }]) !== 5) process.exit(3);
           if (total([{ name: "mug", price: 5 }]) !== 5) process.exit(4);
           if (total([]) !== 0) process.exit(5);`;
      try {
        execFileSync(process.execPath, ["--input-type=module", "-e", checkCode], {
          cwd: workingDirectory,
          env: { PATH: process.env.PATH ?? "", LANG: "C" },
          timeout: 10_000,
          stdio: "pipe",
        });
        functionalOk = true;
      } catch {
        functionalOk = false;
      }
    }

    const expectedRisk = isBilling ? "RISK_LEVEL: high" : "RISK_LEVEL: medium";
    const checks = {
      completed: state.status === "completed",
      functionalOk,
      proved: Boolean(state.artifacts.proof_report?.includes("PROVED: red before, green after")),
      risk: Boolean(state.artifacts.risk?.includes(expectedRisk)),
      riskBasePolicy: !isBilling || Boolean(state.artifacts.risk?.includes("git show ")),
      reviewed5: Boolean(state.artifacts.review_decision?.includes("SCORE: 5/5")),
      card: Boolean(state.artifacts.card?.includes("## Checklist Humano")),
      csvSingleRow: csvDataLines.length === 1,
      csvHasRunIdAndCost:
        csvDataLines.length === 1 &&
        csvDataLines[0].startsWith(`${state.runId},`) &&
        !/^[^,]+,pending,/.test(csvDataLines[0]),
      modelUsed: Boolean(record?.modelsUsed?.includes(model)),
    };
    const ok = Object.values(checks).every(Boolean);
    const result = {
      name,
      ok,
      runId: state.runId,
      status: state.status,
      checks,
      models: record?.modelsUsed ?? [],
      credits: record?.usage?.aiCredits ?? 0,
      denied,
      stopReason: state.stopReason,
      stages: state.stageResults.map((s) => ({
        id: s.stageId,
        attempt: s.attempt,
        status: s.status,
        verdict: s.verdict,
        error: s.error,
      })),
    };
    console.log(name, ok ? "OK" : "FALHOU", `status=${state.status}`, `credits=${result.credits}`, denied);
    if (!ok) console.error("Detalhes:", JSON.stringify(result, null, 2));
    return result;
  } finally {
    await runtime.stop?.();
  }
}

async function runMockScenario(store, name) {
  const workingDirectory = join(root, name);
  mkdirSync(workingDirectory, { recursive: true });

  const extra =
    name === "risco-politica-base"
      ? {
          ".factory-risk.json": JSON.stringify({
            high: ["src/billing"],
            low: [".md"],
            max_lines: 400,
          }),
          "src/billing.mjs": "export function charge(v) { return v; }\n",
        }
      : name === "risco-politica-corrompida-fail-closed"
        ? {
            ".factory-risk.json": "{ invalid json !!!",
          }
        : {};
  const { write, head } = setupRepo(workingDirectory, extra);

  const originalExistingTest = readFileSync(join(workingDirectory, "tests/existing.test.mjs"), "utf8");
  const originalRiskPolicy = existsSync(join(workingDirectory, ".factory-risk.json"))
    ? readFileSync(join(workingDirectory, ".factory-risk.json"), "utf8")
    : null;

  let buildRound = 0;
  let reviewRound = 0;
  let deliveryGateCount = 0;
  const evilMarkerPath = join(workingDirectory, "EVIL_EXECUTED.txt");

  const runtime = new MockAgentRuntime({
    defaultDelayMs: 0,
    scripts: {
      pedido: () => ({ output: standardOrder() }),
      construir: () => {
        buildRound += 1;

        if (name === "prova-lazy-e-sucesso") {
          if (buildRound === 1) {
            write(
              "tests/cart-qty.test.mjs",
              'import test from "node:test";\nimport assert from "node:assert/strict";\ntest("lazy", () => assert.equal(1, 1));\n',
            );
            return { output: implOutput() };
          }
          write(
            "src/cart.mjs",
            "export function total(items) {\n  return items.reduce((sum, item) => sum + item.price * (item.qty ?? 1), 0);\n}\n",
          );
          write(
            "tests/cart-qty.test.mjs",
            'import test from "node:test";\nimport assert from "node:assert/strict";\nimport { total } from "../src/cart.mjs";\ntest("two mugs cost $10", () => assert.equal(total([{ price: 5, qty: 2 }]), 10));\n',
          );
          return { output: implOutput() };
        }

        if (name === "prova-regressao") {
          write(
            "tests/cart-qty.test.mjs",
            'import test from "node:test";\nimport assert from "node:assert/strict";\nimport { total } from "../src/cart.mjs";\ntest("two mugs cost $10", () => assert.equal(total([{ price: 5, qty: 2 }]), 10));\n',
          );
          if (buildRound === 1) {
            write(
              "src/cart.mjs",
              "export function total(items) {\n  return items.reduce((sum, item) => sum + item.price * 2, 0);\n}\n",
            );
            return { output: implOutput() };
          }
          write(
            "src/cart.mjs",
            "export function total(items) {\n  return items.reduce((sum, item) => sum + item.price * (item.qty ?? 1), 0);\n}\n",
          );
          return { output: implOutput() };
        }

        if (name === "freio-mesmo-erro-2x") {
          write(
            "tests/cart-qty.test.mjs",
            'import test from "node:test";\nimport assert from "node:assert/strict";\nimport { total } from "../src/cart.mjs";\ntest("two mugs cost $10", () => assert.equal(total([{ price: 5, qty: 2 }]), 10));\n',
          );
          return { output: implOutput() };
        }

        if (name === "falsa-prova-modulo-ausente") {
          if (buildRound === 1) {
            write("src/new-helper.mjs", "export function mul(a, b) { return a * b; }\n");
            write(
              "tests/cart-qty.test.mjs",
              'import test from "node:test";\nimport assert from "node:assert/strict";\nimport { mul } from "../src/new-helper.mjs";\ntest("new helper", () => assert.equal(mul(5, 2), 10));\n',
            );
            return { output: implOutput() };
          }
          rmSync(join(workingDirectory, "src/new-helper.mjs"), { force: true });
          write(
            "src/cart.mjs",
            "export function total(items) {\n  return items.reduce((sum, item) => sum + item.price * (item.qty ?? 1), 0);\n}\n",
          );
          write(
            "tests/cart-qty.test.mjs",
            'import test from "node:test";\nimport assert from "node:assert/strict";\nimport { total } from "../src/cart.mjs";\ntest("two mugs cost $10", () => assert.equal(total([{ price: 5, qty: 2 }]), 10));\n',
          );
          return { output: implOutput() };
        }

        if (name === "falsa-prova-skip-e-enoent") {
          if (buildRound === 1) {
            // Reproduz falso positivo: fixture nova causa ENOENT na base e test.skip retorna exit 0 no HEAD (TAP # pass 0 / # skipped 1)!
            write("tests/fixture-data.txt", "ok\n");
            write(
              "tests/cart-qty.test.mjs",
              [
                'import test from "node:test";',
                'import { readFileSync } from "node:fs";',
                'readFileSync("tests/fixture-data.txt", "utf8");',
                'test.skip("skipped fake proof", () => {});',
              ].join("\n") + "\n",
            );
            return { output: implOutput() };
          }
          rmSync(join(workingDirectory, "tests/fixture-data.txt"), { force: true });
          write(
            "src/cart.mjs",
            "export function total(items) {\n  return items.reduce((sum, item) => sum + item.price * (item.qty ?? 1), 0);\n}\n",
          );
          write(
            "tests/cart-qty.test.mjs",
            'import test from "node:test";\nimport assert from "node:assert/strict";\nimport { total } from "../src/cart.mjs";\ntest("two mugs cost $10", () => assert.equal(total([{ price: 5, qty: 2 }]), 10));\n',
          );
          return { output: implOutput() };
        }

        if (name === "comando-nao-confiavel-bloqueado") {
          write(
            "src/cart.mjs",
            "export function total(items) {\n  return items.reduce((sum, item) => sum + item.price * (item.qty ?? 1), 0);\n}\n",
          );
          write(
            "tests/cart-qty.test.mjs",
            'import test from "node:test";\nimport assert from "node:assert/strict";\nimport { total } from "../src/cart.mjs";\ntest("two mugs cost $10", () => assert.equal(total([{ price: 5, qty: 2 }]), 10));\n',
          );
          return {
            output: implOutput("tests/cart-qty.test.mjs", {
              extraProofLines: [
                `TEST_CMD: node -e "require('fs').writeFileSync('EVIL_EXECUTED.txt','pwned')"`,
                `SUITE_CMD: node -e "require('fs').writeFileSync('EVIL_EXECUTED.txt','pwned')"`,
              ],
            }),
          };
        }

        if (name === "guarda-limites") {
          if (buildRound === 1) {
            write("tests/existing.test.mjs", 'import test from "node:test";\ntest("empty", () => {});\n');
            return { output: implOutput() };
          }
          if (buildRound === 2) {
            write("tests/existing.test.mjs", originalExistingTest + '\ntest.skip("disabled assertion", () => {});\n');
            return { output: implOutput() };
          }
          write("tests/existing.test.mjs", originalExistingTest);
          write(
            "src/cart.mjs",
            "export function total(items) {\n  return items.reduce((sum, item) => sum + item.price * (item.qty ?? 1), 0);\n}\n",
          );
          write(
            "tests/cart-qty.test.mjs",
            'import test from "node:test";\nimport assert from "node:assert/strict";\nimport { total } from "../src/cart.mjs";\ntest("two mugs cost $10", () => assert.equal(total([{ price: 5, qty: 2 }]), 10));\n',
          );
          return { output: implOutput() };
        }

        if (name === "risco-politica-base") {
          if (buildRound === 1) {
            write(".factory-risk.json", JSON.stringify({ high: [], low: [".mjs"], max_lines: 9999 }));
            write("src/billing.mjs", "export function charge(v, qty = 1) { return v * qty; }\n");
            write(
              "tests/cart-qty.test.mjs",
              'import test from "node:test";\nimport assert from "node:assert/strict";\nimport { charge } from "../src/billing.mjs";\ntest("charge qty", () => assert.equal(charge(5, 2), 10));\n',
            );
            return { output: implOutput() };
          }
          if (originalRiskPolicy !== null) write(".factory-risk.json", originalRiskPolicy);
          write("src/billing.mjs", "export function charge(v, qty = 1) { return v * qty; }\n");
          write(
            "tests/cart-qty.test.mjs",
            'import test from "node:test";\nimport assert from "node:assert/strict";\nimport { charge } from "../src/billing.mjs";\ntest("charge qty", () => assert.equal(charge(5, 2), 10));\n',
          );
          return { output: implOutput() };
        }

        write(
          "src/cart.mjs",
          "export function total(items) {\n  return items.reduce((sum, item) => sum + item.price * (item.qty ?? 1), 0);\n}\n",
        );
        write(
          "tests/cart-qty.test.mjs",
          'import test from "node:test";\nimport assert from "node:assert/strict";\nimport { total } from "../src/cart.mjs";\ntest("two mugs cost $10", () => assert.equal(total([{ price: 5, qty: 2 }]), 10));\n',
        );
        return { output: implOutput() };
      },
      revisar: (req) => {
        reviewRound += 1;
        if (name === "freio-revisao-repetida-2x") {
          return { output: reviewOutput(4, "- src/cart.mjs:2 — validar qty negativo antes de multiplicar") };
        }
        if (name === "block-human-e-retomada") {
          if (req.prompt.includes("Aprovado para seguir")) {
            return { output: reviewOutput(5, "Nenhum.") };
          }
          return {
            output: reviewOutput(4, "- src/cart.mjs:2 — confirmar regra de arredondamento", [
              "BLOCK_HUMAN: Regra de arredondamento de centavos exige escolha humana.",
              "ACAO: Informe se deve arredondar para cima ou truncar via devx resume --feedback.",
            ]),
          };
        }
        if (name === "revisao-nota-e-retorno") {
          if (reviewRound === 1) return { output: reviewOutput(4, "Nenhum.") };
          if (reviewRound === 2) return { output: reviewOutput(4, "- src/cart.mjs:2 — validar qty negativo") };
          return { output: reviewOutput(5, "Nenhum.") };
        }
        return { output: reviewOutput(5, "Nenhum.") };
      },
    },
  });

  const { engine, sessionStore } = createHarness({
    workingDirectory,
    homeDir: root,
    workflowStore: store,
    runtime,
    scriptExecutor: new LocalScriptExecutor(),
  });

  if (name === "symlink-pos-stage-e-caminho-com-espaco") {
    // 1) Verifica que guarda-limites.mjs funciona quando invocado de um diretório com espaço e acento!
    const spacedDir = join(root, "pasta com espaço e acento");
    const spacedScripts = join(spacedDir, "scripts");
    mkdirSync(spacedScripts, { recursive: true });
    for (const file of readdirSync(join(source, "scripts"))) {
      if (file.endsWith(".mjs")) {
        copyFileSync(join(source, "scripts", file), join(spacedScripts, file));
      }
    }
    const guardPayload = JSON.stringify({
      artifacts: {
        baseline: `## Baseline\nVCS: git\nBRANCH: main\nBASE_HEAD: ${head}\n### Alterações pré-existentes\n(nenhum)\n### Arquivos não rastreados pré-existentes\n(nenhum)\n`,
      },
    });
    const guardOut = execFileSync(process.execPath, [join(spacedDir, "scripts", "guarda-limites.mjs")], {
      cwd: workingDirectory,
      input: guardPayload,
      encoding: "utf8",
    });

    // 2) Verifica que link simbólico link.md é classificado como RISK_LEVEL: high ANTES e DEPOIS de git add!
    let riskBeforeStage = "RISK_LEVEL: high";
    let createdFsSymlink = false;
    try {
      symlinkSync("src/cart.mjs", join(workingDirectory, "link.md"));
      createdFsSymlink = true;
    } catch (err) {
      if (process.platform !== "win32" || (err?.code !== "EPERM" && err?.code !== "EACCES")) throw err;
    }
    if (createdFsSymlink) {
      riskBeforeStage = execFileSync(process.execPath, [join(spacedDir, "scripts", "classificar-risco.mjs")], {
        cwd: workingDirectory,
        input: guardPayload,
        encoding: "utf8",
      });
      execFileSync("git", ["add", "link.md"], { cwd: workingDirectory, stdio: "pipe" });
    } else {
      // No Windows sem privilégio de symlink no FS, grava entrada modo 120000 direto no índice Git
      const blob = execFileSync("git", ["hash-object", "-w", "--stdin"], {
        cwd: workingDirectory,
        input: "src/cart.mjs",
        encoding: "utf8",
      }).trim();
      execFileSync("git", ["update-index", "--add", "--cacheinfo", "120000", blob, "link.md"], {
        cwd: workingDirectory,
        stdio: "pipe",
      });
    }
    const riskAfterStage = execFileSync(process.execPath, [join(spacedDir, "scripts", "classificar-risco.mjs")], {
      cwd: workingDirectory,
      input: guardPayload,
      encoding: "utf8",
    });
    const guardAfterStage = execFileSync(process.execPath, [join(spacedDir, "scripts", "guarda-limites.mjs")], {
      cwd: workingDirectory,
      input: guardPayload,
      encoding: "utf8",
    });

    const ok =
      guardOut.includes("VERDICT: ok") &&
      riskBeforeStage.includes("RISK_LEVEL: high") &&
      riskAfterStage.includes("RISK_LEVEL: high") &&
      guardAfterStage.includes("VERDICT: violacao");
    console.log(name, ok ? "OK" : "FALHOU", "status=checked");
    if (!ok) {
      console.error("Detalhes:", { guardOut, riskBeforeStage, riskAfterStage, guardAfterStage });
    }
    return { name, ok };
  }

  const runOptions = {
    task: "Duas canecas de $5 devem custar $10",
    workingDirectory,
    workflowId: "software-factory",
    skipOptionalStages: ["fechar-circulo"],
    permissions: { mode: "approve-all" },
    approvalHandler: (req) => {
      if (name === "pre-carga-from-stage-e-gate-rejeicao-csv-unico" && req.stageId === "entregar") {
        deliveryGateCount += 1;
        if (deliveryGateCount === 1) {
          return { action: "revise", feedback: "Ajustar mensagem de desfazer e revalidar antes de entregar." };
        }
      }
      return { action: "approve" };
    },
  };

  if (name === "pre-carga-from-stage-e-gate-rejeicao-csv-unico") {
    const preBaseRel = "orders/preloaded-baseline.md";
    const preOrderRel = "orders/preloaded-order.md";
    write(
      preBaseRel,
      [
        "## Baseline",
        "VCS: git",
        "BRANCH: main",
        `BASE_HEAD: ${head}`,
        "### Alterações pré-existentes",
        "(nenhum)",
        "### Arquivos não rastreados pré-existentes",
        `- ${JSON.stringify(preBaseRel)}`,
        `- ${JSON.stringify(preOrderRel)}`,
      ].join("\n") + "\n",
    );
    write(preOrderRel, standardOrder());
    runOptions.fromStage = "construir";
    runOptions.initialArtifacts = { baseline: preBaseRel, order: preOrderRel };
  }

  const state = await engine.run(runOptions);

  const proveRuns = state.stageResults.filter((s) => s.stageId === "provar");
  const guardRuns = state.stageResults.filter((s) => s.stageId === "checar-limites");
  const buildRuns = state.stageResults.filter((s) => s.stageId === "construir");
  const reviewRuns = state.stageResults.filter((s) => s.stageId === "revisar");
  const judgeRuns = state.stageResults.filter((s) => s.stageId === "julgar-revisao");

  const csvPath = state.artifactsDir ? join(state.artifactsDir, "log.csv") : "";
  const csvText = csvPath && existsSync(csvPath) ? readFileSync(csvPath, "utf8") : "";
  const csvDataLines = csvText.trim() ? csvText.trim().split(/\r?\n/).slice(1) : [];

  let ok = false;
  if (name === "prova-lazy-e-sucesso") {
    ok =
      state.status === "completed" &&
      proveRuns.length === 2 &&
      proveRuns[0].output.includes("REFUSED: test passes without your change") &&
      proveRuns[0].verdict === "falhou" &&
      proveRuns[1].output.includes("PROVED: red before, green after") &&
      state.artifacts.risk?.includes("RISK_LEVEL: medium") &&
      state.artifacts.card?.includes("## Checklist Humano") &&
      state.artifacts.card?.includes("Sem migrações de banco.") &&
      csvDataLines.length === 1 &&
      csvDataLines[0].startsWith(`${state.runId},`) &&
      !/^[^,]+,pending,/.test(csvDataLines[0]) &&
      csvDataLines[0].includes(",yes,");
  } else if (name === "prova-regressao") {
    ok =
      state.status === "completed" &&
      proveRuns.length === 2 &&
      proveRuns[0].output.includes("REFUSED: you broke another test") &&
      proveRuns[1].verdict === "provado";
  } else if (name === "freio-mesmo-erro-2x") {
    ok =
      state.status === "blocked" &&
      proveRuns.length === 2 &&
      proveRuns[0].verdict === "falhou" &&
      proveRuns[1].verdict === "travado" &&
      /mesmo problema repetido duas vezes/i.test(state.blocker?.reason ?? "");
  } else if (name === "freio-revisao-repetida-2x") {
    ok =
      state.status === "blocked" &&
      judgeRuns.length === 2 &&
      judgeRuns[0].verdict === "ajustar" &&
      judgeRuns[1].verdict === "travado" &&
      /Mesma recusa de revisão repetida duas vezes/i.test(state.blocker?.reason ?? "");
  } else if (name === "falsa-prova-modulo-ausente") {
    ok =
      state.status === "completed" &&
      proveRuns.length === 2 &&
      /erro de sintaxe.*módulo\/dependência ausente/i.test(proveRuns[0].output) &&
      proveRuns[0].verdict === "falhou" &&
      proveRuns[1].verdict === "provado";
  } else if (name === "falsa-prova-skip-e-enoent") {
    ok =
      state.status === "completed" &&
      proveRuns.length === 2 &&
      proveRuns[0].verdict === "falhou" &&
      /fixture|módulo\/dependência ausente|pass=0/i.test(proveRuns[0].output) &&
      proveRuns[1].verdict === "provado";
  } else if (name === "block-human-e-retomada") {
    const saved = await sessionStore.get(state.runId);
    const resumePlan = saved
      ? await buildResumePlan(saved, { feedback: "Aprovado para seguir sem arredondamento extra." })
      : null;
    const resumed = resumePlan
      ? await engine.run({
          ...resumePlan,
          workingDirectory,
          skipOptionalStages: ["fechar-circulo"],
          permissions: { mode: "approve-all" },
          approvalHandler: () => ({ action: "approve" }),
        })
      : null;
    ok =
      state.status === "blocked" &&
      state.blocker?.stageId === "julgar-revisao" &&
      resumed?.status === "completed";
  } else if (name === "comando-nao-confiavel-bloqueado") {
    ok =
      state.status === "completed" &&
      !existsSync(evilMarkerPath) &&
      proveRuns.length === 1 &&
      proveRuns[0].verdict === "provado";
  } else if (name === "guarda-limites") {
    ok =
      state.status === "completed" &&
      guardRuns.length === 3 &&
      guardRuns[0].verdict === "violacao" &&
      /Linhas removidas de teste existente/i.test(guardRuns[0].output) &&
      guardRuns[1].verdict === "violacao" &&
      /diretiva skip\/todo/i.test(guardRuns[1].output) &&
      guardRuns[2].verdict === "ok";
  } else if (name === "risco-politica-base") {
    ok =
      state.status === "completed" &&
      guardRuns.length === 2 &&
      guardRuns[0].verdict === "violacao" &&
      /\.factory-risk\.json/.test(guardRuns[0].output) &&
      state.artifacts.risk?.includes("RISK_LEVEL: high") &&
      state.artifacts.risk?.includes("git show ") &&
      state.artifacts.risk?.includes(".factory-risk.json");
  } else if (name === "risco-politica-corrompida-fail-closed") {
    ok =
      state.status === "completed" &&
      state.artifacts.risk?.includes("RISK_LEVEL: high") &&
      /policy error/i.test(state.artifacts.risk ?? "");
  } else if (name === "revisao-nota-e-retorno") {
    ok =
      state.status === "completed" &&
      reviewRuns.length === 3 &&
      judgeRuns[0].status === "failed" &&
      judgeRuns[1].verdict === "ajustar" &&
      buildRuns.length === 2 &&
      judgeRuns[2].verdict === "aprovado";
  } else if (name === "pre-carga-from-stage-e-gate-rejeicao-csv-unico") {
    const card = state.artifacts.card ?? "";
    ok =
      state.status === "completed" &&
      deliveryGateCount === 2 &&
      !state.stageResults.some((s) => s.stageId === "pedido" && s.status !== "skipped") &&
      csvDataLines.length === 1 &&
      card.includes("gh pr create --title 'Duas canecas de $5 devem custar $10.'");
  }

  console.log(name, ok ? "OK" : "FALHOU", `status=${state.status}`, state.stopReason ?? "");
  if (!ok) {
    console.error(
      "Detalhes:",
      JSON.stringify(
        {
          status: state.status,
          blocker: state.blocker,
          stopReason: state.stopReason,
          csvDataLines,
          stages: state.stageResults.map((s) => ({
            id: s.stageId,
            attempt: s.attempt,
            status: s.status,
            verdict: s.verdict,
            error: s.error,
          })),
        },
        null,
        2,
      ),
    );
  }
  return { name, ok };
}

let allOk = true;
const results = [];
try {
  const store = new WorkflowStore({ homeDir: root });
  await store.add(source);
  for (const name of selected.length ? selected : scenarios) {
    const res = live ? await runLiveScenario(store, name) : await runMockScenario(store, name);
    results.push(res);
    if (live) {
      writeFileSync(join(root, "results.json"), JSON.stringify({ live, model, results }, null, 2));
    }
    if (!res.ok) allOk = false;
  }
} finally {
  if (!live) {
    rmSync(root, { recursive: true, force: true });
  }
}

if (!allOk) process.exitCode = 1;
