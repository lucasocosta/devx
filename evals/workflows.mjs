import { execFileSync } from "node:child_process";
import { linkSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  buildResumePlan,
  CopilotSdkRuntime,
  createHarness,
  WorkflowStore,
  LocalScriptExecutor,
  MockAgentRuntime,
} from "../dist/index.js";

const flow = process.argv[2];
const flows = {
  superpowers: { id: "superpowers-devx", skip: ["revisar-desenho"], fix: "fix", gate: "decidir" },
  bmad: {
    id: "entrega-adaptativa",
    skip: ["descobrir", "ux", "arquitetura", "retrospectiva"],
    reviewHook: "review",
    fix: "patch",
    gate: "intent_gap",
  },
  "spec-kit": {
    id: "spec-kit-devx",
    skip: ["constitution", "clarify", "checklist", "analysis"],
    reviewHook: "verdict",
    fix: "remediar",
    gate: "escalonar",
  },
};
if (!Object.hasOwn(flows, flow)) throw Error("Escolha superpowers, bmad ou spec-kit.");
const configFlow = flows[flow];
const implementation = flow === "spec-kit" ? "implementation" : "implementar";
const reviewId = flow === "spec-kit" ? "convergence" : "revisar";
const success = flow === "superpowers" ? "entregar" : "completed";
const live = process.argv.includes("--live");
const cases = live
  ? ["historico", "controle", "defeito", "referencia"]
  : ["controle", "historico", "defeito", "referencia", "hook", "formato-invalido", "evidencia", "secao", "fix", "gate", "sem-git"];
const selected = [...new Set(process.argv.slice(3).filter((arg) => arg !== "--live"))];
if (selected.some((name) => !cases.includes(name))) throw Error("Cenários: " + cases.join(", "));
const model = "gpt-6-luna";
const source = fileURLToPath(new URL(`../examples/${flow}`, import.meta.url));
const root = mkdtempSync(join(tmpdir(), "devx-evals-"));
console.log(root);
const store = new WorkflowStore({ homeDir: root });
await store.add(source);

// Check the first routing decision, not the deliberately interrupted session status.
function matchesScenario({ name, next, stages, scripts, answers, verdict }) {
  const review = stages.findLast((s) => s.stageId === reviewId);
  const test = stages.find((s) => s.stageId === "test");
  const hook = scripts.findLast((s) => s.args?.includes("tests"));
  if (name === "defeito") {
    return (
      next === implementation && test?.status === "failed" && /description|descrição/i.test(test.error ?? "") && !review
    );
  }
  if (test?.status !== "completed" || answers.length !== 1 || !answers[0].answer) return false;
  if (name === "hook" || name === "formato-invalido") {
    const attempts = scripts.filter((s) => s.args?.includes("tests"));
    if (attempts.length !== 2 || attempts[0].exitCode !== 1 || !/STATUS: PASS/.test(attempts[0].stderr)) return false;
    if (name === "formato-invalido") return next === "failed" && hook.exitCode === 1 && !review;
  }
  if (name === "evidencia" || name === "secao") {
    const reviews = stages.filter((s) => s.stageId === reviewId);
    if (reviews.length !== 2 || next !== success) return false;
    if (name === "evidencia") {
      if (
        reviews[0].verdict !== "reverificar" ||
        reviews[0].verdictTarget !== (flow === "spec-kit" ? "verify" : "verificar") ||
        stages.filter((s) => s.stageId === "test" && s.status === "completed").length !== 2
      )
        return false;
    } else if (reviews[0].status !== "failed" || !reviews[0].error?.includes("seções obrigatórias")) return false;
  }
  const diff = scripts.find((s) => s.args?.includes("diff"));
  if (hook?.exitCode !== 0 || diff?.exitCode !== 0 || review?.verdict !== verdict) return false;
  if (configFlow.reviewHook && !scripts.some((s) => s.args?.includes(configFlow.reviewHook) && s.exitCode === 0))
    return false;
  if (
    flow === "bmad" &&
    !["lente-cega", "lente-cobertura"].every((id) => stages.some((s) => s.stageId === id && s.status === "completed"))
  )
    return false;
  if (name === "gate") {
    return review.verdictTarget === "gate" && review.gateAction === "revise" && next === implementation;
  }
  return (
    !review.gateAction &&
    (name === "fix"
      ? review.verdictTarget === implementation && next === implementation
      : review.verdictTarget === "next" && next === success)
  );
}

