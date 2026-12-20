import { readFileSync, realpathSync } from "node:fs";
import { isAbsolute, relative, resolve, sep } from "node:path";

function visible(text) {
  let fence;
  const lines = [];
  for (const line of text.split(/\r?\n/)) {
    const marker = line.match(/^ {0,3}(`{3,}|~{3,})(.*)$/);
    if (marker && !fence) {
      fence = marker[1];
      continue;
    }
    if (fence) {
      if (marker && marker[1].startsWith(fence) && !marker[2].trim()) fence = undefined;
      continue;
    }
    if (/^\s*>/.test(line)) continue;
    if (/^(?: {4}| {0,3}\t)/.test(line)) continue;
    let clean = line.trim().replace(/^[-*]\s+/, "").trim();
    while (/^(\*\*|__)(.+)\1$/.test(clean)) clean = clean.slice(2, -2).trim();
    lines.push(clean.replace(/^(\*\*|__)([a-zA-Z][a-zA-Z0-9_-]*:)\1/, "$2"));
  }
  return lines.join("\n");
}

function readArtifact(payload, key) {
  const inline = payload.artifacts?.[key];
  if (typeof inline === "string" && inline.trim()) return inline;
  const name = payload.artifactPaths?.[key];
  if (typeof name !== "string" || !name || isAbsolute(name) || name.includes("\\") || name.includes(":"))
    throw new Error(`Artefato ${key}: caminho relativo obrigatório.`);
  if (name.split("/").some((part) => part === ".." || part === "." || !part))
    throw new Error(`Artefato ${key}: caminho inválido.`);
  const root = realpathSync(process.cwd());
  const target = realpathSync(resolve(root, name));
  const rel = relative(root, target);
  if (!rel || rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel))
    throw new Error(`Artefato ${key}: caminho fora do projeto.`);
  return readFileSync(target, "utf8");
}

try {
  const payload = JSON.parse(readFileSync(0, "utf8"));
  const mode = process.argv[2];
  if (mode === "candidate") {
    const draft = readArtifact(payload, "rascunho");
    if (Buffer.byteLength(draft) >= 256 * 1024 - 1) throw Error("Reduza o desenho antes da aprovação.");
    process.stdout.write(draft);
  } else if (mode === "design") {
    const spec = visible(readArtifact(payload, "spec"));
    if (!/^DECISOES:[ \t]*FECHADAS[ \t]*$/m.test(spec) || /^DECISOES:[ \t]*ABERTAS[ \t]*$/m.test(spec)) {
      throw new Error("Desenho tem decisões abertas: resolva as pendências e regenere com DECISOES: FECHADAS.");
    }
  } else if (mode === "delivery" || mode === "tests") {
    const testText = visible(readArtifact(payload, "test_report"));
    const lastStatus = [...testText.matchAll(/^(?:\*\*|__)?STATUS(?:\*\*|__)?[ \t]*:[ \t]*(?:\*\*|__)?(PASS|FAIL)(?:\*\*|__)?(?:[ \t]*(?:[-–—:(].*)?)?$/gim)].at(-1);
    if (!lastStatus || lastStatus[1].toUpperCase() !== "PASS") {
      throw new Error("test_report não comprova STATUS: PASS; corrija e verifique antes da entrega.");
    }
  } else {
    throw new Error("Modo desconhecido.");
  }
  if (mode === "delivery") {
    const reviewText = visible(readArtifact(payload, "review"));
    const lastVerdict = [...reviewText.matchAll(/^(?:\*\*|__)?VERDICT(?:\*\*|__)?[ \t]*:[ \t]*(?:\*\*|__)?([a-z0-9_-]+)(?:\*\*|__)?$/gim)].at(-1);
    if (!lastVerdict || !["pass", "decidir"].includes(lastVerdict[1].toLowerCase())) {
      throw new Error("review não comprova aprovação (VERDICT: pass ou decidir aprovado); corrija antes da entrega.");
    }
  }
  if (mode !== "candidate") console.log("Contrato conferido.");
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}
