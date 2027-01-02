import { spawn } from "node:child_process";
import { lstat } from "node:fs/promises";
import path from "node:path";
import { redactSecrets } from "../core/redact.js";
import { createExistingWorktreeContext, GitWorktreeSandbox, isWorktreeGone, } from "../sandbox/git-worktree-sandbox.js";
import { repoDefinesGitFilters } from "./catalog.js";
const GIT_OID_RE = /^[0-9a-f]{40,64}$/i;
const GIT_HEAD_TIMEOUT_MS = 10_000;
function runSafeWorktreeGit(cwd, args) {
    return new Promise((resolve) => {
        let settled = false;
        const chunks = [];
        let total = 0;
        const env = {};
        for (const key of [
            "PATH", "Path", "HOME", "USERPROFILE", "HOMEDRIVE", "HOMEPATH",
            "SYSTEMROOT", "SystemRoot", "PROGRAMDATA", "ProgramData",
            "TMP", "TEMP", "TMPDIR", "LANG", "LC_ALL",
        ]) {
            const val = process.env[key];
            if (val !== undefined)
                env[key] = val;
        }
        // Preserva config de sistema/global (ex.: core.autocrlf no Windows, safe.directory) para
        // manter consistência com GitWorktreeSandbox e evitar falsos "worktree_dirty" por CRLF.
        // Hooks, fsmonitor, diff externo e atributos globais/sistema seguem bloqueados abaixo.
        env.GIT_OPTIONAL_LOCKS = "0";
        env.GIT_TERMINAL_PROMPT = "0";
        env.GIT_ATTR_NOSYSTEM = "1";
        env.GIT_NO_REPLACE_OBJECTS = "1";
        env.GIT_ALLOW_PROTOCOL = "";
        env.GIT_CEILING_DIRECTORIES = path.dirname(cwd);
        const child = spawn("git", [
            "--no-replace-objects",
            "-c", "core.fsmonitor=false",
            "-c", "core.hooksPath=/dev/null",
            "-c", "core.attributesfile=",
            "-c", "diff.external=",
            "-c", "color.ui=false",
            ...args,
        ], {
            cwd,
            env,
            stdio: ["ignore", "pipe", "ignore"],
            windowsHide: true,
        });
        const finish = (ok, stdout = "") => {
            if (settled)
                return;
            settled = true;
            clearTimeout(timer);
            resolve({ ok, stdout });
        };
        const timer = setTimeout(() => {
            try {
                child.kill();
            }
            catch { }
            finish(false);
        }, GIT_HEAD_TIMEOUT_MS);
        timer.unref?.();
        child.stdout?.on("data", (chunk) => {
            if (settled)
                return;
            const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, "utf8");
            total += buf.length;
            if (total > 64 * 1024) {
                try {
                    child.kill();
                }
                catch { }
                finish(false);
                return;
            }
            chunks.push(buf);
        });
        child.once("error", () => finish(false));
        child.once("close", (code) => finish(code === 0, Buffer.concat(chunks).toString("utf8")));
    });
}
export async function readOriginalRepoHead(originalRoot) {
    const res = await runSafeWorktreeGit(originalRoot, ["rev-parse", "HEAD"]);
    if (!res.ok)
        return undefined;
    const out = res.stdout.trim();
    return GIT_OID_RE.test(out) ? out : undefined;
}
async function verifyLiveWorktreeMatchesReviewedCommit(worktreePath, originalRoot, branch, expectedHeadCommit) {
    // Valida filtros/includes no repositório original SEMPRE (inclusive no caso branch-only antes de checkout!)
    if (await repoDefinesGitFilters(originalRoot)) {
        return {
            ok: false,
            error: "worktree_filters_unsupported",
            reason: "O repositório declara filtros ou includes Git customizados. Finalize a worktree pelo terminal.",
        };
    }
    const wtStat = await lstat(worktreePath).catch(() => undefined);
    if (wtStat && wtStat.isDirectory() && !wtStat.isSymbolicLink()) {
        // Fail-closed antes de rodar `git status` na worktree caso .git/config/worktree/attributes declare filtros
        if (await repoDefinesGitFilters(worktreePath)) {
            return {
                ok: false,
                error: "worktree_filters_unsupported",
                reason: "O repositório declara filtros ou includes Git customizados. Finalize a worktree pelo terminal.",
            };
        }
        const headRes = await runSafeWorktreeGit(worktreePath, ["rev-parse", "HEAD"]);
        const liveHead = headRes.ok ? headRes.stdout.trim() : "";
        if (!GIT_OID_RE.test(liveHead) || liveHead !== expectedHeadCommit) {
            return {
                ok: false,
                error: "worktree_head_diverged",
                reason: "O HEAD real da worktree divergiu do commit revisado. Inspecione e resolva no terminal.",
            };
        }
        const statusRes = await runSafeWorktreeGit(worktreePath, [
            "status",
            "--porcelain",
            "--untracked-files=all",
        ]);
        if (!statusRes.ok) {
            return {
                ok: false,
                error: "worktree_status_unavailable",
                reason: "Não foi possível verificar se a worktree possui alterações locais não commitadas.",
            };
        }
        if (statusRes.stdout.trim().length > 0) {
            return {
                ok: false,
                error: "worktree_dirty",
                reason: "A worktree possui alterações locais não commitadas que não constam no diff revisado. Resolva no terminal.",
            };
        }
        return { ok: true };
    }
    // Caso branch-only (pasta já removida, branch mantida): valida o commit real da ref no repositório original
    const refRes = await runSafeWorktreeGit(originalRoot, ["for-each-ref", "--format=%(objectname)", `refs/heads/${branch}`]);
    const refOid = refRes.ok ? refRes.stdout.trim() : "";
    if (!GIT_OID_RE.test(refOid) || refOid !== expectedHeadCommit) {
        return {
            ok: false,
            error: "worktree_head_diverged",
            reason: "A branch da worktree divergiu do commit revisado. Inspecione e resolva no terminal.",
        };
    }
    return { ok: true };
}
/**
 * Executa finalização segura (`apply` ou `discard`) da worktree de uma sessão já encerrada:
 * - Rejeita execuções ainda ativas (`liveReader.getActive(runId)`).
 * - Serializa sob `GitWorktreeSandbox.withRunLock` e relê a sessão mais recente do disco.
 * - Detecta retomadas mais recentes compartilhando a mesma worktree (`409 superseded_by_resume`).
 * - Vincula a ação ao `expectedHeadCommit` (e `expectedOriginalHead` em `apply`) revisados pelo usuário.
 * - Exige digitação exata do nome da branch (`confirmationBranch`) para `discard`.
 * - Em conflito ou divergência, retorna `409` preservando worktree e checkpoints intactos.
 */
