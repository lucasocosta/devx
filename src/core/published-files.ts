import { rm } from "node:fs/promises";
import { readArtifactBytesIfExists, writeWorkspaceArtifact } from "./artifacts.js";

interface OpenDraft {
  key: string;
  /** Bytes, e não texto: uma saída mode="file" pode ser binária ou usar outra codificação. */
  content: Buffer;
  backupFile?: string;
}

/** Devolve o conteúdo aprovado ao arquivo e guarda em outro caminho o rascunho que estava nele. */
export async function restoreApprovedFile(
  file: string,
  approved: Buffer,
  workingDirectory: string,
  draftCopy: () => string | undefined,
): Promise<void> {
  const current = await readArtifactBytesIfExists(file, workingDirectory);
  if (current?.equals(approved)) return;
  const copy = current?.toString("utf8").trim() ? draftCopy() : undefined;
  if (copy) await writeWorkspaceArtifact(copy, workingDirectory, current!);
  await writeWorkspaceArtifact(file, workingDirectory, approved);
}

/**
 * Protege o conteúdo aprovado dos arquivos de saída. A etapa que roda de novo grava o rascunho
 * no mesmo caminho, e o conteúdo aprovado volta ao disco se ela terminar sem aprovação.
 */
export class PublishedFiles {
  private readonly approved = new Map<string, string>();
  private readonly drafts = new Map<string, OpenDraft>();

  constructor(
    private readonly workingDirectory: string,
    /** Registra os rascunhos abertos para que uma queda não os confunda com arquivos aprovados. */
    private readonly onDraftsChanged: (drafts: Array<{ file: string; key: string; backupFile?: string }>) => Promise<void> = async () => {},
  ) {}

  publish(file: string, content: string): void {
    this.approved.set(file, content);
  }

  isPublished(file: string): boolean {
    return this.approved.has(file);
  }

  /** Chamado antes de a etapa executar. Só há o que proteger se o caminho já foi publicado. */
  async open(file: string, key: string, backupFile?: string): Promise<void> {
    const published = this.approved.get(file);
    if (published === undefined || this.drafts.has(file)) return;
    // Edições feitas depois da publicação também voltam: só o rascunho é descartado.
    const content = await readArtifactBytesIfExists(file, this.workingDirectory) ?? Buffer.from(published);
    if (backupFile) await writeWorkspaceArtifact(backupFile, this.workingDirectory, content);
    this.drafts.set(file, { key, content, backupFile });
    await this.notify();
  }

  /** A saída da etapa foi aceita. */
  async approve(): Promise<void> {
    await this.close(async () => {});
  }

  /** Restaura o conteúdo aprovado e guarda o rascunho no caminho indicado. */
  async discard(draftCopy: (key: string, file: string) => string | undefined): Promise<void> {
    await this.close((file, { key, content }) =>
      restoreApprovedFile(file, content, this.workingDirectory, () => draftCopy(key, file)));
  }

  private async close(settle: (file: string, draft: OpenDraft) => Promise<void>): Promise<void> {
    if (!this.drafts.size) return;
    for (const [file, draft] of this.drafts) {
      await settle(file, draft);
      // A cópia só sai depois da restauração: enquanto existir, o rascunho está pendente.
      if (draft.backupFile) await rm(draft.backupFile, { force: true });
      this.drafts.delete(file);
    }
    await this.notify();
  }

  private notify(): Promise<void> {
    return this.onDraftsChanged([...this.drafts].map(([file, { key, backupFile }]) => ({ file, key, backupFile })));
  }
}
