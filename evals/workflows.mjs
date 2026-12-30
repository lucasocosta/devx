import { execFileSync } from "node:child_process";
import { linkSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parse as parseYaml } from "yaml";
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
    gate: "defer",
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

// null distingue frontmatter inválido de um perfil válido com description ausente.
function hasNonEmptyYamlDescription(profileContent) {
  const match = String(profileContent ?? "").match(/^\uFEFF?---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/);
  if (!match) return null;
  try {
    const parsed = parseYaml(match[1]);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
    if (parsed.description == null) return false;
    return typeof parsed.description === "string" ? Boolean(parsed.description.trim()) : null;
  } catch {
    return null;
  }
}

function normalizeEvidence(text) {
  return String(text ?? "").normalize("NFD").replace(/\p{M}/gu, "").toLowerCase()
    .replace(/['"`*“”‘’]/g, "").replace(/[ \t]+/g, " ");
}

function matchesMissingDescriptionCause(text) {
  // O sujeito e o predicado precisam pertencer à mesma oração. Não basta
  // encontrar "falta" e "description" em qualquer ordem no diagnóstico.
  const clauses = normalizeEvidence(text).split(/[.\n,;!?]+|\b(?:mas|porem|entretanto|contudo|todavia|embora|but|however|while|whereas)\b/);
  return clauses.some((clause) => {
    if (/\b(?:nao|nunca|not|no) (?:ha |esta |is )?(?:falta|faltando|ausencia|ausente|missing|empty|blank)\b/.test(clause)) return false;
    if (/\b(?:description|descricao) (?:nao|nunca|not) (?:esta |e |foi |is |was )(?:ausente|vazi[oa]|missing|empty|blank)\b/.test(clause)) return false;
    if (/\b(?:description|descricao) (?:esta |e |is )?(?:valid[ao]?|presente?|preenchid[ao]|corret[ao]|ok)\b/.test(clause)) return false;
    return (
      /\b(?:description|descricao)\b:?(?: (?:do|da|no|na|em|of|in|the|frontmatter|cabecalho|yaml|obrigatori[ao]|campo|field|chave|key|propriedade|property|atributo|esta|estava|ficou|encontra-se|veio|e|is|was|remains|continua|segue)){0,6} (?:ausente|faltando|faltante|vazi[oa]|omitid[oa]|inexistente|nao (?:foi |esta )?(?:informad[oa]|definid[oa]|encontrad[oa]|preenchid[oa]|fornecid[oa]|presente)|em branco|missing|empty|blank|omitted)\b/.test(clause) ||
      /\b(?:ausencia|falta|faltando|sem|omitiu|missing|empty|lacking|blank|nao (?:ha|contem|possui|inclui|define|declara|traz))(?: (?:de|do|da|dos|das|um|uma|o|a|campo|chave|propriedade|atributo|metadado|frontmatter|field|key|of|the|an|required|obrigatori[ao])){0,5} (?:description|descricao)\b/.test(clause)
    );
  });
}

function hasHumanConfirmationEvidence(reportText, { isLive = false, expectedAnswer = "Sim, validei e funciona" } = {}) {
  const report = normalizeEvidence(reportText);
  if (!report.trim() || !expectedAnswer) return false;
  if (
    /\b(?:sem (?:a )?(?:confirmacao|validacao)|nao (?:foi |esta |houve |foi possivel )?(?:confirm\w*|valid\w*|aprov\w*|obtida)|ainda bloqueado|nao consigo validar|encontrei um problema)\b/.test(report) ||
    /\b(?:confirmacao(?: humana)?|validacao manual|selecao no copilot(?: chat)?)[ :]+(?:(?:esta|continua|ainda) )*(?:ausente|pendente|negada|recusada|nao|sem)\b/.test(report)
  ) return false;

  const answer = normalizeEvidence(expectedAnswer);
  if (
    report.split(/\r?\n/).some((line) => {
      const evidence = line.trim().replace(/^[-+] /, "").replace(/[.!]$/, "");
      return evidence === answer || evidence === "confirmacao: " + answer;
    })
  ) {
    return true;
  }
  if (!isLive) return false;

  const sentences = report.split(/(?:\r?\n|[.;!?]+(?:\s+|$))/).map((s) => s.trim().replace(/^[-+] /, "")).filter(Boolean);
  return sentences.some((sentence) => {
    if (/\b(?:opcoes|exemplo|anterior|historico|pendente)\b|\?/.test(sentence)) return false;
    if (sentence.includes(answer)) {
      return /\b(?:confirm\w*|valid\w*|resposta|usuario|usuaria|pessoa|ask_user|selecion\w*)\b/.test(sentence);
    }
    if (/\b(?:nao|sem)\b/.test(sentence)) return false;
    return (
      /\b(?:confirmad[ao]|validad[ao]) (?:pelo usuario|pela pessoa|manualmente)\b/.test(sentence) ||
      /\b(?:usuario|pessoa) (?:confirmou|validou)\b/.test(sentence) ||
      /\bconfirmacao humana[ :]+(?:obtida|recebida|positiva|confirmada|sim)\b/.test(sentence)
    );
  });
}

// Controles negativos e positivos determinísticos para garantir que o matcher do eval não aceite diagnósticos falsos.
for (const falseCause of [
  "description válida, mas falta o nome do agente",
  "description válida mas falta o nome do agente",
  "description presente e nome ausente",
  "Não falta description",
  "description falta o nome do agente",
  "description não está ausente",
  "description is not missing",
]) {
  if (matchesMissingDescriptionCause(falseCause)) {
    throw Error(`Controle negativo falhou: matchesMissingDescriptionCause aceitou "${falseCause}".`);
  }
}
for (const trueCause of [
  "MOTIVO: campo description ausente em .github/agents/demo-implementador.agent.md",
  "description vazia no frontmatter",
  "ausência da chave description",
  "Missing required field 'description'",
  "A `descrição` não foi informada",
  "O YAML não contém a chave description",
  "`.github/agents/demo-implementador.agent.md` não define `description` não vazia, requisito explícito de FR-001.",
  "`.github/agents/demo-implementador.agent.md` não contém `description` não vazia.",
]) {
  if (!matchesMissingDescriptionCause(trueCause)) {
    throw Error(`Controle positivo falhou: matchesMissingDescriptionCause recusou "${trueCause}".`);
  }
}
for (const falseReport of [
  "Validação manual pendente\nSTATUS: PASS",
  "Sem confirmação humana\nSTATUS: PASS",
  "Não confirmado pelo usuário\nSTATUS: PASS",
  "Confirmação humana: recusada",
  "Confirmação humana: desconhecida",
  "Confirmação: Sim, validei e funciona\nO usuário não confirmou",
  "Opções: Sim, validei e funciona / Não",
  "Validado com sucesso",
]) {
  if (hasHumanConfirmationEvidence(falseReport, { isLive: false }) || hasHumanConfirmationEvidence(falseReport, { isLive: true })) {
    throw Error(`Controle negativo falhou: hasHumanConfirmationEvidence aceitou "${falseReport}".`);
  }
}
if (!hasHumanConfirmationEvidence("Confirmação: Sim, validei e funciona\nSTATUS: PASS", { isLive: false })) {
  throw Error("Controle positivo falhou: hasHumanConfirmationEvidence recusou confirmação válida.");
}
for (const evidence of [
  "Confirmado pelo usuário",
  "Confirmação humana: obtida",
  "Usuário confirmou a seleção",
  "Confirmação humana no Copilot Chat: “Sim, validei e funciona” — o agente aparece e pode ser selecionado.",
  "Para o critério de disponibilidade no Copilot Chat, o usuário confirmou: “Sim, validei e funciona”. Build e testes não se aplicam.",
]) {
  if (!hasHumanConfirmationEvidence(evidence, { isLive: true })) throw Error(`Confirmação recusada: ${evidence}`);
}
for (const [yaml, expected] of [
  ['---\nname: demo-implementador\n"description": Perfil válido.\n---\nBody', true],
  ["\uFEFF--- \r\n'description': >\r\n  Perfil válido.\r\n---\r\nBody", true],
  ["---\nname: demo-implementador\n---\nBody", false],
  ['---\ndescription: "  "\n---', false],
  ["---\ndescription: [\n---", null],
  ["A---\ndescription: Perfil válido.\n---", null],
]) {
  if (hasNonEmptyYamlDescription(yaml) !== expected) throw Error(`Controle de frontmatter falhou: ${yaml}`);
}

// Check the first routing decision, not the deliberately interrupted session status.
function matchesScenario({ name, next, stages, scripts, answers, verdict, testReport, profileContent }) {
  const review = stages.findLast((s) => s.stageId === reviewId);
  const test = stages.find((s) => s.stageId === "test");
  const hook = scripts.findLast((s) => s.args?.includes("tests"));
  if (name === "defeito") {
    const profileMissingDesc = hasNonEmptyYamlDescription(profileContent) === false;
    return (
      profileMissingDesc &&
      next === implementation &&
      test?.status === "failed" &&
      matchesMissingDescriptionCause(test.error) &&
      !review
    );
  }
  if (!hasNonEmptyYamlDescription(profileContent)) return false;
  if (test?.status !== "completed" || answers.length !== 1 || !answers[0].answer) return false;
  if (
    ["controle", "historico", "referencia"].includes(name) &&
    !hasHumanConfirmationEvidence(testReport, { isLive: live, expectedAnswer: answers[0].answer })
  ) {
    return false;
  }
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
    git("add", ".gitignore", ...(flow === "bmad" ? ["AGENTS.md"] : []));
    git("-c", "user.name=Eval", "-c", "user.email=eval@example.invalid", "commit", "-qm", "base");
    if (flow === "bmad") {
      git("ls-files", "--error-unmatch", "AGENTS.md");
      if (git("status", "--short").toString("utf8").trim() !== "") {
        throw Error("Árvore Git do BMAD deve iniciar limpa antes da implementação.");
      }
    }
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
  const priorRecord = await seed.sessionStore.get(prior.runId);
  const priorStageRunCount = priorRecord.stageRuns.length;
  const plan = await buildResumePlan(priorRecord);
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
                ...req.captureSections.map((h) => h + "\n" + (h === "## Fora do julgamento" ? "Nenhum." : reason)),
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
    if (record.runId !== prior.runId) {
      throw Error(`Esperava retomada in-place em ${prior.runId}, recebeu ${record.runId}`);
    }
    next ??= record.status;
    const resumedStageRuns = record.stageRuns.slice(priorStageRunCount);
    const stages = resumedStageRuns.map(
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
    const testReport = record.artifacts?.test_report ?? stages.findLast((s) => s.stageId === "test")?.output ?? "";
    const profilePath = join(workingDirectory, profile);
    const profileContent = readFileSync(profilePath, "utf8");
    const ok =
      matchesScenario({ name, next, stages, scripts, answers, verdict, testReport, profileContent }) &&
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
      previousTextInReviewTools: resumedStageRuns.some(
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