export async function executeUiWorktreeAction(options) {
    const { runId, action, expectedHeadCommit, expectedOriginalHead, confirmationBranch, homeDir, sessionStore, liveReader } = options;
    const safeMsg = (text) => redactSecrets(sessionStore.redactText(text));
    if (!GIT_OID_RE.test(expectedHeadCommit)) {
        return { ok: false, status: 400, error: "invalid_expected_head_commit" };
    }
    if (action === "apply") {
        if (!expectedOriginalHead || !GIT_OID_RE.test(expectedOriginalHead)) {
            return {
                ok: false,
                status: 400,
                error: "invalid_expected_original_head",
                reason: "expectedOriginalHead obrigatório para aplicar alterações com segurança.",
            };
        }
    }
    else if (expectedOriginalHead !== undefined && !GIT_OID_RE.test(expectedOriginalHead)) {
        return { ok: false, status: 400, error: "invalid_expected_original_head" };
    }
    // Nunca finaliza worktree de execução ainda ativa!
    const activeLive = await liveReader.getActive(runId);
    if (activeLive && (activeLive.status === "running" || activeLive.status === "awaiting_approval")) {
        return {
            ok: false,
            status: 409,
            error: "run_still_active",
            reason: "A execução ainda está em andamento. Aguarde concluir ou pare-a antes de finalizar a worktree.",
        };
    }
    const initial = await sessionStore.getExact(runId);
    if (!initial) {
        return { ok: false, status: 404, error: "run_not_found" };
    }
    if (!initial.worktree?.enabled) {
        return {
            ok: false,
            status: 409,
            error: "worktree_not_enabled",
            reason: "Esta execução não utiliza worktree Git (--worktree).",
        };
    }
    if (initial.status === "running" || initial.status === "awaiting_approval") {
        return {
            ok: false,
            status: 409,
            error: "run_still_active",
            reason: "A execução ainda não finalizou.",
        };
    }
    const wtSandbox = new GitWorktreeSandbox({ homeDir, existingWorktree: initial.worktree });
    try {
        return await wtSandbox.withRunLock(async () => {
            // Reconfere atividade + sessão mais recente sob a trava!
            const liveUnderLock = await liveReader.getActive(runId);
            if (liveUnderLock && (liveUnderLock.status === "running" || liveUnderLock.status === "awaiting_approval")) {
                return {
                    ok: false,
                    status: 409,
                    error: "run_still_active",
                    reason: "A execução está ativa no momento.",
                };
            }
            const latest = await sessionStore.getExact(runId);
            if (!latest?.worktree ||
                latest.worktree.worktreePath !== initial.worktree.worktreePath ||
                latest.worktree.branch !== initial.worktree.branch) {
                return {
                    ok: false,
                    status: 409,
                    error: "worktree_changed",
                    reason: "A worktree da sessão mudou. Recarregue as alterações.",
                };
            }
            if (!["active", "kept"].includes(latest.worktree.status)) {
                return {
                    ok: false,
                    status: 409,
                    error: "worktree_already_finalized",
                    reason: `Esta worktree já está em estado "${latest.worktree.status}".`,
                };
            }
            // Fail-closed: erro ao listar sessões irmãs aborta a ação para não ignorar retomadas mais novas!
            const allSummaries = await sessionStore.list({ all: true, readOnly: true });
            const others = allSummaries.filter((item) => item.runId !== latest.runId && item.worktree?.worktreePath === latest.worktree.worktreePath);
            if (await isWorktreeGone(latest.worktree)) {
                const closedBy = others.find((item) => item.worktree.status === "applied") ??
                    others.find((item) => item.worktree.status === "discarded");
                if (closedBy) {
                    latest.worktree.status = closedBy.worktree.status;
                    await sessionStore.save(latest);
                    return {
                        ok: false,
                        status: 409,
                        error: "worktree_already_finalized",
                        reason: `A worktree já foi ${closedBy.worktree.status === "applied" ? "aplicada" : "descartada"} pela sessão "${closedBy.runId}".`,
                    };
                }
                return {
                    ok: false,
                    status: 409,
                    error: "worktree_missing",
                    reason: "A pasta da worktree não está mais presente no disco.",
                };
            }
            const newer = others.find((item) => ["active", "kept"].includes(item.worktree.status) &&
                Date.parse(item.startedAt) > Date.parse(latest.startedAt));
            if (newer) {
                return {
                    ok: false,
                    status: 409,
                    error: "superseded_by_resume",
                    reason: `A sessão "${newer.runId}" retomou esta worktree e possui as alterações mais recentes.`,
                };
            }
            // Garante que o registro da sessão E o estado real em disco da worktree batem com o commit revisado!
            if (latest.worktree.headCommit !== expectedHeadCommit) {
                return {
                    ok: false,
                    status: 409,
                    error: "head_commit_mismatch",
                    reason: "Os commits da worktree mudaram desde a última leitura do diff. Recarregue a aba Alterações.",
                };
            }
            const liveCheck = await verifyLiveWorktreeMatchesReviewedCommit(latest.worktree.worktreePath, latest.worktree.originalRoot, latest.worktree.branch, expectedHeadCommit);
            if (!liveCheck.ok) {
                return {
                    ok: false,
                    status: 409,
                    error: liveCheck.error,
                    reason: liveCheck.reason,
                };
            }
            const wtCtx = createExistingWorktreeContext(latest.worktree);
            if (action === "discard") {
                // Comparação exata sem .trim()
                if (typeof confirmationBranch !== "string" || confirmationBranch !== latest.worktree.branch) {
                    return {
                        ok: false,
                        status: 400,
                        error: "branch_confirmation_mismatch",
                        reason: "Digite o nome exato da branch da worktree para confirmar o descarte.",
                    };
                }
                await wtSandbox.discard(wtCtx, { expectedHeadCommit });
                latest.worktree = wtCtx.worktree;
                await sessionStore.save(latest);
                return {
                    ok: true,
                    status: 200,
                    action: "discard",
                    worktreeStatus: latest.worktree.status,
                    branch: safeMsg(latest.worktree.branch),
                    message: safeMsg(`Worktree e branch "${latest.worktree.branch}" descartadas.`),
                };
            }
            // action === "apply": passa expectedOriginalHead E expectedHeadCommit PARA DENTRO de applyToOriginal (sob .apply.lock!)
            const res = await wtSandbox.applyToOriginal(wtCtx, {
                includeNested: false,
                expectedOriginalHead,
                expectedHeadCommit,
            });
            if (!res.applied) {
                if (wtCtx.worktree && wtCtx.worktree.headCommit !== latest.worktree.headCommit) {
                    latest.worktree = wtCtx.worktree;
                    await sessionStore.save(latest);
                }
                return {
                    ok: false,
                    status: 409,
                    error: "apply_conflict",
                    reason: safeMsg(res.reason ?? "Não foi possível aplicar a worktree no repositório original. Worktree e checkpoints preservados."),
                    ...(res.conflicts?.length ? { conflicts: res.conflicts.map(safeMsg) } : {}),
                };
            }
            latest.worktree = wtCtx.worktree;
            await sessionStore.save(latest);
            return {
                ok: true,
                status: 200,
                action: "apply",
                worktreeStatus: latest.worktree.status,
                branch: safeMsg(latest.worktree.branch),
                message: safeMsg(`Alterações da worktree "${latest.worktree.branch}" aplicadas em ${latest.worktree.originalRoot}.`),
            };
        });
    }
    catch (error) {
        const message = safeMsg(error instanceof Error ? error.message : String(error));
        return {
            ok: false,
            status: 409,
            error: "worktree_action_failed",
            reason: message,
        };
    }
}
//# sourceMappingURL=worktree-actions.js.map