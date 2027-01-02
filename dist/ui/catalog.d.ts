import type { LiveRunReader } from "../core/live-state.js";
import type { SessionStore } from "../core/session-store.js";
import { type WorkflowSourceKind } from "../core/workflow-registry.js";
export interface UiCatalogWorkflow {
    id: string;
    name: string;
    description: string;
    stageCount: number;
    sourceKind: WorkflowSourceKind;
    /** Hash SHA-256 canônico (conteúdo do TOML + caminho real) revalidado pelo filho antes de executar. */
    revision: string;
}
export interface UiCatalogProject {
    catalogId: string;
    canonicalRoot: string;
    repoName: string;
    isGit: boolean;
    isClean: boolean;
    workflows: UiCatalogWorkflow[];
    suggested?: boolean;
}
interface InternalWorkflowMeta extends UiCatalogWorkflow {
    filePath: string;
}
export interface ResolvedLaunchTarget {
    canonicalRoot: string;
    workflowId: string;
    expectedRevision: string;
    workflowFilePath: string;
    isGit: boolean;
    isClean: boolean;
}
/**
 * Valida que `rawCwd` é um diretório local real, sem symlinks externos/não confiáveis,
 * pertencente ao usuário atual no POSIX, retornando seu caminho canônico.
 */
export declare function validateLocalProjectDir(rawCwd: string): Promise<{
    ok: true;
    canonicalRoot: string;
} | {
    ok: false;
    error: string;
}>;
/**
 * Inspeciona `.git/config`, `config.worktree`, `.gitattributes` e `.git/info/attributes`
 * antes de rodar `git status` para evitar execução de filtros clean/smudge/textconv/fsmonitor
 * diretos ou indiretos (`[include]` / `[includeIf]` / `worktreeConfig`).
 */
export declare function repoDefinesGitFilters(canonicalRoot: string): Promise<boolean>;
export declare function inspectGitStatusForUi(canonicalRoot: string): Promise<{
    isGit: boolean;
    isClean: boolean;
}>;
/**
 * Resolve `.devx/workflows` somente se existir como diretório real (não symlink) estritamente contido em `canonicalRoot`.
 */
export declare function resolveSafeLocalWorkflowsDir(canonicalRoot: string): Promise<string | undefined>;
export declare function computeWorkflowRevision(filePath: string): Promise<string | undefined>;
/**
 * Descoberta estática de metadados de workflows para uma raiz canônica já validada:
 * - Lê apenas TOML (built-ins + store instalado + `.devx/workflows` contido na raiz).
 * - Nunca executa hooks, plugins ou scripts.
 * - Rejeita workflows locais cujo caminho real escape da raiz do projeto via symlink.
 */
export declare function discoverStaticWorkflowsForRoot(canonicalRoot: string, homeDir?: string): Promise<InternalWorkflowMeta[]>;
/**
 * Catálogo efêmero em memória vinculado à instância do servidor UI:
 * associa cada `(catalogId, workflowId, revision)` à raiz canônica real validada,
 * impedindo execução de caminhos ou revisões arbitrárias não inspecionadas.
 */
export declare class UiCatalogStore {
    private readonly homeDir;
    private readonly byId;
    private readonly idByRoot;
    constructor(homeDir?: string);
    private upsertEntry;
    resolveProject(rawCwd: string): Promise<{
        ok: true;
        project: UiCatalogProject;
    } | {
        ok: false;
        status: 400 | 403;
        error: string;
    }>;
    listSuggestedProjects(sessionStore: SessionStore, liveReader: LiveRunReader): Promise<UiCatalogProject[]>;
    getLaunchTarget(catalogId: string, workflowId: string, revision: string): {
        ok: true;
        target: ResolvedLaunchTarget;
    } | {
        ok: false;
        status: 400 | 404 | 409;
        error: string;
    };
}
export {};
