import type { ElicitationAction, ElicitationFieldValue, ElicitationRequest, ElicitationResponse, ElicitationSchema, GateAction, GateDecision, GateKind, HumanApprovalRequest, PermissionCategory, PermissionPromptRequest, PermissionPromptResponse, UserInputRequest, UserInputResponse } from "./types.js";
export declare const LIVE_INBOX_VERSION: 1;
export type LiveInboxKind = "gate" | "ask_user" | "elicitation" | "permission";
export type LiveInboxPermissionAction = "approve_once" | "approve_session" | "approve_autopilot" | "deny" | "abort";
export interface LiveInboxRequestBase {
    version: typeof LIVE_INBOX_VERSION;
    requestId: string;
    runId: string;
    instanceId: string;
    workflowId: string;
    workflowName: string;
    workingDirectory: string;
    repoName: string;
    stageId: string;
    stageTitle: string;
    attempt: number;
    pid: number;
    pidSpace?: string;
    machineId?: string;
    bootId?: string;
    host: string;
    requestedAt: string;
    essentialTruncated?: boolean;
    webReplyBlocked?: boolean;
    webReplyBlockedReason?: string;
    /** Assinatura HMAC-SHA256 autenticando a integridade do pedido gravado pelo engine (sem confiar em texto adulterado em disco). */
    signature?: string;
}
export interface LiveInboxGateRequest extends LiveInboxRequestBase {
    kind: "gate";
    gateKind: GateKind;
    summary: string;
    outputPreview?: string;
    verdict?: {
        field: string;
        value: string;
        target: string;
    };
    diffStat?: string;
    worktreeBranch?: string;
    /** Indica que a prévia (`outputPreview` ou `diffStat`) foi truncada, mas o conteúdo completo pode ser revisado em Artefatos/Alterações. */
    previewTruncated?: boolean;
    allowSkip: boolean;
    allowedActions: GateAction[];
}
export interface LiveInboxAskUserChoice {
    id: string;
    label: string;
}
export interface LiveInboxAskUserRequest extends LiveInboxRequestBase {
    kind: "ask_user";
    question: string;
    choices?: LiveInboxAskUserChoice[];
    allowFreeform: boolean;
    allowDefer: true;
}
export interface LiveInboxElicitationRequest extends LiveInboxRequestBase {
    kind: "elicitation";
    message: string;
    requestedSchema: ElicitationSchema;
    elicitationSource?: string;
    allowedActions: ElicitationAction[];
}
export interface LiveInboxPermissionRequest extends LiveInboxRequestBase {
    kind: "permission";
    category: PermissionCategory;
    categoryLabel: string;
    summary: string;
    target: string;
    details?: string[];
    /** Apenas o rótulo amigável para exibição — NUNCA inclui `sessionRuleKey`. */
    sessionRuleLabel?: string;
    managedApprovalRequired?: boolean;
    noSession?: boolean;
    allowedActions: LiveInboxPermissionAction[];
}
export type LiveInboxRequest = LiveInboxGateRequest | LiveInboxAskUserRequest | LiveInboxElicitationRequest | LiveInboxPermissionRequest;
export type LiveInboxWebSubmission = {
    kind: "gate";
    action: GateAction;
    feedback?: string;
} | {
    kind: "ask_user";
    mode: "choice";
    choiceId: string;
} | {
    kind: "ask_user";
    mode: "freeform";
    answer: string;
} | {
    kind: "ask_user";
    mode: "defer";
} | {
    kind: "elicitation";
    action: "accept";
    content: Record<string, ElicitationFieldValue | undefined>;
} | {
    kind: "elicitation";
    action: "decline" | "cancel" | "defer";
} | {
    kind: "permission";
    action: LiveInboxPermissionAction;
};
export interface SubmitInboxResult {
    ok: boolean;
    status: 202 | 400 | 403 | 409 | 410;
    requestId?: string;
    error?: string;
}
export declare function isValidInboxRequestId(requestId: string): boolean;
export declare function resolveInboxDir(liveDir?: string, homeDir?: string): string;
export interface LiveInboxContextMeta {
    runId: string;
    instanceId: string;
    workflowId: string;
    workflowName: string;
    workingDirectory: string;
    extraRedactPatterns?: readonly RegExp[];
    redactText?: (text: string) => string;
}
export declare function buildGateInboxRequest(meta: LiveInboxContextMeta, request: HumanApprovalRequest, requestId?: `${string}-${string}-${string}-${string}-${string}`): LiveInboxGateRequest;
export declare function buildAskUserInboxRequest(meta: LiveInboxContextMeta, request: UserInputRequest, requestId?: `${string}-${string}-${string}-${string}-${string}`): LiveInboxAskUserRequest;
export declare function buildElicitationInboxRequest(meta: LiveInboxContextMeta, request: ElicitationRequest, requestId?: `${string}-${string}-${string}-${string}-${string}`): LiveInboxElicitationRequest;
export declare function buildPermissionInboxRequest(meta: LiveInboxContextMeta, request: PermissionPromptRequest, requestId?: `${string}-${string}-${string}-${string}-${string}`, options?: {
    allowAutopilot?: boolean;
}): LiveInboxPermissionRequest;
export declare function validateInboxWebPayload(req: LiveInboxRequest, rawBody: Record<string, unknown>): {
    ok: true;
    submission: LiveInboxWebSubmission;
} | {
    ok: false;
    error: string;
};
/**
 * Revalida a submissão Web contra o pedido ORIGINAL em memória no `WorkflowEngine`
 * (nunca confiando exclusivamente no arquivo `.req.json` em disco).
 */
