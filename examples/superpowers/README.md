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

Desenhar (`ask_user`) → revisar-desenho (opcional, `[stages.on]`) → aprovar-desenho (candidato gerado por script) → planejar (`on_fail = desenhar`) → capturar-baseline (`script`) → implementar (`reuse_session`) → verificar (sub-workflow) → coletar-diff (`script` pós-testes) → revisar (`[stages.on]`: `pass`/`fix`/`decidir` com `gate_allow_skip = false`) → entregar. A revisão opcional pode ser ativada com `--run-optional revisar-desenho` ou pulada com `--skip-optional revisar-desenho`; padrão `skip`.

Dúvidas do desenho são resolvidas diretamente na mesma sessão via `ask_user` (persistidas em `{{user_inputs}}`), sem gastar tentativas de erro. Em `revisar`, bloqueantes objetivos (`VERDICT: fix`) voltam automaticamente para `implementar` (que tenta retomar sua sessão preservando progresso e a baseline inicial), enquanto dilemas (`VERDICT: decidir`) abrem um gate humano obrigatório (`gate_allow_skip = false`). O diff rastreado da árvore atual com inventário de arquivos novos e alterações do tester é coletado por `scripts/coletar-diff.mjs` e entregue ao revisor somente leitura. Hooks bloqueiam planejamento com decisões abertas e entrega sem `STATUS: PASS` nos testes ou com `VERDICT: fix` na revisão.

## Permissões e custo

O primeiro pedido de autorização de script ocorre em `aprovar-desenho`. O pacote usa `scripts/conferir-contrato.mjs` para preparar o candidato e conferir desenho, testes e entrega nos hooks. A revisão opcional do desenho recebe o rascunho sem anexos, respostas anteriores ou contexto automático. O coletor `scripts/coletar-diff.mjs` registra a base e gera evidência após os testes. Scripts e hooks são resolvidos no pacote e executados no diretório de trabalho do projeto. O mock padrão simula essas ações.

Na execução real, revise o código antes de confirmar em `--permissions ask` (padrão). Para automatizar após auditoria, configure `mode = "rules"` em `[permissions]` de `~/.devx/config.toml` com `allow_scripts` restrito ou `trusted_workflows` para IDs integralmente confiáveis. Revise as regras após atualizar o pacote. A política local é ignorada. Escrita e shell exigem autorização própria. Com `-y` ou sem TTY, ações sem autorização prévia são recusadas. Gates obrigatórios continuam exigindo decisão humana.

Defina o orçamento conforme o projeto com `--max-credits` e `--max-calls` ou `[budget]` em `config.toml` (além dos limites `max_attempts` por etapa no manifesto). Cada flag substitui o limite correspondente.

## Execução em worktree Git

Na raiz limpa do repositório com HEAD válido, confira `.gitignore` e execute

```sh
devx doctor --worktree -w superpowers-devx
devx run "Descreva a mudança" -w superpowers-devx --worktree
```

Deixe a branch e os commits sob controle do devx. O motor registra checkpoints por etapa raiz. Nos gates, compare o diff da etapa com o acumulado. Revisar com reversão restaura apenas a etapa corrente ou todo o bloco `parallel`. Reverter a revisão preserva a implementação anterior e pode manter a memória de `reuse_session`. Em falha, a worktree fica disponível para `devx resume <runId>`. Confira arquivos e testes ao retomar.

**Antes de aplicar**, use `devx worktree list` e `devx worktree diff <runId>`. O filtro do coletor protege apenas o relatório. Os checkpoints usam `git add -A` e `apply` aplica o patch integral, inclusive arquivos rastreados e novos não ignorados como `.devx/specs/`. Evite segredos. Os arquivos novos já incluídos em checkpoints aparecem no patch do coletor. Os ainda não rastreados aparecem por nome. Se a baseline estiver inválida ou o Git mudar de disponibilidade, confira a origem e restaure a base correta antes de continuar.

Na conclusão, escolha `keep` (padrão com `-y`), `apply` ou `discard`. Se mantiver a worktree, use depois `devx worktree apply <runId>` para aplicar ou `devx worktree discard <runId>` para descartar. Sem `--worktree`, o coletor continua ativo e `--track-changes` oferece rastreamento experimental do SDK.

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

O desenho é um rascunho até a aprovação após a revisão opcional. Rejeite com orientações para voltar ao desenho. Só a versão aprovada segue como `spec`. Nota sobre adaptação: na fonte original (`brainstorming`), a aprovação do desenho é sempre humana; aqui `aprovar-desenho` usa um gate padrão (`gate = "approval"`) para permitir simulações com `-y`, enquanto `revisar-desenho` e `revisar` mantêm gates obrigatórios (`gate_allow_skip = false`) quando escalados. A rota Native é fixa. O agente deixa integração e limpeza para decisão humana na finalização ou depois dela.

São 9 etapas raiz por padrão e 10 com revisão do desenho. Com o tester filho, o percurso custa 10 ou 11 passos. Cada volta por `fix` custa mais 5 passos. Implementação, verificação, coleta e revisão permitem até quatro tentativas cada.

### Evidência e limites

O script compara o commit inicial com a árvore atual, mesmo sem novos commits (incluindo repositórios `UNBORN` sem commit inicial, listando arquivos novos/alterados e respeitando a baseline). Inclui o efeito líquido de alterações preparadas e locais, lista arquivos não rastreados para leitura e sinaliza cortes por tamanho. Arquivos alterados antes da execução podem aparecer no diff. Confira a baseline para atribuir mudanças. O filtro por nome omite o conteúdo de `.devx/`, arquivos de ambiente e padrões sensíveis comuns (ocultando nomes de segredos e hardlinks). Não há detecção de segredos embutidos em arquivos comuns. Fora de um repositório, o script registra `VCS: NO_VCS` com manifesto v2 (SHA-256 em streaming) e gera pseudo-diff seguro para arquivos criados ou modificados desde a baseline; o revisor combina essa evidência com a inspeção direta de código e testes, sem exigir Git. Falhas do Git em um repositório continuam interrompendo a coleta. O mock simula scripts e hooks.

## Limites da validação

Mock valida instalação, schema, resolução e percurso, mas não executa hooks,
agentes ou scripts reais, nem comprova TDD ou qualidade de texto. Contratos dos
hooks precisam de testes reais em projeto descartável; decisões e evidências
continuam dependendo da execução real e revisão humana. Os relatórios de validação
e feedback desta conversão são externos e não integram o pacote distribuível.

Uma pendência histórica comprovadamente resolvida pelo relatório atual é registrada na revisão. Se faltar apenas evidência, `VERDICT: reverificar` encaminha o parecer para `verificar` e preserva a implementação. Falhas de código ou testes continuam voltando ao implementador.
