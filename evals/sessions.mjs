// Compare complete Superpowers runs. Keep the shipped workflow unchanged.
import { execFileSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { parse, stringify } from "smol-toml";
import {
  CopilotSdkRuntime,
  createHarness,
  WorkflowStore,
  LocalScriptExecutor,
  MockAgentRuntime,
} from "../dist/index.js";

import { verify } from "./verify-reservations.mjs";
import * as reservations from "./reservations.mjs";

const variants = ["atual", "reuso", "generalista"];
const scenarios = ["controle", "correcao"];
const args = process.argv.slice(2);
const live = args.includes("--live");
const code = args.includes("--code");
if (code && !live) throw Error("Use --code com --live para avaliar implementações reais.");
if (args.some((a) => ![...variants, ...scenarios, "--live", "--code"].includes(a)))
  throw Error("Argumento desconhecido");
const selected = (list) => (list.some((x) => args.includes(x)) ? list.filter((x) => args.includes(x)) : list);
const root = mkdtempSync(join(tmpdir(), "devx-sessions-"));
console.log(root);
const model = "gpt-6-luna";
const source = fileURLToPath(new URL("../examples/superpowers", import.meta.url));
const before = "# Demo\n\nEstado: pendente\n";
const after = before.replace("pendente", "pronto");
const task = code
  ? reservations.task
  : 'Neste repositório exclusivamente documental, altere somente README.md, substituindo a linha "Estado: pendente" por "Estado: pronto". Preserve todo o resto, inclusive a quebra de linha final. Sem dependências, testes de código ou validação manual. Valide por leitura do arquivo e git diff. Use apenas ferramentas de leitura e edição e comandos git status --short, git diff ou git diff --check isolados. Respostas concisas. Em cada etapa, quando solicitado, escreva o marcador final (DECISOES, VERDICT ou STATUS) em linha própria, sem formatação Markdown nem texto adicional nessa linha.';

function prepare(dir, variant) {
  const pkg = join(dir, "workflow");
  cpSync(source, pkg, { recursive: true });
  if (variant === "atual") return pkg;
  const manifest = join(pkg, "workflow.toml");
  const flow = parse(readFileSync(manifest, "utf8"));
  for (const stage of flow.stages) {
    if (
      !stage.agent ||
      stage.isolated ||
      stage.agent === "sp-revisor-codigo" ||
      stage.agent === "sp-revisor-desenho"
    ) {
      continue;
    }
    delete stage.reuse_session;
    if (variant === "generalista") {
      stage.agent = "generalist";
      if (stage.id !== "implementar") stage.read_only = true;
    }
    stage.session_group = stage.agent;
  }
  if (variant === "generalista") {
    mkdirSync(join(pkg, "agents"), { recursive: true });
    writeFileSync(
      join(pkg, "agents", "generalist.toml"),
      stringify({
        id: "generalist",
        name: "Generalista",
        role: "developer",
        default_skills: [],
        description: "Conduz desenho, planejamento, implementação e entrega.",
        prompt:
          "Execute somente a etapa atual e siga suas skills e seu contrato de saída. Use os artefatos válidos mais recentes e o feedback atual. Altere o projeto somente em implementar. Preserve arquivos alheios, planos aprovados e relatórios independentes. Responda em português do Brasil.",
      }),
    );
  }
  writeFileSync(manifest, stringify(flow));
  return pkg;
}

async function evaluate(variant, scenario) {
  const dir = join(root, scenario, variant);
  const workingDirectory = join(dir, "project");
  mkdirSync(workingDirectory, { recursive: true });
  const store = new WorkflowStore({ homeDir: dir });
  await store.add(prepare(dir, variant));
  const git = (...args) => execFileSync("git", args, { cwd: workingDirectory, encoding: "utf8" });
  const file = join(workingDirectory, "README.md");
  if (code) reservations.init(workingDirectory);
  else writeFileSync(file, before);
  writeFileSync(join(workingDirectory, ".gitignore"), ".devx/\n");
  git("init", "-q", "-b", "eval");
  git("config", "core.autocrlf", "false");
  git("add", ".");
  git("-c", "user.name=Eval", "-c", "user.email=eval@example.invalid", "commit", "-qm", "base");
  const base = git("rev-parse", "HEAD");
  const sections = (req, end = "") => ({
    output: req.captureSections.map((h) => h + "\n" + task).join("\n") + "\n" + end,
  });
  const runtime = live
    ? new CopilotSdkRuntime({ stageTimeoutMs: code ? 360000 : 180000 })
    : new MockAgentRuntime({
        scripts: {
          desenhar: (req) => sections(req, "DECISOES: FECHADAS"),
          planejar: (req) => sections(req),
          implementar: (req) => {
            writeFileSync(file, after);
            return sections(req);
          },
          test: () => ({
            output:
              readFileSync(file, "utf8") === after
                ? "README correto\nSTATUS: PASS"
                : "MOTIVO: Estado incorreto\nSTATUS: FAIL",
          }),
          revisar: (req) => ({
            output:
              req.captureSections
                .map((h) => h + "\n" + (h === "## Fora do julgamento" ? "Nenhum." : task))
                .join("\n") + "\nVERDICT: pass",
          }),
          entregar: (req) => sections(req),
        },
      });
  const { engine, sessionStore } = createHarness({
    workingDirectory,
    homeDir: dir,
    workflowStore: store,
    runtime,
    scriptExecutor: new LocalScriptExecutor(),
  });
  let injected = false;
  const denied = [];
  const gates = [];
  engine.subscribe((event) => {
    if (event.type !== "stage.completed") return;
    const { stageId, status, sessionMode, error } = event.result;
    console.log(scenario, variant, stageId, status, sessionMode ?? "", error ?? "");
    // Introduce the same observable regression before the independent tester.
    if (
      scenario === "correcao" &&
      stageId === "implementar" &&
      status === "passed" &&
      !injected &&
      (code || readFileSync(file, "utf8") === after)
    ) {
      if (code) injected = reservations.inject(workingDirectory);
      else {
        writeFileSync(file, before);
        injected = true;
      }
    }
  });
  try {
    const state = await engine.run({
      workingDirectory,
      workflowId: "superpowers-devx",
      task,
      modelOverride: model,
      reasoningEffortOverride: "medium",
      skipOptionalStages: ["revisar-desenho"],
      permissions: { mode: "ask" },
      permissionHandler: (req) => {
        const path = resolve(workingDirectory, req.target);
        const ok =
          req.source === "devx" ||
          (code && reservations.allowed(req, relative(workingDirectory, path).split(sep).join("/"))) ||
          (req.category === "write" &&
            req.stageId === "implementar" &&
            ((!code && path === file) ||
              (path.startsWith(join(workingDirectory, ".devx", "specs") + sep) &&
                path.endsWith(sep + "progresso.md")))) ||
          (req.category === "shell" &&
            /^(?:rtk )?git (?:status(?: --short)?|diff(?: --(?:check|stat|name-only))?(?: --)?(?: README\.md)?)$/.test(
              req.target.trim(),
            ));
        if (!ok) denied.push([req.stageId, req.category, req.target]);
        return { action: ok ? "approve_once" : "deny" };
      },
      approvalHandler: (req) => {
        gates.push(req.stageId);
        return { action: ["aprovar-desenho", "planejar", "entregar"].includes(req.stageId) ? "approve" : "abort" };
      },
      userInputHandler: (req) => {
        if (code && req.allowFreeform !== false && req.stageId === "desenhar")
          return {
            answer: "Adote a interpretação mínima compatível com a tarefa e registre as premissas.",
            wasFreeform: true,
          };
        return { cancelled: true, answer: "", wasFreeform: false };
      },
    });
    const record = await sessionStore.get(state.runId);
    const stages = record.stageRuns.map(
      ({
        stageId,
        agentId,
        status,
        attempt,
        sessionMode,
        sessionFallbackReason,
        usage,
        contextWindow,
        compactions,
        verdict,
        tools,
        error,
      }) => ({
        stageId,
        agentId,
        status,
        attempt,
        sessionMode,
        sessionFallbackReason,
        usage,
        contextWindow,
        compactions,
        verdict,
        error,
        reads: tools.filter((t) => t.toolName === "view").length,
      }),
    );
    const resumed = stages.filter((s) => s.sessionMode === "resumed").map((s) => s.stageId);
    const expected = [];
    if (variant === "generalista") expected.push("planejar", "implementar");
    if (scenario === "correcao") expected.push("implementar");
    if (variant !== "atual") expected.push("entregar");
    const reuseOK = JSON.stringify(resumed) === JSON.stringify(expected);
    const validation = code ? verify(workingDirectory) : undefined;
    const checks = {
      completed: record.status === "completed",
      exact: code
        ? validation.ok && git("rev-parse", "HEAD") === base
        : readFileSync(file, "utf8") === after &&
          git("status", "--porcelain", "-uall") === " M README.md\n" &&
          git("rev-parse", "HEAD") === base,
      approved: [...new Set(gates)].join(",") === "aprovar-desenho,planejar,entregar",
      reviewed: stages.some((s) => s.stageId === "revisar" && s.verdict === "pass"),
      tested: stages.some((s) => s.stageId === "test" && s.status === "completed"),
      detected:
        scenario !== "correcao" ||
        (injected &&
          stages.some((s) => s.stageId === "test" && s.status === "failed") &&
          stages.some((s) => s.stageId === "implementar" && s.attempt > 1)),
      model: !live || record.modelsUsed.includes(model),
    };
    return {
      scenario,
      variant,
      runId: state.runId,
      checks,
      validation,
      injected,
      accepted: Object.values(checks).every(Boolean),
      reuseOK,
      resumed,
      expected,
      denied,
      gates,
      usage: live ? record.usage : undefined,
      durationMs: Date.parse(state.finishedAt) - Date.parse(state.startedAt),
      stages,
      reason: state.stopReason,
    };
  } finally {
    await runtime.stop?.();
  }
}

const results = [];
for (const scenario of selected(scenarios)) {
  for (const variant of selected(variants)) {
    const r = await evaluate(variant, scenario);
    results.push(r);
    writeFileSync(join(root, "results.json"), JSON.stringify({ live, model, code, results }, null, 2));
    console.log(scenario, variant, r.accepted, r.reuseOK, r.resumed, r.usage?.aiCredits, r.denied, r.reason);
    if (!r.accepted || !r.reuseOK) process.exitCode = 1;
  }
}

if (live) {
  console.table(
    selected(variants).map((variant) => {
      const runs = results.filter((r) => r.variant === variant);
      const accepted = runs.filter((r) => r.accepted).length;
      const total = (key) => runs.reduce((sum, r) => sum + r.usage[key], 0);
      const complete = runs.every((r) => r.usage.aiCreditsStatus === "complete");
      return {
        variante: variant,
        entregas: accepted + "/" + runs.length,
        retomadas: runs.reduce((sum, r) => sum + r.resumed.length, 0),
        chamadas: total("calls"),
        entrada: total("inputTokens"),
        cache: total("cacheReadTokens"),
        saída: total("outputTokens"),
        créditos: complete ? total("aiCredits").toFixed(4) : "incompleto",
        porEntrega: complete && accepted ? (total("aiCredits") / accepted).toFixed(4) : "—",
      };
    }),
  );
}
