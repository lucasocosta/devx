import { readFile, realpath } from 'node:fs/promises';
import path from 'node:path';
const data = JSON.parse(await new Promise((resolve, reject) => {
  let text = ''; process.stdin.setEncoding('utf8');
  process.stdin.on('data', chunk => text += chunk);
  process.stdin.on('end', () => resolve(text)); process.stdin.on('error', reject);
}));
function plain(text) {
  let fenced = false;
  return text.split(/\r?\n/).filter(line => {
    if (/^\s*(```|~~~)/.test(line)) { fenced = !fenced; return false; }
    return !fenced;
  }).join('\n');
}
async function artifact(key, optional = false) {
  const inline = data.artifacts?.[key];
  if (typeof inline === 'string' && inline.trim()) return inline;
  const file = data.artifactPaths?.[key];
  if (!file) { if (optional) return ''; throw new Error(`Artefato obrigatório ausente: ${key}`); }
  if (typeof file !== 'string' || path.isAbsolute(file) || /(^|[\\/])\.\.([\\/]|$)/.test(file)) throw new Error('Caminho de artefato inválido');
  const root = await realpath(process.cwd());
  const resolved = await realpath(path.resolve(root, file));
  const relative = path.relative(root, resolved);
  if (!relative || relative === '..' || relative.startsWith('..' + path.sep) || path.isAbsolute(relative)) throw new Error('Artefato fora do projeto');
  const text = await readFile(resolved, 'utf8');
  if (!text.trim()) throw new Error(`Artefato vazio: ${key}`);
  return text;
}
function pass(text, label) {
  if (!/^STATUS: PASS\s*$/.test(plain(text).trim().split('\n').at(-1))) throw new Error(`${label} bloqueado; corrija sem dispensar pendências:\n${text}`);
}
try {
  const mode = process.argv[2];
  if (mode === 'preflight') {
    pass(await artifact('plan'), 'Plano');
    const checklist = plain(await artifact('checklist', true));
    const pending = [...checklist.matchAll(/^\s*- \[ \] (CHK\d+)\b/gm)].map(m => m[1]);
    const waived = new Set([...checklist.matchAll(/^WAIVER: (CHK\d+) \| (\S.*)$/gm)].map(m => m[1]));
    const blocked = pending.filter(id => !waived.has(id));
    if (blocked.length) throw new Error(`Checklist pendente: ${blocked.join(', ')}. Rejeite o gate de checklist com avaliação ou dispensa explícita por item; aprovação genérica não basta.`);
    const analysis = await artifact('analysis', true);
    if (analysis) pass(analysis, 'Análise');
  } else if (mode === 'tests') pass(await artifact('test_report'), 'Verificação');
  else if (mode === 'verdict') pass(data.output ?? '', 'Convergência');
  else throw new Error('Modo de checagem desconhecido');
} catch (error) { console.error(error.message); process.exitCode = 1; }