export declare function materializeGateDecision(original: HumanApprovalRequest, submission: LiveInboxWebSubmission): GateDecision | undefined;
export declare function materializeUserInputResponse(original: UserInputRequest, submission: LiveInboxWebSubmission): UserInputResponse | undefined;
export declare function materializeElicitationResponse(original: ElicitationRequest, submission: LiveInboxWebSubmission): ElicitationResponse | undefined;
export declare function materializePermissionResponse(original: PermissionPromptRequest, submission: LiveInboxWebSubmission, options?: {
    allowAutopilot?: boolean;
}): PermissionPromptResponse | undefined;
/**
 * Grava atomicamente a resposta vinda da Web UI sob trava exclusiva por `requestId`.
 * Retorna `202` se aceita, `409` se já respondida, `410` se expirada/morta, `403` se bloqueada para web ou `400` se inválida.
 */
export declare function submitInboxResponse(options: {
    liveDir?: string;
    homeDir?: string;
    requestId: string;
    body: Record<string, unknown>;
    /** Token administrativo da UI obrigatório para verificar `.req.json` e assinar `.res.json` via HMAC. */
    authToken: string;
}): Promise<SubmitInboxResult>;
/**
 * Remove com segurança pares órfãos (`.req.json` + `.res.json`) de processos comprovadamente mortos
 * ou respostas órfãs sem `.req.json`, sempre sob `withFileLock` (sem nunca apagar lock ativo).
 */
export declare function pruneDeadInboxEntries(liveDir?: string, homeDir?: string): Promise<void>;
export declare class LiveInboxReader {
    readonly inboxDir: string;
    private readonly authToken;
    constructor(options: {
        liveDir?: string;
        homeDir?: string;
        authToken: string;
    });
    listActive(): Promise<LiveInboxRequest[]>;
}
export interface RaceWithInboxOptions<TResponse> {
    liveDir: string;
    inboxRequest: LiveInboxRequest;
    upstreamSignal?: AbortSignal;
    pollIntervalMs?: number;
    /** Token obrigatório (fail-closed): assina `.req.json` e exige assinatura HMAC válida em `.res.json`. */
    authToken: string;
    terminalHandler: (signal: AbortSignal) => Promise<TResponse> | TResponse;
    materializeWebResponse: (submission: LiveInboxWebSubmission) => TResponse | undefined;
}
/**
 * Árbitro de vencedor único entre terminal e Web UI, serializado sob trava por `requestId`:
 * - Fail-closed: sem `authToken` válido, nunca publica nem aceita resposta da Web (usa somente terminal).
 * - Assina `.req.json` com HMAC-SHA256 e exige assinatura HMAC válida em `.res.json`.
 * - Quando `inboxRequest.webReplyBlocked` é `true`, exibe apenas aviso na Web e NUNCA aceita `.res.json`.
 * - Revalida todo `.res.json` contra `validateInboxWebPayload(inboxRequest, ...)` + pedido original em memória,
 *   descartando respostas malformadas/inválidas sob trava sem bloquear futuros POSTs válidos.
 * - Quem ganhar primeiro cancela o perdedor via `AbortController` privado sem converter perda em abort/deny/cancel.
 */
export declare function raceHandlerWithInbox<TResponse>(options: RaceWithInboxOptions<TResponse>): Promise<{
    source: "terminal" | "web";
    response: TResponse;
}>;
export interface WaitForInboxOnlyOptions<TResponse> {
    liveDir: string;
    inboxRequest: LiveInboxRequest;
    upstreamSignal?: AbortSignal;
    pollIntervalMs?: number;
    /** Tempo máximo de espera sem resposta da Web (padrão: 30 minutos). */
    timeoutMs?: number;
    /** Token obrigatório (fail-closed): assina `.req.json` e exige assinatura HMAC válida em `.res.json`. */
    authToken?: string;
    /** Permite resolver imediatamente por sinal interno autenticado (ex.: ativação ao vivo de piloto via IPC). */
    onExternalResolve?: (resolveNow: (response: TResponse) => void) => () => void;
    materializeWebResponse: (submission: LiveInboxWebSubmission) => TResponse | undefined;
}
export type WaitForInboxOnlyResult<TResponse> = {
    ok: true;
    response: TResponse;
} | {
    ok: false;
    reason: "no_auth_token" | "web_reply_blocked" | "publish_failed" | "timeout";
    detail?: string;
};
/**
 * Espera EXCLUSIVA pela Web UI para execuções supervisionadas sem TTY (`webOnlyInteractive`):
 * - Nunca lê `stdin` e nunca auto-aprova.
 * - Falha fechado imediatamente se `authToken` faltar, se `webReplyBlocked` for `true`
 *   (ex.: `managedApprovalRequired`, schema sensível, texto truncado) ou se a publicação falhar.
 * - Respeita `upstreamSignal` (abort limpo) e `timeoutMs`, sempre removendo `.req.json`/`.res.json` sob trava.
 */
export declare function waitForInboxOnly<TResponse>(options: WaitForInboxOnlyOptions<TResponse>): Promise<WaitForInboxOnlyResult<TResponse>>;
