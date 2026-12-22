#!/usr/bin/env node
import { existsSync, realpathSync, statSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { createInterface } from "node:readline/promises";
import { stdin as inputStream, stdout as outputStream } from "node:process";
import { budgetUsage, createHarness, formatBudgetLimit, formatUsageDetails, getArrayEnumOptions, getFieldEnumOptions, resolveRunAttachments, validateElicitationResponse, AgentIdSchema, ArtifactKeySchema, ModelIdSchema, PermissionPolicyModeSchema, ReasoningEffortSchema, SandboxModeSchema, loadDevxConfig, resolveInfiniteSessionsConfig, resolveSandboxConfig, saveUserDevxConfig, permissionCategoryLabel, permissionDecisionLabel, WorkflowStore, SessionStore, buildResumePlan, formatSessionListCli, formatSessionDetailCli, formatSessionStatsCli, runDoctor, formatDoctorReportCli, WorkflowIdSchema, FALLBACK_COPILOT_MODELS, RecordReplayRuntime, CopilotSdkRuntime, MockAgentRuntime, migrateCassette, GitWorktreeSandbox, sanitizeTerminalDiffText, SessionIdSchema, createExistingWorktreeContext, WorktreeFinalizeSchema, } from "./index.js";
import { statusLabels, complexityLabels, triggerLabel } from "./core/labels.js";
import { runHarnessTui } from "./tui/run-tui.js";
const VALID_STATUS_FILTERS = new Set([
    "completed",
    "failed",
    "aborted",
    "running",
    "awaiting_approval",
]);
function parseNonNegativeIntFlag(flag, raw, min = 0) {
    if (!/^\d+$/.test(raw)) {
        throw new Error(`Valor inválido para ${flag}: "${raw}". Informe um número inteiro${min > 0 ? ` >= ${min}` : ""}.`);
    }
    const value = Number.parseInt(raw, 10);
    if (!Number.isSafeInteger(value) || value < min) {
        throw new Error(`Valor inválido para ${flag}: "${raw}". Informe um número inteiro${min > 0 ? ` >= ${min}` : ""}.`);
    }
    return value;
}
function parsePositiveNumberFlag(flag, raw) {
    const normalized = raw.replace(",", ".");
    if (!/^(?:\d+(?:\.\d+)?|\.\d+)$/.test(normalized)) {
        throw new Error(`Valor inválido para ${flag}: "${raw}". Informe um número positivo (ex.: 2.5).`);
    }
    const value = Number.parseFloat(normalized);
    if (!Number.isFinite(value) || value <= 0) {
        throw new Error(`Valor inválido para ${flag}: "${raw}". Informe um número positivo maior que zero.`);
    }
    return value;
}
export function parseCliArgs(argv, defaultCwd = process.cwd()) {
    const result = {
        command: "tui",
        cwd: defaultCwd,
        mock: false,
        headless: false,
        autoApprove: false,
        force: false,
        all: false,
        json: false,
        includeSimulated: false,
        realOnly: false,
    };
    const positionals = [];
    const flags = new Set();
    for (let i = 0; i < argv.length; i++) {
        const token = argv[i];
        const valueFor = () => {
            const value = argv[++i]?.trim();
            if (!value || value.startsWith("-"))
                throw new Error(`Falta o valor de ${token}.`);
            return value;
        };
        if (token === "--") {
            positionals.push(...argv.slice(i + 1));
            break;
        }
        if (token.startsWith("-")) {
            if (flags.has(token) && !["-a", "--artifact", "--attach", "--run-optional", "--skip-optional"].includes(token)) {
                throw new Error(`Opção duplicada: ${token}.`);
            }
            flags.add(token);
        }
        if (token === "--help" || token === "-h") {
            result.command = "help";
            return result;
        }
        else if (token === "--workflow" || token === "-w") {
            result.workflowId = valueFor();
        }
        else if (token === "--complexity" || token === "-c") {
            const value = valueFor();
            if (value === "simple" || value === "standard" || value === "complex") {
                result.complexity = value;
            }
            else {
                throw new Error(`Valor inválido para --complexity: "${value}". Use simple, standard ou complex.`);
            }
        }
        else if (token === "--model" || token === "-m") {
            result.model = ModelIdSchema.parse(valueFor());
        }
        else if (token === "--effort" || token === "-e") {
            const effort = valueFor();
            if (effort !== "auto" && !ReasoningEffortSchema.safeParse(effort).success) {
                throw new Error("Valor inválido para --effort. Use auto, low, medium, high ou xhigh.");
            }
            result.effort = effort === "auto" ? effort : ReasoningEffortSchema.parse(effort);
        }
        else if (token === "--cwd") {
            result.cwd = path.resolve(defaultCwd, valueFor());
            result.explicitCwd = true;
        }
        else if (token === "--mock") {
            result.mock = true;
        }
        else if (token === "--non-interactive") {
            result.headless = true;
            result.nonInteractive = true;
        }
        else if (token === "--headless") {
            result.headless = true;
        }
        else if (token === "--auto-approve" || token === "-y" || token === "--yes") {
            result.autoApprove = true;
        }
        else if (token === "--force" || token === "-f") {
            result.force = true;
        }
        else if (token === "--all") {
            result.all = true;
        }
        else if (token === "--json") {
            result.json = true;
        }
        else if (token === "--include-simulated") {
            result.includeSimulated = true;
        }
        else if (token === "--real-only") {
            result.realOnly = true;
        }
        else if (token === "--limit" || token === "-n") {
            result.limit = parseNonNegativeIntFlag(token, valueFor(), 1);
        }
        else if (token === "--days") {
            result.days = parseNonNegativeIntFlag(token, valueFor(), 1);
        }
        else if (token === "--keep") {
            result.keep = parseNonNegativeIntFlag(token, valueFor(), 0);
        }
        else if (token === "--older-than") {
            result.olderThanDays = parseNonNegativeIntFlag(token, valueFor(), 0);
        }
        else if (token === "--status") {
            const value = valueFor();
            if (!VALID_STATUS_FILTERS.has(value)) {
                throw new Error(`Valor inválido para --status: "${value}". Use completed, failed, aborted, running ou awaiting_approval.`);
            }
            result.statusFilter = value;
        }
        else if (token === "--artifact" || token === "-a") {
            const raw = valueFor();
            const eqIdx = raw.indexOf("=");
            if (eqIdx <= 0 || eqIdx === raw.length - 1) {
                throw new Error('Formato inválido para --artifact. Use --artifact <chave>=<caminho> (ex: -a spec=.devx/specs/csv/spec.md).');
            }
            const key = raw.slice(0, eqIdx).trim();
            const filePath = raw.slice(eqIdx + 1).trim();
            if (!ArtifactKeySchema.safeParse(key).success || !filePath) {
                throw new Error(`Chave ou caminho inválido em --artifact "${raw}".`);
            }
            result.initialArtifacts ??= {};
            if (Object.hasOwn(result.initialArtifacts, key))
                throw new Error(`--artifact duplicado: "${key}".`);
            result.initialArtifacts[key] = filePath;
        }
        else if (token === "--attach") {
            const spec = valueFor().trim();
            if (!spec) {
                throw new Error("Valor vazio para --attach. Use --attach <caminho[:inicio-fim]>.");
            }
            result.attachSpecs ??= [];
            result.attachSpecs.push(spec);
        }
        else if (token === "--from-stage") {
            result.fromStage = valueFor();
            if (!/^[a-z0-9-]+$/.test(result.fromStage))
                throw new Error("ID inválido para --from-stage.");
        }
        else if (token === "--run-optional") {
            const stageId = valueFor();
            if (!/^[a-z0-9-]+$/.test(stageId))
                throw new Error("ID inválido para --run-optional.");
            result.includeOptionalStages ??= [];
            if (!result.includeOptionalStages.includes(stageId))
                result.includeOptionalStages.push(stageId);
        }
        else if (token === "--skip-optional") {
            const stageId = valueFor();
            if (!/^[a-z0-9-]+$/.test(stageId))
                throw new Error("ID inválido para --skip-optional.");
            result.skipOptionalStages ??= [];
            if (!result.skipOptionalStages.includes(stageId))
                result.skipOptionalStages.push(stageId);
        }
        else if (token === "--max-credits") {
            result.maxAiCredits = parsePositiveNumberFlag(token, valueFor());
        }
        else if (token === "--max-calls") {
            result.maxCalls = parseNonNegativeIntFlag(token, valueFor(), 1);
        }
        else if (token === "--permissions") {
            const value = valueFor();
            const parsedMode = PermissionPolicyModeSchema.safeParse(value);
            if (!parsedMode.success) {
                throw new Error(`Valor inválido para --permissions: "${value}". Use ask, rules ou approve-all.`);
            }
            result.permissionsMode = parsedMode.data;
        }
        else if (token === "--allow-all") {
            result.allowAll = true;
        }
        else if (token === "--sandbox") {
            const value = valueFor();
            const parsedSandbox = SandboxModeSchema.safeParse(value);
            if (!parsedSandbox.success) {
                throw new Error(`Valor inválido para --sandbox: "${value}". Use off, auto ou required.`);
            }
            result.sandboxMode = parsedSandbox.data;
        }
        else if (token === "--worktree") {
            result.worktree = true;
        }
        else if (token === "--worktree-finalize") {
            const value = valueFor();
            const parsedFinalize = WorktreeFinalizeSchema.safeParse(value);
            if (!parsedFinalize.success) {
                throw new Error(`Valor inválido para --worktree-finalize: "${value}". Use keep, apply ou discard.`);
            }
            result.worktreeFinalize = parsedFinalize.data;
        }
        else if (token === "--track-changes") {
            result.trackChanges = true;
        }
        else if (token === "--no-project-context") {
            result.noProjectContext = true;
        }
        else if (token === "--check-network") {
            result.checkNetwork = true;
        }
        else if (token === "--dry-run") {
            result.dryRun = true;
        }
        else if (token === "--record") {
            result.recordPath = valueFor();
        }
        else if (token === "--replay") {
            result.replayPath = valueFor();
        }
        else if (token.startsWith("-")) {
            throw new Error(`Opção desconhecida: ${token}.`);
        }
        else {
            positionals.push(token);
        }
    }
    if (result.force && (positionals[0] !== "workflow" || positionals[1] !== "add")) {
        throw new Error("Use --force apenas com devx workflow add.");
    }
    if (result.recordPath && result.replayPath)
        throw new Error("Use apenas --record ou --replay.");
    if (result.mock && result.replayPath)
        throw new Error("Use apenas --mock ou --replay.");
    if (result.allowAll && result.permissionsMode) {
        throw new Error(`Conflito: --allow-all não pode ser combinado com --permissions ${result.permissionsMode}.`);
    }
    if (result.includeOptionalStages && result.skipOptionalStages) {
        const overlap = result.includeOptionalStages.find((id) => result.skipOptionalStages.includes(id));
        if (overlap) {
            throw new Error(`Etapa opcional "${overlap}" não pode estar em --run-optional e --skip-optional ao mesmo tempo.`);
        }
    }
    if (result.fromStage && result.skipOptionalStages?.includes(result.fromStage)) {
        throw new Error(`Conflito: --from-stage "${result.fromStage}" não pode ser combinado com --skip-optional "${result.fromStage}".`);
    }
    const [command, action = "list"] = positionals;
    const history = command === "history" || command === "sessions";
    const allowed = new Set(["--cwd"]);
    if (history && action !== "resume") {
        allowed.add("--json");
        if (action === "list" || action === "stats") {
            for (const flag of ["--all", "--days", "--workflow", "-w"])
                allowed.add(flag);
            for (const flag of action === "list"
                ? ["--status", "--limit", "-n", "--real-only"]
                : ["--include-simulated"])
                allowed.add(flag);
        }
        else if (action === "prune" || action === "clear") {
            for (const flag of ["--all", "--keep", "--older-than"])
                allowed.add(flag);
        }
        else {
            allowed.delete("--cwd");
            if (action === "migrate")
                allowed.add("--dry-run");
        }
    }
    else if (command === "workflow") {
        allowed.add("--force");
        allowed.add("-f");
    }
    else if (command === "models") {
        allowed.add("--mock");
    }
    else if (command === "doctor") {
        if (result.workflowId && !WorkflowIdSchema.safeParse(result.workflowId).success)
            throw new Error("ID de workflow inválido.");
        if (flags.has("-w") && flags.has("--workflow"))
            throw new Error("Opção duplicada: --workflow.");
        if (positionals.length > 1)
            throw new Error("Uso: devx doctor [--workflow <id>] [--worktree] [--check-network] [--mock] [--json]");
        for (const flag of ["--workflow", "-w", "--worktree", "--check-network", "--mock", "--json"])
            allowed.add(flag);
    }
    else if (command === "worktree") {
        if (action === "list") {
            if (positionals.length > 2)
                throw new Error("Uso: devx worktree list [--all] [--json]");
            allowed.add("--all");
            allowed.add("--json");
        }
        else if (action === "diff")
            allowed.add("--json");
        else if (action === "discard") {
            allowed.add("--yes");
            allowed.add("-y");
        }
    }
    else if (command === "list" || command === "validate" || command === "help") {
        if (positionals.length > 1)
            throw new Error(`Uso: devx ${command}`);
    }
    else {
        for (const flag of ["--workflow", "-w", "--complexity", "-c", "--model", "-m", "--effort", "-e",
            "--mock", "--headless", "--non-interactive", "--auto-approve", "-y", "--yes", "--artifact", "-a", "--attach", "--from-stage",
            "--run-optional", "--skip-optional", "--max-credits", "--max-calls",
            "--permissions", "--allow-all", "--sandbox", "--worktree", "--worktree-finalize", "--track-changes",
            "--no-project-context", "--record", "--replay"])
            allowed.add(flag);
    }
    for (const flag of flags) {
        if (!allowed.has(flag)) {
            const target = history ? `history ${action}` : command ?? "interativo";
            throw new Error(`Opção inválida para devx ${target}: ${flag}.`);
        }
    }
    if (positionals.length === 0) {
        return result;
    }
    const first = positionals[0];
    if (first === "list" || first === "validate" || first === "doctor" || first === "help") {
        result.command = first;
        return result;
    }
    if (first === "models") {
        result.command = "models";
        result.subArgs = positionals.slice(1);
        return result;
    }
    if (first === "workflow") {
        result.command = "workflow";
        result.subArgs = positionals.slice(1);
        return result;
    }
    if (first === "history" || first === "sessions") {
        if (positionals[1] === "resume") {
            result.command = "resume";
            result.resumeTarget = positionals[2];
            result.subArgs = positionals.slice(2);
            return result;
        }
        result.command = "history";
        result.subArgs = positionals.slice(1);
        return result;
    }
    if (first === "resume") {
        result.command = "resume";
        result.resumeTarget = positionals[1];
        result.subArgs = positionals.slice(1);
        return result;
    }
    if (first === "worktree") {
        result.command = "worktree";
        result.subArgs = positionals.slice(1);
        return result;
    }
    if (first === "tui" && positionals.length === 1)
        return result;
    if (first === "run") {
        result.command = "run";
        result.task = positionals.slice(1).join(" ").trim();
        return result;
    }
    result.command = "run";
    result.task = positionals.join(" ").trim();
    return result;
}
function printHelp() {
    console.log(`devx - Orquestrador CLI/TUI para desenvolvimento assistido por IA (Copilot SDK 2.0 + TOML)

Uso:
  devx [tui] [opções]                  Abre a TUI interativa (Ink + React)
  devx run "<tarefa>" [opções]         Executa uma tarefa na TUI (ou --headless)
  devx "<tarefa>" [opções]             Atalho para \`devx run "<tarefa>"\`
  devx models [--mock]                 Lista modelos disponíveis na conta Copilot e config atual
  devx models set <modelo>             Salva o modelo padrão global em ~/.devx/config.toml
  devx models set <agente>=<modelo>    Define modelo global por agente (ex: planner=claude-opus-4.5)
  devx models effort [agente=]<nível>  Salva o nível de raciocínio global ou remove com auto
  devx models effort reset [agente]    Remove o nível de raciocínio global
  devx models reset [agente]           Remove o modelo global configurado
  devx workflow add <origem> [--force] Instala workflow globalmente em ~/.devx/ (Git ou pasta local)
  devx workflow list                   Lista workflows instalados e dependências com versão e origem
  devx workflow update [id]            Atualiza um workflow instalado (ou todos) e suas dependências
  devx workflow remove <id>            Remove um workflow instalado e limpa órfãos do store
  devx sessions                        Alias de history. Na TUI interativa, use Ctrl+L
  devx history [list] [opções]         Lista histórico de sessões (projeto atual ou --all)
  devx history show <runId> [--json]   Mostra passos, ferramentas, artefatos e gastos da sessão
  devx history stats [opções]          Exibe métricas consolidadas de gastos, modelos e sucesso
  devx history delete <runId>          Remove uma sessão específica do histórico
  devx history prune [opções]          Sem --keep ou --older-than, apaga todo o escopo
  devx history migrate [cassette.json...] [--dry-run] [--json]  Converte sessões (ou cassettes) de JSON para JSON Lines
  devx resume <runId> [opções]         Retoma a etapa pendente ou reexecuta com --from-stage
  devx worktree list [--all] [--json]  Lista worktrees isoladas gerenciadas pelo devx
  devx worktree diff <runId> [--json]  Exibe o diff acumulado da worktree de uma sessão
  devx worktree apply <runId>          Aplica alterações da worktree no repositório original
  devx worktree discard <runId> [--yes] Descarta worktree e branch isolada de uma sessão
  devx list [--cwd <dir>]              Lista workflows, agentes, skills, ferramentas e servidores MCP
  devx validate [--cwd <dir>]          Valida workflows TOML e referências cruzadas
  devx doctor [-w <id>] [--worktree] [--mock] [--json] [--check-network]  Diagnóstico de ambiente, contexto, MCP e scripts

Opções:
  -w, --workflow <id>                  Workflow TOML explícito (padrão: roteamento adaptativo)
  -c, --complexity <nível>             Força complexidade: simple | standard | complex
  -e, --effort <nível>                 Raciocínio nesta execução (auto, low, medium, high, xhigh)
  -m, --model <modelo>                 Modelo explícito para a execução atual
      --cwd <dir>                      Diretório alvo do repositório
      --mock                           Usa runtime mock determinístico (sem chamadas LLM)
      --non-interactive                Executa sem TUI e sem solicitar respostas humanas
      --headless                       Executa sem TUI (saída estruturada em texto)
  -y, --auto-approve                   Aprova etapas automaticamente (CI / scripts)
  -f, --force                          Sobrescreve origem ao instalar workflow com o mesmo ID
  -a, --artifact <chave>=<caminho>     Pré-carrega artefato existente (repetível; ex: -a spec=spec.md)
      --attach <especificação>         Anexa arquivo, diretório, imagem ou trecho (caminho[:inicio-fim]; repetível)
      --from-stage <etapa>             Inicia o workflow diretamente a partir desta etapa
      --run-optional <etapa>           Executa etapa opcional da raiz sem pré-gate (repetível)
      --skip-optional <etapa>          Pula etapa opcional da raiz (repetível)
                                       Em run, tui e resume. -y usa optional_default (padrão: skip).
      --max-credits <num>              Limite de orçamento de AI credits nesta execução (ex.: 2.5)
      --max-calls <int>                Limite de chamadas LLM nesta execução (inteiro >= 1)
      --permissions <modo>             Política de permissões: ask | rules | approve-all (padrão: ask)
      --allow-all                      Atalho explícito para --permissions approve-all (CI / confiança total)
      --sandbox <modo>                 Sandbox nativo experimental do SDK: off | auto | required (padrão: off)
      --worktree                       Isola em worktree Git com checkpoints (execute na raiz limpa do repositório)
      --worktree-finalize <ação>       Ação final em --headless/-y: keep | apply | discard (padrão: keep)
      --track-changes                  Rastreia alterações via API experimental do SDK (fora de --worktree)
      --no-project-context             Desativa o contexto automático em run, tui e resume
      --check-network                  No \`devx doctor\`, testa conectividade HTTP dos MCPs remotos
      --all                            No histórico/métricas, inclui todos os projetos
  -n, --limit <n>                      Limita a quantidade de sessões listadas (padrão: 20)
      --days <n>                       Filtra sessões dos últimos N dias
      --status <status>                Filtra por status (completed, failed, aborted, running, awaiting_approval)
      --real-only                      Oculta execuções simuladas (--mock / --replay) na listagem
      --include-simulated              Inclui execuções simuladas nas métricas de gastos
      --keep <n> / --older-than <dias> Critérios de limpeza em \`devx history prune\`
      --json                           Saída estruturada em JSON (histórico e doctor)
      --dry-run                        Em \`devx history migrate\`, verifica a conversão sem gravar
      --record <cassette.jsonl>        Grava eventos do Copilot SDK em JSON Lines para replay offline
      --replay <cassette.jsonl>        Reproduz uma gravação local (também aceita o formato .json antigo)
  -h, --help                           Exibe esta ajuda

Na TUI, Ctrl+P abre o seletor de modelo e esforço. Enter salva o padrão global.
Ctrl+Y ou /piloto [on|off] alterna o Piloto automático só nesta sessão.
Confirmações obrigatórias são mantidas. Ctrl+Y fica inativo na autenticação de shell.
`);
}
export function createApprovalPrompt() {
    let rl;
    let lines;
    async function read(prompt) {
        if (!rl) {
            rl = createInterface({ input: inputStream, output: outputStream });
            rl.on("SIGINT", () => rl?.close());
            lines = rl[Symbol.asyncIterator]();
        }
        outputStream.write(prompt);
        const line = await lines.next();
        return line.done ? undefined : line.value.trim();
    }
    return {
        close: () => rl?.close(),
        async ask(request) {
            if (request.kind === "optional_stage") {
                console.log(`\n=== Etapa opcional: ${request.stageTitle} ===`);
                console.log(request.summary);
                if (request.output)
                    console.log(sanitizeTerminalDiffText(request.output));
                const answer = (await read("[e] Executar / [n] Executar com orientação / [s] Pular / [q] Abortar: "))?.toLowerCase();
                if (answer === "e" || answer === "executar" || answer === "run" || answer === "a") {
                    return { action: "approve" };
                }
                if (answer === "n" || answer === "nota" || answer === "r") {
                    const feedback = await read("Orientação para a etapa: ");
                    if (feedback)
                        return { action: "approve", feedback };
                    return { action: "abort", feedback: "Execução encerrada na etapa opcional." };
                }
                if (answer === "s" || answer === "pular" || answer === "skip")
                    return { action: "skip" };
                return { action: "abort", feedback: "Execução encerrada na etapa opcional." };
            }
            console.log(`\n=== Aprovação: ${request.stageTitle} ===`);
            console.log(request.summary);
            if (request.verdict) {
                console.log(`Veredito: ${request.verdict.field}=${request.verdict.value} -> ${request.verdict.target}`);
            }
            if (request.diffSummary) {
                console.log(`Diff da etapa: ${request.diffSummary.filesChanged} arquivo(s) (+${request.diffSummary.insertions} -${request.diffSummary.deletions})`);
                if (request.cumulativeDiffSummary) {
                    console.log(`Diff acumulado: ${request.cumulativeDiffSummary.filesChanged} arquivo(s) (+${request.cumulativeDiffSummary.insertions} -${request.cumulativeDiffSummary.deletions})`);
                }
                if (request.diffSummary.statText) {
                    console.log(request.diffSummary.statText);
                }
            }
            else if (request.changePreview) {
                const src = request.changePreview.source === "sdk-experimental"
                    ? "SDK experimental"
                    : "Git sem preparação (alternativa)";
                console.log(`Alterações (${src}): ${sanitizeTerminalDiffText(request.changePreview.statText)}`);
            }
            console.log(sanitizeTerminalDiffText(request.output));
            const allowSkip = request.allowSkip !== false;
            const revertOpt = request.canRevertStage ? " / [x] Revisar e reverter etapa" : "";
            const promptText = allowSkip
                ? `[a] Aprovar / [r] Revisar${revertOpt} / [s] Pular / [q] Abortar: `
                : `[a] Aprovar / [r] Revisar${revertOpt} / [q] Abortar (aprovação obrigatória): `;
            while (true) {
                const answer = (await read(promptText))?.toLowerCase();
                if (answer === "a" || answer === "aprovar" || answer === "approve")
                    return { action: "approve" };
                if (answer === "r" || answer === "revisar" || answer === "revise") {
                    const feedback = await read("Ajustes solicitados: ");
                    if (feedback !== undefined)
                        return { action: "revise", feedback };
                    return { action: "abort", feedback: "Execução encerrada sem aprovação." };
                }
                if (request.canRevertStage && (answer === "x" || answer === "reverter" || answer === "revert")) {
                    const feedback = await read("Ajustes após reverter a etapa: ");
                    if (feedback !== undefined)
                        return { action: "revise", feedback, revertChanges: true };
                    return { action: "abort", feedback: "Execução encerrada sem aprovação." };
                }
                if (answer === "s" || answer === "pular" || answer === "skip") {
                    if (allowSkip)
                        return { action: "skip" };
                    console.log("Esta etapa tem aprovação obrigatória (gate_allow_skip = false) e não pode ser pulada.");
                    continue;
                }
                return { action: "abort", feedback: "Execução encerrada sem aprovação." };
            }
        },
        async askWorktreeFinalize(request) {
            console.log(`\n=== Finalização da Worktree (${sanitizeTerminalDiffText(request.branch)}) ===`);
            console.log(`Diff acumulado: ${request.diffSummary.filesChanged} arquivo(s), +${request.diffSummary.insertions} -${request.diffSummary.deletions}`);
            if (request.diffSummary.statText) {
                console.log(request.diffSummary.statText);
            }
            if (request.lastApplyError?.reason) {
                console.error(`Não foi possível aplicar: ${sanitizeTerminalDiffText(request.lastApplyError.reason)}`);
                if (request.lastApplyError.conflicts?.length) {
                    console.error(`Conflitos: ${sanitizeTerminalDiffText(request.lastApplyError.conflicts.join(", "))}`);
                }
            }
            while (true) {
                const answer = (await read("[a] Aplicar no repositório original / [k] Manter branch e worktree / [d] Descartar: "))?.toLowerCase();
                if (answer === "a" || answer === "aplicar" || answer === "apply" || answer === "1") {
                    return { action: "apply" };
                }
                if (!answer || answer === "k" || answer === "manter" || answer === "keep" || answer === "2") {
                    return { action: "keep" };
                }
                if (answer === "d" || answer === "descartar" || answer === "discard" || answer === "3") {
                    const confirm = (await read("Confirmar descarte da worktree e da branch isolada? [s/N]: "))?.toLowerCase();
                    if (confirm === "s" || confirm === "sim" || confirm === "y" || confirm === "yes") {
                        return { action: "discard" };
                    }
                    continue;
                }
            }
        },
        async askUser(request, signal) {
            const close = () => rl?.close();
            signal?.throwIfAborted();
            signal?.addEventListener("abort", close, { once: true });
            try {
                return await askUser(request);
            }
            finally {
                signal?.removeEventListener("abort", close);
            }
        },
        async askElicitation(request, signal) {
            const close = () => rl?.close();
            signal?.throwIfAborted();
            signal?.addEventListener("abort", close, { once: true });
            try {
                console.log(`\n=== Formulário do agente: ${request.stageTitle} (${request.agentId}) ===`);
                console.log(request.message);
                console.log('(Digite "cancel" para cancelar ou "decline" para recusar o formulário)');
                const requiredSet = new Set(request.requestedSchema.required ?? []);
                const content = {};
                for (const [key, field] of Object.entries(request.requestedSchema.properties)) {
                    const label = field.title || key;
                    const isRequired = requiredSet.has(key);
                    const enumOpts = getFieldEnumOptions(field);
                    const arrayOpts = getArrayEnumOptions(field);
                    if (enumOpts) {
                        console.log(`\n${label}${isRequired ? " *" : ""}${field.description ? ` — ${field.description}` : ""}:`);
                        enumOpts.forEach((opt, idx) => console.log(`  [${idx + 1}] ${opt.label} (${opt.value})`));
                    }
                    else if (arrayOpts) {
                        console.log(`\n${label}${isRequired ? " *" : ""}${field.description ? ` — ${field.description}` : ""} (separe por vírgula):`);
                        arrayOpts.forEach((opt, idx) => console.log(`  [${idx + 1}] ${opt.label} (${opt.value})`));
                    }
                    while (true) {
                        const defaultHint = field.type === "boolean"
                            ? typeof field.default === "boolean" ? ` [padrão: ${field.default ? "s" : "n"}]` : " [s/n]"
                            : "default" in field && field.default !== undefined && !Array.isArray(field.default)
                                ? ` [padrão: ${String(field.default)}]`
                                : "";
                        const promptLabel = enumOpts
                            ? `Escolha para ${label}${defaultHint}: `
                            : arrayOpts
                                ? `Opções para ${label} (vírgula)${field.default ? ` [padrão: ${field.default}]` : ""}: `
                                : `${label}${isRequired ? " *" : ""}${defaultHint}: `;
                        const raw = await read(promptLabel);
                        signal?.throwIfAborted();
                        if (raw === undefined) {
                            throw new Error("Formulário interrompido por fim da entrada ou Ctrl+C.");
                        }
                        const lower = raw.toLowerCase();
                        if (lower === "cancel" || lower === "cancelar") {
                            return { action: "cancel" };
                        }
                        if (lower === "decline" || lower === "recusar") {
                            return { action: "decline" };
                        }
                        if (!raw && field.default === undefined && !isRequired)
                            break;
                        const valid = (value) => {
                            const result = validateElicitationResponse({ type: "object", properties: { [key]: field }, required: isRequired ? [key] : [] }, { action: "accept", content: { [key]: value } });
                            if (!result.ok)
                                console.log(result.error);
                            return result.ok;
                        };
                        if (field.type === "boolean") {
                            if (!raw && typeof field.default === "boolean") {
                                content[key] = field.default;
                                break;
                            }
                            if (["s", "sim", "y", "yes", "true", "1"].includes(lower)) {
                                content[key] = true;
                                break;
                            }
                            if (["n", "nao", "não", "no", "false", "0"].includes(lower)) {
                                content[key] = false;
                                break;
                            }
                            console.log('Resposta inválida. Informe "s" (sim) ou "n" (não).');
                            continue;
                        }
                        if (field.type === "number" || field.type === "integer") {
                            if (!raw) {
                                if (typeof field.default === "number") {
                                    content[key] = field.default;
                                    break;
                                }
                                if (!isRequired) {
                                    content[key] = undefined;
                                    break;
                                }
                                console.log(`O campo "${label}" é obrigatório.`);
                                continue;
                            }
                            const parsedNum = Number(raw.replace(",", "."));
                            if (!Number.isFinite(parsedNum) || (field.type === "integer" && !Number.isInteger(parsedNum))) {
                                console.log(`Valor inválido para "${label}". Informe um número${field.type === "integer" ? " inteiro" : ""}.`);
                                continue;
                            }
                            if (field.minimum !== undefined && parsedNum < field.minimum) {
                                console.log(`O valor deve ser >= ${field.minimum}.`);
                                continue;
                            }
                            if (field.maximum !== undefined && parsedNum > field.maximum) {
                                console.log(`O valor deve ser <= ${field.maximum}.`);
                                continue;
                            }
                            content[key] = parsedNum;
                            break;
                        }
                        if (enumOpts) {
                            if (!raw && typeof field.default === "string" && enumOpts.some((o) => o.value === field.default)) {
                                content[key] = field.default;
                                break;
                            }
                            if (!raw && !isRequired) {
                                content[key] = undefined;
                                break;
                            }
                            const num = Number(raw);
                            if (Number.isInteger(num) && num >= 1 && num <= enumOpts.length) {
                                content[key] = enumOpts[num - 1].value;
                                break;
                            }
                            const exact = enumOpts.find((o) => o.value === raw || o.label === raw);
                            if (exact) {
                                content[key] = exact.value;
                                break;
                            }
                            console.log(`Opção inválida. Informe um número de 1 a ${enumOpts.length} ou um dos valores listados.`);
                            continue;
                        }
                        if (field.type === "array" && arrayOpts) {
                            if (!raw) {
                                if (field.default) {
                                    content[key] = field.default;
                                    break;
                                }
                                console.log(`O campo "${label}" exige ao menos uma opção.`);
                                continue;
                            }
                            const parts = raw.split(",").map((p) => p.trim()).filter(Boolean);
                            const selected = [];
                            let invalid = false;
                            for (const part of parts) {
                                const num = Number(part);
                                if (Number.isInteger(num) && num >= 1 && num <= arrayOpts.length) {
                                    selected.push(arrayOpts[num - 1].value);
                                }
                                else {
                                    const exact = arrayOpts.find((o) => o.value === part || o.label === part);
                                    if (exact)
                                        selected.push(exact.value);
                                    else {
                                        invalid = true;
                                        break;
                                    }
                                }
                            }
                            if (invalid) {
                                console.log("Uma ou mais opções são inválidas.");
                                continue;
                            }
                            if (!valid(selected))
                                continue;
                            content[key] = selected;
                            break;
                        }
                        // Plain string
                        if (!raw) {
                            if (typeof field.default === "string" && field.default) {
                                content[key] = field.default;
                                break;
                            }
                            if (!isRequired) {
                                content[key] = undefined;
                                break;
                            }
                            console.log(`O campo obrigatório "${label}" não pode ficar vazio.`);
                            continue;
                        }
                        if (!valid(raw))
                            continue;
                        content[key] = raw;
                        break;
                    }
                }
                const validation = validateElicitationResponse(request.requestedSchema, {
                    action: "accept",
                    content,
                });
                if (!validation.ok) {
                    console.log(`Formulário inválido: ${validation.error}`);
                    return { action: "cancel" };
                }
                return {
                    action: "accept",
                    content: validation.action === "accept" ? validation.content : undefined,
                };
            }
            finally {
                signal?.removeEventListener("abort", close);
            }
        },
        async askPermission(request, signal) {
            const close = () => rl?.close();
            signal?.throwIfAborted();
            signal?.addEventListener("abort", close, { once: true });
            try {
                console.log(`\n=== Permissão (${permissionCategoryLabel(request.category)}): ${request.stageTitle} ===`);
                console.log(request.summary);
                for (const detail of request.details ?? []) {
                    console.log(`  ${detail}`);
                }
                const onceOnly = request.managedApprovalRequired || request.noSession;
                const promptText = onceOnly
                    ? "[a] Aprovar uma vez / [n] Negar / [q] Abortar: "
                    : `[a] Aprovar uma vez / [s] Sempre nesta sessão (${request.sessionRuleLabel}) / [n] Negar / [q] Abortar: `;
                while (true) {
                    const answer = (await read(promptText))?.toLowerCase();
                    if (answer === undefined)
                        return { action: "abort" };
                    if (answer === "a" || answer === "aprovar" || answer === "approve")
                        return { action: "approve_once" };
                    if (!onceOnly && (answer === "s" || answer === "sempre" || answer === "session")) {
                        return { action: "approve_session" };
                    }
                    if (answer === "n" || answer === "negar" || answer === "deny")
                        return { action: "deny" };
                    if (answer === "q" || answer === "abortar" || answer === "abort")
                        return { action: "abort" };
                }
            }
            finally {
                signal?.removeEventListener("abort", close);
            }
        },
        async askShellAuth(request, signal) {
            if (!inputStream.isTTY || !outputStream.isTTY || signal?.aborted) {
                return { action: "cancel" };
            }
            // All answers use raw input, including text and confirmation (no echo).
            if (typeof inputStream.setRawMode !== "function") {
                return { action: "cancel" };
            }
            if (rl) {
                rl.close();
                rl = undefined;
                lines = undefined;
            }
            console.log(`\n=== Autenticação de shell (${request.program}) ===`);
            console.log(`Comando: ${request.command}`);
            outputStream.write(`${request.prompt} ${request.inputKind === "confirm" ? "[s/n]" : "(entrada oculta)"}: `);
            return new Promise((resolve) => {
                let buffer = "";
                let settled = false;
                const prevRaw = inputStream.isRaw;
                const finish = (response) => {
                    if (settled)
                        return;
                    settled = true;
                    inputStream.off("data", onData);
                    inputStream.off("end", onAbort);
                    inputStream.off("close", onAbort);
                    signal?.removeEventListener("abort", onAbort);
                    try {
                        inputStream.setRawMode(Boolean(prevRaw));
                    }
                    catch {
                        // ignora erro ao restaurar modo do terminal
                    }
                    inputStream.pause();
                    outputStream.write("\n");
                    buffer = "";
                    resolve(response);
                };
                const onAbort = () => finish({ action: "cancel" });
                const onData = (chunk) => {
                    const text = typeof chunk === "string" ? chunk : chunk.toString("utf8");
                    for (const ch of text) {
                        if (ch === "\u0003" || ch === "\u001b") {
                            finish({ action: "cancel" });
                            return;
                        }
                        if (ch === "\r" || ch === "\n") {
                            const value = buffer;
                            if (request.inputKind === "confirm") {
                                finish(/^(s|sim|y|yes)$/i.test(value) ? { action: "accept", value: "yes" } : { action: "cancel" });
                            }
                            else {
                                finish(value ? { action: "accept", value } : { action: "cancel" });
                            }
                            return;
                        }
                        if (ch === "\u007f" || ch === "\b") {
                            buffer = Array.from(buffer).slice(0, -1).join("");
                            continue;
                        }
                        if (ch >= " ") {
                            buffer += ch;
                        }
                    }
                };
                try {
                    inputStream.setRawMode(true);
                    inputStream.resume();
                    inputStream.on("data", onData);
                    inputStream.once("end", onAbort);
                    inputStream.once("close", onAbort);
                    signal?.addEventListener("abort", onAbort, { once: true });
                }
                catch {
                    finish({ action: "cancel" });
                }
            });
        },
    };
    async function askUser(request) {
        console.log(`\n=== Pergunta do agente: ${request.stageTitle} (${request.agentId}) ===`);
        console.log(request.question);
        const choices = request.choices ?? [];
        if (choices.length > 0) {
            choices.forEach((choice, idx) => console.log(`  ${idx + 1}. ${choice}`));
        }
        while (true) {
            const promptLabel = choices.length > 0
                ? (request.allowFreeform
                    ? `Escolha (1-${choices.length}) ou digite sua resposta: `
                    : `Escolha uma opção (1-${choices.length}): `)
                : "Sua resposta: ";
            const raw = await read(promptLabel);
            if (raw === undefined) {
                return { answer: "", wasFreeform: true, cancelled: true };
            }
            if (!raw)
                continue;
            if (choices.length > 0 && /^\d+$/.test(raw)) {
                const idx = Number(raw) - 1;
                if (idx >= 0 && idx < choices.length) {
                    return { answer: choices[idx], wasFreeform: false };
                }
                if (!request.allowFreeform) {
                    console.log(`Opção inválida. Escolha entre 1 e ${choices.length}.`);
                    continue;
                }
            }
            if (choices.length > 0 && choices.includes(raw)) {
                return { answer: raw, wasFreeform: false };
            }
            if (!request.allowFreeform && choices.length > 0) {
                console.log(`Resposta livre não permitida. Escolha entre 1 e ${choices.length}.`);
                continue;
            }
            return { answer: raw, wasFreeform: true };
        }
    }
}
export async function runCli(argv) {
    const parsed = parseCliArgs(argv);
    if (parsed.command === "help") {
        printHelp();
        return 0;
    }
    // Handle global workflow store subcommands BEFORE loading project config/runtime
    // so a broken project .devx/config.toml never blocks managing global workflows.
    if (parsed.command === "workflow") {
        const sub = parsed.subArgs ?? [];
        const action = sub[0];
        const store = new WorkflowStore();
        if (action === "add") {
            if (sub.length !== 2 || !sub[1]?.trim()) {
                console.error("Uso: devx workflow add <origem> [--force]");
                return 1;
            }
            const installed = await store.add(sub[1], {
                baseDir: parsed.cwd,
                force: parsed.force,
            });
            const refSuffix = installed.commit
                ? ` @ ${installed.commit.slice(0, 12)}`
                : installed.ref
                    ? ` #${installed.ref}`
                    : "";
            console.log(`✓ Workflow "${installed.id}" (v${installed.version}) instalado em ${installed.storePath}`);
            console.log(`  Origem: ${installed.source}${refSuffix}`);
            const depEntries = Object.entries(installed.dependencies);
            if (depEntries.length > 0) {
                console.log(`  Dependências: ${depEntries.map(([k, v]) => `${k} -> ${v}`).join(", ")}`);
            }
            if (installed.requiredMcpServers.length > 0) {
                console.log(`  Servidores MCP requeridos: ${installed.requiredMcpServers.join(", ")} (configure em ~/.devx/config.toml ou .devx/config.toml)`);
            }
            return 0;
        }
        if (action === "list") {
            if (sub.length !== 1) {
                console.error("Uso: devx workflow list");
                return 1;
            }
            const entries = await store.list();
            const roots = entries.filter((e) => e.isRoot);
            const transitives = entries.filter((e) => !e.isRoot);
            console.log(`Workflows instalados em ${store.devxHomeDir}:`);
            if (roots.length === 0) {
                console.log("  (nenhum workflow instalado — use `devx workflow add <origem>`)");
            }
            else {
                for (const item of roots) {
                    const rev = item.commit ? item.commit.slice(0, 12) : item.sourceKind;
                    const status = item.missing ? " [AUSENTE OU ADULTERADO NO STORE]" : "";
                    console.log(`  - ${item.id} (v${item.version}) · ${item.source}${item.ref ? `#${item.ref}` : ""} [${rev}]${status}`);
                    const depKeys = Object.entries(item.deps);
                    if (depKeys.length > 0) {
                        console.log(`      deps: ${depKeys.map(([k, v]) => `${k} -> ${v}`).join(", ")}`);
                    }
                }
            }
            if (transitives.length > 0) {
                console.log("\nDependências transitivas no store:");
                for (const dep of transitives) {
                    const status = dep.missing ? " [AUSENTE OU ADULTERADO NO STORE]" : "";
                    console.log(`  - ${dep.nodeKey} (v${dep.version}) · ${dep.source}${status}`);
                }
            }
            return 0;
        }
        if (action === "update") {
            if (sub.length > 2) {
                console.error("Uso: devx workflow update [id]");
                return 1;
            }
            const targetId = sub[1]?.trim();
            if (targetId !== undefined && !WorkflowIdSchema.safeParse(targetId).success) {
                console.error(`ID de workflow inválido: "${targetId}".`);
                return 1;
            }
            const updated = await store.update(targetId);
            if (updated.length === 0) {
                console.log("Nenhum workflow instalado para atualizar.");
                return 0;
            }
            for (const item of updated) {
                const rev = item.commit ? item.commit.slice(0, 12) : item.sourceKind;
                console.log(`✓ ${item.id} (v${item.version}) atualizado [${rev}] (${item.nodeKey})`);
            }
            return 0;
        }
        if (action === "remove") {
            if (sub.length !== 2 || !sub[1]?.trim() || !WorkflowIdSchema.safeParse(sub[1].trim()).success) {
                console.error("Uso: devx workflow remove <id>");
                return 1;
            }
            const res = await store.remove(sub[1].trim());
            console.log(`✓ Workflow "${res.removedId}" removido dos workflows ativos.`);
            if (res.stillReferencedBy.length > 0) {
                console.log(`  Nota: mantido no store porque ainda é dependência de: ${res.stillReferencedBy.join(", ")}.`);
            }
            else if (res.prunedStoreDirs.length > 0) {
                console.log(`  Store limpo: ${res.prunedStoreDirs.join(", ")}`);
            }
            return 0;
        }
        console.error("Uso: devx workflow <add <origem> | list | update [id] | remove <id>>");
        return 1;
    }
    // Handle global session history commands BEFORE loading project config/runtime
    // so a broken project .devx/config.toml never blocks inspecting history or metrics.
    if (parsed.command === "history") {
        const sub = parsed.subArgs ?? [];
        const action = sub[0] ?? "list";
        const sessionStore = new SessionStore();
        const scopeLabel = parsed.all ? "todos os projetos" : parsed.cwd;
        if (action === "list") {
            if (sub.length > 1) {
                console.error("Uso: devx history [list] [--all] [--limit <n>] [--status <status>] [--workflow <id>] [--days <n>] [--real-only] [--json]");
                return 1;
            }
            const sessions = await sessionStore.list({
                workingDirectory: parsed.cwd,
                all: parsed.all,
                status: parsed.statusFilter,
                workflowId: parsed.workflowId,
                realOnly: parsed.realOnly,
                days: parsed.days,
                limit: parsed.limit ?? 20,
            });
            if (parsed.json) {
                console.log(JSON.stringify(sessions, null, 2));
            }
            else {
                console.log(formatSessionListCli(sessions, { scopeLabel, showProject: parsed.all }));
            }
            return 0;
        }
        if (action === "show") {
            if (sub.length !== 2 || !sub[1]?.trim()) {
                console.error("Uso: devx history show <runId> [--json]");
                return 1;
            }
            const session = await sessionStore.get(sub[1].trim());
            if (!session) {
                console.error(`Sessão "${sub[1].trim()}" não encontrada no histórico.`);
                return 1;
            }
            if (parsed.json) {
                console.log(JSON.stringify(session, null, 2));
            }
            else {
                console.log(formatSessionDetailCli(session));
            }
            return 0;
        }
        if (action === "stats") {
            if (sub.length > 1) {
                console.error("Uso: devx history stats [--all] [--days <n>] [--workflow <id>] [--include-simulated] [--json]");
                return 1;
            }
            const stats = await sessionStore.stats({
                workingDirectory: parsed.cwd,
                all: parsed.all,
                workflowId: parsed.workflowId,
                days: parsed.days,
                includeSimulated: parsed.includeSimulated,
            });
            if (parsed.json) {
                console.log(JSON.stringify(stats, null, 2));
            }
            else {
                console.log(formatSessionStatsCli(stats, scopeLabel));
            }
            return 0;
        }
        if (action === "delete" || action === "remove" || action === "rm") {
            if (sub.length !== 2 || !sub[1]?.trim()) {
                console.error("Uso: devx history delete <runId>");
                return 1;
            }
            const removed = await sessionStore.delete(sub[1].trim());
            if (parsed.json) {
                console.log(JSON.stringify({ deleted: removed }, null, 2));
            }
            else {
                console.log(`✓ Sessão "${removed.runId}" removida do histórico.`);
            }
            return 0;
        }
        if (action === "prune" || action === "clear") {
            if (sub.length > 1) {
                console.error("Uso: devx history prune [--keep <n>] [--older-than <dias>] [--all]");
                return 1;
            }
            const res = await sessionStore.prune({
                workingDirectory: parsed.cwd,
                all: parsed.all,
                keep: parsed.keep,
                olderThanDays: parsed.olderThanDays,
            });
            if (parsed.json) {
                console.log(JSON.stringify({ removed: res.removed.map((r) => r.runId), remaining: res.remaining }, null, 2));
            }
            else {
                console.log(`✓ ${res.removed.length} ${res.removed.length === 1 ? "sessão removida" : "sessões removidas"} (${scopeLabel}). Restam ${res.remaining} no histórico.`);
            }
            return 0;
        }
        if (action === "migrate") {
            const files = sub.slice(1);
            const report = files.length ? undefined : await sessionStore.migrateLegacy({ dryRun: parsed.dryRun });
            const migrated = report?.migrated ?? [];
            const failed = report?.failed ?? [];
            for (const file of files) {
                try {
                    migrated.push((await migrateCassette(path.resolve(parsed.cwd, file), { dryRun: parsed.dryRun })).target);
                }
                catch (error) {
                    failed.push({ file, reason: error instanceof Error ? error.message : String(error) });
                }
            }
            if (parsed.json) {
                console.log(JSON.stringify({ dryRun: Boolean(parsed.dryRun), migrated, failed }, null, 2));
            }
            else {
                const noun = files.length ? "cassette(s)" : "sessão(ões)";
                if (!files.length && !migrated.length && !failed.length)
                    console.log("Nenhuma sessão em JSON para converter.");
                else
                    console.log(parsed.dryRun
                        ? `Conversão verificada: ${migrated.length} ${noun}. Nenhum arquivo foi alterado.`
                        : `✓ Conversão concluída: ${migrated.length} ${noun}. O conteúdo gravado foi conferido com o original.`);
                if (files.length)
                    for (const target of migrated)
                        console.log(`  ${sanitizeTerminalDiffText(target)}`);
                for (const item of failed) {
                    console.error(`✗ ${sanitizeTerminalDiffText(item.file)}: ${sanitizeTerminalDiffText(item.reason)} Arquivo mantido.`);
                }
            }
            return failed.length ? 1 : 0;
        }
        console.error("Uso: devx history <list | show <runId> | stats | delete <runId> | prune | migrate | resume <runId>>");
        return 1;
    }
    if (parsed.command === "worktree") {
        const sub = parsed.subArgs ?? [];
        const action = sub[0] ?? "list";
        const sessionStore = new SessionStore();
        if (action === "list") {
            const sessions = await sessionStore.list({
                workingDirectory: parsed.cwd,
                all: parsed.all,
            });
            const withWorktree = sessions.filter((s) => Boolean(s.worktree));
            if (parsed.json) {
                console.log(JSON.stringify(withWorktree, null, 2));
                return 0;
            }
            const statusMap = {
                active: "ativa",
                applied: "aplicada",
                kept: "mantida",
                discarded: "descartada",
            };
            console.log(`Worktrees gerenciadas pelo devx (${parsed.all ? "todos os projetos" : sanitizeTerminalDiffText(parsed.cwd)}):`);
            if (withWorktree.length === 0) {
                console.log("  (nenhuma worktree registrada)");
                return 0;
            }
            for (const s of withWorktree) {
                const wt = s.worktree;
                console.log(`  • ${s.runId}  ${sanitizeTerminalDiffText(wt.branch)}  [${statusMap[wt.status] ?? wt.status}]  ${sanitizeTerminalDiffText(wt.worktreePath)}`);
            }
            return 0;
        }
        const targetId = sub[1]?.trim();
        if (sub.length !== 2 || !SessionIdSchema.safeParse(targetId).success || !targetId || !["diff", "apply", "discard"].includes(action)) {
            console.error("Uso: devx worktree <list [--all] [--json] | diff <runId> | apply <runId> | discard <runId> [-y]>");
            return 1;
        }
        const session = await sessionStore.get(targetId);
        if (!session) {
            console.error(`Sessão "${targetId}" não encontrada no histórico.`);
            return 1;
        }
        if (!session.worktree?.enabled) {
            console.error(`A sessão "${targetId}" não foi executada com --worktree.`);
            return 1;
        }
        const wtSandbox = new GitWorktreeSandbox({ existingWorktree: session.worktree });
        return wtSandbox.withRunLock(async () => {
            const latest = await sessionStore.get(session.runId);
            if (!latest?.worktree || latest.worktree.worktreePath !== session.worktree?.worktreePath ||
                latest.worktree.branch !== session.worktree.branch) {
                throw new Error("A worktree da sessão mudou. Consulte o histórico novamente.");
            }
            const wtCtx = createExistingWorktreeContext(latest.worktree);
            if (action === "diff") {
                if (latest.worktree.status === "applied" || latest.worktree.status === "discarded") {
                    console.error(`A worktree da sessão "${targetId}" já foi ${latest.worktree.status === "applied" ? "aplicada" : "descartada"} e não possui mais pasta no disco.`);
                    return 1;
                }
                const diff = await wtSandbox.getCumulativeDiff(wtCtx);
                if (parsed.json) {
                    console.log(JSON.stringify(diff, null, 2));
                    return 0;
                }
                console.log(`Worktree ${sanitizeTerminalDiffText(latest.worktree.branch)} (${latest.runId}):`);
                console.log(`  Arquivos alterados: ${diff.filesChanged} (+${diff.insertions} -${diff.deletions})`);
                if (diff.statText)
                    console.log(`\n${diff.statText}`);
                if (diff.patch)
                    console.log(`\n${diff.patch}`);
                return 0;
            }
            if (action === "apply") {
                if (latest.worktree.status === "applied") {
                    console.log(`A worktree da sessão "${targetId}" já foi aplicada anteriormente.`);
                    return 0;
                }
                if (latest.worktree.status === "discarded") {
                    console.error(`A worktree da sessão "${targetId}" já foi descartada.`);
                    return 1;
                }
                const res = await wtSandbox.applyToOriginal(wtCtx);
                if (!res.applied) {
                    if (wtCtx.worktree.headCommit !== latest.worktree.headCommit) {
                        latest.worktree = wtCtx.worktree;
                        await sessionStore.save(latest);
                    }
                    console.error(res.reason ?? "Não foi possível aplicar a worktree no repositório original.");
                    if (res.conflicts?.length) {
                        console.error(`Arquivos em conflito: ${sanitizeTerminalDiffText(res.conflicts.join(", "))}`);
                    }
                    return 1;
                }
                latest.worktree = wtCtx.worktree;
                await sessionStore.save(latest);
                console.log(`✓ Alterações da worktree "${sanitizeTerminalDiffText(latest.worktree.branch)}" aplicadas em ${sanitizeTerminalDiffText(latest.worktree.originalRoot)}.`);
                return 0;
            }
            if (action === "discard") {
                if (latest.worktree.status === "discarded") {
                    console.log(`A worktree da sessão "${targetId}" já foi descartada.`);
                    return 0;
                }
                if (latest.worktree.status === "applied") {
                    console.error("Esta worktree já foi aplicada.");
                    return 1;
                }
                if (!parsed.autoApprove) {
                    if (!inputStream.isTTY || !outputStream.isTTY) {
                        console.error("Confirmação necessária para descartar worktree em modo não-interativo. Informe --yes ou -y.");
                        return 1;
                    }
                    const rl = createInterface({ input: inputStream, output: outputStream });
                    try {
                        const answer = (await rl.question(`Descartar worktree e branch "${sanitizeTerminalDiffText(latest.worktree.branch)}"? [s/N]: `)).trim().toLowerCase();
                        if (answer !== "s" && answer !== "sim" && answer !== "y" && answer !== "yes") {
                            console.log("Descarte cancelado.");
                            return 0;
                        }
                    }
                    finally {
                        rl.close();
                    }
                }
                await wtSandbox.discard(wtCtx);
                latest.worktree = wtCtx.worktree;
                await sessionStore.save(latest);
                console.log(`✓ Worktree e branch "${sanitizeTerminalDiffText(latest.worktree.branch)}" descartadas.`);
                return 0;
            }
            return 1;
        });
    }
    // Handle preflight diagnostics BEFORE loading project config so broken config.toml is diagnosed cleanly.
    if (parsed.command === "doctor") {
        const doctorRuntime = parsed.mock
            ? new MockAgentRuntime({ defaultDelayMs: 0 })
            : new CopilotSdkRuntime();
        const doctorHarness = createHarness({
            workingDirectory: parsed.cwd,
            runtime: doctorRuntime,
        });
        const report = await runDoctor({
            workingDirectory: parsed.cwd,
            workflowId: parsed.workflowId,
            workflowRegistry: doctorHarness.workflowRegistry,
            workflowStore: doctorHarness.workflowStore,
            agentRegistry: doctorHarness.agentRegistry,
            skillRegistry: doctorHarness.skillRegistry,
            toolRegistry: doctorHarness.toolRegistry,
            mcpRegistry: doctorHarness.mcpRegistry,
            sessionStore: doctorHarness.sessionStore,
            runtime: doctorHarness.runtime,
            mock: parsed.mock,
            worktree: parsed.worktree,
            checkNetwork: parsed.checkNetwork,
        });
        if (parsed.json) {
            console.log(JSON.stringify(report, null, 2));
        }
        else {
            console.log(formatDoctorReportCli(report));
        }
        return report.ok ? 0 : 1;
    }
    let effectiveCwd = parsed.cwd;
    let effectiveTask = parsed.task;
    let effectiveWorkflowId = parsed.workflowId;
    let effectiveComplexity = parsed.complexity;
    let effectiveFromStage = parsed.fromStage;
    let automaticResume = false;
    let resumeContext = {};
    let effectiveInitialArtifacts = parsed.initialArtifacts;
    let resumedFromRunId;
    let resumedWorktree;
    let resumeBanner;
    if (parsed.command === "resume") {
        const targetId = parsed.resumeTarget?.trim();
        if (!targetId || (parsed.subArgs && parsed.subArgs.length > 1)) {
            console.error("Uso: devx resume <runId> [--from-stage <etapa>] [opções]");
            return 1;
        }
        const sessionStore = new SessionStore();
        const session = await sessionStore.get(targetId);
        if (!session) {
            console.error(`Sessão "${targetId}" não encontrada no histórico.`);
            return 1;
        }
        const plan = await buildResumePlan(session, {
            fromStage: parsed.fromStage,
            workingDirectory: parsed.explicitCwd ? parsed.cwd : undefined,
            overrideKeys: Object.keys(parsed.initialArtifacts ?? {}),
        });
        if (!statSync(plan.workingDirectory, { throwIfNoEntry: false })?.isDirectory()) {
            console.error(`Diretório do projeto da sessão não encontrado: "${plan.workingDirectory}". Informe --cwd <dir> se o repositório foi movido.`);
            return 1;
        }
        if (session.attachments?.length) {
            console.log("[retomada] Anexos anteriores não são reenviados. Apenas os novos --attach serão usados.");
        }
        effectiveCwd = plan.workingDirectory;
        effectiveTask = plan.task;
        effectiveWorkflowId = parsed.workflowId ?? plan.workflowId;
        effectiveComplexity = parsed.complexity ?? plan.complexityOverride;
        effectiveFromStage = plan.fromStage;
        automaticResume = plan.automaticResume;
        if (effectiveWorkflowId === plan.workflowId) {
            resumeContext = {
                initialUserInputs: plan.initialUserInputs,
                initialFeedback: plan.initialFeedback,
                initialForEachCheckpoints: plan.initialForEachCheckpoints,
                initialUsageKeys: plan.initialUsageKeys,
                initialReusableSessions: plan.initialReusableSessions,
            };
        }
        effectiveInitialArtifacts = {
            ...plan.initialArtifacts,
            ...(parsed.initialArtifacts ?? {}),
        };
        resumedFromRunId = plan.resumedFromRunId;
        resumedWorktree = plan.worktree;
        const artNote = plan.loadedArtifacts.length > 0
            ? ` | artefatos=${plan.loadedArtifacts.map((a) => `${a.key}(${a.source === "disk" ? "disco" : "histórico"})`).join(", ")}`
            : "";
        const wtNote = resumedWorktree ? ` | worktree=${resumedWorktree.branch}` : "";
        resumeBanner = `[retomada] sessão ${plan.sourceRunId} → etapa "${plan.fromStage}"${artNote}${wtNote}`;
    }
    const loadedConfig = await loadDevxConfig(effectiveCwd);
    const devxConfig = loadedConfig.config;
    const explicitPermissionMode = parsed.permissionsMode ??
        (parsed.allowAll ? "approve-all" : undefined) ??
        devxConfig.permissions?.mode;
    const isSimulatedCliRun = parsed.mock || Boolean(parsed.replayPath);
    const effectivePermissions = explicitPermissionMode || devxConfig.permissions || !isSimulatedCliRun
        ? {
            ...(devxConfig.permissions ?? {}),
            mode: explicitPermissionMode ?? (isSimulatedCliRun ? "approve-all" : "ask"),
        }
        : undefined;
    const effectiveSandboxConfig = resolveSandboxConfig(devxConfig.permissions, parsed.sandboxMode);
    const executionBudgetAndContext = {
        maxAiCredits: parsed.maxAiCredits ?? devxConfig.budget?.max_ai_credits,
        maxCalls: parsed.maxCalls ?? devxConfig.budget?.max_calls,
        infiniteSessions: resolveInfiniteSessionsConfig(devxConfig.context),
        ...(effectivePermissions ? { permissions: effectivePermissions } : {}),
        sandboxConfig: effectiveSandboxConfig,
    };
    const modelOptions = {
        modelOverride: parsed.model === "auto" ? undefined : parsed.model,
        defaultModel: parsed.model === "auto" ? undefined : devxConfig.default_model,
        agentModelOverrides: devxConfig.agent_models,
        reasoningEffortOverride: parsed.effort,
        defaultReasoningEffort: devxConfig.default_reasoning_effort,
        agentEffortOverrides: devxConfig.agent_efforts,
    };
    let runtime = parsed.mock
        ? new MockAgentRuntime({ defaultDelayMs: parsed.headless ? 0 : 30 })
        : new CopilotSdkRuntime();
    if (parsed.replayPath) {
        runtime = new RecordReplayRuntime({
            mode: "replay",
            cassettePath: parsed.replayPath,
        });
    }
    else if (parsed.recordPath) {
        if (/\.json$/i.test(parsed.recordPath)) {
            console.error("Aviso: --record grava JSON Lines. Prefira a extensão .jsonl.");
        }
        runtime = new RecordReplayRuntime({
            mode: "record",
            cassettePath: parsed.recordPath,
            innerRuntime: runtime,
        });
    }
    if (parsed.command === "models") {
        const sub = parsed.subArgs ?? [];
        const action = sub[0];
        if (action === "effort") {
            const reset = sub[1] === "reset";
            const parts = sub[1]?.split("=") ?? [];
            const agent = (reset ? sub[2] : parts.length > 1 ? parts[0] : undefined)?.trim();
            const level = reset ? "auto" : parts.at(-1)?.trim();
            const parsedLevel = ReasoningEffortSchema.safeParse(level);
            if ((reset ? sub.length > 3 : sub.length !== 2 || parts.length > 2) ||
                (agent !== undefined && !AgentIdSchema.safeParse(agent).success) ||
                (level !== "auto" && !parsedLevel.success)) {
                console.error("Uso: devx models effort [agente=]<auto|low|medium|high|xhigh> ou reset [agente]");
                return 1;
            }
            const effort = parsedLevel.data ?? null;
            const saved = await saveUserDevxConfig(agent
                ? { agent_efforts: { [agent]: effort } }
                : { default_reasoning_effort: effort });
            console.log(`✓ Esforço ${agent ?? "padrão"}: ${effort ?? "padrão global removido"} em ${saved.filePath}`);
            return 0;
        }
        if (action === "set") {
            const arg = sub[1]?.trim();
            if (!arg || sub.length !== 2) {
                console.error("Uso: devx models set <modelo> ou devx models set <agente>=<modelo>");
                return 1;
            }
            if (arg.includes("=")) {
                const [agentId, modelId, extra] = arg.split("=");
                if (extra !== undefined || !agentId || !modelId || !AgentIdSchema.safeParse(agentId.trim()).success || !ModelIdSchema.safeParse(modelId).success) {
                    console.error("Formato inválido. Exemplo: devx models set planner=claude-opus-4.5");
                    return 1;
                }
                const saved = await saveUserDevxConfig({
                    agent_models: { [agentId.trim()]: modelId.trim() === "auto" ? null : modelId.trim() },
                });
                console.log(`✓ Modelo global do agente "${agentId.trim()}" salvo como "${modelId.trim()}" em ${saved.filePath}`);
                return 0;
            }
            if (!ModelIdSchema.safeParse(arg).success) {
                console.error("ID de modelo inválido.");
                return 1;
            }
            const saved = await saveUserDevxConfig({
                default_model: arg === "auto" ? null : arg.trim(),
            });
            console.log(arg === "auto"
                ? `✓ Modelo padrão global removido de ${saved.filePath}`
                : `✓ Modelo padrão global salvo como "${arg.trim()}" em ${saved.filePath}`);
            return 0;
        }
        if (action === "reset") {
            const targetAgent = sub[1]?.trim();
            if (sub.length > 2 || (sub.length === 2 && !AgentIdSchema.safeParse(targetAgent).success)) {
                console.error("Uso: devx models reset [agente]");
                return 1;
            }
            if (targetAgent) {
                const saved = await saveUserDevxConfig({
                    agent_models: { [targetAgent]: null },
                });
                console.log(`✓ Modelo global do agente "${targetAgent}" removido em ${saved.filePath}`);
                return 0;
            }
            const saved = await saveUserDevxConfig({ default_model: null });
            console.log(`✓ Modelo padrão global removido de ${saved.filePath}`);
            return 0;
        }
        if (action !== undefined) {
            console.error("Uso: devx models [set <modelo> | effort [agente=]<nível> | reset [agente]]");
            return 1;
        }
        let models = [];
        let fromFallback = false;
        try {
            models = (await runtime.listModels?.()) ?? [];
        }
        catch (err) {
            fromFallback = true;
            models = FALLBACK_COPILOT_MODELS;
            const reason = err instanceof Error ? err.message : String(err);
            console.error(`Aviso: não foi possível consultar listModels() no Copilot SDK (${reason}).`);
            console.error("Exibindo lista de referência local:\n");
        }
        finally {
            await runtime.stop?.();
        }
        console.log(`Modelos disponíveis (${fromFallback ? "referência local" : runtime.name}):`);
        for (const m of models) {
            const isDefault = devxConfig.default_model === m.id;
            const marker = isDefault ? "★ " : "  ";
            const vendor = m.vendor ? ` [${m.vendor}]` : "";
            const reasoning = m.supportsReasoningEffort || m.supportedReasoningEfforts?.length
                ? ` · raciocínio: ${m.supportedReasoningEfforts?.join(", ") || "níveis não informados"}` +
                    (m.defaultReasoningEffort ? ` (padrão: ${m.defaultReasoningEffort})` : "")
                : " · raciocínio: n/a";
            console.log(`${marker}${m.id.padEnd(26)} ${m.name}${vendor}${reasoning}`);
        }
        console.log(`\nModelo padrão atual: ${devxConfig.default_model ?? "auto (padrão do agente / Copilot)"}`);
        console.log(`Esforço padrão atual: ${devxConfig.default_reasoning_effort ?? "auto"}`);
        for (const [agent, effort] of Object.entries(devxConfig.agent_efforts)) {
            console.log(`  - Esforço de ${agent}: ${effort}`);
        }
        const agentEntries = Object.entries(devxConfig.agent_models);
        if (agentEntries.length > 0) {
            console.log("Modelos por agente (~/.devx/config.toml):");
            for (const [agentId, modelId] of agentEntries) {
                console.log(`  - ${agentId}: ${modelId}`);
            }
        }
        console.log('\nDicas: use `devx models set <id>`, `devx models set planner=<id>`, `devx --model <id>` ou `[Ctrl+P]` na TUI.');
        return 0;
    }
    const useWorktree = Boolean(resumedWorktree?.enabled || parsed.worktree);
    if (parsed.worktreeFinalize && !useWorktree) {
        throw new Error("Use --worktree-finalize com --worktree ou ao retomar uma worktree ativa.");
    }
    if (useWorktree && parsed.trackChanges) {
        console.warn("[aviso] --track-changes combinado com --worktree: --worktree já fornece diffs determinísticos via Git.");
    }
    const effectiveWorktreeFinalize = parsed.worktreeFinalize ?? devxConfig.sandbox?.worktree_finalize ?? "keep";
    const effectiveTrackChanges = Boolean((parsed.trackChanges ?? devxConfig.sandbox?.track_file_changes) && !useWorktree);
    const selectedSandbox = resumedWorktree?.enabled
        ? new GitWorktreeSandbox({ existingWorktree: resumedWorktree })
        : parsed.worktree
            ? new GitWorktreeSandbox({ runSlug: effectiveWorkflowId ?? "run" })
            : undefined;
    const harness = createHarness({
        workingDirectory: effectiveCwd,
        runtime,
        ...(selectedSandbox ? { sandbox: selectedSandbox } : {}),
    });
    if (parsed.command === "list") {
        await Promise.all([
            harness.workflowRegistry.discover(),
            harness.agentRegistry.discover(),
            harness.skillRegistry.discover(),
            harness.toolRegistry.discover(),
            harness.mcpRegistry.discover(),
        ]);
        console.log("Workflows (TOML):");
        for (const entry of harness.workflowRegistry.listEntries()) {
            const wf = entry.workflow;
            const routeLabel = wf.routing && wf.routing.complexities.length > 0
                ? `complexidades: ${wf.routing.complexities.map((c) => complexityLabels[c]).join(", ")}`
                : "manual";
            const sourceLabel = entry.sourceKind === "installed" ? ` · instalado v${wf.version}` : "";
            console.log(`  - ${wf.id}: ${wf.name} [${routeLabel}${sourceLabel}] (${wf.stages.length} ${wf.stages.length === 1 ? "etapa" : "etapas"})`);
        }
        console.log("\nAgentes base (sob demanda, nenhum arquivo lido):");
        console.log(`  ${harness.agentRegistry.listAvailableIds().join(", ")}`);
        console.log("\nSkills base (sob demanda, nenhum conteúdo lido):");
        console.log(`  ${harness.skillRegistry.listAvailableIds().join(", ")}`);
        for (const error of harness.toolRegistry.getDiscoveryErrors())
            console.warn(error);
        const toolIds = harness.toolRegistry.listAvailableIds();
        console.log("\nTools base (sob demanda, nenhum arquivo lido):");
        console.log(`  ${toolIds.length > 0 ? toolIds.join(", ") : "(nenhuma)"}`);
        for (const error of harness.mcpRegistry.getDiscoveryErrors())
            console.warn(error);
        const mcpIds = harness.mcpRegistry.listAvailableIds();
        console.log("\nServidores MCP (config.toml):");
        console.log(`  ${mcpIds.length > 0 ? mcpIds.join(", ") : "(nenhum)"}`);
        return 0;
    }
    if (parsed.command === "validate") {
        await Promise.all([
            harness.workflowRegistry.discover(),
            harness.agentRegistry.discover(),
            harness.skillRegistry.discover(),
            harness.toolRegistry.discover(),
            harness.mcpRegistry.discover(),
        ]);
        const discoveryErrors = [
            ...harness.toolRegistry.getDiscoveryErrors(),
            ...harness.mcpRegistry.getDiscoveryErrors(),
        ];
        for (const error of discoveryErrors)
            console.error(error);
        let hasErrors = discoveryErrors.length > 0;
        for (const wf of harness.workflowRegistry.list()) {
            const check = await harness.workflowRegistry.validateReferences(wf, harness.agentRegistry, harness.skillRegistry, harness.toolRegistry, {
                validateToolDefinitions: true,
                mcpRegistry: harness.mcpRegistry,
                validateMcpDefinitions: true,
            });
            if (check.valid) {
                console.log(`✓ ${wf.id} (${wf.stages.length} ${wf.stages.length === 1 ? "etapa" : "etapas"}) — válido`);
            }
            else {
                hasErrors = true;
                console.error(`✗ ${wf.id} — inválido:\n  - ${check.errors.join("\n  - ")}`);
            }
        }
        return hasErrors ? 1 : 0;
    }
    const resolvedAttachments = parsed.attachSpecs?.length
        ? await resolveRunAttachments(parsed.attachSpecs, effectiveCwd)
        : undefined;
    const inCI = !!process.env.CI && !["0", "false"].includes(process.env.CI);
    if (parsed.command === "tui") {
        await Promise.all([
            harness.workflowRegistry.discover(),
            harness.agentRegistry.discover(),
            harness.skillRegistry.discover(),
            harness.toolRegistry.discover(),
            harness.mcpRegistry.discover(),
        ]);
        if (parsed.headless || inCI || !process.stdout.isTTY || !process.stdin.isTTY) {
            printHelp();
            return 0;
        }
        const state = await runHarnessTui({
            engine: harness.engine,
            sessionStore: harness.sessionStore,
            runOptions: {
                workingDirectory: effectiveCwd,
                workflowId: effectiveWorkflowId,
                complexityOverride: effectiveComplexity,
                ...modelOptions,
                ...executionBudgetAndContext,
                initialArtifacts: effectiveInitialArtifacts,
                ...(resolvedAttachments ? { attachments: resolvedAttachments } : {}),
                fromStage: effectiveFromStage,
                includeOptionalStages: parsed.includeOptionalStages,
                skipOptionalStages: parsed.skipOptionalStages,
                projectContext: devxConfig.project_context ?? {},
                disableProjectContext: parsed.noProjectContext,
                autoApprove: parsed.autoApprove,
                worktreeFinalize: effectiveWorktreeFinalize,
                trackFileChanges: effectiveTrackChanges,
            },
            runtimeName: harness.runtime.name,
            sandboxKind: harness.sandbox.kind,
            availableWorkflows: harness.workflowRegistry.list().map((w) => ({
                id: w.id,
                name: w.name,
                complexities: w.routing?.complexities ?? [],
                priority: w.routing?.priority,
                keywords: w.routing?.keywords,
                stageCount: w.stages.length,
                stages: w.stages.map((s) => ({
                    id: s.id,
                    title: s.title,
                    gate: s.gate,
                    ...(s.optional ? { optional: true } : {}),
                })),
            })),
            availableAgentsCount: harness.agentRegistry.listAvailableIds().length,
            availableSkillsCount: harness.skillRegistry.listAvailableIds().length,
            availableModels: parsed.mock ? await runtime.listModels?.() : undefined,
            loadModels: parsed.mock
                ? undefined
                : async () => {
                    try {
                        const live = await runtime.listModels?.();
                        return live && live.length > 0 ? live : FALLBACK_COPILOT_MODELS;
                    }
                    catch {
                        return FALLBACK_COPILOT_MODELS;
                    }
                },
            onSaveDefaultModel: async (modelId, effort) => {
                const { config } = await saveUserDevxConfig({ default_model: modelId, default_reasoning_effort: effort ?? null });
                return { defaultModel: config.default_model, defaultReasoningEffort: config.default_reasoning_effort };
            },
            interactiveLoop: true,
        }).finally(() => runtime.stop?.());
        return state && state.status !== "completed" ? 1 : 0;
    }
    if (!effectiveTask) {
        console.error("Informe a tarefa. Consulte `devx --help`.");
        return 1;
    }
    const noForms = parsed.nonInteractive || parsed.autoApprove || !inputStream.isTTY || !outputStream.isTTY ||
        inCI;
    const useHeadless = parsed.headless || inCI || !process.stdout.isTTY || !process.stdin.isTTY;
    if (useHeadless) {
        if (resumeBanner) {
            console.log(resumeBanner);
        }
        const unsubscribe = harness.engine.subscribe((event) => {
            const indent = "callPath" in event && event.callPath ? "  ".repeat(Math.floor(event.callPath.split("/").length / 2)) : "";
            switch (event.type) {
                case "workflow.started": {
                    console.log(`[workflow] ${event.workflowName} (${event.workflowId}) | complexidade=${complexityLabels[event.complexity]}`);
                    const budgetSummary = formatBudgetLimit(event.budget);
                    if (budgetSummary) {
                        console.log(`[orçamento] limite de ${budgetSummary}`);
                    }
                    if (event.projectContextSources && event.projectContextSources.length > 0) {
                        console.log(`[contexto] ${event.projectContextSources.map((s) => `${s.relativePath} (${s.chars} chars${s.truncated ? ", truncado" : ""})`).join(", ")}`);
                    }
                    break;
                }
                case "stage.started": {
                    if (event.stageKind === "script") {
                        console.log(`${indent}[etapa] ${event.stageId} (script, tentativa=${event.attempt})`);
                    }
                    else if (event.stageKind === "workflow") {
                        console.log(`${indent}[etapa] ${event.stageId} (workflow=${event.childWorkflowId ?? event.agentId}, tentativa=${event.attempt})`);
                    }
                    else {
                        console.log(`${indent}[etapa] ${event.stageId} (agente=${event.agentId}, modelo=${event.model ?? "auto"}, effort=${event.reasoningEffort ?? "auto"}, tentativa=${event.attempt}, skills=[${event.requiredSkills.join(",")}])`);
                    }
                    break;
                }
                case "resource.loaded": {
                    const kindLabel = event.resource.kind === "agent"
                        ? "agente"
                        : event.resource.kind === "tool"
                            ? "tool"
                            : event.resource.kind === "mcp"
                                ? "mcp"
                                : "skill";
                    console.log(`${indent}  [sob demanda] ${kindLabel} "${event.resource.id}" (${triggerLabel(event.resource.trigger)})`);
                    break;
                }
                case "skill.invoked":
                    console.log(`${indent}  [skill] invocada "${event.skillName}" (${triggerLabel(event.trigger)})`);
                    break;
                case "artifact.saved":
                    console.log(`  [artefato] ${event.key}${event.relativePath ? ` -> ${event.relativePath}` : ""}${event.source === "preloaded" ? " (pré-carregado)" : ""}`);
                    break;
                case "permission.resolved":
                    console.log(`${indent}  [permissão] ${permissionCategoryLabel(event.record.category)}: ${event.record.target} -> ${permissionDecisionLabel(event.record.decision)}`);
                    break;
                case "runtime.warning":
                    console.warn(`${indent}  [aviso] ${event.message}`);
                    break;
                case "worktree.checkpoint":
                    console.log(`${indent}  [checkpoint] ${event.checkpoint.stageId} -> ${event.headCommit.slice(0, 8)} (${event.checkpoint.filesChanged} arq, +${event.checkpoint.insertions} -${event.checkpoint.deletions})`);
                    break;
                case "worktree.reverted":
                    console.log(`${indent}  [reversão] ${event.stageId} revertida para ${event.targetCommit.slice(0, 8)}${event.reason ? ` (${event.reason})` : ""}`);
                    break;
                case "worktree.finalized":
                    console.log(`[worktree] ${event.action === "apply" ? "aplicada" : event.action === "discard" ? "descartada" : "mantida"}${event.reason ? ` · ${sanitizeTerminalDiffText(event.reason)}` : ""}`);
                    break;
                case "stage.completed":
                    console.log(`${indent}[etapa:${event.result.stageId}] ${statusLabels[event.result.status]} (${event.result.durationMs}ms)`);
                    if (event.result.error)
                        console.error(event.result.error);
                    break;
                case "workflow.completed":
                    console.log(`[fim] workflow ${statusLabels[event.state.status]} (${event.state.runId})`);
                    if (event.state.stopReason) {
                        console.error(`[parada] ${sanitizeTerminalDiffText(event.state.stopReason)}`);
                        console.log(`[retomada] devx resume ${event.state.runId} · novas tentativas`);
                    }
                    if (event.state.usage && event.state.usage.calls > 0) {
                        console.log(`[uso] ${formatUsageDetails(event.state.usage)}`);
                    }
                    if (event.state.usage && event.state.budget?.previousUsage) {
                        console.log(`[uso acumulado] ${formatUsageDetails(budgetUsage(event.state.usage, event.state.budget))}`);
                    }
                    break;
            }
        });
        const approval = createApprovalPrompt();
        const state = await harness.engine.run({
            task: effectiveTask,
            workingDirectory: effectiveCwd,
            workflowId: effectiveWorkflowId,
            complexityOverride: effectiveComplexity,
            ...modelOptions,
            ...executionBudgetAndContext,
            initialArtifacts: effectiveInitialArtifacts,
            ...(resolvedAttachments ? { attachments: resolvedAttachments } : {}),
            fromStage: effectiveFromStage,
            includeOptionalStages: parsed.includeOptionalStages,
            skipOptionalStages: parsed.skipOptionalStages,
            projectContext: devxConfig.project_context ?? {},
            disableProjectContext: parsed.noProjectContext,
            resumedFromRunId,
            ...resumeContext,
            automaticResume,
            autoApprove: parsed.autoApprove,
            worktreeFinalize: effectiveWorktreeFinalize,
            trackFileChanges: effectiveTrackChanges,
            worktreeFinalizeHandler: parsed.nonInteractive || parsed.autoApprove || !inputStream.isTTY || !outputStream.isTTY
                ? undefined
                : approval.askWorktreeFinalize,
            approvalHandler: parsed.nonInteractive || parsed.autoApprove ? undefined : approval.ask,
            userInputHandler: parsed.nonInteractive || parsed.autoApprove ? undefined : approval.askUser,
            elicitationHandler: noForms ? undefined : approval.askElicitation,
            permissionHandler: parsed.nonInteractive || parsed.autoApprove || !inputStream.isTTY || !outputStream.isTTY ? undefined : approval.askPermission,
            shellAuthHandler: parsed.nonInteractive || parsed.autoApprove || !inputStream.isTTY || !outputStream.isTTY
                ? undefined
                : approval.askShellAuth,
        }).finally(() => {
            unsubscribe();
            approval.close();
        });
        return state?.status === "completed" ? 0 : 1;
    }
    const state = await runHarnessTui({
        engine: harness.engine,
        sessionStore: harness.sessionStore,
        runOptions: {
            task: effectiveTask,
            workingDirectory: effectiveCwd,
            workflowId: effectiveWorkflowId,
            complexityOverride: effectiveComplexity,
            ...modelOptions,
            ...executionBudgetAndContext,
            initialArtifacts: effectiveInitialArtifacts,
            ...(resolvedAttachments ? { attachments: resolvedAttachments } : {}),
            fromStage: effectiveFromStage,
            includeOptionalStages: parsed.includeOptionalStages,
            skipOptionalStages: parsed.skipOptionalStages,
            projectContext: devxConfig.project_context ?? {},
            disableProjectContext: parsed.noProjectContext,
            resumedFromRunId,
            ...resumeContext,
            automaticResume,
            autoApprove: parsed.autoApprove,
            worktreeFinalize: effectiveWorktreeFinalize,
            trackFileChanges: effectiveTrackChanges,
        },
        runtimeName: harness.runtime.name,
        sandboxKind: harness.sandbox.kind,
    });
    return state?.status === "completed" ? 0 : 1;
}
const isDirectExecution = Boolean(process.argv[1]) &&
    existsSync(process.argv[1]) &&
    realpathSync.native(process.argv[1]) === realpathSync.native(fileURLToPath(import.meta.url));
if (isDirectExecution) {
    runCli(process.argv.slice(2))
        .then((code) => {
        process.exitCode ??= code;
    })
        .catch((err) => {
        console.error(sanitizeTerminalDiffText(err instanceof Error ? err.message : String(err)));
        process.exitCode = 1;
    });
}
//# sourceMappingURL=cli.js.map