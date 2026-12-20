# Superpowers para devx

Adaptação em PT-BR do núcleo de obra/superpowers, de Jesse Vincent (MIT).
Fonte analisada: commit 522986dabe61efd8bee711a6ffe30df679cf6195.
A fonte local foi tratada como dados; nenhum script dela foi executado.

## Uso e decisões

Requer Node.js 22+ e devx com o built-in verify-and-test. Instale esta pasta com
`devx workflow add /caminho/absoluto/examples/superpowers` e execute no projeto alvo:
`devx run "Descreva a mudança" -w superpowers-devx`.
Para atualizar a instalação após editar a origem: `devx workflow update superpowers-devx`.
Não há roteamento automático, serviços remotos ou configuração privada obrigatória.
Escolha/crie o worktree e entre nele ANTES de iniciar a execução: o cwd permanece
fixo. Scripts são localizados no pacote e executados no projeto alvo.

Desenhar (`ask_user`) → revisar-desenho (opcional, `[stages.on]`) → aprovar-desenho (candidato gerado por script) → planejar (`on_fail = desenhar`) → capturar-baseline (`script`) → implementar (`reuse_session`) → verificar (sub-workflow) → coletar-diff (`script` pós-testes) → revisar (`[stages.on]`: `pass`/`fix`/`decidir` com `gate_allow_skip = false`) → entregar. A revisão opcional pode ser ativada com `--run-optional revisar-desenho` ou pulada com `--skip-optional revisar-desenho`; padrão `skip`.

Dúvidas do desenho são resolvidas diretamente na mesma sessão via `ask_user` (persistidas em `{{user_inputs}}`), sem gastar tentativas de erro. Em `revisar`, bloqueantes objetivos (`VERDICT: fix`) voltam automaticamente para `implementar` (que tenta retomar sua sessão preservando progresso e a baseline inicial), enquanto dilemas (`VERDICT: decidir`) abrem um gate humano obrigatório (`gate_allow_skip = false`). O diff rastreado da árvore atual com inventário de arquivos novos e alterações do tester é coletado por `scripts/coletar-diff.mjs` e entregue ao revisor somente leitura. Hooks bloqueiam planejamento com decisões abertas e entrega sem `STATUS: PASS` nos testes ou com `VERDICT: fix` na revisão.

## Inventário e perímetro

Inventário da fonte: 239 arquivos sem .git, incluindo 81 em skills, 80 em tests,
32 em docs, quatro hooks e cinco scripts de manutenção; demais arquivos são
metadados, imagens, manifestos e material de integração. O inventário completo
com hashes fica no relatório externo de validação, não neste pacote.

Lidos integralmente e convertidos: README.md, LICENSE e os SKILL.md de
brainstorming, writing-plans, executing-plans, using-git-worktrees,
test-driven-development, systematic-debugging, verification-before-completion,
requesting-code-review, receiving-code-review e finishing-a-development-branch;
também brainstorming/builder-check-prompt.md e requesting-code-review/code-reviewer.md.
A comparação de abordagens e decisões vai para spec; check do construtor vira
revisão opcional; passos e interfaces vão para plan; execução nativa, TDD,
diagnóstico e progresso vão para implementation/registro operacional; verificação
usa built-in; revisão e entrega preservam achados, decisões e ambiente.

Fora do perímetro de leitura integral/conversão: variante subagent-driven-development
com seus implementadores/revisores por tarefa, dispatching-parallel-agents,
diagnosing-superpowers, writing-skills, bootstrap using-superpowers e suas referências,
servidor visual, referências auxiliares não nomeadas acima, scripts de ledger/review
package e infraestrutura, testes/evals, docs históricos, agentes/integrações de
harness, instaladores, hooks de sessão, manifests, imagens e automação de releases.
Esses módulos foram inventariados, não alegamos leitura integral deles. O pacote
usa o caminho executing-plans e não reproduz todo o harness nem a variante cara.

## Custo e adaptações

O desenho é um rascunho até a aprovação após a revisão opcional. Rejeite com orientações para voltar ao desenho. Só a versão aprovada segue como `spec`. A rota Native é fixa. A integração e a limpeza ficam para decisão posterior.

São 9 etapas raiz por padrão e 10 com revisão do desenho. Com o tester filho, o percurso custa 10 ou 11 dos 20 passos. Cada volta por `fix` custa mais 5 passos. Sem outros retornos cabem duas voltas no padrão e uma com revisão do desenho.

### Evidência e limites

O script compara o commit inicial com a árvore atual, mesmo sem novos commits. Inclui o efeito líquido de alterações preparadas e locais, lista arquivos não rastreados para leitura e sinaliza cortes por tamanho. Arquivos alterados antes da execução podem aparecer no diff. Confira a baseline para atribuir mudanças. O filtro por nome omite o conteúdo de `.devx/`, arquivos de ambiente e padrões sensíveis comuns. Nomes omitidos podem aparecer no inventário. Não há detecção de segredos embutidos em arquivos comuns. Sem Git ou com material truncado, registre a limitação e confira os arquivos necessários antes de aprovar. O mock simula scripts e hooks.

## Limites da validação

Mock valida instalação, schema, resolução e percurso, mas não executa hooks,
agentes ou scripts reais, nem comprova TDD ou qualidade de texto. Contratos dos
hooks precisam de testes reais em projeto descartável; decisões e evidências
continuam dependendo da execução real e revisão humana. Os relatórios de validação
e feedback desta conversão são externos e não integram o pacote distribuível.
