import { z } from "zod";
import { type GovernancePolicy } from "./governance.js";
export declare const RESERVED_BUILTIN_WORKFLOW_IDS: Set<string>;
export type ParsedWorkflowSource = {
    kind: "builtin";
    id: string;
    raw: string;
} | {
    kind: "git";
    url: string;
    canonicalSource: string;
    subpath?: string;
    ref?: string;
    raw: string;
} | {
    kind: "local";
    localPath: string;
    canonicalSource: string;
    raw: string;
};
/**
 * Single source parser shared by CLI `devx workflow add` and `[dependencies]` in `workflow.toml`.
 */
export declare function parseWorkflowSource(rawInput: string, options?: {
    baseDir?: string;
    allowLocal?: boolean;
    allowFileGitUrl?: boolean;
}): ParsedWorkflowSource;
declare const LockNodeSchema: z.ZodObject<{
    id: z.ZodString;
    version: z.ZodString;
    source: z.ZodString;
    source_kind: z.ZodEnum<{
        local: "local";
        git: "git";
    }>;
    ref: z.ZodOptional<z.ZodString>;
    commit: z.ZodOptional<z.ZodString>;
    subpath: z.ZodOptional<z.ZodString>;
    digest: z.ZodString;
    store_dir: z.ZodString;
    installed_at: z.ZodString;
    deps: z.ZodDefault<z.ZodRecord<z.ZodString, z.ZodUnion<readonly [z.ZodString, z.ZodString]>>>;
}, z.core.$strict>;
export type LockNodeEntry = z.infer<typeof LockNodeSchema>;
declare const WorkflowsLockSchema: z.ZodObject<{
    version: z.ZodLiteral<1>;
    roots: z.ZodDefault<z.ZodRecord<z.ZodString, z.ZodString>>;
    nodes: z.ZodDefault<z.ZodRecord<z.ZodString, z.ZodObject<{
        id: z.ZodString;
        version: z.ZodString;
        source: z.ZodString;
        source_kind: z.ZodEnum<{
            local: "local";
            git: "git";
        }>;
        ref: z.ZodOptional<z.ZodString>;
        commit: z.ZodOptional<z.ZodString>;
        subpath: z.ZodOptional<z.ZodString>;
        digest: z.ZodString;
        store_dir: z.ZodString;
        installed_at: z.ZodString;
        deps: z.ZodDefault<z.ZodRecord<z.ZodString, z.ZodUnion<readonly [z.ZodString, z.ZodString]>>>;
    }, z.core.$strict>>>;
}, z.core.$strict>;
export type WorkflowsLockFile = z.infer<typeof WorkflowsLockSchema>;
export declare function serializeWorkflowsLockToml(lock: WorkflowsLockFile): string;
export interface WorkflowStoreOptions {
    homeDir?: string;
    /** Built-in workflow IDs reserved against shadowing by installed workflows. */
    reservedBuiltinIds?: ReadonlySet<string>;
    /** Internal test-only flag allowing `file://` git repositories in unit tests. */
    allowFileGitUrl?: boolean;
    /** Política de governança opcional (ex.: `allowedWorkflowSources`). */
    governance?: GovernancePolicy;
}
export interface InstalledWorkflowReport {
    id: string;
    version: string;
    nodeKey: string;
    source: string;
    sourceKind: "git" | "local";
    ref?: string;
    commit?: string;
    storePath: string;
    dependencies: Record<string, string>;
    requiredMcpServers: string[];
}
export interface WorkflowStoreListEntry {
    id: string;
    nodeKey: string;
    version: string;
    source: string;
    sourceKind: "git" | "local";
    ref?: string;
    commit?: string;
    isRoot: boolean;
    storePath: string;
    deps: Record<string, string>;
    missing?: boolean;
    /** Acompanha `missing` quando a pasta existe, mas o conteúdo mudou: `update` não a substitui. */
    altered?: boolean;
    /** ID de um workflow embutido usado por este nó ou por uma dependência. O nó fica fora do catálogo. */
    builtinConflict?: string;
}
export declare class WorkflowStore {
    readonly devxHomeDir: string;
    readonly storeDir: string;
    readonly lockFilePath: string;
    private readonly lockMutexPath;
    private readonly reservedBuiltinIds;
    private readonly allowFileGitUrl;
    private readonly sourcePolicies;
    constructor(options?: WorkflowStoreOptions);
    /** Aplica a política do harness sem relaxar nem alterar a política de um store compartilhado. */
    withGovernance(policy?: GovernancePolicy): WorkflowStore;
    /**
     * Reads `~/.devx/workflows.lock.toml`. Returns empty lock when the file does not yet exist;
     * throws a clear PT-BR error if the lockfile exists but is corrupted or unreadable.
     */
    readLock(): Promise<WorkflowsLockFile>;
    private validateLock;
    /** Primeiro ID do grafo que pertence a um workflow embutido. */
    findBuiltinConflict(lock: WorkflowsLockFile, rootKey: string): string | undefined;
    private checkStoreDirectory;
    verifyNode(node: LockNodeEntry): Promise<string>;
    resolveNodeStorePath(node: Pick<LockNodeEntry, "store_dir">): string;
    private withStoreLock;
    private writeLockAtomically;
    private publishStagingToStore;
    private materializeSource;
    /**
     * Resolves a workflow source and its transitive `[dependencies]` graph into staged store dirs + candidate nodes.
     */
    private resolveGraphTransaction;
    private pruneLockAndCollectOrphans;
    retainGraph(rootKey: string): Promise<() => Promise<void>>;
    private rollback;
    private pruneOrphanStoreDirs;
    private removeStoreDirsSafely;
    add(rawSource: string, options?: {
        baseDir?: string;
        force?: boolean;
    }): Promise<InstalledWorkflowReport>;
    update(targetId?: string): Promise<InstalledWorkflowReport[]>;
    remove(targetId: string): Promise<{
        removedId: string;
        prunedStoreDirs: string[];
        stillReferencedBy: string[];
    }>;
    list(): Promise<WorkflowStoreListEntry[]>;
}
export {};
