import { GovernanceViolationError } from "./governance.js";
import { lstatSync, realpathSync } from "node:fs";
import { createHash, randomUUID } from "node:crypto";
import path from "node:path";
import type {
  EventScopeMeta,
  PermissionCategory,
  PermissionDecisionOutcome,
  PermissionDecisionRecord,
  PermissionPolicyConfig,
  PermissionPolicyMode,
  PermissionPromptHandler,
  PermissionPromptRequest,
  RuntimeSandboxConfig,
  SandboxMode,
} from "./types.js";
import { HOST_PATH, KNOWN_TOKEN, looksLikeCredential, maskParts, sanitizePermissionText } from "./permission-text.js";
import { compileExtraRedactPatterns, redactSecretsWithPatterns } from "./redact.js";

export interface RuntimeSandboxPathGrant {
  path: string;
  deniedPath?: string;
  access?: "read" | "write" | "read-write" | string;
  rerunMayRepeatSideEffects?: boolean;
}

export interface RuntimePermissionRequestBase {
  toolCallId?: string;
  managedApprovalRequired?: boolean;
  canOfferSessionApproval?: boolean;
  requestSandboxBypass?: boolean;
  requestSandboxBypassReason?: string;
  requestSandboxPermissive?: boolean;
  sandboxPathGrant?: RuntimeSandboxPathGrant;
}

export interface RuntimePermissionFileEdit {
  before?: { path?: string };
  after?: { path?: string };
}

export type RuntimePermissionRequest =
  | (RuntimePermissionRequestBase & {
      kind: "read";
      path: string;
      resolvedPath?: string;
      intention?: string;
    })
  | (RuntimePermissionRequestBase & {
      kind: "write";
      fileName: string;
      resolvedPath?: string;
      fileEdits?: RuntimePermissionFileEdit[];
      intention?: string;
    })
  | (RuntimePermissionRequestBase & {
      kind: "shell";
      fullCommandText: string;
      resolvedWorkingDirectory?: string;
      resolvedPaths?: Record<string, string>;
      intention?: string;
      warning?: string;
    })
  | (RuntimePermissionRequestBase & {
      kind: "url";
      url: string;
      redirectedFrom?: string;
      intention?: string;
    })
  | (RuntimePermissionRequestBase & {
      kind: "mcp";
      serverName: string;
      toolName: string;
      toolTitle?: string;
      args?: unknown;
    })
  | (RuntimePermissionRequestBase & {
      kind: "custom-tool";
      toolName: string;
      toolDescription?: string;
      args?: unknown;
    })
  | (RuntimePermissionRequestBase & {
      kind: "hook";
      toolName: string;
      hookMessage?: string;
      toolArgs?: unknown;
    })
  | (RuntimePermissionRequestBase & {
      kind: "memory";
      action?: string;
      direction?: "upvote" | "downvote" | string;
      scope?: "user" | "repository" | string;
      fact?: string;
    })
  | (RuntimePermissionRequestBase & {
      kind: "workflow";
      name?: string;
      operation?: string;
      maxAiCredits?: number;
      maxTotalSubagents?: number;
      maxConcurrentSubagents?: number;
      timeoutSeconds?: number;
      args?: unknown;
    })
  | (RuntimePermissionRequestBase & {
      kind: "extension-management" | "extension-launch" | "extension-env-access";
      extensionName?: string;
      operation?: string;
      environmentVariables?: string[];
      capabilities?: string[];
      args?: unknown;
    })
  | (RuntimePermissionRequestBase & {
      kind: "other";
      [key: string]: unknown;
    });

export interface RuntimePermissionInvocation {
  sessionId: string;
  promptRequest?: {
    kind: string;
    managedApprovalRequired?: boolean;
    [key: string]: unknown;
  };
}

export type RuntimePermissionBaseResult =
  | { kind: "approved" }
  | { kind: "denied-by-rules"; rules: readonly unknown[] }
  | { kind: "denied-no-approval-rule-and-could-not-request-from-user" }
  | { kind: "denied-interactively-by-user" }
  | { kind: "denied-by-content-exclusion-policy"; path: string; message: string }
  | { kind: "denied-by-permission-request-hook"; message?: string; interrupt?: boolean }
  | { kind: "no-result" }
  | { kind: "reject" };

export type RuntimePermissionResult =
  | RuntimePermissionBaseResult
  | { kind: "attributed"; result: RuntimePermissionBaseResult; [key: string]: unknown };

export type RuntimePermissionHandler = (
  request: RuntimePermissionRequest,
  invocation: RuntimePermissionInvocation,
) => Promise<RuntimePermissionResult> | RuntimePermissionResult;

/** Alias legado mantido por compatibilidade. */
export type SdkPermissionInvocation = RuntimePermissionInvocation;

export { sanitizePermissionText };

export interface ResolvedPermissionPolicy {
  mode: PermissionPolicyMode;
  workingDirectory: string;
  allowRead?: string[];
  allowWrite: string[];
  allowShell: string[];
  allowUrl: string[];
  allowMcp: string[];
  allowScripts: string[];
  trustedWorkflows: string[];
}

export function hasConfiguredPermissionRules(
  policy: Pick<
    ResolvedPermissionPolicy,
    "allowRead" | "allowWrite" | "allowShell" | "allowUrl" | "allowMcp" | "allowScripts" | "trustedWorkflows"
  >,
): boolean {
  return Boolean(
    policy.allowRead !== undefined ||
    policy.allowWrite.length > 0 ||
    policy.allowShell.length > 0 ||
    policy.allowUrl.length > 0 ||
    policy.allowMcp.length > 0 ||
    policy.allowScripts.length > 0 ||
    policy.trustedWorkflows.length > 0,
  );
}

export function resolveFallbackPermissionMode(
  policy: ResolvedPermissionPolicy,
): PermissionPolicyMode {
  if (policy.mode !== "approve-all") return policy.mode;
  return hasConfiguredPermissionRules(policy) ? "rules" : "ask";
}

export function resolvePermissionPolicy(
  config: PermissionPolicyConfig | undefined,
  workingDirectory: string,
  defaultMode: PermissionPolicyMode = "ask",
): ResolvedPermissionPolicy {
  return {
    mode: config?.mode ?? defaultMode,
    workingDirectory: path.resolve(workingDirectory),
    allowRead: config?.allow_read ? [...config.allow_read] : undefined,
    allowWrite: config?.allow_write ? [...config.allow_write] : [],
    allowShell: config?.allow_shell ? [...config.allow_shell] : [],
    allowUrl: config?.allow_url ? [...config.allow_url] : [],
    allowMcp: config?.allow_mcp ? [...config.allow_mcp] : [],
    allowScripts: config?.allow_scripts ? [...config.allow_scripts] : [],
    trustedWorkflows: config?.trusted_workflows ? [...config.trusted_workflows] : [],
  };
}

export function resolveSandboxConfig(
  config: PermissionPolicyConfig | undefined,
  overrideMode?: SandboxMode,
): RuntimeSandboxConfig {
  return {
    mode: overrideMode ?? config?.sandbox ?? "off",
    sandboxMcpServers: config?.sandbox_mcp_servers ?? true,
  };
}

const SECRET_NAME =
  /TOKEN|SECRET|PASSW(?:OR)?D|PASSPHRASE|PASSCODE|SENHA|SEGREDO|CREDENCIA|MNEMONIC|SEED|CREDENTIAL|COOKIE|BEARER|OAUTH|AUTHORIZATION|JWT|WEBHOOK|SIGNATURE|(?:KEYS?|CHAVES?|CREDS?|AUTH|PASS|PAT|PIN|OTP|DSN|SALT|(?<!^|OLD)PWD)\d*(?:_|$)/i;
