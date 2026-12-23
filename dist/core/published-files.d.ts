/** Devolve o conteúdo aprovado ao arquivo e guarda em outro caminho o rascunho que estava nele. */
export declare function restoreApprovedFile(file: string, approved: Buffer, workingDirectory: string, draftCopy: () => string | undefined): Promise<void>;
/**
 * Protege o conteúdo aprovado dos arquivos de saída. A etapa que roda de novo grava o rascunho
 * no mesmo caminho, e o conteúdo aprovado volta ao disco se ela terminar sem aprovação.
 */
export declare class PublishedFiles {
    private readonly workingDirectory;
    /** Registra os rascunhos abertos para que uma queda não os confunda com arquivos aprovados. */
    private readonly onDraftsChanged;
    private readonly approved;
    private readonly drafts;
    constructor(workingDirectory: string, 
    /** Registra os rascunhos abertos para que uma queda não os confunda com arquivos aprovados. */
    onDraftsChanged?: (drafts: Array<{
        file: string;
        key: string;
        backupFile?: string;
    }>) => Promise<void>);
    publish(file: string, content: string): void;
    isPublished(file: string): boolean;
    /** Chamado antes de a etapa executar. Só há o que proteger se o caminho já foi publicado. */
    open(file: string, key: string, backupFile?: string): Promise<void>;
    /** A saída da etapa foi aceita. */
    approve(): Promise<void>;
    /** Restaura o conteúdo aprovado e guarda o rascunho no caminho indicado. */
    discard(draftCopy: (key: string, file: string) => string | undefined): Promise<void>;
    private close;
    private notify;
}
