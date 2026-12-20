import { execFileSync } from "node:child_process";
import { readFileSync, realpathSync } from "node:fs";
import { isAbsolute, relative, resolve, sep } from "node:path";

// Filtre nomes antes de pedir conteúdo. Cabeçalhos de patch podem conter
// aspas, escapes, renomes e prefixos configurados pelo projeto.
function excluded(name) {
  return name.split(/[\\/]/).some(part =>
    /^(?:\.devx|\.env.*|\.npmrc|\.pypirc|\.netrc|id_(?:rsa|dsa|ecdsa|ed25519)(?:\.pub)?)$|secret|credential|private.?key|\.(?:pem|key|p12|pfx|jks)$/i.test(part));
}

function git(...args) {
  return execFileSync("git", ["--literal-pathspecs", ...args], {
    encoding: "utf8", maxBuffer: 16 * 1024 * 1024, stdio: ["ignore", "pipe", "pipe"],
  });
}

function optionalGit(...args) {
  try { return git(...args).trim(); } catch { return ""; }
}

function baseline(payload) {
  if (payload.artifacts?.baseline) return payload.artifacts.baseline;
  const name = payload.artifactPaths?.baseline;
  if (!name) return "";
  const root = realpathSync(".");
  const file = realpathSync(resolve(root, name));
  const rel = relative(root, file);
  if (isAbsolute(name) || isAbsolute(rel) || rel === ".." || rel.startsWith(`..${sep}`)) throw Error("Baseline fora do projeto.");
  return readFileSync(file, "utf8");
}

function limit(text, bytes) {
  const data = Buffer.from(text);
  return data.length <= bytes ? text : data.subarray(0, bytes).toString() + "\n[conteúdo truncado por tamanho]";
}

function list(names, bytes) {
  return limit(names.map(name => "- " + JSON.stringify(name)).join("\n") || "(nenhum)", bytes);
}

function collect(payload, initial) {
  if (optionalGit("rev-parse", "--is-inside-work-tree") !== "true") {
    return initial ? "## Baseline\nVCS: NO_VCS\nBASE_HEAD: NONE" :
      "## Resumo do Diff\nVCS: NO_VCS\n\n## Diff Completo\n(sem Git disponível)\n\n## Arquivos Novos\n(indisponível)\n\n## Arquivos Omitidos\n(inventário indisponível)";
  }
  const head = optionalGit("rev-parse", "--verify", "HEAD") || "UNBORN";
  const branch = optionalGit("symbolic-ref", "--short", "HEAD") || "detached";
  const omitted = new Set();
  const include = name => {
    if (!excluded(name)) return true;
    omitted.add(name);
    return false;
  };
  const dirty = [], untracked = [];
  // status -z usa nomes relativos à raiz Git mesmo dentro de um subdiretório.
  const prefix = git("rev-parse", "--show-prefix").replace(/\n$/, "");
  for (const entry of git("status", "--porcelain=v1", "-z", "--no-renames", "-uall", "--", ".").split("\0")) {
    if (!entry) continue;
    const name = entry.slice(3 + prefix.length);
    if (!include(name)) continue;
    if (entry.startsWith("??")) untracked.push(name);
    else dirty.push(entry.slice(0, 3) + name);
  }
  if (initial) {
    return [
      "## Baseline", "VCS: git", "BRANCH: " + branch, "BASE_HEAD: " + head,
      "### Alterações pré-existentes", list(dirty, 115000),
      "### Arquivos não rastreados pré-existentes", list(untracked, 115000),
    ].join("\n");
  }
  const previous = baseline(payload);
  const base = previous.match(/^BASE_HEAD: ([a-f0-9]{40}|[a-f0-9]{64}|UNBORN)$/m)?.[1] ?? head;
  const old = new Set(previous.split("### Arquivos não rastreados pré-existentes\n").at(-1).split("\n"));
  const fresh = untracked.filter(name => !old.has("- " + JSON.stringify(name)));
  const existing = untracked.filter(name => old.has("- " + JSON.stringify(name)));
  const tree = base === "UNBORN" ? git("hash-object", "-t", "tree", "--stdin").trim() : base;
  const args = ["diff", "--relative", "--no-ext-diff", "--no-textconv", "--no-color", "--no-renames"];
  const files = git(...args, "--name-only", "-z", tree, "--", ".").split("\0").filter(Boolean).filter(include);
  let patch = "";
  for (let i = 0; i < files.length; i += 32) {
    if (Buffer.byteLength(patch) > 160000) break;
    patch += git(...args, tree, "--", ...files.slice(i, i + 32));
  }
  return [
    "## Resumo do Diff", `VCS: git · branch=${branch} · BASE=${base} · HEAD=${head}`,
    `Rastreados alterados: ${files.length} · Novos não rastreados: ${fresh.length} · Omitidos: ${omitted.size}`,
    "## Diff Completo", patch ? "```diff\n" + limit(patch, 160000) + "\n```" : "(nenhuma alteração rastreada em relação à base)",
    "## Arquivos Novos", list(fresh, 30000),
    "### Pré-existentes", list(existing, 20000),
    "## Arquivos Omitidos", list([...omitted], 20000),
  ].join("\n\n");
}

try {
  const text = collect(JSON.parse(readFileSync(0, "utf8").trim() || "{}"), process.argv[2] === "baseline");
  if (Buffer.byteLength(text) >= 256 * 1024 - 1) throw Error("Evidência excedeu o limite de saída.");
  console.log(text);
} catch (error) {
  console.error("Falha ao coletar evidência:", error.message);
  process.exitCode = 1;
}
