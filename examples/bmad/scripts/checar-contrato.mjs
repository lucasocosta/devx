import { readFile, realpath } from 'node:fs/promises';
import path from 'node:path';

// O motor executa no projeto alvo; nunca resolva entradas a partir do pacote.
async function content(data, key) {
  if (typeof data.artifacts?.[key] === 'string' && data.artifacts[key].trim()) return data.artifacts[key];
  const file = data.artifactPaths?.[key];
  if (typeof file !== 'string' || !file || path.isAbsolute(file) || file.includes('\\') || file.split('/').includes('..')) throw new Error(`Caminho inválido ou ausente: ${key}`);
  const root = await realpath(process.cwd());
  const resolved = await realpath(path.resolve(root, file));
  const relative = path.relative(root, resolved);
  if (!relative || relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) throw new Error('Artefato fora do projeto');
  return readFile(resolved, 'utf8');
}
function visible(text) {
  return text.replace(/^```[^\n]*\n[\s\S]*?^```[^\n]*$/gm, '').replace(/<!--[\s\S]*?-->/g, '');
}
try {
  let raw = '';
  for await (const chunk of process.stdin) raw += chunk;
  const data = JSON.parse(raw);
  const mode = process.argv[2];
  if (mode === 'plan') {
    const text = visible(await content(data, 'plan'));
    if ((text.match(/^PRONTO: SIM\s*$/gm) ?? []).length !== 1 || (text.match(/^PENDENCIAS: 0\s*$/gm) ?? []).length !== 1 || /^PRONTO: NAO\s*$/m.test(text) || /^PENDENCIAS: [1-9]/m.test(text)) throw new Error('Plano bloqueado: rejeite o gate do plano com respostas e regenere sem pendências');
  } else if (mode === 'review') {
    const text = visible(typeof data.output === 'string' ? data.output : await content(data, 'review')).trim();
    if (!text.endsWith('STATUS: PASS') || /^STATUS: FAIL\s*$/m.test(text)) throw new Error('Revisão sem comprovação: corrija os achados antes do aceite');
  } else throw new Error('Modo desconhecido');
} catch (error) {
  process.stderr.write(`${error.message}\n`);
  process.exitCode = 1;
}
