import type {
  AgentDefinition,
  LoadedSkill,
  McpServerDefinition,
  ReasoningEffort,
  ToolDefinition,
} from "../core/schemas.js";
import type { RuntimePermissionHandler } from "../core/permissions.js";
import type { ScriptExecutor } from "../core/script-executor.js";
import type { LoadedProjectContext } from "../core/project-context.js";
import type { RuntimeSkillProvider } from "../core/skill-registry.js";
import type {
  AskUserMode,
  ChangePreviewSummary,
  ElicitationResponse,
  ElicitationSchema,
  HarnessEvent,
  InfiniteSessionsConfig,
  PermissionPolicyConfig,
  RunAttachment,
  RuntimeSandboxConfig,
  SessionReuseMode,
  ShellAuthResponse,
  UserInputRecord,
  UserInputResponse,
} from "../core/types.js";
import type { SandboxContext } from "../sandbox/sandbox.js";

export interface RuntimeUserInputRequest {
  question: string;
  choices?: string[];
  allowFreeform: boolean;
  requestId?: string;
  signal?: AbortSignal;
}

export type RuntimeUserInputCallback = (
  request: RuntimeUserInputRequest,
) => Promise<UserInputResponse & { record?: UserInputRecord }>;

export interface RuntimeElicitationRequest {
  message: string;
  requestedSchema?: ElicitationSchema;
  mode?: "form" | "url";
  elicitationSource?: string;
  url?: string;
  requestId?: string;
  signal?: AbortSignal;
}

export type RuntimeElicitationCallback = (
  request: RuntimeElicitationRequest,
) => Promise<ElicitationResponse & { record?: UserInputRecord }>;

export interface RuntimeShellAuthRequest {
  requestId: string;
  program: string;
  prompt: string;
  inputKind: "secret" | "text" | "confirm";
  command: string;
  cwd: string;
  signal?: AbortSignal;
}

export type RuntimeShellAuthCallback = (
  request: RuntimeShellAuthRequest,
) => Promise<ShellAuthResponse>;

export interface StageVerdictSpec {
  field: string;
  values: string[];
  defaultValue: string;
}

export interface StageRunRequest {
  workflowId: string;
  stageId: string;
  attempt: number;
  /** Root workflow for matching pre-composition recordings. */
  rootWorkflowId?: string;
  /** Deterministic call path inside a sub-workflow (e.g. "test#1/verify-and-test/test#1"). */
  callPath?: string;
  prompt: string;
  /** Seções de captura usadas para simular a estrutura da resposta sem executar um agente. */
  captureSections?: readonly string[];
  /** Marcadores do chamador apenas para respostas simuladas padrão. */
  mockParentVerdicts?: readonly string[];
  /** Quando definido, o roteamento é decidido pelo veredito no engine (sem falhar por STATUS: FAIL no runtime). */
  verdictSpec?: StageVerdictSpec;
  /** Habilita a tool nativa `ask_user` do Copilot SDK para esta etapa. */
  askUser?: boolean;
  /** Modo de `ask_user`: `"legacy"` (padrão) ou `"elicitation"` (formulário estruturado). */
  askUserMode?: AskUserMode;
  /** Callback acionado quando o agente invoca `ask_user` no modo legacy. */
  onUserInputRequest?: RuntimeUserInputCallback;
  /** Callback acionado quando o agente invoca `ask_user` no modo `elicitation`. */
  onElicitationRequest?: RuntimeElicitationCallback;
  /** Anexos nativos (file, directory, selection, blob) enviados na mensagem inicial da etapa. */
  attachments?: RunAttachment[];
  /** Callback acionado quando um comando de shell exige autenticação (sudo/ssh/git). */
  onShellAuthenticationRequest?: RuntimeShellAuthCallback;
  /** Handler de permissões do runtime construído a partir da política unificada (nunca sobrepõe readOnlyStrict). */
  permissionHandler?: RuntimePermissionHandler;
  /** Política de permissões efetiva da execução (fallback quando permissionHandler não for fornecido). */
  permissionPolicy?: PermissionPolicyConfig;
  extraRedactPatterns?: readonly RegExp[];
  isAutopilotEnabled?: () => boolean;
  /** Configuração opcional de sandbox nativo do SDK (`off`, `auto`, `required`). */
  sandboxConfig?: RuntimeSandboxConfig;
  /** True quando há handler interativo real (permissão/shell-auth) que pode aguardar resposta humana. */
  interactiveHumanWait?: boolean;
  /** Teto opcional de espera humana acumulada (ms) antes de encerrar `ask_user`. */
  userInputTimeoutMs?: number;
  /** Quando true (branches paralelos), restringe estritamente a ferramentas builtin de leitura e nega mutações por padrão. */
  readOnlyStrict?: boolean;
  /** Permite perguntas declaradas em etapas read_only; branches continuam sem interação. */
  readOnlyAllowAskUser?: boolean;
  /** Chave única desta execução de etapa para entrega de steering imediato no meio do turno. */
  steeringKey?: string;
  /** Limite máximo de turnos de ferramentas para o agente principal nesta etapa. */
  maxToolTurns?: number;
  /** Configuração opcional de compactação/sessões infinitas (enviada ao SDK somente quando definida). */
  infiniteSessions?: InfiniteSessionsConfig;
  /** Quando definido, tenta retomar a sessão anterior do SDK (fallback para sessão nova se falhar antes do envio). */
  resumeSessionId?: string;
  /** Ativa rastreamento experimental de alterações de arquivos do SDK 2.0.14 (`filesystem.trackFileChanges`). */
  trackFileChanges?: boolean;
  agent: AgentDefinition;
  subagents: AgentDefinition[];
  /**
   * Skills eagerly loaded on demand for this stage (stage.skills + agent.default_skills).
   */
  requiredSkills: LoadedSkill[];
  /**
   * Optional invocation names announced by the scoped SkillProvider. Load events retain folder IDs.
   */
  optionalSkillIds: string[];
  /**
   * Scoped lazy skill provider containing only this stage's allowed skills.
   */
  skillProvider: RuntimeSkillProvider;
  customTools?: ToolDefinition[];
  /**
   * Optional per-tool scriptRoot overrides (e.g. when a tool comes from an installed workflow bundle).
   * Keys are tool IDs; values are trusted root directories resolved by ToolRegistry.
   */
  customToolScriptRoots?: Record<string, string>;
  onMcpLogin?: import("./mcp-oauth.js").LoginPrompt;
  /** Credencial obtida durante a etapa, para ocultar em pedidos, eventos e sessões. */
  onSecret?: (value: string) => void;
  mcpServers?: Record<string, McpServerDefinition>;
  projectContext?: LoadedProjectContext;
  scriptExecutor?: ScriptExecutor;
  sandbox: SandboxContext;
  model?: string;
  reasoningEffort?: ReasoningEffort | "auto";
  signal?: AbortSignal;
  timeoutMs?: number;
  emit: (event: HarnessEvent) => void;
}