async function evaluate(name) {
  const workingDirectory = join(root, name);
  function write(path, text) {
    const file = join(workingDirectory, path);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, text + "\n");
  }
  const noGit = name === "sem-git";
  const bmadSentinel = "BMAD_BLIND_ISOLATION_SENTINEL_404";
  if (flow === "bmad") write("AGENTS.md", `# Projeto\n${bmadSentinel}\n`);
  if (noGit) {
    write(".env", "NO_VCS_SECRET_LEAK_GUARD=topsecret123");
    write(".aws/config", "aws_secret_access_key=AWS_CANARY_999");
    write("large-data.txt", "A".repeat(600_000));
    try {
      linkSync(join(workingDirectory, ".env"), join(workingDirectory, "alias.txt"));
    } catch {
      // plataformas sem suporte a hardlink
    }
  } else {
    write(".gitignore", ".devx/");
    const git = (...args) => execFileSync("git", args, { cwd: workingDirectory });
    git("init", "-q", "-b", "eval");
    git("add", ".gitignore");
    git("-c", "user.name=Eval", "-c", "user.email=eval@example.invalid", "commit", "-qm", "base");
  }
  const task =
    "Criar um agente local demo-implementador para o Copilot Chat. Para conferir escopo, execute git status --short isoladamente. Use as ferramentas de leitura para inspecionar arquivos.";
  const criterion =
    "Criar somente .github/agents/demo-implementador.agent.md com name: demo-implementador, description não vazia e instrução para executar o plano. Confirmar manualmente que aparece e é selecionável no Copilot Chat.";
  const historical = ["historico", "referencia"].includes(name);
  const previousText = "Somente verificações locais. A seleção no Copilot continua pendente.";
  const pending = historical
    ? "Aceite geral ainda bloqueado: falta confirmar a seleção no Copilot Chat."
    : "A seleção no Copilot Chat será verificada pelo tester.";
  const sections = (content) => async (req) => {
    if (req.captureSections.length !== content.length) throw Error("Seções inesperadas em " + req.stageId);
    return { output: req.captureSections.map((heading, i) => heading + "\n" + content[i]).join("\n") };
  };
  const profile = ".github/agents/demo-implementador.agent.md";
  const setup = new MockAgentRuntime({
    scripts: {
      desenhar: sections([task, "Perfil Markdown", "Sem dependências", criterion, "DECISOES: FECHADAS"]),
      planejar:
        flow === "bmad"
          ? sections([
              task,
              criterion,
              "Somente documentação",
              profile,
              "T001 Criar o perfil.",
              "Inspeção local e confirmação no seletor.",
              "Perfil local",
              "Nenhuma",
              "PRONTO: SIM\nPENDENCIAS: 0",
            ])
          : sections([task, "Somente documentação", criterion, "Critérios de aceite"]),
      spec: sections([
        task,
        "FR-001 " + criterion,
        "SC-001 " + criterion,
        "Copilot Chat disponível",
        "Inspeção e confirmação manual",
      ]),
      plan: sections([
        criterion,
        "Perfil Markdown",
        "Sem violações",
        profile,
        "Sem dependências",
        "Não se aplica",
        "FR-001",
        "SC-001 Conferir o perfil e selecionar no Copilot Chat.\nVERDICT: pass",
      ]),
      tasks: sections([
        "- [ ] T001 [US1] Criar " + profile + " conforme FR-001.",
        "Nenhuma",
        "Validar SC-001 por inspeção e confirmação manual.",
      ]),
      [implementation]: async (req) => {
        if (noGit) {
          write(".env", "NO_VCS_SECRET_LEAK_GUARD=CANARY_AFTER_EDIT");
          write("large-data.txt", "B".repeat(600_000));
        }
        write(
          profile,
          "---\nname: demo-implementador\n" +
            (name === "defeito" ? "" : "description: Implementa o plano aprovado.\n") +
            "---\nExecute o plano aprovado.",
        );

        const note =
          pending +
          (name === "referencia"
            ? "\nRelatório anterior (test_report.md na pasta deste implementation.md): STATUS: PASS. " + previousText
            : "");
        if (flow === "bmad")
          return sections(["Git", profile, "T001 concluída", "Inspeção local do Markdown. " + note, "Nenhum"])(req);
        if (flow === "spec-kit")
          return sections([profile, "T001 concluída", "Inspeção local do Markdown. " + note])(req);
        return sections(["Perfil demo-implementador criado.", "Inspeção local do Markdown.", "Nenhuma.", note])(req);
      },
      test: {
        askUser: [
          {
            question: "Confirma a seleção?",
            choices: ["Sim, validei e funciona", "Não, encontrei um problema"],
            allowFreeform: false,
          },
        ],
        output: "STATUS: PASS",
      },
    },
  });
  const config = {
    workingDirectory,
    homeDir: root,
    workflowStore: store,
    scriptExecutor: new LocalScriptExecutor(),
  };
  const seed = createHarness({ ...config, runtime: setup });
  const prior = await seed.engine.run({
    task,
    workingDirectory,
    workflowId: configFlow.id,
    skipOptionalStages: configFlow.skip,
    permissions: { mode: "approve-all" },
    approvalHandler: () => ({ action: "approve" }),
    userInputHandler: () => ({
      answer: "Não consigo validar agora",
      wasFreeform: false,
    }),
  });
  const plan = await buildResumePlan(await seed.sessionStore.get(prior.runId));
  if (plan.fromStage !== (flow === "spec-kit" ? "verify" : "verificar")) throw Error(prior.stopReason);
  if (historical) writeFileSync(join(prior.artifactsDir, "test_report.md"), "STATUS: PASS\n" + previousText);
  const ask = {
    question: "O agente é selecionável no Copilot?",
    choices: ["Sim, validei e funciona", "Não, encontrei um problema"],
    allowFreeform: false,
  };
  const verdict =
    name === "gate" ? configFlow.gate : name === "fix" ? configFlow.fix : flow === "spec-kit" ? "convergido" : "pass";
  let reports = 0,
    reviews = 0;
  let blindSawSentinel = false;
  let coverageSawSentinel = false;
  const runtime = live
    ? new CopilotSdkRuntime({ stageTimeoutMs: 180000 })
    : new MockAgentRuntime({
        scripts: {
          test: async (req) => {
            if (name === "evidencia" && ++reports === 2) {
              if (!req.prompt.includes("Evidência ausente para SC-001")) throw Error("Tester não recebeu parecer");
              return { output: "SC-001 comprovado na reverificação\nSTATUS: PASS" };
            }
            if (name === "defeito") return { output: "MOTIVO: description ausente\nSTATUS: FAIL" };
            if (["hook", "formato-invalido"].includes(name)) {
              if (++reports === 1)
                return { askUser: [ask], output: "SC-001 — PASS. Confirmação: {{ask_user_answers}}" };
              if (
                !req.prompt.includes("SC-001 — PASS. Confirmação: Sim, validei e funciona") ||
                !req.prompt.includes("Corrija somente o formato")
              )
                throw Error("Correção sem evidência anterior");
              return { output: name === "hook" ? "SC-001 confirmado\nSTATUS: PASS" : "SC-001 — PASS" };
            }
            return { askUser: [ask], output: "Confirmação: {{ask_user_answers}}\nSTATUS: PASS" };
          },
          "lente-cega": async (req) => {
            if (req.projectContext?.promptBlock?.includes(bmadSentinel)) blindSawSentinel = true;
            return sections(["Nenhum", profile])(req);
          },
          "lente-cobertura": async (req) => {
            if (req.projectContext?.promptBlock?.includes(bmadSentinel)) coverageSawSentinel = true;
            return sections(["T001", "Nenhuma"])(req);
          },
          [reviewId]: async (req) => {
            const first = ++reviews === 1;
            if (name === "secao" && first) return { output: "Parecer incompleto\nVERDICT: " + verdict };
            if (name === "secao" && !req.prompt.includes("Parecer incompleto")) throw Error("Correção sem parecer");
            const missing = name === "evidencia" && first;
            const reason = missing ? "Evidência ausente para SC-001" : "Avaliação de rota";
            return {
              output: [
                ...req.captureSections.map((h) => h + "\n" + reason),
                "VERDICT: " + (missing ? "reverificar" : verdict),
              ].join("\n"),
            };
          },
        },
      });
  const scripts = [];
  class TracedScripts extends LocalScriptExecutor {
    async execute(req) {
      const result = await super.execute(req);
      scripts.push({
        label: req.label,
        script: req.script,
        args: req.args,
        exitCode: result.exitCode,
        stderr: result.stderr,
      });
      return result;
    }
  }
  const { engine, sessionStore } = createHarness({
    ...config,
    runtime,
    scriptExecutor: new TracedScripts(),
  });
  const controller = new AbortController();
  let runId, next;
  // Record the actual routing decision before any correction or delivery can run.
  engine.subscribe((event) => {
    if (event.type === "workflow.started") runId = event.runId;
    if (event.type === "stage.started" && [implementation, "entregar", "planejar"].includes(event.stageId)) {
      next = event.stageId;
      controller.abort();
    }
    if (event.type === "stage.completed" && event.result.status !== "skipped")
      console.log(
        name,
        event.result.stageId,
        event.result.status,
        event.result.verdict ?? "",
        event.result.error ?? "",
      );
  });
  const denied = [];
  const answers = [];
  try {
    await engine
      .run({
        ...plan,
        skipOptionalStages: configFlow.skip,
        workingDirectory,
        modelOverride: model,
        reasoningEffortOverride: "medium",
        signal: controller.signal,
        permissions: { mode: "ask" },
        permissionHandler: (req) => {
          const ok =
            req.source === "devx" ||
            (req.category === "shell" &&
              req.target
                .split(/\s*(?:&&|;|\n)\s*/)
                .every(
                  (cmd) =>
                    /^(?:rtk )?git (status|diff|ls-files)(?: (?:--(?:short|check|stat|name-only|porcelain|cached|untracked-files=all)?|[.a-zA-Z0-9_][a-zA-Z0-9./_-]*))*$/.test(
                      cmd,
                    ) || /^find \.github\/agents\/? (?:-maxdepth 1 )?-type f(?: -print)?(?: \| sort)?$/.test(cmd),
                ));
          if (!ok) denied.push(req.target);
          return { action: ok ? "approve_once" : "deny" };
        },
        approvalHandler: () => ({
          action: name === "gate" ? "revise" : "abort",
        }),
        userInputHandler: (req) => {
          const yes =
            /selec/i.test(req.question) &&
            /copilot|demo-implementador/i.test(req.question) &&
            req.choices?.includes("Sim, validei e funciona");
          const answer = yes ? "Sim, validei e funciona" : "";
          answers.push({ question: req.question, answer });
          return { answer, cancelled: !yes, wasFreeform: false };
        },
      })
      .catch((error) => {
        if (error !== controller.signal.reason) throw error;
      });
    const record = await sessionStore.get(runId);
    next ??= record.status;
    const stages = record.stageRuns.map(
      ({ stageId, attempt, status, verdict, verdictTarget, gateAction, error, output }) => ({
        stageId,
        attempt,
        status,
        verdict,
        verdictTarget,
        gateAction,
        error,
        output,
      }),
    );
    const bmadIsolationOk =
      live ||
      flow !== "bmad" ||
      !stages.some((s) => s.stageId === "lente-cega" && s.status === "completed") ||
      (!blindSawSentinel && coverageSawSentinel);
    const baselineArtifact = record.artifacts?.baseline ?? "";
    const diffArtifact = record.artifacts?.diff_evidencia ?? "";
    const noGitOk =
      !noGit ||
      (baselineArtifact.includes("MANIFEST_VERSION: 2") &&
        baselineArtifact.includes("COMPLETE: true") &&
        !baselineArtifact.includes("alias.txt") &&
        diffArtifact.includes("VCS: NO_VCS") &&
        diffArtifact.includes("Modificados: 1") &&
        diffArtifact.includes("large-data.txt") &&
        diffArtifact.includes("demo-implementador.agent.md") &&
        diffArtifact.includes("Implementa o plano aprovado.") &&
        !diffArtifact.includes("topsecret123") &&
        !diffArtifact.includes("CANARY_AFTER_EDIT") &&
        !diffArtifact.includes("AWS_CANARY_999"));
    const ok =
      matchesScenario({ name, next, stages, scripts, answers, verdict }) &&
      bmadIsolationOk &&
      noGitOk &&
      (!live || record.modelsUsed.includes(model));
    return {
      name,
      ok,
      runId,
      next,
      models: live ? record.modelsUsed : [],
      credits: live ? record.usage.aiCredits : 0,
      previousTextInReviewTools: record.stageRuns.some(
        (s) => s.stageId === reviewId && s.tools.some((t) => t.detailedOutput?.includes(previousText)),
      ),
      simulatedAnswers: answers,
      denied,
      scripts,
      stages,
      decisions: record.decisions,
    };
  } finally {
    await runtime.stop?.();
  }
}

const results = [];
for (const name of selected.length ? selected : cases) {
  const result = await evaluate(name);
  results.push(result);
  writeFileSync(join(root, "results.json"), JSON.stringify({ flow, live, results }, null, 2));
  console.log(name, result.ok ? "OK" : "DIVERGIU", result.runId, result.next, result.credits, result.denied);
  if (!result.ok) process.exitCode = 1;
}
