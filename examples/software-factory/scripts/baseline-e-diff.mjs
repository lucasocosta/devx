import { appendFileSync, closeSync, constants, existsSync, fstatSync, lstatSync, mkdirSync, openSync, readdirSync, readFileSync, realpathSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import {
  canonicalPath,
  escapeMarkdownInline,
  fenceFor,
  getEmptyTreeOid,
  git,
  gitWithOptions,
  inspectGitWorkTree,
  isBaseTreeEmptyStrict,
  isExcludedSecretPath,
  loadLoopState,
  optionalGit,
  parseBaseHeadStrict,
  readArtifact,
  safeReadTextFile,
  safeSliceUtf8,
  saveLoopState,
} from "./_common.mjs";

const MAX_DIFF_BYTES = 140_000;
const MAX_UNTRACKED_FILE_BYTES = 64 * 1024;
const MAX_OUTPUT_BYTES = 250 * 1024;

function formatList(names, bytes) {
  const raw = names.map((name) => "- " + JSON.stringify(name)).join("\n") || "(nenhum)";
  return safeSliceUtf8(raw, bytes);
}

/**
 * Valida se um caminho na árvore de trabalho é seguro para entrar em diff/inventário:
 * - Se não existe no disco (remoção real): `{ ok: true, deleted: true }`
 * - Se existe e é arquivo regular único (`nlink === 1`, sem symlink em nenhum segmento): `{ ok: true, deleted: false }`
 * - Se for symlink ou hardlink (`nlink !== 1`): `{ ok: false }` (deve ser omitido sem ler nem listar nome!)
 */
function checkSafeWorkingTreeFile(relPath) {
  const root = realpathSync(".");
  const abs = resolve(root, relPath);
  const rel = relative(root, abs);
  if (!rel || rel === ".." || rel.startsWith(`..${sep}`)) return { ok: false };
  let cursor = root;
  const segments = rel.split(sep).filter(Boolean);
  for (let i = 0; i < segments.length; i++) {
    cursor = join(cursor, segments[i]);
    const st = lstatSync(cursor, { throwIfNoEntry: false });
    if (!st) {
      return { ok: true, deleted: true };
    }
    if (st.isSymbolicLink()) return { ok: false };
    if (i === segments.length - 1) {
      if (!st.isFile() || st.nlink !== 1) return { ok: false };
      return { ok: true, deleted: false, size: st.size };
    }
    if (!st.isDirectory()) return { ok: false };
  }
  return { ok: false };
}

function buildBoundedFencedDiff(rawPatch, maxDiffBytes) {
  if (!rawPatch) return { fenced: "", truncated: false };
  let patch = rawPatch;
  let truncated = false;
  const estimateFenceOverhead = (text) => {
    let maxBt = 2;
    for (const m of text.matchAll(/`{3,}/g)) if (m[0].length > maxBt) maxBt = m[0].length;
    let maxTl = 2;
    for (const m of text.matchAll(/~{3,}/g)) if (m[0].length > maxTl) maxTl = m[0].length;
    return 2 * (Math.min(maxBt, maxTl) + 1) + 16;
  };
  let overhead = estimateFenceOverhead(patch);
  if (Buffer.byteLength(patch, "utf8") + overhead > maxDiffBytes) {
    const budget = Math.max(1024, maxDiffBytes - overhead);
    patch = safeSliceUtf8(patch, budget).text;
    truncated = true;
    overhead = estimateFenceOverhead(patch);
    if (Buffer.byteLength(patch, "utf8") + overhead > maxDiffBytes) {
      // Se ainda assim as cercas ocupam muito espaço (ex.: mistura extrema de crases e tils),
      // recua o texto com folga adicional para garantir fechamento íntegro dentro do limite.
      patch = safeSliceUtf8(patch, Math.max(1024, Math.floor(maxDiffBytes / 3))).text;
    }
  }
  return { fenced: fenceFor(patch, "diff"), truncated };
}

const NO_VCS = "## Baseline\nVCS: NO_VCS\nBASE_HEAD: NONE";

function parseGitBaseline(previous, head) {
  if (previous.trimEnd() === NO_VCS) {
    throw Error("Baseline NO_VCS incompatível com o repositório Git atual.");
  }
  const base = parseBaseHeadStrict(previous);
  const lines = previous.replace(/\r\n/g, "\n").trimEnd().split("\n");
  const inventory = lines.indexOf("### Arquivos não rastreados pré-existentes");
  const hasBlockedVerdict = lines.some((l) => /^VERDICT:\s*(?:bloquear|precisa_git)\s*$/i.test(l));
  const inventoryBody = inventory >= 0
    ? lines.slice(inventory + 1).map((l) => l.trim()).filter((l) => Boolean(l) && !/^VERDICT:\s*pronto$/i.test(l))
    : [];
  if (
    lines[0] !== "## Baseline" ||
    lines[1] !== "VCS: git" ||
    !/^BRANCH: .+/.test(lines[2] ?? "") ||
    !base ||
    base === "NONE" ||
    hasBlockedVerdict ||
    inventory < 5 ||
    inventoryBody.length === 0
  ) {
    throw Error("Baseline Git ausente ou inválida. Restaure a baseline original da execução.");
  }
  if (
    base !== "UNBORN" &&
    (head === "UNBORN" || base.length !== head.length || optionalGit("cat-file", "-t", base) !== "commit")
  ) {
    throw Error("Baseline incompatível com o repositório atual. O commit de origem não está disponível.");
  }
  const old = new Set();
  for (const line of lines.slice(inventory + 1)) {
    if (line.startsWith("- ")) old.add(line);
  }
  return { base, old };
}

function listVisibleWorkspaceEntries(cwd = process.cwd()) {
  return readdirSync(cwd).filter((name) => name !== ".devx" && name !== ".git");
}

function hasStagedIndexEntries() {
  return git("ls-files", "--cached", "-z").length > 0;
}

function collectGitSnapshot(prefix = "") {
  const head = optionalGit("rev-parse", "--verify", "HEAD") || "UNBORN";
  const branch = optionalGit("symbolic-ref", "--short", "HEAD") || "detached";
  const symbolicRef = optionalGit("symbolic-ref", "HEAD") || "";
  const omittedSet = new Set();
  const include = (name) => {
    if (isExcludedSecretPath(name)) {
      omittedSet.add(name);
      return false;
    }
    if (!checkSafeWorkingTreeFile(name).ok) {
      omittedSet.add(name);
      return false;
    }
    return true;
  };
  const dirty = [];
  const untracked = [];
  for (const entry of git("status", "--porcelain=v1", "-z", "--no-renames", "-uall", "--", ".").split("\0")) {
    if (!entry) continue;
    const rawName = entry.slice(3);
    const name = prefix && rawName.startsWith(prefix) ? rawName.slice(prefix.length) : rawName;
    if (!include(name)) continue;
    if (entry.startsWith("??")) untracked.push(name);
    else dirty.push(entry.slice(0, 3) + name);
  }
  return { head, branch, symbolicRef, omittedSet, include, dirty, untracked };
}

function formatGitBaseline({ head, branch, dirty, untracked }, prefix = "") {
  const baseEmpty = head !== "UNBORN" && !prefix && isBaseTreeEmptyStrict(head);
  return [
    "## Baseline",
    "VCS: git",
    "BRANCH: " + branch,
    "BASE_HEAD: " + head,
    "BASE_EMPTY: " + (baseEmpty ? "true" : "false"),
    "### Alterações pré-existentes",
    formatList(dirty, 95_000).text,
    "### Arquivos não rastreados pré-existentes",
    formatList(untracked, 95_000).text,
    "",
    "VERDICT: pronto",
  ].join("\n");
}

function appendUntrackedPseudoDiff(freshFiles, initialPatch) {
  let patch = initialPatch;
  let truncated = false;
  let omittedUnsafe = 0;
  for (const file of freshFiles) {
    if (isExcludedSecretPath(file)) continue;
    const used = Buffer.byteLength(patch, "utf8");
    if (used >= MAX_DIFF_BYTES) {
      truncated = true;
      break;
    }
    const safe = checkSafeWorkingTreeFile(file);
    if (!safe.ok || safe.deleted) {
      omittedUnsafe += 1;
      continue;
    }
    if (safe.size > MAX_UNTRACKED_FILE_BYTES) {
      const note = `diff --git a/${file} b/${file}\nnew file (conteúdo omitido: ${safe.size} bytes > limite de 64 KiB)\n`;
      if (used + Buffer.byteLength(note, "utf8") <= MAX_DIFF_BYTES) patch += note;
      else truncated = true;
      continue;
    }
    let content;
    try {
      content = safeReadTextFile(file, "arquivo novo", { maxBytes: MAX_UNTRACKED_FILE_BYTES });
    } catch {
      omittedUnsafe += 1;
      continue;
    }
    if (content.includes("\0")) {
      const note = `diff --git a/${file} b/${file}\nBinary file (novo)\n`;
      if (used + Buffer.byteLength(note, "utf8") <= MAX_DIFF_BYTES) patch += note;
      else truncated = true;
      continue;
    }
    const bodyLines = content.replace(/\r\n/g, "\n").split("\n");
    if (bodyLines.length > 0 && bodyLines.at(-1) === "") bodyLines.pop();
    const block = [
      `diff --git a/${file} b/${file}`,
      "new file (untracked)",
      "--- /dev/null",
      `+++ b/${file}`,
      `@@ -0,0 +1,${bodyLines.length} @@`,
      ...bodyLines.map((line) => `+${line}`),
      "",
    ].join("\n");
    if (used + Buffer.byteLength(block, "utf8") > MAX_DIFF_BYTES) {
      patch = safeSliceUtf8(patch + block, MAX_DIFF_BYTES).text;
      truncated = true;
      break;
    }
    patch += block;
  }
  return { patch, truncated, omittedUnsafe };
}

function checkInitPlan(gitState, branchLabel) {
  const cwd = realpathSync(process.cwd());
  const statusDesc =
    gitState.kind === "no-repo"
      ? "Pasta vazia sem repositório Git (`.git` ausente)."
      : `Repositório Git vazio sem nenhum commit inicial (\`HEAD\` inexistente / \`UNBORN\`, raiz \`${escapeMarkdownInline(gitState.toplevel)}\`, ref \`${escapeMarkdownInline(branchLabel)}\`).`;

  const actions = [];
  if (gitState.kind === "no-repo") actions.push("- Executar `git init -q -b main` na pasta atual.");
  actions.push(
    '- Criar um commit base com **árvore explicitamente vazia** via `git commit-tree` + `git update-ref HEAD <oid> ""` (não altera nem comita o índice do usuário).',
  );

  return [
    "## Inicialização Git Necessária",
    `- Diretório: \`${escapeMarkdownInline(cwd)}\``,
    `- Diagnóstico: ${statusDesc}`,
    "- Itens pré-existentes na pasta (exceto `.devx`/`.git`): 0",
    "",
    "### Ações que serão executadas se você aprovar",
    ...actions,
    "- Com o commit base vazio (`BASE_EMPTY: true`), a fábrica operará em **modo greenfield**: a prova exigirá caso de teste real verde no `HEAD` (`pass >= 1`) + suíte completa verde + guarda de limites.",
    "",
    "Aprove interativamente para inicializar o Git e prosseguir, ou rejeite/pule para bloquear sem alterar a pasta.",
  ].join("\n");
}

function blockReport(motivo, acao, vcsHeader = NO_VCS) {
  return [
    vcsHeader,
    "BASE_EMPTY: false",
    "",
    "### Inicialização Git Bloqueada",
    motivo,
    "",
    `MOTIVO: ${motivo}`,
    `ACAO: ${acao}`,
    "",
    "VERDICT: bloquear",
  ].join("\n");
}

function blockNoGitReport(customMotivo) {
  const motivo =
    customMotivo ||
    "A fábrica de software exige um repositório Git com commit base (BASE_HEAD) para isolar, provar e auditar limites.";
  return blockReport(
    motivo,
    'Inicialize o repositório manualmente (ex.: `git init -b main && git add ... && git commit -m "chore: initial commit"`) e retome com `devx resume <runId> --from-stage capturar-baseline`, ou use os workflows `feature`, `sdd` ou `superpowers` para pastas sem Git.',
  );
}

function validateGreenfieldInitEligibility(gitState) {
  if (gitState.kind === "no-git-binary") {
    return {
      ok: false,
      motivo: "O executável `git` não foi encontrado no PATH — não é possível inicializar repositório ou executar a fábrica.",
      acao: "Instale o Git no sistema e certifique-se de que `git` está disponível no PATH, ou use os workflows `feature`, `sdd` ou `superpowers`.",
    };
  }
  if (gitState.kind === "git" && gitState.prefix) {
    return {
      ok: false,
      motivo: `A pasta atual é uma subpasta (\`${gitState.prefix}\`) de um repositório Git sem commit inicial (raiz: \`${gitState.toplevel}\`).`,
      acao: "Execute a fábrica na raiz do repositório Git ou crie o commit inicial manualmente na raiz antes de continuar.",
    };
  }
  if (gitState.kind === "git" && hasStagedIndexEntries()) {
    return {
      ok: false,
      motivo: "O repositório Git sem commits (UNBORN) já possui arquivos preparados no índice (`git add`). A fábrica não cria commits sobre um índice ocupado.",
      acao: 'Finalize o commit inicial manualmente (ou limpe o índice) e retome com `devx resume <runId> --from-stage capturar-baseline`.',
    };
  }
  const existingEntries = listVisibleWorkspaceEntries();
  if (existingEntries.length > 0) {
    return {
      ok: false,
      motivo: `A pasta já possui ${existingEntries.length} item(ns) pré-existente(s) sem commit base Git. Criar um commit vazio impediria a guarda de limites e o diff de proteger os arquivos e testes existentes.`,
      acao: 'Inicialize o repositório e faça o commit inicial manualmente (`git init -b main && git add <arquivos> && git commit -m "chore: baseline"`) e retome com `devx resume <runId> --from-stage capturar-baseline`, ou use `feature`, `sdd` ou `superpowers`.',
    };
  }
  return { ok: true };
}

/**
 * A6: Um commit base com árvore vazia só pode rodar em modo greenfield se a pasta
 * estiver realmente vazia no início da captura (sem arquivos pré-existentes invisíveis ao diff/guarda).
 */
function checkEmptyHeadWithExistingFiles(head, prefix, branch) {
  if (head === "UNBORN" || prefix || !isBaseTreeEmptyStrict(head)) return null;
  if (hasStagedIndexEntries()) {
    return blockReport(
      `O commit base atual (${head.slice(0, 8)}) possui árvore vazia, mas o índice Git já contém entradas preparadas (\`git add\`). Executar em modo greenfield deixaria alterações/remoções dessas entradas invisíveis à guarda de limites.`,
      'Finalize ou limpe o índice e faça commit da base antes de rodar a fábrica (`devx resume <runId> --from-stage capturar-baseline`).',
      `## Baseline\nVCS: git\nBRANCH: ${branch}\nBASE_HEAD: ${head}`,
    );
  }
  const existingEntries = listVisibleWorkspaceEntries();
  if (existingEntries.length === 0) return null;
  return blockReport(
    `O commit base atual (${head.slice(0, 8)}) possui árvore vazia, mas a pasta já contém ${existingEntries.length} item(ns) pré-existente(s). Executar em modo greenfield deixaria alterações e exclusões desses arquivos/testes invisíveis à guarda de limites.`,
    'Faça commit dos arquivos pré-existentes (`git add <arquivos> && git commit -m "chore: baseline"`) e retome com `devx resume <runId> --from-stage capturar-baseline`, ou use `feature`, `sdd` ou `superpowers`.',
    `## Baseline\nVCS: git\nBRANCH: ${branch}\nBASE_HEAD: ${head}`,
  );
}

// info/exclude pertence ao diretório comum, inclusive em worktrees e com --separate-git-dir.
function excludeDevx() {
  const common = resolve(git("rev-parse", "--git-common-dir").replace(/\r?\n$/, ""));
  const info = join(common, "info");
  const file = join(info, "exclude");
  const invalid = () => new Error("Caminho inseguro para info/exclude.");
  if (!lstatSync(common).isDirectory() || lstatSync(".git").isSymbolicLink()) throw invalid();
  if (!lstatSync(info, { throwIfNoEntry: false })) mkdirSync(info);
  if (!lstatSync(info).isDirectory()) throw invalid();
  const before = lstatSync(file, { throwIfNoEntry: false });
  if (before && (!before.isFile() || before.nlink !== 1)) throw invalid();
  const fd = openSync(file, constants.O_RDWR | constants.O_APPEND | (constants.O_NOFOLLOW ?? 0) |
    (before ? 0 : constants.O_CREAT | constants.O_EXCL), 0o644);
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.nlink !== 1 || (before && (before.dev !== stat.dev || before.ino !== stat.ino))) throw invalid();
    const current = readFileSync(fd, "utf8");
    if (!current.split(/\r?\n/).some(line => /^\/?\.devx\/? *$/.test(line))) {
      const eol = current.includes("\r\n") ? "\r\n" : "\n";
      const prefix = current && !current.endsWith("\n") ? eol : "";
      appendFileSync(fd, `${prefix}.devx/${eol}`, "utf8");
    }
  } finally {
    closeSync(fd);
  }
  if (git("ls-files", "--others", "--exclude-standard", "--", ".devx/")) throw invalid();
}

function initGitBaseline(payload) {
  const gitState = inspectGitWorkTree();
  // M3: se o usuário já inicializou o Git manualmente com um commit válido antes de retomar, recaptura sem mutar!
  if (gitState.kind === "git") {
    const currentHead = optionalGit("rev-parse", "--verify", "HEAD") || "UNBORN";
    if (currentHead !== "UNBORN") {
      const snapshot = collectGitSnapshot(gitState.prefix);
      // A6: aplica a mesma restrição de pasta vazia caso o commit manual seja vazio mas existam arquivos soltos
      const blockedExisting = checkEmptyHeadWithExistingFiles(snapshot.head, gitState.prefix, snapshot.branch);
      if (blockedExisting) return blockedExisting;
      return formatGitBaseline(snapshot, gitState.prefix);
    }
  }

  // A2: autorização estritamente vinculada à decisão humana do motor nesta execução, pasta, tipo de repo e ref
  const decision = payload.stageDecisions?.["capturar-baseline"];
  const engineApprovedByHuman =
    Boolean(decision) &&
    decision.status === "passed" &&
    decision.gateAction === "approve" &&
    decision.autoApproved === false;

  const { stateRel, state: loopState } = loadLoopState(payload.artifactsDir);
  const currentCwd = canonicalPath(process.cwd());
  const currentToplevel = gitState.kind === "git" ? canonicalPath(gitState.toplevel) : "";
  const currentRef = gitState.kind === "git" ? (optionalGit("symbolic-ref", "HEAD") || "HEAD") : "";
  const proposal = loopState.gitInitProposal;
  const proposalMatches =
    Boolean(proposal) &&
    typeof payload.runId === "string" &&
    payload.runId.length > 0 &&
    proposal.runId === payload.runId &&
    proposal.cwd === currentCwd &&
    proposal.kind === gitState.kind &&
    (proposal.toplevel ?? "") === currentToplevel &&
    (proposal.symbolicRef ?? "") === currentRef;

  if (!engineApprovedByHuman || !proposalMatches) {
    return blockNoGitReport(
      "A inicialização automática do Git exige aprovação humana interativa explícita no gate da etapa capturar-baseline com o mesmo diretório, estado Git e ref da proposta (não aceita -y, Pular, pré-carga direta ou mudança de contexto durante o gate).",
    );
  }

  // Revalida todas as pré-condições após a aprovação humana (A1/A6/M4)
  const check = validateGreenfieldInitEligibility(gitState);
  if (!check.ok) {
    return blockReport(check.motivo, check.acao);
  }

  if (gitState.kind === "no-repo") {
    git("init", "-q", "-b", "main");
  }

  try {
    excludeDevx();
  } catch {
    return blockReport(
      "Não foi possível excluir .devx/ com segurança em info/exclude do Git.",
      "Confira os links, as permissões e as regras de exclusão do repositório e retome em capturar-baseline.",
    );
  }

  // A1: constrói o commit exclusivamente com árvore vazia via plumbing + update-ref condicional (oldvalue = ""), sem tocar no índice!
  const emptyTree = getEmptyTreeOid();
  const commitOid = gitWithOptions(["commit-tree", emptyTree, "-m", "chore: baseline inicial (devx)"], {
    env: {
      GIT_AUTHOR_NAME: "devx-factory",
      GIT_AUTHOR_EMAIL: "devx-factory@local",
      GIT_COMMITTER_NAME: "devx-factory",
      GIT_COMMITTER_EMAIL: "devx-factory@local",
    },
  }).trim();
  git("update-ref", "-m", "devx-factory: baseline inicial vazia", "HEAD", commitOid, "");

  // Confirma integridade da árvore resultante
  const resultingTree = git("rev-parse", "--verify", "HEAD^{tree}").trim();
  if (resultingTree !== emptyTree) {
    throw Error("Árvore do commit inicial criado não corresponde à árvore vazia esperada.");
  }

  // Consome a proposta de inicialização
  if (stateRel) {
    loopState.gitInitProposal = null;
    saveLoopState(stateRel, loopState);
  }

  const snapshot = collectGitSnapshot("");
  if (snapshot.head === "UNBORN") {
    throw Error("Não foi possível criar o commit base inicial no repositório Git.");
  }
  return formatGitBaseline(snapshot, "");
}

function collect(payload, mode) {
  if (mode === "init") return initGitBaseline(payload);
  if (mode === "block-no-git") return blockNoGitReport();

  const initial = mode === "baseline";
  const gitState = inspectGitWorkTree();

  if (gitState.kind === "no-git-binary") {
    if (initial) {
      const check = validateGreenfieldInitEligibility(gitState);
      return blockReport(check.motivo, check.acao);
    }
    throw Error("Executável git não encontrado no PATH.");
  }

  const hasGit = gitState.kind === "git";
  const previous = initial ? "" : readArtifact(payload, "baseline", { required: true }).replace(/\r\n/g, "\n");
  if (!initial && !hasGit) {
    throw Error("Baseline inválida ou repositório Git indisponível.");
  }

  const rejectedInit = initial && ((Number(payload.attempt) || 1) > 1 || Boolean(payload.feedback?.trim()));
  if (!hasGit) {
    if (rejectedInit) return blockNoGitReport();
    const check = validateGreenfieldInitEligibility(gitState);
    if (!check.ok) return blockReport(check.motivo, check.acao);
    const { stateRel, state: loopState } = loadLoopState(payload.artifactsDir);
    if (stateRel) {
      loopState.gitInitProposal = {
        cwd: canonicalPath(process.cwd()),
        runId: payload.runId || "",
        kind: gitState.kind,
        toplevel: "",
        symbolicRef: "",
      };
      saveLoopState(stateRel, loopState);
    }
    return [
      NO_VCS,
      "BASE_EMPTY: true",
      "",
      checkInitPlan(gitState, "main"),
      "",
      "VERDICT: precisa_git",
    ].join("\n");
  }

  const snapshot = collectGitSnapshot(gitState.prefix);
  if (initial) {
    if (snapshot.head === "UNBORN") {
      if (rejectedInit) return blockNoGitReport();
      const check = validateGreenfieldInitEligibility(gitState);
      if (!check.ok) {
        return blockReport(
          check.motivo,
          check.acao,
          `## Baseline\nVCS: git\nBRANCH: ${snapshot.branch}\nBASE_HEAD: UNBORN`,
        );
      }
      const { stateRel, state: loopState } = loadLoopState(payload.artifactsDir);
      if (stateRel) {
        loopState.gitInitProposal = {
          cwd: canonicalPath(process.cwd()),
          runId: payload.runId || "",
          kind: gitState.kind,
          toplevel: canonicalPath(gitState.toplevel),
          symbolicRef: snapshot.symbolicRef || "HEAD",
        };
        saveLoopState(stateRel, loopState);
      }
      return [
        "## Baseline",
        "VCS: git",
        "BRANCH: " + snapshot.branch,
        "BASE_HEAD: UNBORN",
        "BASE_EMPTY: true",
        "",
        checkInitPlan(gitState, snapshot.symbolicRef || snapshot.branch),
        "",
        "VERDICT: precisa_git",
      ].join("\n");
    }
    // A6: bloqueia se HEAD já é um commit vazio mas a pasta contém arquivos pré-existentes soltos
    const blockedExisting = checkEmptyHeadWithExistingFiles(snapshot.head, gitState.prefix, snapshot.branch);
    if (blockedExisting) return blockedExisting;
    return formatGitBaseline(snapshot, gitState.prefix);
  }

  const { head, branch, untracked } = snapshot;
  const omittedSet = new Set(snapshot.omittedSet);
  const { base, old } = parseGitBaseline(previous, head);
  const fresh = untracked.filter((name) => !old.has("- " + JSON.stringify(name)));
  const existing = untracked.filter((name) => old.has("- " + JSON.stringify(name)));
  const tree = base === "UNBORN" ? getEmptyTreeOid() : base;
  const args = ["diff", "--relative", "--no-ext-diff", "--no-textconv", "--no-color", "--no-renames"];
  const rawFiles = git(...args, "--name-only", "-z", tree, "--", ".").split("\0").filter(Boolean);
  const files = [];
  for (const file of rawFiles) {
    if (isExcludedSecretPath(file) || !checkSafeWorkingTreeFile(file).ok) {
      omittedSet.add(file);
      continue;
    }
    files.push(file);
  }

  let patch = "";
  let patchTruncated = false;
  for (const file of files) {
    if (Buffer.byteLength(patch, "utf8") >= MAX_DIFF_BYTES) {
      patchTruncated = true;
      break;
    }
    const piece = git(...args, tree, "--", file);
    const combined = patch + piece;
    if (Buffer.byteLength(combined, "utf8") > MAX_DIFF_BYTES) {
      patch = safeSliceUtf8(combined, MAX_DIFF_BYTES).text;
      patchTruncated = true;
      break;
    }
    patch = combined;
  }

  let extraOmitted = 0;
  if (fresh.length > 0 && !patchTruncated) {
    const withNew = appendUntrackedPseudoDiff(fresh, patch);
    patch = withNew.patch;
    patchTruncated = patchTruncated || withNew.truncated;
    extraOmitted = withNew.omittedUnsafe;
  }

  const omittedCount = omittedSet.size + extraOmitted;

  const fencedResult = buildBoundedFencedDiff(patch, MAX_DIFF_BYTES);
  patchTruncated = patchTruncated || fencedResult.truncated;

  const freshList = formatList(fresh, 25_000);
  const existingList = formatList(existing, 15_000);
  const anyTruncated = patchTruncated || freshList.truncated || existingList.truncated;
  const baseEmpty = base !== "UNBORN" && head === base && !gitState.prefix && isBaseTreeEmptyStrict(base);
  const summary = [
    `VCS: git · branch=${branch} · BASE=${base} · HEAD=${head}${baseEmpty ? " · MODO=greenfield" : ""}`,
    `Rastreados alterados: ${files.length} · Novos não rastreados: ${fresh.length} · Omitidos: ${omittedCount}${anyTruncated ? " · DIFF_TRUNCADO=sim" : ""}`,
  ].join("\n");

  const diffBody = fencedResult.fenced
    ? fencedResult.fenced
    : files.length > 0 || fresh.length > 0
      ? "(conteúdo omitido por limite ou filtro de segurança; consulte a lista de arquivos)"
      : "(nenhuma alteração detectada em relação à base)";

  return [
    "## Resumo do Diff",
    summary,
    "## Diff Completo",
    diffBody,
    "## Arquivos Novos",
    freshList.text,
    "### Pré-existentes",
    existingList.text,
    "## Arquivos Omitidos",
    omittedCount > 0
      ? `Omitidos por política de segurança/sigilo ou hardlink: ${omittedCount} arquivo(s) (nomes ocultados).`
      : "(nenhum)",
  ].join("\n\n");
}

try {
  const payload = JSON.parse(readFileSync(0, "utf8").trim() || "{}");
  const raw = collect(payload, process.argv[2] || "diff");
  const bounded = safeSliceUtf8(raw, MAX_OUTPUT_BYTES).text;
  console.log(bounded);
} catch (error) {
  console.error("Falha ao coletar evidência:", error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}
