import { lstatSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { git, optionalGit, parseBaseHeadStrict, readArtifact, safeSliceUtf8 } from "./_common.mjs";

function excluded(name) {
  return name.split(/[\\/]/).some((part) =>
    /^(?:\.devx|\.env.*|\.npmrc|\.pypirc|\.netrc|id_(?:rsa|dsa|ecdsa|ed25519)(?:\.pub)?)$|secret|credential|private.?key|\.(?:pem|key|p12|pfx|jks)$/i.test(
      part,
    ),
  );
}

function insideWorkTree() {
  try {
    if (git("rev-parse", "--is-inside-work-tree").trim() === "true") return true;
    throw Error("O diretório Git não possui árvore de trabalho.");
  } catch (error) {
    for (let dir = process.cwd(); ; dir = dirname(dir)) {
      if (lstatSync(resolve(dir, ".git"), { throwIfNoEntry: false })) throw error;
      if (dirname(dir) === dir) break;
    }
    if (error.code === "ENOENT" || /not a git repository/i.test(error.stderr ?? "")) return false;
    throw error;
  }
}

function formatList(names, bytes) {
  const raw = names.map((name) => "- " + JSON.stringify(name)).join("\n") || "(nenhum)";
  return safeSliceUtf8(raw, bytes).text;
}

const NO_VCS = "## Baseline\nVCS: NO_VCS\nBASE_HEAD: NONE";

function parseGitBaseline(previous, head) {
  if (previous.trimEnd() === NO_VCS) {
    throw Error("Baseline NO_VCS incompatível com o repositório Git atual.");
  }
  const base = parseBaseHeadStrict(previous);
  const lines = previous.replace(/\r\n/g, "\n").trimEnd().split("\n");
  const inventory = lines.indexOf("### Arquivos não rastreados pré-existentes");
  if (
    lines[0] !== "## Baseline" ||
    lines[1] !== "VCS: git" ||
    !/^BRANCH: .+/.test(lines[2] ?? "") ||
    !base ||
    base === "NONE" ||
    inventory < 5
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

function collect(payload, initial) {
  const hasGit = insideWorkTree();
  const previous = initial ? "" : readArtifact(payload, "baseline", { required: true }).replace(/\r\n/g, "\n");
  if (!initial && !hasGit && previous.trimEnd() !== NO_VCS) {
    throw Error("Baseline inválida ou repositório Git indisponível.");
  }
  if (!hasGit) {
    return initial
      ? NO_VCS
      : [
          "## Resumo do Diff",
          "VCS: NO_VCS",
          "## Diff Completo",
          "(projeto sem Git — revise diretamente os arquivos alterados)",
          "## Arquivos Novos",
          "(não disponível sem Git)",
          "## Arquivos Omitidos",
          "(nenhum)",
        ].join("\n\n");
  }

  const head = optionalGit("rev-parse", "--verify", "HEAD") || "UNBORN";
  const branch = optionalGit("symbolic-ref", "--short", "HEAD") || "detached";
  const omitted = new Set();
  const include = (name) => {
    if (!excluded(name)) return true;
    omitted.add(name);
    return false;
  };
  const dirty = [];
  const untracked = [];
  const prefix = git("rev-parse", "--show-prefix").replace(/\n$/, "");
  for (const entry of git("status", "--porcelain=v1", "-z", "--no-renames", "-uall", "--", ".").split("\0")) {
    if (!entry) continue;
    const rawName = entry.slice(3);
    const name = prefix && rawName.startsWith(prefix) ? rawName.slice(prefix.length) : rawName;
    if (!include(name)) continue;
    if (entry.startsWith("??")) untracked.push(name);
    else dirty.push(entry.slice(0, 3) + name);
  }

  if (initial) {
    return [
      "## Baseline",
      "VCS: git",
      "BRANCH: " + branch,
      "BASE_HEAD: " + head,
      "### Alterações pré-existentes",
      formatList(dirty, 100000),
      "### Arquivos não rastreados pré-existentes",
      formatList(untracked, 100000),
    ].join("\n");
  }

  const { base, old } = parseGitBaseline(previous, head);
  const fresh = untracked.filter((name) => !old.has("- " + JSON.stringify(name)));
  const existing = untracked.filter((name) => old.has("- " + JSON.stringify(name)));
  const tree = base === "UNBORN" ? git("hash-object", "-t", "tree", "--stdin").trim() : base;
  const args = ["diff", "--relative", "--no-ext-diff", "--no-textconv", "--no-color", "--no-renames"];
  const files = git(...args, "--name-only", "-z", tree, "--", ".").split("\0").filter(Boolean).filter(include);

  let patch = "";
  let patchTruncated = false;
  for (const file of files) {
    if (Buffer.byteLength(patch, "utf8") >= 150000) {
      patchTruncated = true;
      break;
    }
    const piece = git(...args, tree, "--", file);
    const combined = patch + piece;
    if (Buffer.byteLength(combined, "utf8") > 150000) {
      patch = safeSliceUtf8(combined, 150000).text;
      patchTruncated = true;
      break;
    }
    patch = combined;
  }

  const summary = [
    `VCS: git · branch=${branch} · BASE=${base} · HEAD=${head}`,
    `Rastreados alterados: ${files.length} · Novos não rastreados: ${fresh.length} · Omitidos: ${omitted.size}${patchTruncated ? " · DIFF_TRUNCADO=sim" : ""}`,
  ].join("\n");

  return [
    "## Resumo do Diff",
    summary,
    "## Diff Completo",
    patch ? "```diff\n" + patch + "\n```" : "(nenhuma alteração rastreada em relação à base)",
    "## Arquivos Novos",
    formatList(fresh, 30000),
    "### Pré-existentes",
    formatList(existing, 20000),
    "## Arquivos Omitidos",
    formatList([...omitted], 20000),
  ].join("\n\n");
}

try {
  const payload = JSON.parse(readFileSync(0, "utf8").trim() || "{}");
  const text = collect(payload, process.argv[2] === "baseline");
  if (Buffer.byteLength(text, "utf8") >= 256 * 1024 - 1) throw Error("Evidência excedeu o limite de saída.");
  console.log(text);
} catch (error) {
  console.error("Falha ao coletar evidência:", error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}