export interface StageRunResponse {
  status: "passed" | "failed";
  output: string;
  invokedSkills: string[];
  userInputs?: UserInputRecord[];
  userInputFailure?: "cancelled" | "deferred" | "failed";
  /** Ausente em uma falha quando a sessão não chegou a abrir e, portanto, o agente não recebeu o prompt. */
  sdkSessionId?: string;
  sessionMode?: SessionReuseMode;
  sessionFallbackReason?: string;
  /** True apenas quando session.disconnect() completou de forma limpa e a sessão pode ser reutilizada. */
  sessionDetached?: boolean;
  /** Resumo experimental de alterações de arquivos capturado antes de disconnect() quando --track-changes está ativo. */
  changePreview?: ChangePreviewSummary;
  error?: string;
}

export interface RuntimeModelInfo {
  id: string;
  name: string;
  vendor?: string;
  supportsReasoningEffort?: boolean;
  supportedReasoningEfforts?: string[];
  defaultReasoningEffort?: string;
  maxContextWindowTokens?: number;
}

const STANDARD_MODEL_EFFORTS = {
  supportsReasoningEffort: true,
  supportedReasoningEfforts: ["low", "medium", "high"],
  defaultReasoningEffort: "medium",
};

const EXTENDED_MODEL_EFFORTS = {
  ...STANDARD_MODEL_EFFORTS,
  supportedReasoningEfforts: [...STANDARD_MODEL_EFFORTS.supportedReasoningEfforts, "xhigh"],
};

/** Lista neutra de referência local para runtimes quando `listModels()` não está disponível. */
export const DEFAULT_FALLBACK_MODELS: RuntimeModelInfo[] = [
  { id: "claude-sonnet-4.5", name: "Claude Sonnet 4.5", vendor: "Anthropic", maxContextWindowTokens: 200_000, ...STANDARD_MODEL_EFFORTS },
  { id: "claude-opus-4.5", name: "Claude Opus 4.5", vendor: "Anthropic", maxContextWindowTokens: 200_000, ...STANDARD_MODEL_EFFORTS },
  { id: "gpt-5.4", name: "GPT-5.4", vendor: "OpenAI", maxContextWindowTokens: 256_000, ...EXTENDED_MODEL_EFFORTS },
  { id: "gpt-6-luna", name: "GPT-6 Luna", vendor: "OpenAI", maxContextWindowTokens: 256_000, ...EXTENDED_MODEL_EFFORTS },
  { id: "gpt-5-mini", name: "GPT-5 mini", vendor: "OpenAI", maxContextWindowTokens: 128_000, supportsReasoningEffort: false },
];

export interface AgentRuntime {
  readonly name: string;
  readonly scriptMode?: "mock" | "blocked";
  start?(): Promise<void>;
  listModels?(): Promise<RuntimeModelInfo[]>;
  fallbackModels?(): RuntimeModelInfo[];
  executeStage(request: StageRunRequest): Promise<StageRunResponse>;
  /** Envia steering imediato para uma execução de etapa ativa; retorna false se não puder entregar ao vivo. */
  steer?(targetKey: string, prompt: string): Promise<boolean>;
  stop?(): Promise<void>;
}

export function resolveFallbackModels(
  runtime?: Pick<AgentRuntime, "fallbackModels">,
): RuntimeModelInfo[] {
  const provided = runtime?.fallbackModels?.();
  return provided && provided.length > 0 ? [...provided] : [...DEFAULT_FALLBACK_MODELS];
}
