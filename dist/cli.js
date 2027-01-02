#!/usr/bin/env node
import { existsSync, realpathSync, statSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { createInterface } from "node:readline/promises";
import { stdin as inputStream, stdout as outputStream } from "node:process";
import { assertModelAllowedByGovernance, assertPermissionModeAllowedByGovernance, budgetUsage, createHarness, formatBudgetLimit, formatUsageDetails, getArrayEnumOptions, getDevxVersion, getGovernanceRedactPatterns, SecretFilter, getFieldEnumOptions, isModelAllowedByGovernance, isPermissionModeBlockedByGovernance, redactSecrets, resolveRunAttachments, validateElicitationResponse, AgentIdSchema, ArtifactKeySchema, ModelIdSchema, PermissionPolicyModeSchema, ReasoningEffortSchema, SandboxModeSchema, loadDevxConfig, resolveInfiniteSessionsConfig, resolveSandboxConfig, saveUserDevxConfig, permissionCategoryLabel, permissionDecisionLabel, WorkflowStore, SessionStore, DEFAULT_UI_PORT, LOCAL_PID_SPACE, LiveInboxReader, LiveRunReader, createDaemonLoginUrl, ensureDevxUiRunning, probeUiDaemon, probeUiDaemonDetailed, runDevxUiBackgroundServer, shouldAutoStartUi, startDevxUiServer, stopDevxUiDaemon, loadOrCreateUiToken, buildResumePlan, computeResumePoint, formatSessionListCli, formatSessionDetailCli, formatSessionStatsCli, runDoctor, formatDoctorReportCli, WorkflowIdSchema, RuntimeIdSchema, DEFAULT_RUNTIME_ID, createDefaultRuntimeRegistry, resolveFallbackModels, RecordReplayRuntime, migrateCassette, GitWorktreeSandbox, isWorktreeGone, findNestedBackup, sanitizeTerminalDiffText, SessionIdSchema, createExistingWorktreeContext, WorktreeFinalizeSchema, } from "./index.js";
import { statusLabels, complexityLabels, triggerLabel } from "./core/labels.js";
import { isHangupIgnored } from "./core/hangup.js";
import { startCliPromptAttention } from "./tui/attention.js";
export const CLI_EXIT_CODES = {
    OK: 0,
    ERROR: 1,
    BLOCKED: 2,
};
export function exitCodeForWorkflowStatus(status, options) {
    if (!status)
        return options?.emptyOk ? CLI_EXIT_CODES.OK : CLI_EXIT_CODES.ERROR;
    if (status === "completed")
        return CLI_EXIT_CODES.OK;
    if (status === "blocked")
        return CLI_EXIT_CODES.BLOCKED;
    return CLI_EXIT_CODES.ERROR;
}
const VALID_STATUS_FILTERS = new Set([
    "completed",
    "blocked",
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
        else if (token === "--runtime") {
            result.runtimeId = RuntimeIdSchema.parse(valueFor());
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
        else if (token === "--include-blocked") {
            result.includeBlocked = true;
        }
        else if (token === "--status") {
            const value = valueFor();
            if (!VALID_STATUS_FILTERS.has(value)) {
                throw new Error(`Valor inválido para --status: "${value}". Use completed, blocked, failed, aborted, running ou awaiting_approval.`);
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
        else if (token === "--feedback") {
            result.feedback = valueFor();
        }
        else if (token === "--new-run") {
            result.newRun = true;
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
        else if (token === "--include-nested") {
            result.includeNested = true;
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
        else if (token === "--port") {
            const port = parseNonNegativeIntFlag(token, valueFor(), 0);
            if (port > 65535)
                throw new Error(`Valor inválido para --port: "${port}". Use um número entre 0 e 65535.`);
            result.uiPort = port;
        }
        else if (token === "--no-open") {
            result.noOpen = true;
        }
        else if (token === "--foreground") {
            result.uiForeground = true;
        }
        else if (token === "--serve-background") {
            result.uiServeBackground = true;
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
    if (result.runtimeId && result.replayPath)
        throw new Error("Use apenas --runtime ou --replay.");
    if (result.mock && result.runtimeId) {
        throw new Error(`Conflito: --mock não pode ser combinado com --runtime ${result.runtimeId}.`);
    }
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
            for (const flag of ["--all", "--keep", "--older-than", "--include-blocked"])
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
    else if (command === "mcp") {
        if (!(action === "list" ? positionals.length <= 2 : ["login", "logout"].includes(action) && positionals.length === 3)) {
            throw new Error("Uso: devx mcp list | login <id> | logout <id>");
        }
    }
    else if (command === "models") {
        allowed.add("--mock");
        allowed.add("--runtime");
    }
    else if (command === "doctor") {
        if (result.workflowId && !WorkflowIdSchema.safeParse(result.workflowId).success)
            throw new Error("ID de workflow inválido.");
        if (flags.has("-w") && flags.has("--workflow"))
            throw new Error("Opção duplicada: --workflow.");
        if (positionals.length > 1)
            throw new Error("Uso: devx doctor [--workflow <id>] [--worktree] [--check-network] [--mock] [--runtime <id>] [--json]");
        for (const flag of ["--workflow", "-w", "--worktree", "--check-network", "--mock", "--runtime", "--json"])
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
        else if (action === "apply")
            allowed.add("--include-nested");
        else if (action === "discard") {
            allowed.add("--yes");
            allowed.add("-y");
        }
    }
    else if (command === "ui") {
        const uiAction = positionals[1];
        if (uiAction !== undefined && uiAction !== "stop" && uiAction !== "status") {
            throw new Error("Uso: devx ui [status | stop] [--port <n>] [--no-open] [--foreground]");
        }
        if (positionals.length > 2) {
            throw new Error("Uso: devx ui [status | stop] [--port <n>] [--no-open] [--foreground]");
        }
        allowed.delete("--cwd");
        if (!uiAction) {
            allowed.add("--port");
            allowed.add("--no-open");
            allowed.add("--foreground");
            allowed.add("--serve-background");
        }
    }
    else if (command === "list" || command === "validate" || command === "help") {
        if (positionals.length > 1)
            throw new Error(`Uso: devx ${command}`);
    }
    else {
        for (const flag of ["--workflow", "-w", "--complexity", "-c", "--model", "-m", "--effort", "-e",
            "--runtime", "--mock", "--headless", "--non-interactive", "--auto-approve", "-y", "--yes", "--artifact", "-a", "--attach", "--from-stage",
            "--run-optional", "--skip-optional", "--max-credits", "--max-calls",
            "--permissions", "--allow-all", "--sandbox", "--worktree", "--worktree-finalize", "--track-changes",
            "--no-project-context", "--record", "--replay"])
            allowed.add(flag);
        if (command === "resume" || (history && action === "resume")) {
            allowed.add("--feedback");
            allowed.add("--new-run");
        }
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
    if (first === "ui") {
        result.command = "ui";
        result.subArgs = positionals.slice(1);
        return result;
    }
    if (first === "list" || first === "validate" || first === "doctor" || first === "help") {
        result.command = first;
        return result;
    }
    if (first === "models" || first === "mcp") {
        result.command = first;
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
// Uma falha no encerramento não invalida o que o comando já fez.
async function stopRuntime(runtime, reportError = printError) {
    try {
        await runtime.stop?.();
    }
    catch (error) {
        reportError(`Aviso: falha ao encerrar o runtime: ${redactSecrets(error instanceof Error ? error.message : String(error))}`);
    }
}
function printHelp(cliName = "devx", version) {
    const header = version ? `${cliName} v${version}` : cliName;
    console.log(`${header} - Orquestrador CLI/TUI para desenvolvimento assistido por IA (Copilot SDK 2.0 + TOML)

Uso:
  ${cliName} [tui] [opções]                  Abre a TUI interativa (Ink + React)
  ${cliName} run "<tarefa>" [opções]         Executa uma tarefa na TUI (ou --headless)
  ${cliName} "<tarefa>" [opções]             Atalho para \`${cliName} run "<tarefa>"\`
  ${cliName} mcp list                        Lista servidores MCP configurados
  ${cliName} mcp login <id>                  Autentica um MCP HTTP pelo navegador
  ${cliName} mcp logout <id>                 Remove a credencial MCP local
  ${cliName} models [--mock]                 Lista modelos disponíveis na conta Copilot e config atual
  ${cliName} models set <modelo>             Salva o modelo padrão global em ~/.devx/config.toml
  ${cliName} models set <agente>=<modelo>    Define modelo global por agente (ex: planner=claude-opus-4.5)
  ${cliName} models effort [agente=]<nível>  Salva o nível de raciocínio global ou remove com auto
  ${cliName} models effort reset [agente]    Remove o nível de raciocínio global
  ${cliName} models reset [agente]           Remove o modelo global configurado
  ${cliName} workflow add <origem> [--force] Instala workflow globalmente em ~/.devx/ (Git ou pasta local)
  ${cliName} workflow list                   Lista workflows instalados e dependências com versão e origem
  ${cliName} workflow update [id]            Atualiza um workflow instalado (ou todos) e suas dependências
  ${cliName} workflow remove <id>            Remove um workflow instalado e limpa órfãos do store
  ${cliName} sessions                        Alias de history. Na TUI interativa, use Ctrl+L
  ${cliName} history [list] [opções]         Lista histórico de sessões (projeto atual ou --all)
  ${cliName} history show <runId> [--json]   Mostra passos, ferramentas, artefatos e gastos da sessão
  ${cliName} history stats [opções]          Exibe métricas consolidadas de gastos, modelos e sucesso
  ${cliName} history delete <runId>          Remove uma sessão específica do histórico
  ${cliName} history prune [opções]          Sem --keep ou --older-than, apaga todo o escopo
  ${cliName} history migrate [cassette.json...] [--dry-run] [--json]  Converte sessões (ou cassettes) de JSON para JSON Lines
  ${cliName} resume <runId> [opções]         Retoma a etapa pendente ou reexecuta com --from-stage
  ${cliName} worktree list [--all] [--json]  Lista worktrees isoladas gerenciadas pelo ${cliName}
  ${cliName} worktree diff <runId> [--json]  Exibe o diff acumulado da worktree de uma sessão
  ${cliName} worktree apply <runId> [--include-nested]  Aplica alterações da worktree no repositório original
  ${cliName} worktree discard <runId> [--yes] Descarta worktree e branch isolada de uma sessão
  ${cliName} list [--cwd <dir>]              Lista workflows, agentes, skills, ferramentas e servidores MCP
  ${cliName} validate [--cwd <dir>]          Valida workflows TOML e referências cruzadas
  ${cliName} doctor [-w <id>] [--worktree] [--mock] [--json] [--check-network]  Diagnóstico de ambiente, contexto, MCP e scripts
  ${cliName} ui [status|stop] [--port <n>] [--no-open] [--foreground]  Abre/gerencia a Torre de Controle web local (sobe em segundo plano automaticamente)

Opções:
  -w, --workflow <id>                  Workflow TOML explícito (padrão: roteamento adaptativo)
  -c, --complexity <nível>             Força complexidade: simple | standard | complex
  -e, --effort <nível>                 Raciocínio nesta execução (auto, low, medium, high, xhigh)
  -m, --model <modelo>                 Modelo explícito para a execução atual
      --cwd <dir>                      Diretório alvo do repositório
      --runtime <id>                   Runtime de execução (padrão: copilot; built-ins: copilot, mock)
      --mock                           Usa runtime mock determinístico (sem chamadas LLM)
      --non-interactive                Executa sem TUI e sem solicitar respostas humanas
      --headless                       Executa sem TUI (saída estruturada em texto)
  -y, --auto-approve                   Aprova etapas automaticamente (CI / scripts)
  -f, --force                          Sobrescreve origem ao instalar workflow com o mesmo ID
  -a, --artifact <chave>=<caminho>     Pré-carrega artefato existente (repetível; ex: -a spec=spec.md)
      --attach <especificação>         Anexa arquivo, diretório, imagem ou trecho (caminho[:inicio-fim]; repetível)
      --from-stage <etapa>             Inicia o workflow diretamente a partir desta etapa
      --new-run                        Retoma em uma nova execução, preservando a sessão original
      --feedback <texto>               Em \`${cliName} resume\`, entrega resposta/decisão de desbloqueio à etapa retomada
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
      --include-nested                 Em \`${cliName} worktree apply\`, inclui os arquivos de repositórios Git internos
                                       e guarda o .git de cada um fora do projeto
      --track-changes                  Rastreia alterações via API experimental do SDK (fora de --worktree)
      --no-project-context             Desativa o contexto automático em run, tui e resume
      --check-network                  No \`${cliName} doctor\`, testa conectividade HTTP dos MCPs remotos
      --all                            No histórico/métricas, inclui todos os projetos
  -n, --limit <n>                      Limita a quantidade de sessões listadas (padrão: 20)
      --days <n>                       Filtra sessões dos últimos N dias
      --status <status>                Filtra por status (completed, blocked, failed, aborted, running, awaiting_approval)
      --real-only                      Oculta execuções simuladas (--mock / --replay) na listagem
      --include-simulated              Inclui execuções simuladas nas métricas de gastos
      --keep <n> / --older-than <dias> Critérios de limpeza em \`${cliName} history prune\`
      --include-blocked                Em \`${cliName} history prune\`, também remove sessões bloqueadas
      --json                           Saída estruturada em JSON (histórico e doctor)
      --dry-run                        Em \`${cliName} history migrate\`, verifica a conversão sem gravar
      --port <n>                       Em \`${cliName} ui\`, porta local fixa em 127.0.0.1 (padrão: ${DEFAULT_UI_PORT})
      --no-open                        Em \`${cliName} ui\`, não abre o navegador automaticamente
      --foreground                     Em \`${cliName} ui\`, mantém o servidor no terminal atual até Ctrl+C
      --record <cassette.jsonl>        Grava eventos do Copilot SDK em JSON Lines para replay offline
      --replay <cassette.jsonl>        Reproduz uma gravação local (também aceita o formato .json antigo)
  -h, --help                           Exibe esta ajuda

Na TUI, Ctrl+P abre o seletor de modelo e esforço. Enter salva o padrão global.
Ctrl+K ou /mcp abre o gerenciador de servidores MCP (status, teste, login/logout, adicionar/remover).
Ctrl+Y ou /piloto [on|off] alterna o Piloto automático só nesta sessão.
Confirmações obrigatórias são mantidas. Ctrl+Y fica inativo na autenticação de shell.
Códigos de saída: 0 (concluído), 2 (bloqueado aguardando decisão/retomada), 1 (erro/abortado), 129/130/141/143 (sinais/pipe).
`);
}
// Texto de agentes, ferramentas, arquivos e workflows só chega ao terminal sem controles.
const printError = (text) => console.error(sanitizeTerminalDiffText(text));
/** Interrupções mais próximas que isto são o mesmo Ctrl+C, repassado por npm ou npx. */
const SAME_INTERRUPT_MS = 250;
/** Leitor que fechou a saída, como em `devx ... | head`. No Windows, também chega como EOF. */
const isClosedOutput = (error) => ["EPIPE", "EOF", "ERR_STREAM_DESTROYED"].includes(error.code ?? "");
/** Terminal que deixou de existir. O SIGHUP pode chegar só depois da primeira escrita que falha. */
const isClosedTerminal = (error, stream) => Boolean(stream.isTTY) && error.code === "EIO";
/**
 * Interrupção da execução headless: a primeira aborta o motor, que grava a sessão;
 * um Ctrl+C ou SIGTERM seguinte encerra o processo na hora. Um SIGHUP seguinte não muda nada:
 * o shell e o sistema podem enviar um cada ao fechar o terminal.
 */
function watchInterruptions() {
    const controller = new AbortController();
    let exitCode;
    let interruptedAt = 0;
    const abort = (code, reason) => {
        if (exitCode !== undefined) {
            if (Date.now() - interruptedAt >= SAME_INTERRUPT_MS)
                process.exit(code);
            return;
        }
        exitCode = code;
        interruptedAt = Date.now();
        printError(`\n[interrupção] ${reason}. Salvando a sessão; Ctrl+C de novo encerra na hora.`);
        controller.abort();
    };
    const interrupt = () => abort(130, "Ctrl+C");
    const terminate = () => abort(143, "SIGTERM");
    const hangup = () => {
        if (exitCode === undefined)
            abort(129, "Terminal fechado");
    };
    // Sem leitor, ninguém vê os pedidos nem o gasto: a execução para e pode ser retomada.
    const outputError = (error) => {
        if (isClosedTerminal(error, outputStream))
            hangup();
        else if (exitCode === undefined && isClosedOutput(error))
            abort(141, "Saída fechada pelo leitor");
    };
    outputStream.on("error", outputError);
    process.on("SIGINT", interrupt);
    process.on("SIGTERM", terminate);
    if (!isHangupIgnored())
        process.on("SIGHUP", hangup);
    return {
        signal: controller.signal,
        interrupt,
        exitCode: () => exitCode,
        dispose() {
            process.off("SIGINT", interrupt);
            process.off("SIGTERM", terminate);
            if (exitCode !== 129)
                process.off("SIGHUP", hangup);
            outputStream.off("error", outputError);
        },
    };
}
/** Fechada a TUI, scripts e sessões ainda encerram. Um novo sinal sai na hora, pelos tratadores de "exit". */
function exitOnNextSignal() {
    const interrupt = () => process.exit(130);
    const terminate = () => process.exit(143);
    const hangup = () => {
        if (process.exitCode !== 129)
            process.exit(129);
    };
    process.on("SIGINT", interrupt);
    process.on("SIGTERM", terminate);
    process.on("SIGHUP", hangup);
    return () => {
        if (isDirectExecution)
            return;
        process.off("SIGINT", interrupt);
        process.off("SIGTERM", terminate);
        process.off("SIGHUP", hangup);
    };
}
/** `onInterrupt` recebe o Ctrl+C digitado em um pedido, quando o terminal não gera SIGINT. */
export function createApprovalPrompt(onInterrupt, redact = (text) => text) {
    const print = (text) => console.log(sanitizeTerminalDiffText(redact(text)));
    const printError = (text) => console.error(sanitizeTerminalDiffText(redact(text)));
    let rl;
    const lineQueue = [];
    let eofReached = false;
    let waitingLine;
    function clearWaiting(value) {
        if (!waitingLine)
            return;
        const w = waitingLine;
        waitingLine = undefined;
        if (w.signal && w.onAbort)
            w.signal.removeEventListener("abort", w.onAbort);
        w.resolve(value);
    }
    function ensureRl() {
        if (rl || eofReached)
            return;
        rl = createInterface({ input: inputStream, output: outputStream });
        rl.on("line", (line) => {
            const trimmed = line.trim();
            if (waitingLine) {
                clearWaiting(trimmed);
            }
            else {
                lineQueue.push(trimmed);
            }
        });
        rl.on("close", () => {
            eofReached = true;
            rl = undefined;
            clearWaiting(undefined);
        });
        rl.on("SIGINT", () => {
            onInterrupt?.();
            rl?.close();
        });
    }
    async function read(prompt, signal) {
        if (signal?.aborted)
            return undefined;
        ensureRl();
        outputStream.write(sanitizeTerminalDiffText(redact(prompt)));
        if (lineQueue.length > 0) {
            return lineQueue.shift();
        }
        if (eofReached) {
            return undefined;
        }
        return new Promise((resolve) => {
            const onAbort = () => {
                if (waitingLine?.resolve === resolve) {
                    waitingLine = undefined;
                    outputStream.write("\n");
                    resolve(undefined);
                }
            };
            waitingLine = { resolve, signal, onAbort };
            signal?.addEventListener("abort", onAbort, { once: true });
        });
    }
    const withPromptAttention = async (fn) => {
        const stopAttention = startCliPromptAttention("Aguardando você", "devx", outputStream);
        try {
            return await fn();
        }
        finally {
            stopAttention();
        }
    };
    return {
        close: () => {
            clearWaiting(undefined);
            rl?.close();
            rl = undefined;
        },
        async ask(request, signal) {
            if (signal?.aborted)
                return { action: "abort" };
            return withPromptAttention(async () => {
                if (request.kind === "optional_stage") {
                    print(`\n=== Etapa opcional: ${request.stageTitle} ===`);
                    print(request.summary);
                    if (request.output)
                        print(request.output);
                    const answer = (await read("[e] Executar / [n] Executar com orientação / [s] Pular / [q] Abortar: ", signal))?.toLowerCase();
                    if (signal?.aborted)
                        return { action: "abort" };
                    if (answer === "e" || answer === "executar" || answer === "run" || answer === "a") {
                        return { action: "approve" };
                    }
                    if (answer === "n" || answer === "nota" || answer === "r") {
                        const feedback = await read("Orientação para a etapa: ", signal);
                        if (signal?.aborted)
                            return { action: "abort" };
                        if (feedback)
                            return { action: "approve", feedback };
                        return { action: "abort", feedback: "Execução encerrada na etapa opcional." };
                    }
                    if (answer === "s" || answer === "pular" || answer === "skip")
                        return { action: "skip" };
                    return { action: "abort", feedback: "Execução encerrada na etapa opcional." };
                }
                print(`\n=== Aprovação: ${request.stageTitle} ===`);
                print(request.summary);
                if (request.verdict) {
                    print(`Veredito: ${request.verdict.field}=${request.verdict.value} -> ${request.verdict.target}`);
                }
                if (request.diffSummary) {
                    print(`Diff da etapa: ${request.diffSummary.filesChanged} arquivo(s) (+${request.diffSummary.insertions} -${request.diffSummary.deletions})`);
                    if (request.cumulativeDiffSummary) {
                        print(`Diff acumulado: ${request.cumulativeDiffSummary.filesChanged} arquivo(s) (+${request.cumulativeDiffSummary.insertions} -${request.cumulativeDiffSummary.deletions})`);
                    }
                    if (request.diffSummary.statText) {
                        print(request.diffSummary.statText);
                    }
                }
                else if (request.changePreview) {
                    const src = request.changePreview.source === "sdk-experimental"
                        ? "SDK experimental"
                        : "Git sem preparação (alternativa)";
                    print(`Alterações (${src}): ${request.changePreview.statText}`);
                }
                print(request.output);
                const allowSkip = request.allowSkip !== false;
                const revertOpt = request.canRevertStage ? " / [x] Revisar e reverter etapa" : "";
                const promptText = allowSkip
                    ? `[a] Aprovar / [r] Revisar${revertOpt} / [s] Pular / [q] Abortar: `
                    : `[a] Aprovar / [r] Revisar${revertOpt} / [q] Abortar (aprovação obrigatória): `;
                while (true) {
                    const answer = (await read(promptText, signal))?.toLowerCase();
                    if (signal?.aborted)
                        return { action: "abort" };
                    if (answer === "a" || answer === "aprovar" || answer === "approve")
                        return { action: "approve" };
                    if (answer === "r" || answer === "revisar" || answer === "revise") {
                        const feedback = await read("Ajustes solicitados: ", signal);
                        if (signal?.aborted)
                            return { action: "abort" };
                        if (feedback !== undefined)
                            return { action: "revise", feedback };
                        return { action: "abort", feedback: "Execução encerrada sem aprovação." };
                    }
                    if (request.canRevertStage && (answer === "x" || answer === "reverter" || answer === "revert")) {
                        const feedback = await read("Ajustes após reverter a etapa: ", signal);
                        if (signal?.aborted)
                            return { action: "abort" };
                        if (feedback !== undefined)
                            return { action: "revise", feedback, revertChanges: true };
                        return { action: "abort", feedback: "Execução encerrada sem aprovação." };
                    }
                    if (answer === "s" || answer === "pular" || answer === "skip") {
                        if (allowSkip)
                            return { action: "skip" };
                        print("Esta etapa tem aprovação obrigatória (gate_allow_skip = false) e não pode ser pulada.");
                        continue;
                    }
                    return { action: "abort", feedback: "Execução encerrada sem aprovação." };
                }
            });
        },
        async askWorktreeFinalize(request) {
            return withPromptAttention(async () => {
                print(`\n=== Finalização da Worktree (${request.branch}) ===`);
                print(`Diff acumulado: ${request.diffSummary.filesChanged} arquivo(s), +${request.diffSummary.insertions} -${request.diffSummary.deletions}`);
                if (request.diffSummary.statText) {
                    print(request.diffSummary.statText);
                }
                if (request.lastApplyError?.reason) {
                    printError(`Não foi possível aplicar: ${request.lastApplyError.reason}`);
                    if (request.lastApplyError.conflicts?.length) {
                        printError(`Conflitos: ${request.lastApplyError.conflicts.join(", ")}`);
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
            });
        },
        async askUser(request, signal) {
            signal?.throwIfAborted();
            return withPromptAttention(() => askUser(request, signal));
        },
        async askElicitation(request, signal) {
            signal?.throwIfAborted();
            return withPromptAttention(async () => {
                print(`\n=== Formulário do agente: ${request.stageTitle} (${request.agentId}) ===`);
                print(request.message);
                print('(Digite "defer"/"adiar" para bloquear e responder depois, "decline" para recusar ou "cancel" para cancelar)');
                const requiredSet = new Set(request.requestedSchema.required ?? []);
                const content = {};
                for (const [key, field] of Object.entries(request.requestedSchema.properties)) {
                    const label = field.title || key;
                    const isRequired = requiredSet.has(key);
                    const enumOpts = getFieldEnumOptions(field);
                    const arrayOpts = getArrayEnumOptions(field);
                    if (enumOpts) {
                        print(`\n${label}${isRequired ? " *" : ""}${field.description ? ` — ${field.description}` : ""}:`);
                        enumOpts.forEach((opt, idx) => print(`  [${idx + 1}] ${opt.label} (${opt.value})`));
                    }
                    else if (arrayOpts) {
                        print(`\n${label}${isRequired ? " *" : ""}${field.description ? ` — ${field.description}` : ""} (separe por vírgula):`);
                        arrayOpts.forEach((opt, idx) => print(`  [${idx + 1}] ${opt.label} (${opt.value})`));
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
                        const raw = await read(promptLabel, signal);
                        signal?.throwIfAborted();
                        if (raw === undefined) {
                            throw new Error("Formulário interrompido por fim da entrada ou Ctrl+C.");
                        }
                        const lower = raw.toLowerCase();
                        if (lower === "defer" || lower === "adiar" || lower === "bloquear") {
                            return { action: "defer" };
                        }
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
                                print(result.error);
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
                            print('Resposta inválida. Informe "s" (sim) ou "n" (não).');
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
                                print(`O campo "${label}" é obrigatório.`);
                                continue;
                            }
                            const parsedNum = Number(raw.replace(",", "."));
                            if (!Number.isFinite(parsedNum) || (field.type === "integer" && !Number.isInteger(parsedNum))) {
                                print(`Valor inválido para "${label}". Informe um número${field.type === "integer" ? " inteiro" : ""}.`);
                                continue;
                            }
                            if (field.minimum !== undefined && parsedNum < field.minimum) {
                                print(`O valor deve ser >= ${field.minimum}.`);
                                continue;
                            }
                            if (field.maximum !== undefined && parsedNum > field.maximum) {
                                print(`O valor deve ser <= ${field.maximum}.`);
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
                            print(`Opção inválida. Informe um número de 1 a ${enumOpts.length} ou um dos valores listados.`);
                            continue;
                        }
                        if (field.type === "array" && arrayOpts) {
                            if (!raw) {
                                if (field.default) {
                                    content[key] = field.default;
                                    break;
                                }
                                print(`O campo "${label}" exige ao menos uma opção.`);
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
                                print("Uma ou mais opções são inválidas.");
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
                            print(`O campo obrigatório "${label}" não pode ficar vazio.`);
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
                    print(`Formulário inválido: ${validation.error}`);
                    return { action: "cancel" };
                }
                return {
                    action: "accept",
                    content: validation.action === "accept" ? validation.content : undefined,
                };
            });
        },
        async askPermission(request, signal) {
            signal?.throwIfAborted();
            return withPromptAttention(async () => {
                print(`\n=== Permissão (${permissionCategoryLabel(request.category)}): ${request.stageTitle} ===`);
                print(request.summary);
                for (const detail of request.details ?? []) {
                    print(`  ${detail}`);
                }
                const onceOnly = request.managedApprovalRequired || request.noSession;
                const promptText = onceOnly
                    ? "[a] Aprovar uma vez / [n] Negar / [q] Abortar: "
                    : `[a] Aprovar uma vez / [s] Sempre nesta sessão (${request.sessionRuleLabel}) / [n] Negar / [q] Abortar: `;
                while (true) {
                    const answer = (await read(promptText, signal))?.toLowerCase();
                    if (signal?.aborted)
                        return { action: "abort" };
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
            });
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
                clearWaiting(undefined);
                rl.removeAllListeners("close");
                rl.close();
                rl = undefined;
                eofReached = false;
            }
            return withPromptAttention(() => {
                print(`\n=== Autenticação de shell (${request.program}) ===`);
                print(`Comando: ${request.command}`);
                outputStream.write(`${sanitizeTerminalDiffText(redact(request.prompt))} ${request.inputKind === "confirm" ? "[s/n]" : "(entrada oculta)"}: `);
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
                                if (ch === "\u0003")
                                    onInterrupt?.();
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
            });
        },
    };
    async function askUser(request, signal) {
        print(`\n=== Pergunta do agente: ${request.stageTitle} (${request.agentId}) ===`);
        print(request.question);
        const choices = request.choices ?? [];
        if (choices.length > 0) {
            choices.forEach((choice, idx) => print(`  ${idx + 1}. ${choice}`));
        }
        print('(Digite "adiar" para pausar como bloqueado e responder depois)');
        while (true) {
            const promptLabel = choices.length > 0
                ? (request.allowFreeform
                    ? `Escolha (1-${choices.length}), digite sua resposta ou "adiar": `
                    : `Escolha uma opção (1-${choices.length}) ou "adiar": `)
                : 'Sua resposta (ou "adiar"): ';
            const raw = await read(promptLabel, signal);
            if (signal?.aborted || raw === undefined) {
                return { answer: "", wasFreeform: true, cancelled: true };
            }
            if (!raw)
                continue;
            const lower = raw.toLowerCase();
            if ((lower === "adiar" || lower === "defer" || lower === "bloquear") && !choices.includes(raw)) {
                return { answer: "", wasFreeform: false, deferred: true };
            }
            if (choices.length > 0 && /^\d+$/.test(raw)) {
                const idx = Number(raw) - 1;
                if (idx >= 0 && idx < choices.length) {
                    return { answer: choices[idx], wasFreeform: false };
                }
                if (!request.allowFreeform) {
                    print(`Opção inválida. Escolha entre 1 e ${choices.length}.`);
                    continue;
                }
            }
            if (choices.length > 0 && choices.includes(raw)) {
                return { answer: raw, wasFreeform: false };
            }
            if (!request.allowFreeform && choices.length > 0) {
                print(`Resposta livre não permitida. Escolha entre 1 e ${choices.length}.`);
                continue;
            }
            return { answer: raw, wasFreeform: true };
        }
    }
}
export async function runCli(argv, extensions) {
    const cliName = extensions?.cliName?.trim() || "devx";
    const secrets = new SecretFilter([], getGovernanceRedactPatterns(extensions?.governance));
    try {
        return await executeCli(argv, cliName, secrets, extensions);
    }
    catch (err) {
        const safe = secrets.sanitizeError(err);
        if (safe instanceof Error && cliName !== "devx" && /\bdevx /.test(safe.message)) {
            safe.message = safe.message.replace(/(?<![.\w-])devx /g, () => cliName + " ");
        }
        throw safe;
    }
}
async function executeCli(argv, cliName, secrets, extensions) {
    if (argv[0] === "__ui-worker") {
        const { runUiSupervisedWorker } = await import("./ui/worker.js");
        return runUiSupervisedWorker({ governance: extensions?.governance });
    }
    const print = (text) => console.log(sanitizeTerminalDiffText(secrets.redact(text)));
    const printWarning = (text) => console.warn(sanitizeTerminalDiffText(secrets.redact(text)));
    const printError = (text) => console.error(sanitizeTerminalDiffText(secrets.redact(text)));
    const printJson = (data) => console.log(JSON.stringify(secrets.payload(data), null, 2));
    const cliVersion = extensions?.version?.trim() || getDevxVersion();
    const governance = extensions?.governance;
    const harnessExtensionOptions = {
        ...(extensions?.extraWorkflowDirs ? { extraWorkflowDirs: extensions.extraWorkflowDirs } : {}),
        ...(extensions?.extraAgentDirs ? { extraAgentDirs: extensions.extraAgentDirs } : {}),
        ...(extensions?.extraSkillDirs ? { extraSkillDirs: extensions.extraSkillDirs } : {}),
        ...(extensions?.extraToolDirs ? { extraToolDirs: extensions.extraToolDirs } : {}),
        ...(extensions?.observers ? { observers: extensions.observers } : {}),
        ...(governance ? { governance } : {}),
        ...(extensions?.integrations ? { integrations: extensions.integrations } : {}),
    };
    const parsed = parseCliArgs(argv);
    if (parsed.command === "help") {
        printHelp(cliName, extensions?.version?.trim());
        return 0;
    }
    if (parsed.command === "ui") {
        const uiAction = parsed.subArgs?.[0];
        const redactPatterns = getGovernanceRedactPatterns(governance);
        if (uiAction === "stop") {
            const res = await stopDevxUiDaemon();
            if (res.status === "stopped") {
                print(`✓ Torre de Controle ${cliName} encerrada (porta ${res.port}).`);
                return 0;
            }
            if (res.status === "not_running") {
                print(`Torre de Controle ${cliName} não estava em execução.`);
                return 0;
            }
            printError(res.error ?? `Falha ao encerrar a Torre de Controle ${cliName}.`);
            return 1;
        }
        if (uiAction === "status") {
            const probe = await probeUiDaemonDetailed();
            if (probe.status === "live") {
                print(`✓ Torre de Controle ${cliName} ativa em ${probe.url} (PID ${probe.state.pid}${probe.appVersion ? `, v${probe.appVersion}` : ""})`);
                return 0;
            }
            if (probe.status === "none") {
                print(`Torre de Controle ${cliName} inativa. Ela sobe automaticamente ao rodar \`${cliName}\` ou com \`${cliName} ui\`.`);
                return 0;
            }
            printError(`Torre de Controle ${cliName} em estado inconsistente: ${probe.detail}`);
            return 1;
        }
        if (parsed.uiServeBackground) {
            const uiHomeDir = process.env.DEVX_UI_HOME_DIR?.trim() || undefined;
            const uiAppVersion = process.env.DEVX_UI_APP_VERSION?.trim() || cliVersion;
            const blockAutopilotFromEnv = process.env.DEVX_UI_BLOCK_AUTOPILOT === "1";
            const effectiveDaemonGovernance = blockAutopilotFromEnv
                ? {
                    ...(governance ?? {}),
                    blockedPermissionModes: Array.from(new Set([...(governance?.blockedPermissionModes ?? []), "approve-all"])),
                }
                : governance;
            let releaseWait;
            const done = new Promise((resolve) => { releaseWait = resolve; });
            const handle = await runDevxUiBackgroundServer({
                port: parsed.uiPort,
                homeDir: uiHomeDir,
                appVersion: uiAppVersion,
                extraRedactPatterns: redactPatterns,
                ...(effectiveDaemonGovernance ? { governance: effectiveDaemonGovernance } : {}),
                onShutdown: () => releaseWait(),
            });
            if (!handle)
                return 0;
            let closing = false;
            const shutdown = () => {
                if (closing)
                    return;
                closing = true;
                process.off("SIGINT", shutdown);
                process.off("SIGTERM", shutdown);
                void handle.close().finally(releaseWait);
            };
            process.on("SIGINT", shutdown);
            process.on("SIGTERM", shutdown);
            await done;
            process.off("SIGINT", shutdown);
            process.off("SIGTERM", shutdown);
            return 0;
        }
        if (parsed.uiForeground) {
            const token = await loadOrCreateUiToken();
            const uiServer = await startDevxUiServer({
                port: parsed.uiPort,
                token,
                appVersion: cliVersion,
                ...(governance ? { governance } : {}),
                sessionStore: new SessionStore({ extraRedactPatterns: redactPatterns }),
            });
            print(`Torre de Controle ${cliName} ativa em ${uiServer.url}`);
            print("Pressione Ctrl+C para encerrar.");
            if (!parsed.noOpen) {
                try {
                    await (await import("open")).default(uiServer.createLoginUrl());
                }
                catch {
                    printWarning(`Não foi possível abrir o navegador automaticamente. Acesse ${uiServer.url}.`);
                }
            }
            await new Promise((resolve) => {
                let closing = false;
                const shutdown = () => {
                    if (closing)
                        return;
                    closing = true;
                    process.off("SIGINT", shutdown);
                    process.off("SIGTERM", shutdown);
                    void uiServer.close().finally(resolve);
                };
                process.on("SIGINT", shutdown);
                process.on("SIGTERM", shutdown);
            });
            return 0;
        }
        // Padrão: garante o servidor em segundo plano (sem prender o terminal) e abre no navegador com código descartável de 60s.
        const live = await ensureDevxUiRunning({
            port: parsed.uiPort,
            appVersion: cliVersion,
            ...(governance ? { governance } : {}),
            waitForReady: true,
        });
        if (!live) {
            printError("Não foi possível iniciar a Torre de Controle em segundo plano. Tente `devx ui --foreground`.");
            return 1;
        }
        print(`✓ Torre de Controle ${cliName} ativa em ${live.url} (em segundo plano; use \`${cliName} ui stop\` para encerrar)`);
        if (!parsed.noOpen) {
            const login = await createDaemonLoginUrl();
            try {
                await (await import("open")).default(login?.loginUrl ?? live.url);
            }
            catch {
                printWarning(`Não foi possível abrir o navegador automaticamente. Acesse ${live.url}.`);
            }
        }
        return 0;
    }
    // Handle global workflow store subcommands BEFORE loading project config/runtime
    // so a broken project .devx/config.toml never blocks managing global workflows.
    if (parsed.command === "workflow") {
        const sub = parsed.subArgs ?? [];
        const action = sub[0];
        const store = new WorkflowStore({ governance });
        if (action === "add") {
            if (sub.length !== 2 || !sub[1]?.trim()) {
                printError(`Uso: ${cliName} workflow add <origem> [--force]`);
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
            print(`✓ Workflow "${installed.id}" (v${installed.version}) instalado em ${installed.storePath}`);
            print(`  Origem: ${installed.source}${refSuffix}`);
            const depEntries = Object.entries(installed.dependencies);
            if (depEntries.length > 0) {
                print(`  Dependências: ${depEntries.map(([k, v]) => `${k} -> ${v}`).join(", ")}`);
            }
            if (installed.requiredMcpServers.length > 0) {
                print(`  Servidores MCP requeridos: ${installed.requiredMcpServers.join(", ")} (configure em ~/.devx/config.toml ou .devx/config.toml)`);
            }
            return 0;
        }
        if (action === "list") {
            if (sub.length !== 1) {
                printError(`Uso: ${cliName} workflow list`);
                return 1;
            }
            const entries = await store.list();
            const roots = entries.filter((e) => e.isRoot);
            const transitives = entries.filter((e) => !e.isRoot);
            const flags = (e) => (e.missing ? " [AUSENTE OU ADULTERADO NO STORE]" : "") +
                (e.builtinConflict ? ` [IGNORADO: "${e.builtinConflict}" é um workflow embutido]` : "");
            print(`Workflows instalados em ${store.devxHomeDir}:`);
            if (roots.length === 0) {
                print(`  (nenhum workflow instalado — use \`${cliName} workflow add <origem>\`)`);
            }
            else {
                for (const item of roots) {
                    const rev = item.commit ? item.commit.slice(0, 12) : item.sourceKind;
                    const status = flags(item);
                    print(`  - ${item.id} (v${item.version}) · ${item.source}${item.ref ? `#${item.ref}` : ""} [${rev}]${status}`);
                    const depKeys = Object.entries(item.deps);
                    if (depKeys.length > 0) {
                        print(`      deps: ${depKeys.map(([k, v]) => `${k} -> ${v}`).join(", ")}`);
                    }
                }
            }
            if (transitives.length > 0) {
                print("\nDependências transitivas no store:");
                for (const dep of transitives) {
                    const status = flags(dep);
                    print(`  - ${dep.nodeKey} (v${dep.version}) · ${dep.source}${status}`);
                }
            }
            return 0;
        }
        if (action === "update") {
            if (sub.length > 2) {
                printError(`Uso: ${cliName} workflow update [id]`);
                return 1;
            }
            const targetId = sub[1]?.trim();
            if (targetId !== undefined && !WorkflowIdSchema.safeParse(targetId).success) {
                printError(`ID de workflow inválido: "${targetId}".`);
                return 1;
            }
            const updated = await store.update(targetId);
            const skipped = targetId ? [] : (await store.list()).filter((item) => item.isRoot && item.builtinConflict);
            for (const item of skipped) {
                print(`! ${item.id} não foi atualizado: "${item.builtinConflict}" agora é um workflow embutido. Remova com \`${cliName} workflow remove ${item.id}\`.`);
            }
            if (updated.length === 0) {
                if (skipped.length)
                    return 0;
                print("Nenhum workflow instalado para atualizar.");
                return 0;
            }
            for (const item of updated) {
                const rev = item.commit ? item.commit.slice(0, 12) : item.sourceKind;
                print(`✓ ${item.id} (v${item.version}) atualizado [${rev}] (${item.nodeKey})`);
            }
            return 0;
        }
        if (action === "remove") {
            if (sub.length !== 2 || !sub[1]?.trim() || !WorkflowIdSchema.safeParse(sub[1].trim()).success) {
                printError(`Uso: ${cliName} workflow remove <id>`);
                return 1;
            }
            const res = await store.remove(sub[1].trim());
            print(`✓ Workflow "${res.removedId}" removido dos workflows ativos.`);
            if (res.stillReferencedBy.length > 0) {
                print(`  Nota: mantido no store porque ainda é dependência de: ${res.stillReferencedBy.join(", ")}.`);
            }
            else if (res.prunedStoreDirs.length > 0) {
                print(`  Store limpo: ${res.prunedStoreDirs.join(", ")}`);
            }
            return 0;
        }
        printError(`Uso: ${cliName} workflow <add <origem> | list | update [id] | remove <id>>`);
        return 1;
    }
    // Handle global session history commands BEFORE loading project config/runtime
    // so a broken project .devx/config.toml never blocks inspecting history or metrics.
    if (parsed.command === "history") {
        const sub = parsed.subArgs ?? [];
        const action = sub[0] ?? "list";
        const sessionStore = new SessionStore({ extraRedactPatterns: governance?.extraRedactPatterns });
        const scopeLabel = parsed.all ? "todos os projetos" : parsed.cwd;
        if (action === "list") {
            if (sub.length > 1) {
                printError(`Uso: ${cliName} history [list] [--all] [--limit <n>] [--status <status>] [--workflow <id>] [--days <n>] [--real-only] [--json]`);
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
                printJson(sessions);
            }
            else {
                print(formatSessionListCli(sessions, { scopeLabel, showProject: parsed.all }));
            }
            return 0;
        }
        if (action === "show") {
            if (sub.length !== 2 || !sub[1]?.trim()) {
                printError(`Uso: ${cliName} history show <runId> [--json]`);
                return 1;
            }
            const session = await sessionStore.get(sub[1].trim());
            if (!session) {
                printError(`Sessão "${sub[1].trim()}" não encontrada no histórico.`);
                return 1;
            }
            if (parsed.json) {
                printJson(session);
            }
            else {
                print(formatSessionDetailCli(session));
            }
            return 0;
        }
        if (action === "stats") {
            if (sub.length > 1) {
                printError(`Uso: ${cliName} history stats [--all] [--days <n>] [--workflow <id>] [--include-simulated] [--json]`);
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
                printJson(stats);
            }
            else {
                print(formatSessionStatsCli(stats, scopeLabel));
            }
            return 0;
        }
        if (action === "delete" || action === "remove" || action === "rm") {
            if (sub.length !== 2 || !sub[1]?.trim()) {
                printError(`Uso: ${cliName} history delete <runId>`);
                return 1;
            }
            const removed = await sessionStore.delete(sub[1].trim());
            if (parsed.json) {
                printJson({ deleted: removed });
            }
            else {
                print(`✓ Sessão "${removed.runId}" removida do histórico.`);
            }
            return 0;
        }
        if (action === "prune" || action === "clear") {
            if (sub.length > 1) {
                printError(`Uso: ${cliName} history prune [--keep <n>] [--older-than <dias>] [--include-blocked] [--all]`);
                return 1;
            }
            const res = await sessionStore.prune({
                workingDirectory: parsed.cwd,
                all: parsed.all,
                keep: parsed.keep,
                olderThanDays: parsed.olderThanDays,
                includeBlocked: parsed.includeBlocked,
            });
            if (parsed.json) {
                printJson({
                    removed: res.removed.map((r) => r.runId),
                    keptWorktrees: res.keptWorktrees.map((r) => r.runId),
                    keptBlocked: res.keptBlocked.map((r) => r.runId),
                    remaining: res.remaining,
                });
            }
            else {
                print(`✓ ${res.removed.length} ${res.removed.length === 1 ? "sessão removida" : "sessões removidas"} (${scopeLabel}). Restam ${res.remaining} no histórico.`);
                if (res.keptWorktrees.length) {
                    print(`${res.keptWorktrees.length} ${res.keptWorktrees.length === 1 ? "sessão mantida" : "sessões mantidas"} por ainda ter worktree ou alterações na branch: ${res.keptWorktrees.map((r) => r.runId).join(", ")}. Execute \`${cliName} worktree apply <runId>\` ou \`${cliName} worktree discard <runId>\`.`);
                }
                if (res.keptBlocked.length) {
                    print(`${res.keptBlocked.length} ${res.keptBlocked.length === 1 ? "sessão bloqueada mantida" : "sessões bloqueadas mantidas"} aguardando desbloqueio: ${res.keptBlocked.map((r) => r.runId).join(", ")}. Use \`--include-blocked\` ou \`${cliName} history delete <runId>\` para remover.`);
                }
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
                printJson({ dryRun: Boolean(parsed.dryRun), migrated, failed, ...(report?.conflicts ? { conflicts: report.conflicts } : {}) });
            }
            else {
                const noun = files.length ? "cassette(s)" : "sessão(ões)";
                if (!files.length && !migrated.length && !failed.length)
                    print("Nenhuma sessão em JSON para converter.");
                else
                    print(parsed.dryRun
                        ? `Conversão verificada: ${migrated.length} ${noun}. Nenhum arquivo foi alterado.`
                        : `✓ Conversão concluída: ${migrated.length} ${noun}. O conteúdo gravado foi conferido com o original.`);
                if (files.length)
                    for (const target of migrated)
                        print(`  ${target}`);
                for (const item of report?.conflicts ?? []) {
                    print(`! ${item.file}: difere da cópia que vale para a sessão e ${item.keptAs ? `foi preservado como ${item.keptAs}` : "será preservado com outro nome"}.`);
                }
                for (const item of failed) {
                    printError(`✗ ${item.file}: ${item.reason} Arquivo mantido.`);
                }
            }
            return failed.length ? 1 : 0;
        }
        printError(`Uso: ${cliName} history <list | show <runId> | stats | delete <runId> | prune | migrate | resume <runId>>`);
        return 1;
    }
    if (parsed.command === "worktree") {
        const sub = parsed.subArgs ?? [];
        const action = sub[0] ?? "list";
        const sessionStore = new SessionStore({ extraRedactPatterns: governance?.extraRedactPatterns });
        if (action === "list") {
            const sessions = await sessionStore.list({
                workingDirectory: parsed.cwd,
                all: parsed.all,
            });
            const withWorktree = sessions.filter((s) => Boolean(s.worktree));
            if (parsed.json) {
                printJson(withWorktree);
                return 0;
            }
            const statusMap = {
                active: "ativa",
                applied: "aplicada",
                kept: "mantida",
                discarded: "descartada",
            };
            print(`Worktrees gerenciadas pelo ${cliName} (${parsed.all ? "todos os projetos" : parsed.cwd}):`);
            if (withWorktree.length === 0) {
                print("  (nenhuma worktree registrada)");
                return 0;
            }
            for (const s of withWorktree) {
                const wt = s.worktree;
                print(`  • ${s.runId}  ${wt.branch}  [${statusMap[wt.status] ?? wt.status}]  ${wt.worktreePath}`);
            }
            return 0;
        }
        const targetId = sub[1]?.trim();
        if (sub.length !== 2 || !SessionIdSchema.safeParse(targetId).success || !targetId || !["diff", "apply", "discard"].includes(action)) {
            printError(`Uso: ${cliName} worktree <list [--all] [--json] | diff <runId> | apply <runId> [--include-nested] | discard <runId> [-y]>`);
            return 1;
        }
        const session = await sessionStore.get(targetId);
        if (!session) {
            printError(`Sessão "${targetId}" não encontrada no histórico.`);
            return 1;
        }
        if (!session.worktree?.enabled) {
            printError(`A sessão "${targetId}" não foi executada com --worktree.`);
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
            if (["active", "kept"].includes(latest.worktree.status)) {
                // As retomadas continuam na mesma worktree, e só a sessão que a encerra registra isso.
                const others = (await sessionStore.list({ all: true })).filter(item => item.runId !== latest.runId &&
                    item.worktree?.worktreePath === latest.worktree.worktreePath);
                if (await isWorktreeGone(latest.worktree)) {
                    const closedBy = others.find(item => item.worktree.status === "applied") ??
                        others.find(item => item.worktree.status === "discarded");
                    if (closedBy) {
                        const status = closedBy.worktree.status;
                        const message = `A worktree da sessão "${targetId}" já foi ${status === "applied" ? "aplicada" : "descartada"} pela sessão "${closedBy.runId}".`;
                        if (action === "diff" || (action === "apply" && status === "discarded")) {
                            printError(message);
                            return 1;
                        }
                        latest.worktree.status = status;
                        await sessionStore.save(latest);
                        print(action === "discard" && status === "applied" ? `${message} Não há o que descartar.` : message);
                        return 0;
                    }
                }
                else if (action !== "diff") {
                    // Descartar pela sessão antiga apagaria o trabalho da mais recente.
                    const newer = others.find(item => ["active", "kept"].includes(item.worktree.status) &&
                        Date.parse(item.startedAt) > Date.parse(latest.startedAt));
                    if (newer) {
                        printError(`A sessão "${newer.runId}" retomou esta worktree e tem as alterações mais recentes. Execute \`${cliName} worktree ${action} ${newer.runId}\`.`);
                        return 1;
                    }
                }
            }
            if (action === "diff") {
                if (latest.worktree.status === "applied" || latest.worktree.status === "discarded") {
                    printError(`A worktree da sessão "${targetId}" já foi ${latest.worktree.status === "applied" ? "aplicada" : "descartada"} e não possui mais pasta no disco.`);
                    return 1;
                }
                const diff = await wtSandbox.getCumulativeDiff(wtCtx);
                if (parsed.json) {
                    printJson(diff);
                    return 0;
                }
                print(`Worktree ${latest.worktree.branch} (${latest.runId}):`);
                print(`  Arquivos alterados: ${diff.filesChanged} (+${diff.insertions} -${diff.deletions})`);
                if (diff.statText)
                    print(`\n${diff.statText}`);
                if (diff.patch)
                    print(`\n${diff.patch}`);
                return 0;
            }
            if (action === "apply") {
                if (latest.worktree.status === "applied") {
                    print(`A worktree da sessão "${targetId}" já foi aplicada anteriormente.`);
                    return 0;
                }
                if (latest.worktree.status === "discarded") {
                    printError(`A worktree da sessão "${targetId}" já foi descartada.`);
                    return 1;
                }
                const res = await wtSandbox.applyToOriginal(wtCtx, { includeNested: parsed.includeNested });
                if (!res.applied) {
                    if (wtCtx.worktree.headCommit !== latest.worktree.headCommit) {
                        latest.worktree = wtCtx.worktree;
                        await sessionStore.save(latest);
                    }
                    printError(res.reason ?? "Não foi possível aplicar a worktree no repositório original.");
                    if (res.conflicts?.length) {
                        printError(`Arquivos em conflito: ${res.conflicts.join(", ")}`);
                    }
                    return 1;
                }
                latest.worktree = wtCtx.worktree;
                await sessionStore.save(latest);
                print(`✓ Alterações da worktree "${latest.worktree.branch}" aplicadas em ${latest.worktree.originalRoot}.`);
                if (res.nestedBackup) {
                    print(`O histórico dos repositórios internos está em ${res.nestedBackup}. ` +
                        "Para voltar a usá-lo, mova cada pasta .git para o mesmo caminho no projeto.");
                }
                return 0;
            }
            if (action === "discard") {
                if (latest.worktree.status === "discarded") {
                    print(`A worktree da sessão "${targetId}" já foi descartada.`);
                    return 0;
                }
                if (latest.worktree.status === "applied") {
                    printError("Esta worktree já foi aplicada.");
                    return 1;
                }
                if (!parsed.autoApprove) {
                    if (!inputStream.isTTY || !outputStream.isTTY) {
                        printError("Confirmação necessária para descartar worktree em modo não-interativo. Informe --yes ou -y.");
                        return 1;
                    }
                    const rl = createInterface({ input: inputStream, output: outputStream });
                    let interrupted = false;
                    rl.on("SIGINT", () => {
                        interrupted = true;
                        rl.close();
                    });
                    // Ctrl+D e Ctrl+C fecham a leitura sem resposta.
                    const closed = new Promise((resolve) => rl.once("close", () => resolve("")));
                    try {
                        const question = rl.question(`Descartar worktree e branch "${sanitizeTerminalDiffText(latest.worktree.branch)}"? [s/N]: `);
                        const answer = (await Promise.race([question.catch(() => ""), closed])).trim().toLowerCase();
                        if (interrupted) {
                            print("\nDescarte cancelado.");
                            return 130;
                        }
                        if (answer !== "s" && answer !== "sim" && answer !== "y" && answer !== "yes") {
                            print("Descarte cancelado.");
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
                print(`✓ Worktree e branch "${latest.worktree.branch}" descartadas.`);
                const backup = await findNestedBackup(latest.worktree);
                if (backup)
                    print(`Uma aplicação interrompida deixou o histórico de repositórios internos em ${backup}. Apague a pasta se não precisar dele.`);
                return 0;
            }
            return 1;
        });
    }
    if (parsed.command === "mcp") {
        const { mcpCommand } = await import("./runtime/mcp-oauth.js");
        const { mcpRegistry } = createHarness({ workingDirectory: parsed.cwd, mock: true, ...harnessExtensionOptions });
        await mcpCommand(mcpRegistry, parsed.subArgs ?? []);
        return 0;
    }
    // Handle preflight diagnostics BEFORE loading project config so broken config.toml is diagnosed cleanly.
    if (parsed.command === "doctor") {
        const doctorRegistry = createDefaultRuntimeRegistry();
        const doctorRuntimeId = parsed.mock ? "mock" : (parsed.runtimeId ?? DEFAULT_RUNTIME_ID);
        const doctorRuntime = doctorRegistry.create(doctorRuntimeId, { mockDelayMs: 0 });
        const doctorHarness = createHarness({
            workingDirectory: parsed.cwd,
            runtime: doctorRuntime,
            ...harnessExtensionOptions,
        });
        const report = await runDoctor({
            cliName,
            version: extensions?.version?.trim() || undefined,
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
            mock: parsed.mock || doctorRuntimeId === "mock",
            worktree: parsed.worktree,
            checkNetwork: parsed.checkNetwork,
        });
        if (parsed.json) {
            printJson(report);
        }
        else {
            print(formatDoctorReportCli(report));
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
    let describeResume;
    if (parsed.command === "resume") {
        const targetId = parsed.resumeTarget?.trim();
        if (!targetId || (parsed.subArgs && parsed.subArgs.length > 1)) {
            printError(`Uso: ${cliName} resume <runId> [--from-stage <etapa>] [opções]`);
            return 1;
        }
        const sessionStore = new SessionStore({ extraRedactPatterns: governance?.extraRedactPatterns });
        const session = await sessionStore.get(targetId);
        if (!session) {
            printError(`Sessão "${targetId}" não encontrada no histórico.`);
            return 1;
        }
        const plan = await buildResumePlan(session, {
            fromStage: parsed.fromStage,
            workingDirectory: parsed.explicitCwd ? parsed.cwd : undefined,
            overrideKeys: Object.keys(parsed.initialArtifacts ?? {}),
            feedback: parsed.feedback,
            newRun: parsed.newRun || (parsed.workflowId !== undefined && parsed.workflowId !== session.workflowId),
        });
        if (!statSync(plan.workingDirectory, { throwIfNoEntry: false })?.isDirectory()) {
            printError(`Diretório do projeto da sessão não encontrado: "${plan.workingDirectory}". Informe --cwd <dir> se o repositório foi movido.`);
            return 1;
        }
        if (session.attachments?.length) {
            print("[retomada] Anexos anteriores não são reenviados. Apenas os novos --attach serão usados.");
        }
        effectiveCwd = plan.workingDirectory;
        effectiveTask = plan.task;
        effectiveWorkflowId = parsed.workflowId ?? plan.workflowId;
        effectiveComplexity = parsed.complexity ?? plan.complexityOverride;
        effectiveFromStage = plan.fromStage;
        automaticResume = plan.automaticResume;
        if (effectiveWorkflowId === plan.workflowId) {
            resumeContext = {
                continueRunId: plan.continueRunId,
                continueArtifactsDir: plan.continueArtifactsDir,
                initialStageStatuses: plan.initialStageStatuses,
                initialStageDecisions: plan.initialStageDecisions,
                initialUserInputs: plan.initialUserInputs,
                initialFeedback: plan.initialFeedback,
                initialPendingReviews: plan.initialPendingReviews,
                initialForEachCheckpoints: plan.initialForEachCheckpoints,
                initialUsageKeys: plan.initialUsageKeys,
                initialReusableSessions: plan.initialReusableSessions,
                resumeBlockedStageId: plan.resumeBlockedStageId,
                resumeBlockedCallPath: plan.resumeBlockedCallPath,
                resumeBlockedItemId: plan.resumeBlockedItemId,
            };
            resumedFromRunId = plan.resumedFromRunId;
        }
        else {
            resumeContext = plan.initialFeedback ? { initialFeedback: plan.initialFeedback } : {};
            resumedFromRunId = plan.sourceRunId;
        }
        effectiveInitialArtifacts = {
            ...plan.initialArtifacts,
            ...(parsed.initialArtifacts ?? {}),
        };
        resumedWorktree = plan.worktree;
        describeResume = async (engine) => {
            const artifacts = await engine.usableResumeArtifacts(session, plan, effectiveWorkflowId);
            const artNote = artifacts.length > 0
                ? ` | artefatos=${artifacts.map((a) => `${a.key}(${a.source === "disk" ? "disco" : "histórico"})`).join(", ")}`
                : "";
            const wtNote = plan.worktree ? ` | worktree=${plan.worktree.branch}` : "";
            return `[retomada] sessão ${plan.sourceRunId} → etapa "${plan.fromStage}"${artNote}${wtNote}`;
        };
    }
    const loadedConfig = await loadDevxConfig(effectiveCwd);
    const devxConfig = loadedConfig.config;
    for (const name of devxConfig.permissions?.secret_env ?? [])
        secrets.add(process.env[name]);
    const runtimeRegistry = createDefaultRuntimeRegistry();
    const effectiveRuntimeId = parsed.mock
        ? "mock"
        : (parsed.runtimeId ?? devxConfig.runtime ?? DEFAULT_RUNTIME_ID);
    const explicitPermissionMode = parsed.permissionsMode ??
        (parsed.allowAll ? "approve-all" : undefined) ??
        devxConfig.permissions?.mode;
    assertPermissionModeAllowedByGovernance(governance, explicitPermissionMode, "CLI/config");
    const isSimulatedCliRun = effectiveRuntimeId === "mock" || Boolean(parsed.replayPath);
    const simulatedDefaultMode = isSimulatedCliRun && !isPermissionModeBlockedByGovernance(governance, "approve-all")
        ? "approve-all"
        : "ask";
    const effectivePermissions = explicitPermissionMode || devxConfig.permissions || !isSimulatedCliRun
        ? {
            ...(devxConfig.permissions ?? {}),
            mode: explicitPermissionMode ?? simulatedDefaultMode,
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
    let runtime = parsed.replayPath
        ? new RecordReplayRuntime({
            mode: "replay",
            cassettePath: parsed.replayPath,
        })
        : runtimeRegistry.create(effectiveRuntimeId, {
            mockDelayMs: parsed.headless ? 0 : 30,
        });
    if (parsed.recordPath) {
        if (/\.json$/i.test(parsed.recordPath)) {
            printError("Aviso: --record grava JSON Lines. Prefira a extensão .jsonl.");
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
                printError(`Uso: ${cliName} models effort [agente=]<auto|low|medium|high|xhigh> ou reset [agente]`);
                return 1;
            }
            const effort = parsedLevel.data ?? null;
            const saved = await saveUserDevxConfig(agent
                ? { agent_efforts: { [agent]: effort } }
                : { default_reasoning_effort: effort });
            print(`✓ Esforço ${agent ?? "padrão"}: ${effort ?? "padrão global removido"} em ${saved.filePath}`);
            return 0;
        }
        if (action === "set") {
            const arg = sub[1]?.trim();
            if (!arg || sub.length !== 2) {
                printError(`Uso: ${cliName} models set <modelo> ou ${cliName} models set <agente>=<modelo>`);
                return 1;
            }
            if (arg.includes("=")) {
                const [agentId, modelId, extra] = arg.split("=");
                if (extra !== undefined || !agentId || !modelId || !AgentIdSchema.safeParse(agentId.trim()).success || !ModelIdSchema.safeParse(modelId).success) {
                    printError(`Formato inválido. Exemplo: ${cliName} models set planner=claude-opus-4.5`);
                    return 1;
                }
                if (modelId.trim() !== "auto") {
                    assertModelAllowedByGovernance(governance, modelId.trim(), `models set ${agentId.trim()}`);
                }
                const saved = await saveUserDevxConfig({
                    agent_models: { [agentId.trim()]: modelId.trim() === "auto" ? null : modelId.trim() },
                });
                print(`✓ Modelo global do agente "${agentId.trim()}" salvo como "${modelId.trim()}" em ${saved.filePath}`);
                return 0;
            }
            if (!ModelIdSchema.safeParse(arg).success) {
                printError("ID de modelo inválido.");
                return 1;
            }
            if (arg !== "auto") {
                assertModelAllowedByGovernance(governance, arg.trim(), "models set");
            }
            const saved = await saveUserDevxConfig({
                default_model: arg === "auto" ? null : arg.trim(),
            });
            print(arg === "auto"
                ? `✓ Modelo padrão global removido de ${saved.filePath}`
                : `✓ Modelo padrão global salvo como "${arg.trim()}" em ${saved.filePath}`);
            return 0;
        }
        if (action === "reset") {
            const targetAgent = sub[1]?.trim();
            if (sub.length > 2 || (sub.length === 2 && !AgentIdSchema.safeParse(targetAgent).success)) {
                printError(`Uso: ${cliName} models reset [agente]`);
                return 1;
            }
            if (targetAgent) {
                const saved = await saveUserDevxConfig({
                    agent_models: { [targetAgent]: null },
                });
                print(`✓ Modelo global do agente "${targetAgent}" removido em ${saved.filePath}`);
                return 0;
            }
            const saved = await saveUserDevxConfig({ default_model: null });
            print(`✓ Modelo padrão global removido de ${saved.filePath}`);
            return 0;
        }
        if (action !== undefined) {
            printError(`Uso: ${cliName} models [set <modelo> | effort [agente=]<nível> | reset [agente]]`);
            return 1;
        }
        let models = [];
        let fromFallback = false;
        try {
            models = (await runtime.listModels?.()) ?? [];
        }
        catch (err) {
            fromFallback = true;
            models = resolveFallbackModels(runtime);
            const reason = err instanceof Error ? err.message : String(err);
            printError(`Aviso: não foi possível consultar listModels() no runtime ${runtime.name} (${reason}).`);
            printError("Exibindo lista de referência local:\n");
        }
        finally {
            await stopRuntime(runtime, printError);
        }
        if (governance?.allowedModels) {
            models = models.filter((m) => isModelAllowedByGovernance(governance, m.id));
        }
        print(`Modelos disponíveis (${fromFallback ? "referência local" : runtime.name}${governance?.allowedModels ? " · filtrado por governança" : ""}):`);
        for (const m of models) {
            const isDefault = devxConfig.default_model === m.id;
            const marker = isDefault ? "★ " : "  ";
            const vendor = m.vendor ? ` [${m.vendor}]` : "";
            const reasoning = m.supportsReasoningEffort || m.supportedReasoningEfforts?.length
                ? ` · raciocínio: ${m.supportedReasoningEfforts?.join(", ") || "níveis não informados"}` +
                    (m.defaultReasoningEffort ? ` (padrão: ${m.defaultReasoningEffort})` : "")
                : " · raciocínio: n/a";
            print(`${marker}${m.id.padEnd(26)} ${m.name}${vendor}${reasoning}`);
        }
        print(`\nModelo padrão atual: ${devxConfig.default_model ?? "auto (padrão do agente / Copilot)"}`);
        print(`Esforço padrão atual: ${devxConfig.default_reasoning_effort ?? "auto"}`);
        for (const [agent, effort] of Object.entries(devxConfig.agent_efforts)) {
            print(`  - Esforço de ${agent}: ${effort}`);
        }
        const agentEntries = Object.entries(devxConfig.agent_models);
        if (agentEntries.length > 0) {
            print("Modelos por agente (~/.devx/config.toml):");
            for (const [agentId, modelId] of agentEntries) {
                print(`  - ${agentId}: ${modelId}`);
            }
        }
        print(`\nDicas: use \`${cliName} models set <id>\`, \`${cliName} models set planner=<id>\`, \`${cliName} --model <id>\` ou \`[Ctrl+P]\` na TUI.`);
        return 0;
    }
    const useWorktree = Boolean(resumedWorktree?.enabled || parsed.worktree);
    if (parsed.worktreeFinalize && !useWorktree) {
        throw new Error("Use --worktree-finalize com --worktree ou ao retomar uma worktree ativa.");
    }
    if (useWorktree && parsed.trackChanges) {
        printWarning("[aviso] --track-changes combinado com --worktree: --worktree já fornece diffs determinísticos via Git.");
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
        ...harnessExtensionOptions,
    });
    if (parsed.command === "list") {
        await Promise.all([
            harness.workflowRegistry.discover(),
            harness.agentRegistry.discover(),
            harness.skillRegistry.discover(),
            harness.toolRegistry.discover(),
            harness.mcpRegistry.discover(),
        ]);
        print("Workflows (TOML):");
        for (const entry of harness.workflowRegistry.listEntries()) {
            const wf = entry.workflow;
            const routeLabel = wf.routing && wf.routing.complexities.length > 0
                ? `complexidades: ${wf.routing.complexities.map((c) => complexityLabels[c]).join(", ")}`
                : "manual";
            const sourceLabel = entry.sourceKind === "installed" ? ` · instalado v${wf.version}` : "";
            print(`  - ${wf.id}: ${wf.name} [${routeLabel}${sourceLabel}] (${wf.stages.length} ${wf.stages.length === 1 ? "etapa" : "etapas"})`);
        }
        print("\nAgentes base (sob demanda, nenhum arquivo lido):");
        print(`  ${harness.agentRegistry.listAvailableIds().join(", ")}`);
        print("\nSkills base (sob demanda, nenhum conteúdo lido):");
        print(`  ${harness.skillRegistry.listAvailableIds().join(", ")}`);
        for (const error of harness.toolRegistry.getDiscoveryErrors())
            printWarning(error);
        const toolIds = harness.toolRegistry.listAvailableIds();
        print("\nTools base (sob demanda, nenhum arquivo lido):");
        print(`  ${toolIds.length > 0 ? toolIds.join(", ") : "(nenhuma)"}`);
        for (const error of harness.mcpRegistry.getDiscoveryErrors())
            printWarning(error);
        const mcpIds = harness.mcpRegistry.listAvailableIds();
        print("\nServidores MCP (config.toml):");
        print(`  ${mcpIds.length > 0 ? mcpIds.join(", ") : "(nenhum)"}`);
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
            printError(error);
        let hasErrors = discoveryErrors.length > 0;
        for (const wf of harness.workflowRegistry.list()) {
            const check = await harness.workflowRegistry.validateReferences(wf, harness.agentRegistry, harness.skillRegistry, harness.toolRegistry, {
                validateToolDefinitions: true,
                mcpRegistry: harness.mcpRegistry,
                validateMcpDefinitions: true,
            });
            if (check.valid) {
                print(`✓ ${wf.id} (${wf.stages.length} ${wf.stages.length === 1 ? "etapa" : "etapas"}) — válido`);
            }
            else {
                hasErrors = true;
                printError(`✗ ${wf.id} — inválido:\n  - ${check.errors.join("\n  - ")}`);
            }
        }
        return hasErrors ? 1 : 0;
    }
    const resolvedAttachments = parsed.attachSpecs?.length
        ? await resolveRunAttachments(parsed.attachSpecs, effectiveCwd)
        : undefined;
    const inCI = !!process.env.CI && !["0", "false"].includes(process.env.CI);
    const interactiveTty = Boolean(process.stdout.isTTY && process.stdin.isTTY) && !parsed.headless;
    const autoStartUi = shouldAutoStartUi({
        mock: parsed.mock || effectiveRuntimeId === "mock",
        replay: Boolean(parsed.replayPath),
        nonInteractive: parsed.nonInteractive,
        interactive: interactiveTty,
        inCI,
    });
    if (autoStartUi) {
        void ensureDevxUiRunning({
            appVersion: cliVersion,
            ...(governance ? { governance } : {}),
            waitForReady: false,
        }).catch(() => { });
    }
    const openUiInBrowser = async () => {
        const live = await ensureDevxUiRunning({
            appVersion: cliVersion,
            ...(governance ? { governance } : {}),
            waitForReady: true,
        }).catch(() => undefined);
        if (!live)
            return undefined;
        const login = await createDaemonLoginUrl().catch(() => undefined);
        await (await import("open")).default(login?.loginUrl ?? live.url).catch(() => { });
        return live.url;
    };
    const resolveActiveUiStatus = async () => {
        const live = await probeUiDaemon().catch(() => undefined);
        const liveReader = new LiveRunReader({ pruneStale: false });
        const [activeRuns, inboxItems] = await Promise.all([
            liveReader.listActive().catch(() => []),
            live?.token
                ? new LiveInboxReader({ liveDir: liveReader.liveDir, authToken: live.token }).listActive().catch(() => [])
                : Promise.resolve([]),
        ]);
        const localRunIds = new Set();
        const remoteRunIds = new Set();
        const waitingRunIds = new Set();
        for (const run of activeRuns) {
            const isSelf = run.pid === process.pid && (!run.pidSpace || run.pidSpace === LOCAL_PID_SPACE);
            if (isSelf) {
                localRunIds.add(run.runId);
                continue;
            }
            remoteRunIds.add(run.runId);
            if (run.pendingHuman || run.status === "blocked") {
                waitingRunIds.add(run.runId);
            }
        }
        for (const item of inboxItems) {
            const isSelfItem = localRunIds.has(item.runId) || (item.pid === process.pid && !remoteRunIds.has(item.runId));
            if (!isSelfItem) {
                waitingRunIds.add(item.runId);
            }
        }
        if (!live && waitingRunIds.size === 0)
            return undefined;
        const pendingSignature = Array.from(waitingRunIds).sort().join(",");
        return {
            ...(live?.url ? { url: live.url } : {}),
            pendingCount: waitingRunIds.size,
            ...(pendingSignature ? { pendingSignature } : {}),
        };
    };
    if (parsed.command === "tui") {
        await Promise.all([
            harness.workflowRegistry.discover(),
            harness.agentRegistry.discover(),
            harness.skillRegistry.discover(),
            harness.toolRegistry.discover(),
            harness.mcpRegistry.discover(),
        ]);
        if (parsed.headless || inCI || !process.stdout.isTTY || !process.stdin.isTTY) {
            printHelp(cliName, extensions?.version?.trim());
            return 0;
        }
        const filterAllowedModels = (list) => list && governance?.allowedModels ? list.filter((m) => isModelAllowedByGovernance(governance, m.id)) : list;
        const state = await (await import("./tui/run-tui.js")).runHarnessTui({
            engine: harness.engine,
            sessionStore: harness.sessionStore,
            mcpRegistry: harness.mcpRegistry,
            cliName,
            appVersion: cliVersion,
            onUnmount: exitOnNextSignal,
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
                enableWebInbox: !parsed.nonInteractive && !parsed.autoApprove && interactiveTty,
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
            availableMcpCount: harness.mcpRegistry.listAvailableIds().length,
            availableModels: effectiveRuntimeId === "mock" ? filterAllowedModels(await runtime.listModels?.()) : undefined,
            loadModels: effectiveRuntimeId === "mock"
                ? undefined
                : async () => {
                    try {
                        const live = await runtime.listModels?.();
                        return filterAllowedModels(live && live.length > 0 ? live : resolveFallbackModels(runtime)) ?? [];
                    }
                    catch {
                        return filterAllowedModels(resolveFallbackModels(runtime)) ?? [];
                    }
                },
            onSaveDefaultModel: async (modelId, effort) => {
                if (modelId)
                    assertModelAllowedByGovernance(governance, modelId, "TUI Ctrl+P");
                const { config } = await saveUserDevxConfig({ default_model: modelId, default_reasoning_effort: effort ?? null });
                return { defaultModel: config.default_model, defaultReasoningEffort: config.default_reasoning_effort };
            },
            onOpenUi: openUiInBrowser,
            resolveUiStatus: resolveActiveUiStatus,
            interactiveLoop: true,
        }).finally(() => stopRuntime(runtime, printError));
        return exitCodeForWorkflowStatus(state?.status, { emptyOk: true });
    }
    if (!effectiveTask) {
        printError(`Informe a tarefa. Consulte \`${cliName} --help\`.`);
        return 1;
    }
    const noForms = parsed.nonInteractive || parsed.autoApprove || !inputStream.isTTY || !outputStream.isTTY ||
        inCI;
    const useHeadless = parsed.headless || inCI || !process.stdout.isTTY || !process.stdin.isTTY;
    if (useHeadless) {
        if (describeResume) {
            print(await describeResume(harness.engine));
        }
        const interruption = watchInterruptions();
        let startedRunId;
        const unsubscribe = harness.engine.subscribe((event) => {
            const indent = "callPath" in event && event.callPath ? "  ".repeat(Math.floor(event.callPath.split("/").length / 2)) : "";
            switch (event.type) {
                case "workflow.started": {
                    startedRunId = event.runId;
                    print(`[workflow] ${event.workflowName} (${event.workflowId}) | complexidade=${complexityLabels[event.complexity]}`);
                    const budgetSummary = formatBudgetLimit(event.budget);
                    if (budgetSummary) {
                        print(`[orçamento] limite de ${budgetSummary}`);
                    }
                    if (event.projectContextSources && event.projectContextSources.length > 0) {
                        print(`[contexto] ${event.projectContextSources.map((s) => `${s.relativePath} (${s.chars} chars${s.truncated ? ", truncado" : ""})`).join(", ")}`);
                    }
                    break;
                }
                case "stage.started": {
                    if (event.stageKind === "script") {
                        print(`${indent}[etapa] ${event.stageId} (script, tentativa=${event.attempt})`);
                    }
                    else if (event.stageKind === "workflow") {
                        print(`${indent}[etapa] ${event.stageId} (workflow=${event.childWorkflowId ?? event.agentId}, tentativa=${event.attempt})`);
                    }
                    else {
                        print(`${indent}[etapa] ${event.stageId} (agente=${event.agentId}, modelo=${event.model ?? "auto"}, effort=${event.reasoningEffort ?? "auto"}, tentativa=${event.attempt}, skills=[${event.requiredSkills.join(",")}])`);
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
                    print(`${indent}  [sob demanda] ${kindLabel} "${event.resource.id}" (${triggerLabel(event.resource.trigger)})`);
                    break;
                }
                case "skill.invoked":
                    print(`${indent}  [skill] invocada "${event.skillName}" (${triggerLabel(event.trigger)})`);
                    break;
                case "artifact.saved":
                    print(`  [artefato] ${event.key}${event.relativePath ? ` -> ${event.relativePath}` : ""}${event.source === "preloaded" ? " (pré-carregado)" : ""}`);
                    break;
                case "permission.resolved":
                    print(`${indent}  [permissão] ${permissionCategoryLabel(event.record.category)}: ${event.record.target} -> ${permissionDecisionLabel(event.record.decision)}`);
                    break;
                case "runtime.warning":
                    printWarning(`${indent}  [aviso] ${event.message}`);
                    break;
                case "worktree.checkpoint":
                    print(`${indent}  [checkpoint] ${event.checkpoint.stageId} -> ${event.headCommit.slice(0, 8)} (${event.checkpoint.filesChanged} arq, +${event.checkpoint.insertions} -${event.checkpoint.deletions})`);
                    break;
                case "worktree.reverted":
                    print(`${indent}  [reversão] ${event.stageId} revertida para ${event.targetCommit.slice(0, 8)}${event.reason ? ` (${event.reason})` : ""}`);
                    break;
                case "worktree.finalized":
                    print(`[worktree] ${event.action === "apply" ? "aplicada" : event.action === "discard" ? "descartada" : "mantida"}${event.reason ? ` · ${event.reason}` : ""}`);
                    break;
                case "stage.completed":
                    print(`${indent}[etapa:${event.result.stageId}] ${statusLabels[event.result.status]} (${event.result.durationMs}ms)`);
                    if (event.result.error)
                        printError(event.result.error);
                    break;
                case "workflow.completed":
                    print(`[fim] workflow ${statusLabels[event.state.status]} (${event.state.runId})`);
                    if (event.state.status === "blocked") {
                        const reason = event.state.blocker?.reason ?? event.state.stopReason ?? "Aguardando desbloqueio.";
                        printError(`[bloqueado] ${reason}`);
                        if (event.state.blocker?.actionRequired) {
                            print(`[desbloqueio] ${event.state.blocker.actionRequired}`);
                        }
                        if (event.state.blocker?.diagnosticPaths?.length) {
                            print(`[diagnóstico] ${event.state.blocker.diagnosticPaths.join(", ")}`);
                        }
                        if (!interruption.signal.aborted) {
                            print(`[retomada] ${cliName} resume ${event.state.runId} --feedback "<decisão>"`);
                        }
                    }
                    else if (event.state.stopReason) {
                        printError(`[parada] ${event.state.stopReason}`);
                        if (!interruption.signal.aborted)
                            print(`[retomada] ${cliName} resume ${event.state.runId} · novas tentativas`);
                    }
                    if (event.state.usage && event.state.usage.calls > 0) {
                        print(`[uso] ${formatUsageDetails(event.state.usage)}`);
                    }
                    if (event.state.usage && event.state.budget?.previousUsage) {
                        print(`[uso acumulado] ${formatUsageDetails(budgetUsage(event.state.usage, event.state.budget))}`);
                    }
                    break;
            }
        });
        const approval = createApprovalPrompt(interruption.interrupt, secrets.redact);
        interruption.signal.addEventListener("abort", approval.close, { once: true });
        const state = await harness.engine.run({
            signal: interruption.signal,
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
            enableWebInbox: !parsed.nonInteractive && !parsed.autoApprove && interactiveTty,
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
        }).catch((error) => {
            if (!interruption.signal.aborted)
                throw error;
            if (error !== interruption.signal.reason)
                printError(error instanceof Error ? error.message : String(error));
            return undefined;
        }).finally(() => {
            unsubscribe();
            approval.close();
            interruption.dispose();
        });
        const interrupted = interruption.exitCode();
        if (interrupted !== undefined && state?.status !== "completed") {
            // stderr: o Ctrl+C também encerra quem lê stdout, como em `devx run ... | tee`.
            if (startedRunId) {
                const session = await harness.sessionStore?.get(startedRunId).catch(() => undefined);
                // Interrompida na finalização, a sessão não tem etapa a retomar: só falta decidir a worktree.
                const onlyWorktree = session?.worktree?.status === "active" && !computeResumePoint(session);
                printError(onlyWorktree
                    ? `[worktree] etapas concluídas · ${cliName} worktree apply ${startedRunId} · ${cliName} worktree discard ${startedRunId}`
                    : `[retomada] ${cliName} resume ${startedRunId} · novas tentativas`);
            }
            return interrupted;
        }
        return exitCodeForWorkflowStatus(state?.status);
    }
    const state = await (await import("./tui/run-tui.js")).runHarnessTui({
        engine: harness.engine,
        sessionStore: harness.sessionStore,
        mcpRegistry: harness.mcpRegistry,
        cliName,
        appVersion: cliVersion,
        onOpenUi: openUiInBrowser,
        resolveUiStatus: resolveActiveUiStatus,
        onUnmount: exitOnNextSignal,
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
            enableWebInbox: !parsed.nonInteractive && !parsed.autoApprove && interactiveTty,
            worktreeFinalize: effectiveWorktreeFinalize,
            trackFileChanges: effectiveTrackChanges,
        },
        runtimeName: harness.runtime.name,
        sandboxKind: harness.sandbox.kind,
    });
    return exitCodeForWorkflowStatus(state?.status);
}
const isDirectExecution = Boolean(process.argv[1]) &&
    existsSync(process.argv[1]) &&
    realpathSync.native(process.argv[1]) === realpathSync.native(fileURLToPath(import.meta.url));
if (isDirectExecution) {
    for (const stream of [process.stdout, process.stderr]) {
        stream.on("error", (error) => {
            if (!isClosedTerminal(error, stream)) {
                if (!isClosedOutput(error))
                    throw error;
            }
            else if (stream === process.stdout) {
                // Sem terminal de controle, como sob setsid, o sistema não envia o sinal, e a TUI ficaria aberta.
                process.emit("SIGHUP", "SIGHUP");
            }
        });
    }
    // Também falha ao sair do modo de leitura tecla a tecla, antes que qualquer escrita falhe.
    if (inputStream.isTTY) {
        inputStream.on("error", (error) => {
            if (!isClosedTerminal(error, inputStream))
                throw error;
            process.emit("SIGHUP", "SIGHUP");
        });
    }
    if (isHangupIgnored())
        process.on("SIGHUP", () => { });
    runCli(process.argv.slice(2))
        .then((code) => {
        process.exitCode ??= code;
    })
        .catch((err) => {
        printError(err instanceof Error ? err.message : String(err));
        process.exitCode ??= 1;
    });
}
//# sourceMappingURL=cli.js.map