const COMMON_VALUE = /^(?:x86_64|x64|amd64|arm64|aarch64|win32|utf-?8|es\d{1,4}|v?\d{1,11}(?:\.\d{1,11})*(?:[a-z]{1,2})?)$/i;
const COMMON_SEGMENT = /^(?!\p{L}{16})(?:\p{Lu}?\p{Ll}{1,15}|\p{Lu}{1,15}|\p{Lu}?\p{Ll}{2,}(?:\p{Lu}\p{Ll}{2,}){1,3}|v?\d{1,11})$/u;

/**
 * Valores de `env` sem nome de segredo só são filtrados quando podem ser credenciais. Palavras,
 * números de até 11 dígitos, versões, caminhos e URLs formados só por eles ficam visíveis.
 */
function mayBeSecret(value: string): boolean {
  if (COMMON_VALUE.test(value)) return false;
  // Usuário e senha na URL, ou parâmetros, podem carregar credenciais formadas por palavras.
  if (/:\/\/[^/\s?#]*@|:\/\/[^\s]*[?#]/.test(value)) return true;
  const isPath = /^(?:[/~]|\.{1,2}[/\\]|[a-z]:[/\\])/i.test(value);
  return value.split(/[\s\-_./\\:,@+~]+/).some(part =>
    part !== "" && !COMMON_SEGMENT.test(part) && !COMMON_VALUE.test(part) &&
    !(isPath && /^\p{L}{2,15}\d{1,3}$/u.test(part)));
}

/** Identificadores que ligam eventos a etapas, ferramentas e sessões. */
const STRUCTURAL_KEYS = new Set([
  "id", "parentId", "timestamp", "runId", "callPath", "rootStageId", "parentStageKey", "stageId",
  "workflowId", "rootWorkflowId", "childWorkflowId", "agentId", "parentAgentId", "toolCallId",
  "parentToolCallId", "toolName", "requestId", "usageId", "apiCallId", "sourceSessionId",
  "sessionId", "sdkSessionId", "aiCreditsStatus", "type", "status", "kind", "sessionMode", "stageKind",
]);
/** Fora destes objetos, uma chave "id" pode ser dado do usuário ou argumento de ferramenta. */
const STRUCTURAL_CONTAINERS = new Set(["data", "accounting", "request", "record", "userInputs", "result", "state", "stages", "usage"]);

/** Per-run values stay in memory only. Filter before truncating or normalizing. */
export class SecretFilter {
  private readonly values = new Set<string>();
  /** Valores curtos sem nome de segredo: só como palavra inteira. */
  private readonly words = new Map<string, RegExp>();
  private readonly extraPatterns: RegExp[];

  /** `secretEnv` são as variáveis que a configuração global declara como segredo, com qualquer valor. */
  constructor(secretEnv: string[] = [], extraRedactPatterns?: readonly RegExp[]) {
    for (const name of secretEnv) this.add(process.env[name]);
    this.extraPatterns = compileExtraRedactPatterns(extraRedactPatterns);
  }

  add(value?: string) {
    if (value) this.values.add(value);
  }

  collect(servers: unknown, env: string[] = []) {
    for (const match of JSON.stringify(servers ?? {}).matchAll(/\$\{([A-Za-z_][A-Za-z0-9_]*)\}/g)) {
      this.add(process.env[match[1]!]);
    }
    for (const key of env) {
      const value = process.env[key];
      if (!value) continue;
      if (SECRET_NAME.test(key)) this.add(value);
      else if (!mayBeSecret(value)) continue;
      else if (value.length >= 8) this.add(value);
      else {
        this.words.set(value, new RegExp(
          `(?<![\\p{L}\\p{N}_])${value.replace(/[\\^$.*+?()[\]{}|]/g, "\\$&")}(?![\\p{L}\\p{N}_])`, "gu"));
      }
    }
  }

  get active() { return this.values.size + this.words.size + this.extraPatterns.length > 0; }

  redact = (text: string) => {
    for (const secret of [...this.values].sort((a, b) => b.length - a.length)) {
      text = text.replaceAll(secret, "[oculto]");
    }
    for (const word of this.words.values()) text = text.replace(word, "[oculto]");
    if (this.extraPatterns.length > 0) {
      text = redactSecretsWithPatterns(text, this.extraPatterns);
    }
    return text;
  };

  sanitizeError(error: unknown): unknown {
    if (!this.active) return error;
    const message = error instanceof Error ? error.message : String(error);
    const safe = this.redact(message);
    if (safe === message) return error;
    if (!(error instanceof Error)) return safe;
    const result = new Error(safe);
    result.name = error.name;
    if (error instanceof GovernanceViolationError) return new GovernanceViolationError(error.rule, safe);
    return result;
  }

  payload<T>(data: T): T {
    if (!this.active || data === undefined) return data;
    const filter = (value: unknown, structural: boolean): unknown => {
      if (typeof value === "string") return this.redact(value);
      if (Array.isArray(value)) return value.map(item => filter(item, structural));
      if (!value || typeof value !== "object") return value;
      return Object.fromEntries(Object.entries(value).map(([key, item]) => [key,
        // Keep protocol discriminants intact, even for short credentials.
        typeof item === "string" && structural && STRUCTURAL_KEYS.has(key)
          ? item : filter(item, structural && STRUCTURAL_CONTAINERS.has(key))]));
    };
    return filter(JSON.parse(JSON.stringify(data)), true) as T;
  }
}

export function permissionCategoryLabel(category: PermissionCategory): string {
  switch (category) {
    case "read":
      return "Leitura de arquivo";
    case "write":
      return "Escrita de arquivo";
    case "shell":
      return "Comando de shell";
    case "url":
      return "Acesso à rede/URL";
    case "mcp":
      return "Servidor/ferramenta MCP";
    case "script":
      return "Etapa script local";
    case "hook":
      return "Hook local";
    case "custom-tool":
      return "Ferramenta customizada";
    case "memory":
      return "Memória do agente";
    default:
      return "Ação protegida";
  }
}

export function permissionDecisionLabel(decision: PermissionDecisionOutcome): string {
  switch (decision) {
    case "approved":
      return "aprovada";
    case "approved_session":
      return "aprovada nesta sessão";
    case "approved_by_rule":
      return "aprovada por regra";
    case "denied":
      return "negada pelo usuário";
    case "denied_by_rules":
      return "negada por política";
    case "denied_non_interactive":
      return "negada (modo não interativo)";
    case "aborted":
      return "abortada pelo usuário";
  }
}

/** Raiz real do projeto. A raiz pode ser um link; os links abaixo dela continuam recusados. */
function realRoot(workingDirectory: string): string {
  const root = path.resolve(workingDirectory);
  try {
    return realpathSync.native(root);
  } catch {
    return root;
  }
}

function relativeInside(root: string, target: string): string | undefined {
  const rel = path.relative(root, target);
  return rel === ".." || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel) ? undefined : rel;
}

/** Caminho absoluto em que a raiz informada e a raiz real têm a mesma grafia. */
function canonicalPath(candidate: string, workingDirectory: string): string {
  const root = path.resolve(workingDirectory);
  const absolute = path.resolve(root, candidate);
  const rel = relativeInside(root, absolute);
  return rel === undefined ? absolute : path.join(realRoot(root), rel);
}

/** Prefixo de caminho longo do Windows, que não muda o arquivo. */
function withoutLongPrefix(file: string): string {
  return process.platform === "win32" ? file.replace(/^\\\\\?\\(?:(?=[a-z]:\\)|UNC(?=\\))/i, prefix => prefix.length > 4 ? "\\" : "") : file;
}

/** Iguala só a grafia: um link que leva a outro lugar, dentro ou fora do projeto, é outro arquivo. */
function pathIdentity(file: string, workingDirectory: string): string {
  const full = canonicalPath(withoutLongPrefix(file), workingDirectory);
  if (process.platform === "win32") return full.toLowerCase();
  // Pastas que o macOS sempre mantém em /private.
  return process.platform === "darwin" ? full.replace(/^\/private(?=\/(?:tmp|var|etc)(?:\/|$))/, "") : full;
}

function isSamePath(a: string, b: string, workingDirectory: string): boolean {
  return pathIdentity(a, workingDirectory) === pathIdentity(b, workingDirectory);
}

/**
 * Checks whether `candidatePath` resolves inside `workingDirectory` (or equals it).
 */
export function isPathWithinWorkspace(candidatePath: string, workingDirectory: string): boolean {
  if (!candidatePath?.trim() || candidatePath.includes("\0") ||
      candidatePath.split(/[\\/]/).includes("..")) return false;
  const root = realRoot(workingDirectory);
  const rel = relativeInside(root, canonicalPath(candidatePath, workingDirectory));
  if (rel === undefined) return false;
  // Reject even dangling symlinks and fail closed on inaccessible ancestors.
  let current = root;
  try {
    for (const part of rel.split(path.sep)) {
      if (!part) continue;
      current = path.join(current, part);
      if (lstatSync(current, { throwIfNoEntry: false })?.isSymbolicLink()) return false;
    }
    return true;
  } catch {
    return false;
  }
}

function normalizeMatchPath(value: string, workingDirectory: string): string {
  const trimmed = value?.trim();
  if (!trimmed) return "";
  if (path.isAbsolute(trimmed)) {
    const rel = relativeInside(realRoot(workingDirectory), canonicalPath(trimmed, workingDirectory));
    return (rel === undefined ? path.resolve(trimmed) : rel || ".").split(path.sep).join("/");
  }
  return trimmed.replace(/^\.\//, "").split(path.sep).join("/");
}

/**
 * Safe glob/wildcard matcher supporting `*` and `**` without catastrophic backtracking.
 */
export function matchesPermissionPattern(value: string, pattern: string): boolean {
  const rawPattern = pattern.trim();
  if (!rawPattern) return false;
  if (rawPattern === "*" || rawPattern === "**") return true;
  const text = value.trim();
  if (!text) return false;
  if (rawPattern === text) return true;

  // Dynamic programming keeps alternating wildcard/literal patterns bounded.
  let prev = new Uint8Array(text.length + 1);
  prev[0] = 1;
  for (let i = 0; i < rawPattern.length; i++) {
    const token = rawPattern[i];
    const globstar = token === "*" && rawPattern[i + 1] === "*";
    if (globstar) i++;
    const next = new Uint8Array(text.length + 1);
    if (token === "*") next[0] = prev[0]!;
    for (let j = 1; j <= text.length; j++) {
      next[j] = token === "*"
        ? Number(prev[j] || ((globstar || text[j - 1] !== "/") && next[j - 1]))
        : Number(prev[j - 1] && token === text[j - 1]);
    }
    prev = next;
  }
  return Boolean(prev[text.length]);
}

function matchesAnyRule(
  candidates: string[],
  rules: string[],
  normalizePath?: string,
): boolean {
  if (rules.length === 0) return false;
  const expanded = new Set<string>();
  for (const c of candidates) {
    const trimmed = c?.trim();
    if (!trimmed) continue;
    expanded.add(trimmed);
    if (normalizePath) {
      expanded.add(normalizeMatchPath(trimmed, normalizePath));
    }
  }
  for (const rule of rules) {
    const normRule = normalizePath && rule !== "*" && rule !== "**"
      ? rule.replace(/^\.\//, "").split(path.sep).join("/")
      : rule;
    for (const candidate of expanded) {
      if (matchesPermissionPattern(candidate, normRule)) return true;
    }
  }
  return false;
}

export class PermissionSessionMemory {
  private readonly approvedKeys = new Set<string>();

  has(ruleKey: string): boolean {
    return this.approvedKeys.has(ruleKey);
  }

  remember(ruleKey: string): void {
    if (ruleKey.trim()) {
      this.approvedKeys.add(ruleKey);
    }
  }

  list(): string[] {
    return Array.from(this.approvedKeys);
  }
}

export interface PermissionEvaluationDescriptor {
  category: PermissionCategory;
  source: "sdk" | "devx";
  target: string;
  matchCandidates: string[];
  /** Grupos de candidatos que precisam ser todos cobertos pelas regras, um por arquivo alterado. */
  requiredCandidates?: string[][];
  summary: string;
  sessionRuleKey: string;
  /** Chaves que precisam estar todas aprovadas na sessão. Padrão: só `sessionRuleKey`. */
  sessionRuleKeys?: string[];
  sessionRuleLabel: string;
  details?: string[];
  managedApprovalRequired?: boolean;
  withinWorkspaceRead?: boolean;
  requireOnce?: boolean;
  noSession?: boolean;
}

const SECRET_ARG = new RegExp("passw(?:or)?d|passphrase|passcode|senha|secret|(?:^|[_-])segredo|credential|credencia|authorization|bearer|cookie|jwt|" +
  "(?:api|access|private|signing|encryption)[_-]?key|(?:^|[_-])(?:auth|pass)$|[_-]pwd$|token$|^tokens$", "i");
/** Um campo de credencial também pode guardar o programa que a fornece, como credential.helper e credential_process. */
const PROGRAM_ARG = /(?:helper|process|command|cmd|exec|executable|program|script)$|^arg[sv]$/i;
/** O valor pode chegar a um shell; nesse caso ele aparece mesmo em um campo de senha. */
const ACTIVE_ARG = /\$[({]|[<>]\(|&&|[`;|\r\n]/;
/** Outro argumento lê variáveis: um campo com nome de segredo, como em env, pode guardar o comando que ele executa. */
const READS_VARIABLE = new RegExp(
  "\\$\\{?[!a-z_]|%\\w+%|![a-z_]\\w*!|\\b(?:printenv|getenvb?|environb?|process\\s{0,4}[?.[]{1,3}[\\\\\"'`]{0,2}env|GetEnvironmentVariables?|(?:Deno|Bun)\\.env)\\b|" +
  "\\benv\\b[^;]{0,80}=\\s*process\\b|" +
  "\\b(?:gci|get-childitem|get-item|gi|dir|ls)\\s{1,20}(?:-\\w+\\s{1,20}){0,4}[\"']?env:|\\b(?:compgen\\s+-[ve]|export\\s+-p|(?:declare|typeset)\\s+-[a-z]*[px])\\b", "i");
/** ENV do Ruby e do Perl. Em minúsculas seria um nome comum, como em "env.values.yaml". */
const READS_ENV_HASH = /\bENV(?:\[|\.(?:to_|each|values|fetch|map|select|find|sort))|%ENV\b/;
/** Um comando que mostra o ambiente inteiro: "env" e "set" sem um programa ou uma opção do shell em seguida. */
const DUMPS_ENV = "(?:^|[;|&({`\"'\\r\\n]|(?:^|\\s)(?:-[a-z]*c|/[ckCK])\\s|\\b(?:sudo|doas|exec|command|then|do|else|time|nohup)\\s)\\s{0,20}" +
  "(?:\\w+=[^\\s;|&]*\\s{1,20}){0,5}(?:[\\w.~-]*/){0,20}" +
  "(?:env(?:\\.exe)?(?:\\s{1,20}(?:-u\\s+\\w+|-[\\w-]+|\\w+=[^\\s;|&]*)){0,20}|set|export)\\s{0,20}";
/** Em um campo executado, basta o comando; em outro, "set" pode ser só uma palavra e a saída precisa seguir para outro programa. */
const DUMPS_ENV_COMMAND = new RegExp(`${DUMPS_ENV}(?:$|[;|&)}\`"'<>\\r\\n])`, "i");
const DUMPS_ENV_TEXT = new RegExp(
  `${DUMPS_ENV}(?:\\|\\s*(?:\\w*sh|e?grep|sed|awk|cut|tr|head|tail|sort|xargs|while|python[\\d.]*|perl|node|ruby|php)\\b|>\\s*[\\w./~])`);
/** Sozinhos, "set" e "export" só listam variáveis; costumam ser a operação de uma ferramenta. */
const LONE_WORD = /^\s*(?:set|export)\s*$/i;
const EXECUTED_ARG = /(?:command|cmd|exec|executable|program|script|code|shell|bash|run)$|^arg[sv]$/i;
/** Endereços e cabeçalhos: uma barra ali não indica um arquivo local. */
const REMOTE_ARG = /ur[il]s?$|endpoint|route|href|headers?$|query|params?$|cookie/i;
/** Uma requisição HTTP em partes: o caminho é o de um endereço. */
const REQUEST_ARG = /^(?:(?:http_?)?method|verb|host(?:name)?|base_?ur[il])$/i;
const FILE_ARG = /(?:path|(?<!pro)file(?:name)?|dir(?:ectory)?|cwd|folder)s?$/i;
const LAUNCHER = /^(?:\S*\/)?(?:sudo|doas|exec|env|nohup|time|(?:ba|z|da)?sh|node|python[\d.]*|perl|ruby|php|source|\.)$/i;
const PROGRAM_NAME_ARG = /(?:command|cmd|exec|executable|program|binary)$/i;
type ArgPlace = "remote" | "file" | "program" | "other";
/** Credenciais reconhecíveis em textos livres: formatos conhecidos e campos de um JSON embutido. */
const JSON_FIELD = /("([\w-]{1,64})"\s*:\s*")([^"\\\s]+)(?=")/g;

/** O trecho com forma de token faz parte de um caminho ou é o programa: ocultá-lo esconderia o que será usado. */
function namesFile(text: string, offset: number, place: ArgPlace): boolean {
  if (place === "remote") return false;
  let start = offset;
  while (start > 0 && offset - start < 1_024 && !/[\s"'`]/.test(text[start - 1]!)) start--;
  const before = text.slice(start, offset);
  const previous = text.slice(Math.max(0, start - 80), start).replace(/["'`\\=\s]+$/, "").replace(/^.*[\s"'`]/s, "");
  // Valor de cabeçalho, de um campo de JSON ou de uma opção com nome de segredo.
  if (/:["'`\\\s]*$/.test(text.slice(Math.max(0, start - 8), start)) || (/^-/.test(previous) && SECRET_ARG.test(previous))) return false;
  if (/^(?:[~.]{0,2}[\\/](?![\\/])|[a-z]:[\\/]|\\\\\w)[^?#&=@,;|<>:]*$/i.test(before)) return true;
  if (place === "other" || !/^(?:[\w.+ -]{1,64}[\\/])*$/.test(before)) return false;
  const first = !text.slice(0, start).trim();
  return place === "file" ? first : first || (before !== "" && !previous.startsWith("-") && !HOST_PATH.test(before)) || LAUNCHER.test(previous);
}

function maskKnownCredentials(text: string, place: ArgPlace): string {
  // Se algo no texto pode ser executado, um trecho com forma de credencial também pode fazer parte.
  if (ACTIVE_ARG.test(text) || /\$/.test(text)) return text;
  return text
    .replace(JSON_FIELD, (field, start: string, key: string, value: string) =>
      SECRET_ARG.test(key) && looksLikeCredential(value) ? `${start}[oculto]` : field)
    .replace(KNOWN_TOKEN, (token, offset: number, whole: string) =>
      namesFile(whole, offset, place) ? token : /^A[KS]IA[A-Z\d]{16}$/.test(token) || (/\d/.test(token) && /[A-Z]/.test(token)) ? "[oculto]" : token);
}

/** Mostra os argumentos por inteiro: é por eles que se sabe o que a chamada fará. */
function describeArgs(label: string, args: unknown, redact?: (value: string) => string): string[] {
  if (args === undefined || args === null) return [];
  const isNamed = (names: RegExp, entry: object, key: string) => {
    // Variáveis e cabeçalhos também vêm como { name: "GITHUB_TOKEN", value: "..." }.
    const { name, key: label } = entry as { name?: unknown; key?: unknown };
    return names.test(key) ||
      (key === "value" && [name, label].some(item => typeof item === "string" && names.test(item)));
  };
  const readsText = (value: string, executed: boolean) =>
    READS_VARIABLE.test(value) || READS_ENV_HASH.test(value) ||
    (executed ? !LONE_WORD.test(value) && DUMPS_ENV_COMMAND.test(value) : DUMPS_ENV_TEXT.test(value));
  const reads = (value: unknown, executed: boolean): boolean => {
    if (typeof value === "string") return readsText(value, executed);
    if (typeof value !== "object" || value === null) return false;
    // "env" seguido de um programa, em outro item ou no campo ao lado, não mostra o ambiente.
    const words = (item: unknown) => Array.isArray(item) && item.every(word => typeof word === "string") ? item as string[] : undefined;
    const list = words(value);
    if (list && executed) return list.some(word => readsText(word, false)) || readsText(list.join(" "), true);
    const entries = Object.entries(value).filter(([key]) => !isNamed(SECRET_ARG, value, key));
    const command = entries.find(([key, item]) => PROGRAM_NAME_ARG.test(key) && typeof item === "string");
    const args = entries.find(([key, item]) => /^arg(?:s|v|uments)$/i.test(key) && words(item));
    if (command && args && readsText([command[1], ...words(args[1])!].join(" "), true)) return true;
    return entries.some(([key, item]) =>
      reads(item, command && args && [command, args].some(([name]) => name === key) ? false : EXECUTED_ARG.test(key)));
  };
  const placeOf = (outer: ArgPlace, entry: object, key: string): ArgPlace => outer === "remote" || REMOTE_ARG.test(key) ||
      (/path$/i.test(key) && Object.keys(entry).some(name => REQUEST_ARG.test(name))) ? "remote"
    : FILE_ARG.test(key) ? "file" : PROGRAM_NAME_ARG.test(key) ? "program" : "other";
  const readsVariable = reads(args, false);
  // Texto, e não um objeto: duas chaves que só diferem em espaços ficariam iguais e uma esconderia a outra.
  const render = (value: unknown, secret: boolean, runs: boolean, place: ArgPlace): string => {
    if (typeof value === "string") {
      if (secret && value && !ACTIVE_ARG.test(value)) {
        const known = redact ? redact(value) : value;
        const masked = runs ? maskParts(known) : "[oculto]";
        if (masked !== known) return JSON.stringify(sanitizePermissionText(masked, redact));
      }
      return JSON.stringify(sanitizePermissionText(maskKnownCredentials(value, place), redact));
    }
    if (typeof value === "number" && secret) return '"[oculto]"';
    if (Array.isArray(value)) return `[${value.map((item, index) =>
      // Em ["programa", "--opção", "valor"], só o primeiro item é o programa.
      render(item, secret, runs, place === "program" && index > 0 ? "other" : place)).join()}]`;
    if (typeof value !== "object" || value === null) return JSON.stringify(value) ?? "null";
    return `{${Object.entries(value).filter(([, item]) => item !== undefined).map(([key, item]) => {
      const named = isNamed(SECRET_ARG, value, key);
      const program = readsVariable || ((secret || named) && isNamed(PROGRAM_ARG, value, key)) || (runs && !named);
      return `${JSON.stringify(sanitizePermissionText(key, redact))}:${render(item, secret || named, program, placeOf(place, value, key))}`;
    }).join()}}`;
  };
  const shown = render(args, false, readsVariable, "other");
  return shown === "{}" ? [] : [`${label}: ${shown}`];
}

/** O que o pedido muda no sandbox. O devx só responde ao pedido: não aplica a liberação de um único caminho. */
function describeSandboxEscalation(
  request: RuntimePermissionRequest,
  clean: (value: string) => string,
  cleanPath: (value: string) => string,
): string[] {
  const { requestSandboxBypass, requestSandboxBypassReason, requestSandboxPermissive, sandboxPathGrant: grant } =
    request;
  const reason = requestSandboxBypassReason ? `: ${clean(requestSandboxBypassReason)}` : "";
  const details: string[] = [];
  if (requestSandboxPermissive) {
    details.push(`Solicita repetir a ação no sandbox sem bloquear arquivos nem processos; só a política de rede continua valendo${reason}`);
  } else if (requestSandboxBypass) {
    details.push(`Solicita saída do sandbox${reason}`);
  }
  if (grant) {
    const denied = grant.deniedPath ?? grant.path;
    const through = grant.path && grant.path !== denied ? `, a liberar por "${cleanPath(grant.path)}"` : "";
    details.push(`Caminho bloqueado pelo sandbox: "${cleanPath(denied)}" (${grant.access === "read" ? "leitura" : "leitura e escrita"}${through}). ` +
      "Aprovar libera a ação inteira, não só esse caminho");
    if (grant.rerunMayRepeatSideEffects) details.push("A nova execução pode repetir o que o comando já fez");
  }
  return details;
}

/** Pasta e links que o texto do comando não revela. */
function describeShellPaths(
  request: Extract<RuntimePermissionRequest, { kind: "shell" }>,
  workingDirectory: string,
  cleanPath: (value: string) => string,
): string[] {
  const details: string[] = [];
  const cwd = withoutLongPrefix(request.resolvedWorkingDirectory || workingDirectory);
  if (!isSamePath(cwd, workingDirectory, workingDirectory)) {
    details.push(`Executa na pasta "${cleanPath(normalizeMatchPath(cwd, workingDirectory))}"`);
  }
  const inside = (file: string) => relativeInside(realRoot(workingDirectory), canonicalPath(withoutLongPrefix(file), workingDirectory)) !== undefined;
  for (const [file, resolved] of Object.entries(request.resolvedPaths ?? {})) {
    // "~" e variáveis são expandidos pelo shell e já aparecem no comando.
    if (!resolved || /^[~$%]/.test(file)) continue;
    if (inside(path.resolve(cwd, file)) && !inside(resolved)) {
      details.push(`"${cleanPath(file)}" leva para fora do projeto: "${cleanPath(normalizeMatchPath(resolved, workingDirectory))}"`);
    }
  }
  return details;
}

export function describePermissionRequest(
  request: RuntimePermissionRequest,
  invocation: RuntimePermissionInvocation,
  workingDirectory: string,
  redact?: (value: string) => string,
): PermissionEvaluationDescriptor {
  const clean = (value: string) => sanitizePermissionText(value, redact, "text");
  const cleanPath = (value: string) => sanitizePermissionText(value, redact, "path");
  const promptManaged =
    invocation.promptRequest && ["commands", "read", "write", "url", "workflow"].includes(invocation.promptRequest.kind) &&
      "managedApprovalRequired" in invocation.promptRequest
      ? invocation.promptRequest.managedApprovalRequired
      : undefined;
  const managedApprovalRequired = Boolean((promptManaged ?? request.managedApprovalRequired) ||
    ("requestSandboxBypass" in request && request.requestSandboxBypass) ||
    ("requestSandboxPermissive" in request && request.requestSandboxPermissive) ||
    ("sandboxPathGrant" in request && request.sandboxPathGrant));

  const sandboxExit = describeSandboxEscalation(request, clean, cleanPath);

  switch (request.kind) {
    case "read": {
      const target = cleanPath(request.path || ".");
      const resolvedPath = request.resolvedPath ?? request.path;
      const withinWorkspace = isPathWithinWorkspace(request.path, workingDirectory) &&
        isPathWithinWorkspace(resolvedPath, workingDirectory);
      const rel = normalizeMatchPath(request.path, workingDirectory);
      return {
        category: "read",
        source: "sdk",
        target,
        matchCandidates: [request.path, rel, ...(request.resolvedPath ? [request.resolvedPath] : [])],
        summary: `Ler "${target}"`,
        sessionRuleKey: `sdk:read:${path.dirname(rel) || "."}`,
        sessionRuleLabel: `leitura em "${cleanPath(path.dirname(rel) || ".")}"`,
        details: [
          ...(isSamePath(resolvedPath ?? "", request.path ?? "", workingDirectory) ? [] :
            [`Lê de fato "${cleanPath(normalizeMatchPath(resolvedPath, workingDirectory))}"`]),
          ...(request.intention ? [clean(request.intention)] : []),
          ...sandboxExit,
        ],
        managedApprovalRequired,
        requireOnce: !withinWorkspace,
        withinWorkspaceRead: withinWorkspace,
      };
    }
    case "write": {
      const target = cleanPath(request.fileName || "(arquivo)");
      const targetPaths = [request.fileName, ...(request.resolvedPath ? [request.resolvedPath] : [])];
      const edits = (request.fileEdits ?? []).map(edit =>
        [edit.before?.path, edit.after?.path].filter((file): file is string => Boolean(file)));
      // O mesmo arquivo pode vir relativo, pela raiz informada ou pela raiz real.
      const files = new Map<string, string[]>();
      for (const file of [...targetPaths, ...edits.flat()]) {
        const id = canonicalPath(file ?? "", workingDirectory);
        files.set(id, [...(files.get(id) ?? []), file, normalizeMatchPath(file, workingDirectory)]);
      }
      const identity = (file: string) => pathIdentity(file, workingDirectory);
      const deleted = new Set((request.fileEdits ?? []).flatMap(edit => edit.before?.path && !edit.after ? identity(edit.before.path) : []));
      const targets = new Set(targetPaths.map(file => identity(file ?? "")));
      const others = [...files].filter(([id]) => !targets.has(identity(id)))
        .map(([id, names]) => `Também ${deleted.has(identity(id)) ? "apaga" : "altera"} "${cleanPath(names[1] || names[0]!)}"`);
      const elsewhere = request.resolvedPath && !isSamePath(request.resolvedPath, request.fileName ?? "", workingDirectory)
        ? [`Grava de fato em "${cleanPath(normalizeMatchPath(request.resolvedPath, workingDirectory))}"`] : [];
      const dirs = [...new Set([...files.values()].map(names => path.posix.dirname(names[1]!) || "."))];
      const [dir] = dirs as [string];
      return {
        category: "write",
        source: "sdk",
        target,
        matchCandidates: [request.fileName, normalizeMatchPath(request.fileName, workingDirectory),
          ...(request.resolvedPath ? [request.resolvedPath] : [])],
        requiredCandidates: [...files.values()],
        summary: `Escrever em "${target}"`,
        noSession: request.canOfferSessionApproval === false,
        sessionRuleKey: `sdk:write:${dir}`,
        sessionRuleKeys: dirs.map(name => `sdk:write:${name}`),
        sessionRuleLabel: `escrita em ${dirs.map(name => `"${cleanPath(name)}"`).join(", ")}`,
        details: [
          ...elsewhere,
          ...([...targets].some(file => deleted.has(file)) ? ["Apaga o arquivo"] : []),
          ...others,
          ...(request.intention ? [clean(request.intention)] : []),
          ...sandboxExit,
        ].filter(Boolean),
        managedApprovalRequired,
        // Uma edição sem caminho não pode ser mostrada nem comparada com as regras.
        requireOnce: edits.some(paths => paths.length === 0) ||
          [...targetPaths, ...edits.flat()].some(file => !isPathWithinWorkspace(file, workingDirectory)),
      };
    }
    case "shell": {
      const cmd = sanitizePermissionText(request.fullCommandText || "(comando)", redact);
      const candidates = [request.fullCommandText];
      // A aprovação de sessão não vale para o mesmo texto em outra pasta nem por outro link.
      const reach = describeShellPaths(request, workingDirectory, value => value);
      return {
        category: "shell",
        source: "sdk",
        target: cmd,
        matchCandidates: candidates,
        summary: `Executar shell: ${cmd}`,
        noSession: request.canOfferSessionApproval === false,
        sessionRuleKey: reach.length ? `sdk:shell-em:${JSON.stringify([request.fullCommandText, ...reach])}` : `sdk:shell:${request.fullCommandText}`,
        sessionRuleLabel: `este comando shell exato`,
        details: [
          ...describeShellPaths(request, workingDirectory, cleanPath),
          ...(request.intention ? [clean(request.intention)] : []),
          ...(request.warning ? [`Aviso: ${clean(request.warning)}`] : []),
          ...sandboxExit,
        ].filter(Boolean),
        managedApprovalRequired,
      };
    }
    case "url": {
      const target = clean(request.url || "(url)");
      let host = target;
      try {
        host = new URL(request.url).host || target;
      } catch {
        // mantém target bruto
      }
      return {
        category: "url",
        source: "sdk",
        target,
        matchCandidates: [request.url, host],
        summary: `Acessar URL: ${target}`,
        sessionRuleKey: `sdk:url:${host}`,
        sessionRuleLabel: `acesso à URL em "${clean(host)}"`,
        details: [
          ...(request.redirectedFrom ? [`Redirecionada de ${clean(request.redirectedFrom)}`] : []),
          ...(request.intention ? [clean(request.intention)] : []),
          ...sandboxExit,
        ],
        managedApprovalRequired,
      };
    }
    case "mcp": {
      const serverName = clean(request.serverName || "mcp");
      const toolName = clean(request.toolName || "*");
      const target = `${serverName}/${toolName}`;
      return {
        category: "mcp",
        source: "sdk",
        target,
        matchCandidates: [`${request.serverName}/${request.toolName}`, request.serverName],
        summary: `Executar ferramenta MCP "${target}"`,
        sessionRuleKey: `sdk:mcp:${request.serverName}`,
        sessionRuleLabel: `ferramentas do servidor MCP "${serverName}"`,
        details: [...(request.toolTitle ? [clean(request.toolTitle)] : []), ...describeArgs("Argumentos", request.args, redact)],
        managedApprovalRequired,
      };
    }
    case "custom-tool": {
      const toolName = clean(request.toolName || "custom-tool");
      return {
        category: "custom-tool",
        source: "sdk",
        target: toolName,
        matchCandidates: [request.toolName, `tool:${request.toolName}`],
        summary: `Executar ferramenta customizada "${toolName}"`,
        sessionRuleKey: `sdk:custom-tool:${request.toolName}`,
        sessionRuleLabel: `ferramenta customizada "${toolName}"`,
        details: describeArgs("Argumentos", request.args, redact),
        managedApprovalRequired,
      };
    }
    case "hook": {
      const hookName = clean(request.toolName || "hook");
      return {
        category: "hook",
        source: "sdk",
        target: hookName,
        matchCandidates: [request.toolName, `hook:${request.toolName}`],
        summary: `Executar hook "${hookName}"`,
        sessionRuleKey: `sdk:hook:${request.toolName}`,
        sessionRuleLabel: `hook "${hookName}"`,
        details: [
          ...(request.hookMessage ? [clean(request.hookMessage)] : []),
          ...describeArgs("Argumentos da ferramenta", request.toolArgs, redact),
        ],
        managedApprovalRequired,
      };
    }
    case "memory": {
      const action = clean(request.action || "store");
      return {
        category: "memory",
        source: "sdk",
        target: action,
        matchCandidates: [action],
        summary: `Operação de memória do agente (${action})`,
        sessionRuleKey: `sdk:memory:${action}`,
        sessionRuleLabel: `operações de memória (${action})`,
        details: [
          ...(request.direction ? [request.direction === "downvote" ? "Voto contra a memória" : "Voto a favor da memória"] : []),
          ...(request.scope === "user" ? ["Vale para o usuário, não só para este repositório"] : []),
          ...(request.fact ? [clean(request.fact)] : []),
        ],
        managedApprovalRequired,
      };
    }
    case "workflow":
    case "extension-management":
    case "extension-launch":
    case "extension-env-access": {
      const name = request.kind === "workflow" ? request.name : request.extensionName;
      const operation = "operation" in request ? request.operation : request.kind;
      const target = clean(`${request.kind}: ${name ?? ""} ${operation}`);
      return {
        category: "other", source: "sdk", target, matchCandidates: [],
        summary: target, sessionRuleKey: target, sessionRuleLabel: target,
        details: [
          ...(request.kind === "extension-env-access" ? [`Variáveis de ambiente: ${(request.environmentVariables ?? []).map(clean).join(", ")}`] : []),
          ...(request.kind === "extension-launch" && request.capabilities?.length ? [`Capacidades: ${request.capabilities.map(clean).join(", ")}`] : []),
          ...(request.kind === "workflow" && request.operation === "run" ? [
            `Limites: ${([["créditos de IA", request.maxAiCredits], ["subagentes", request.maxTotalSubagents],
              ["subagentes simultâneos", request.maxConcurrentSubagents], ["segundos", request.timeoutSeconds]] as const)
              .map(([name, limit]) => `${name}: ${limit ?? "sem limite"}`).join("; ")}`,
          ] : []),
          ...("args" in request ? describeArgs("Argumentos", request.args, redact) : []),
        ],
        managedApprovalRequired, requireOnce: true,
      };
    }
    default: {
      const kind = clean(String((request as { kind?: unknown }).kind ?? "other"));
      return {
        category: "other",
        source: "sdk",
        target: kind,
        matchCandidates: [kind],
        summary: `Executar ação protegida (${kind})`,
        sessionRuleKey: `sdk:other:${kind}`,
        sessionRuleLabel: kind,
        details: describeArgs("Dados do pedido", { ...(request as object), kind: undefined, toolCallId: undefined }, redact),
        managedApprovalRequired: true,
      };
    }
  }
}

export interface EvaluatePermissionInput {
  protectedWrite?: boolean;
  protectedWriteReason?: string;
  redact?: (value: string) => string;
  policy: ResolvedPermissionPolicy;
  memory: PermissionSessionMemory;
  descriptor: PermissionEvaluationDescriptor;
  context: {
    workflowId: string;
    stageId: string;
    stageTitle: string;
    agentId: string;
    attempt: number;
    scope?: EventScopeMeta;
  };
  interactive: boolean;
  handler?: PermissionPromptHandler;
  isAutopilotEnabled?: () => boolean;
  signal?: AbortSignal;
  onPromptRequested?: (request: PermissionPromptRequest) => void;
  onDecisionRecorded?: (record: PermissionDecisionRecord) => void;
}

export interface EvaluatePermissionResult {
  approved: boolean;
  aborted: boolean;
  decision: PermissionDecisionOutcome;
  sdkResult: RuntimePermissionResult;
  record: PermissionDecisionRecord;
  reason?: string;
}

function isApprovedByPolicyRules(
  policy: ResolvedPermissionPolicy,
  descriptor: PermissionEvaluationDescriptor,
  workflowId: string,
  approveAllReason = "modo approve-all",
): { matched: boolean; reason?: string } {
  if (descriptor.managedApprovalRequired) {
    return { matched: false };
  }

  if (policy.mode === "approve-all") {
    return { matched: true, reason: approveAllReason };
  }

  if (descriptor.requireOnce) return { matched: false };

  // Workflows confiáveis autorizam recursos locais declarados (scripts, hooks, custom-tools, MCP)
  if (
    policy.mode === "rules" &&
    (descriptor.source === "devx" || descriptor.category === "mcp" || descriptor.category === "custom-tool" || descriptor.category === "hook") &&
    matchesAnyRule([workflowId], policy.trustedWorkflows)
  ) {
    return { matched: true, reason: `workflow confiável "${workflowId}"` };
  }

  // Leitura dentro do projeto é aprovada automaticamente em "ask" e em "rules" quando allow_read não restringe.
  if (descriptor.category === "read") {
    if (!descriptor.withinWorkspaceRead) return { matched: false };
    if (policy.mode === "ask" && descriptor.withinWorkspaceRead) {
      return { matched: true, reason: "leitura dentro do projeto" };
    }
    if (policy.mode === "rules") {
      if (policy.allowRead) {
        if (matchesAnyRule(descriptor.matchCandidates, policy.allowRead, policy.workingDirectory)) {
          return { matched: true, reason: "regra allow_read" };
        }
        return { matched: false };
      }
      if (descriptor.withinWorkspaceRead) {
        return { matched: true, reason: "leitura dentro do projeto" };
      }
    }
    return { matched: false };
  }

  if (policy.mode !== "rules") {
    return { matched: false };
  }

  switch (descriptor.category) {
    case "write":
      return (descriptor.requiredCandidates ?? [descriptor.matchCandidates]).every(candidates =>
        matchesAnyRule(candidates, policy.allowWrite, policy.workingDirectory))
        ? { matched: true, reason: "regra allow_write" }
        : { matched: false };
    case "shell":
      if (/[;&|<>$`\\\r\n]/.test(descriptor.matchCandidates[0] ?? "")) return { matched: false };
      return matchesAnyRule(descriptor.matchCandidates, policy.allowShell)
        ? { matched: true, reason: "regra allow_shell" }
        : { matched: false };
    case "url":
      return matchesAnyRule(descriptor.matchCandidates, policy.allowUrl)
        ? { matched: true, reason: "regra allow_url" }
        : { matched: false };
    case "mcp":
      return matchesAnyRule(descriptor.matchCandidates, policy.allowMcp)
        ? { matched: true, reason: "regra allow_mcp" }
        : { matched: false };
    case "script":
    case "hook":
    case "custom-tool":
      return matchesAnyRule(descriptor.matchCandidates, policy.allowScripts, policy.workingDirectory)
        ? { matched: true, reason: "regra allow_scripts" }
        : { matched: false };
    default:
      return { matched: false };
  }
}

export async function evaluatePermissionRequest(
  input: EvaluatePermissionInput,
): Promise<EvaluatePermissionResult> {
  const { policy, memory, context, interactive, handler, isAutopilotEnabled, signal } = input;
  const descriptor = input.descriptor;
  signal?.throwIfAborted();
  const autopilotActive = isAutopilotEnabled ? Boolean(isAutopilotEnabled()) : undefined;
  const effectivePolicy: ResolvedPermissionPolicy =
    autopilotActive === undefined
      ? policy
      : {
          ...policy,
          mode: autopilotActive ? "approve-all" : resolveFallbackPermissionMode(policy),
        };
  const hashKey = (ruleKey: string) =>
    createHash("sha256").update(JSON.stringify([context.workflowId, ruleKey])).digest("hex");
  const key = hashKey(descriptor.sessionRuleKey);
  const keys = descriptor.sessionRuleKeys?.map(hashKey) ?? [key];
  const requireOnce = descriptor.managedApprovalRequired || descriptor.requireOnce || descriptor.noSession;
  const label = sanitizePermissionText(descriptor.sessionRuleLabel, input.redact);
  const id = `perm-${randomUUID().slice(0, 8)}`;
  const buildRecord = (
    decision: PermissionDecisionOutcome,
    reason?: string,
  ): PermissionDecisionRecord => ({
    id,
    timestamp: new Date().toISOString(),
    workflowId: context.workflowId,
    stageId: context.stageId,
    attempt: context.attempt,
    ...(context.scope ?? {}),
    category: descriptor.category,
    source: descriptor.source,
    target: sanitizePermissionText(descriptor.target, input.redact),
    decision,
    ...(reason ? { reason } : {}),
  });

  if (input.protectedWrite) {
    const reason = input.protectedWriteReason ?? "Artefato de outra etapa protegido contra escrita.";
    const record = buildRecord("denied_by_rules", reason);
    input.onDecisionRecorded?.(record);
    return { approved: false, aborted: false, decision: record.decision,
      sdkResult: { kind: "denied-by-rules", rules: [] }, record, reason };
  }

  // 1. Verifica regras da política (incluindo Piloto automático dinâmico)
  const ruleCheck = isApprovedByPolicyRules(
    effectivePolicy,
    descriptor,
    context.workflowId,
    autopilotActive ? "piloto automático" : "modo approve-all",
  );
  if (ruleCheck.matched) {
    const record = buildRecord("approved_by_rule", ruleCheck.reason);
    input.onDecisionRecorded?.(record);
    return {
      approved: true,
      aborted: false,
      decision: "approved_by_rule",
      sdkResult: { kind: "approved" },
      record,
      reason: ruleCheck.reason,
    };
  }

  // 2. Verifica memória "sempre nesta sessão" (exceto quando managedApprovalRequired exige confirmação humana)
  if (!requireOnce && keys.every(item => memory.has(item))) {
    const record = buildRecord("approved_session", label);
    input.onDecisionRecorded?.(record);
    return {
      approved: true,
      aborted: false,
      decision: "approved_session",
      sdkResult: { kind: "approved" },
      record,
      reason: descriptor.sessionRuleLabel,
    };
  }

  // 3. Se não houver handler interativo (ex.: -y sem approve-all ou execução sem TTY), nega explicitamente!
  if (!interactive || !handler) {
    const reason = descriptor.managedApprovalRequired
      ? "Esta ação exige confirmação humana, mesmo com --allow-all. Execute em um terminal interativo sem -y."
      : effectivePolicy.mode === "rules"
        ? `Ação "${descriptor.summary}" não corresponde às regras configuradas em [permissions] e não há confirmação interativa disponível.`
        : `Ação "${descriptor.summary}" requer confirmação (política "${effectivePolicy.mode}"), mas a execução está em modo não interativo. Use --allow-all (--permissions approve-all) ou configure [permissions] em ~/.devx/config.toml.`;
    const record = buildRecord("denied_non_interactive", reason);
    input.onDecisionRecorded?.(record);
    return {
      approved: false,
      aborted: false,
      decision: "denied_non_interactive",
      sdkResult: { kind: "denied-no-approval-rule-and-could-not-request-from-user" },
      record,
      reason,
    };
  }

  // 4. Pergunta interativamente ao usuário
  const promptRequest: PermissionPromptRequest = {
    id,
    workflowId: context.workflowId,
    stageId: context.stageId,
    stageTitle: context.stageTitle,
    agentId: context.agentId,
    attempt: context.attempt,
    ...(context.scope ?? {}),
    category: descriptor.category,
    source: descriptor.source,
    summary: descriptor.summary,
    target: sanitizePermissionText(descriptor.target, input.redact),
    sessionRuleKey: key,
    sessionRuleLabel: label,
    ...(descriptor.details && descriptor.details.length > 0 ? { details: descriptor.details } : {}),
    ...(descriptor.managedApprovalRequired ? { managedApprovalRequired: true } : {}),
    ...(requireOnce ? { noSession: true } : {}),
  };
  input.onPromptRequested?.(promptRequest);

  const response = await handler(promptRequest, signal);
  signal?.throwIfAborted();
  if (response.action === "approve_autopilot" && !descriptor.managedApprovalRequired) {
    const record = buildRecord("approved_by_rule", "piloto automático");
    input.onDecisionRecorded?.(record);
    return {
      approved: true,
      aborted: false,
      decision: "approved_by_rule",
      sdkResult: { kind: "approved" },
      record,
      reason: "piloto automático",
    };
  }

  if (response.action === "approve_session" && !requireOnce) {
    for (const item of keys) memory.remember(item);
    const record = buildRecord("approved_session", label);
    input.onDecisionRecorded?.(record);
    return {
      approved: true,
      aborted: false,
      decision: "approved_session",
      sdkResult: { kind: "approved" },
      record,
    };
  }

  if (response.action === "approve_once" || response.action === "approve_session") {
    const record = buildRecord("approved");
    input.onDecisionRecorded?.(record);
    return {
      approved: true,
      aborted: false,
      decision: "approved",
      sdkResult: { kind: "approved" },
      record,
    };
  }

  if (response.action === "abort") {
    const reason = `Execução abortada pelo usuário ao avaliar permissão para "${descriptor.summary}".`;
    const record = buildRecord("aborted", reason);
    input.onDecisionRecorded?.(record);
    return {
      approved: false,
      aborted: true,
      decision: "aborted",
      sdkResult: { kind: "denied-interactively-by-user" },
      record,
      reason,
    };
  }

  const reason = `Permissão negada pelo usuário para "${descriptor.summary}".`;
  const record = buildRecord("denied", reason);
  input.onDecisionRecorded?.(record);
  return {
    approved: false,
    aborted: false,
    decision: "denied",
    sdkResult: { kind: "denied-interactively-by-user" },
    record,
    reason,
  };
}

/** Alias legado de `describePermissionRequest` mantido por compatibilidade. */
export const describeSdkPermissionRequest = describePermissionRequest;

export function createPermissionHandler(options: {
  readOnlyFiles?: readonly string[];
  /** Diretórios internos do devx protegidos contra leitura/escrita pelo agente (ex.: live/inbox). */
  protectedDirs?: readonly string[];
  /** Arquivos internos secretos do devx protegidos contra leitura/escrita pelo agente (ex.: ui.token). */
  protectedSecretFiles?: readonly string[];
  redact?: (value: string) => string;
  policy: ResolvedPermissionPolicy;
  memory: PermissionSessionMemory;
  context: EvaluatePermissionInput["context"];
  interactive: boolean;
  handler?: PermissionPromptHandler;
  isAutopilotEnabled?: () => boolean;
  signal?: AbortSignal;
  onPromptRequested?: (request: PermissionPromptRequest) => void;
  onDecisionRecorded?: (record: PermissionDecisionRecord) => void;
  onAbortRequested?: (reason: string) => void;
}): RuntimePermissionHandler {
  return async (request, invocation): Promise<RuntimePermissionResult> => {
    const descriptor = describePermissionRequest(
      request,
      invocation,
      options.policy.workingDirectory,
      options.redact,
    );
    const writePaths = request.kind === "write" ? [
      request.fileName, request.resolvedPath,
      ...(request.fileEdits ?? []).flatMap(edit => [edit.before?.path, edit.after?.path]),
    ] : [];
    const readPaths = request.kind === "read" ? [
      request.path, request.resolvedPath,
    ] : [];
    const isInsideDir = (candidate: string, dir: string): boolean => {
      const rel = path.relative(
        canonicalPath(dir, options.policy.workingDirectory),
        canonicalPath(candidate, options.policy.workingDirectory),
      );
      return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
    };
    const isSameFile = (candidate: string, file: string): boolean =>
      path.relative(
        canonicalPath(file, options.policy.workingDirectory),
        canonicalPath(candidate, options.policy.workingDirectory),
      ) === "";

    const hitsArtifact = Boolean(
      options.readOnlyFiles?.some(file => writePaths.some(candidate => candidate && isSameFile(candidate, file))),
    );
    // Defesa em profundidade textual para comandos shell; não substitui isolamento de SO/sandbox
    // contra processos arbitrários do mesmo UID quando o sandbox do runtime estiver desativado.
    const shellCommandText =
      request.kind === "shell"
        ? [
            request.fullCommandText ?? "",
            ...Object.values(request.resolvedPaths ?? {}),
          ].join(" ")
        : "";
    const shellTargetsProtectedUi =
      Boolean(shellCommandText) &&
      (/(?:^|[\s"'=/\\])(?:\.devx[\\/]+(?:ui\.token|ui\.json|live(?:[\\/]+inbox)?)|ui\.token)(?:$|[\s"'/\\;:|&])/i.test(
        shellCommandText,
      ) ||
        Boolean(
          options.protectedDirs?.some((dir) => shellCommandText.includes(dir)) ||
            options.protectedSecretFiles?.some((file) => shellCommandText.includes(file)),
        ));
    const hitsUiProtected = Boolean(
      shellTargetsProtectedUi ||
      options.protectedDirs?.some(dir =>
        [...writePaths, ...readPaths].some(candidate => candidate && isInsideDir(candidate, dir)),
      ) ||
      options.protectedSecretFiles?.some(file =>
        [...writePaths, ...readPaths].some(candidate => candidate && isSameFile(candidate, file)),
      ),
    );
    const evaluated = await evaluatePermissionRequest({
      protectedWrite: hitsArtifact || hitsUiProtected,
      protectedWriteReason: hitsUiProtected
        ? "Estado interno e credenciais do devx ui são protegidos contra acesso do agente."
        : undefined,
      redact: options.redact,
      policy: options.policy,
      memory: options.memory,
      descriptor,
      context: options.context,
      interactive: options.interactive,
      handler: options.handler,
      isAutopilotEnabled: options.isAutopilotEnabled,
      signal: options.signal,
      onPromptRequested: options.onPromptRequested,
      onDecisionRecorded: options.onDecisionRecorded,
    });
    if (evaluated.aborted) {
      options.onAbortRequested?.(evaluated.reason ?? "Execução abortada pelo usuário.");
    }
    return evaluated.sdkResult;
  };
}

/** Alias legado de `createPermissionHandler` mantido por compatibilidade. */
export const createSdkPermissionHandler = createPermissionHandler;
