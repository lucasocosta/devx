import { readFile, realpath } from "node:fs/promises";
import path from "node:path";

async function content(data, key) {
  if (typeof data.artifacts?.[key] === "string" && data.artifacts[key].trim()) return data.artifacts[key];
  const file = data.artifactPaths?.[key];
  if (typeof file !== "string" || !file || path.isAbsolute(file) || file.includes("\\") || file.split("/").includes(".."))
    throw new Error(`Caminho inválido ou ausente: ${key}`);
  const root = await realpath(process.cwd());
  const resolved = await realpath(path.resolve(root, file));
  const relative = path.relative(root, resolved);
  if (!relative || relative === ".." || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative))
    throw new Error("Artefato fora do projeto");
  return readFile(resolved, "utf8");
}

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

try {
  process.stdin.setEncoding("utf8");
  let raw = "";
  for await (const chunk of process.stdin) raw += chunk;
  const data = JSON.parse(raw);
  const mode = process.argv[2];
  if (mode === "plan") {
    const text = visible((await content(data, "plan")).replace(/<!--[\s\S]*?(?:-->|$)/g, ""));
    if (
      (text.match(/^PRONTO:[ \t]*SIM[ \t]*$/gm) ?? []).length !== 1 ||
      (text.match(/^PENDENCIAS:[ \t]*0[ \t]*$/gm) ?? []).length !== 1 ||
      /^PRONTO:[ \t]*NAO[ \t]*$/m.test(text) ||
      /^PENDENCIAS:[ \t]*[1-9]/m.test(text)
    ) {
      throw new Error("Plano bloqueado: resolva as pendências no plano (PRONTO: SIM e PENDENCIAS: 0) antes de implementar.");
    }
  } else if (mode === "tests") {
    const testText = visible(await content(data, "test_report"));
    const lastStatus = [...testText.matchAll(/^(?:\*\*|__)?STATUS(?:\*\*|__)?[ \t]*:[ \t]*(?:\*\*|__)?(PASS|FAIL)(?:\*\*|__)?(?:[ \t]*(?:[-–—:(].*)?)?$/gim)].at(-1);
    if (!lastStatus || lastStatus[1].toUpperCase() !== "PASS") {
      throw new Error("test_report não comprova STATUS: PASS; corrija e verifique antes da entrega.");
    }
  } else if (mode === "review") {
    const allowed = new Set(["pass", "reverificar", "patch", "bad_plan", "intent_gap", "defer"]);
    const verdict = typeof data.verdict === "string" ? data.verdict.toLowerCase() : "";
    const last = [...visible(data.output ?? "").matchAll(/^(?:\*\*|__)?VERDICT(?:\*\*|__)?[ \t]*:[ \t]*(?:\*\*|__)?([a-z0-9_-]+)(?:\*\*|__)?$/gim)].at(-1);
    if (!allowed.has(verdict) || (data.output !== undefined && last?.[1].toLowerCase() !== verdict)) {
      throw new Error(`Veredito de triagem inválido ou ausente ("${verdict || "nenhum"}").`);
    }
  } else {
    throw new Error("Modo desconhecido");
  }
} catch (error) {
  process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
  process.exitCode = 1;
}
