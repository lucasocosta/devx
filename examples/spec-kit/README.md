# Spec Kit para devx

Conversão independente em PT-BR do núcleo SDD de GitHub Spec Kit (MIT), commit ef49c03881f773da55019f50bc41156a6334ec43. Créditos ao GitHub e contribuidores; licença original incluída.

Instale com `devx workflow add /caminho/examples/spec-kit` e execute no projeto alvo com `devx run "Descreva a funcionalidade" -w spec-kit-devx`. Após editar a origem instalada: `devx workflow update spec-kit-devx`. A única dependência é `builtin:verify-and-test`; não há acesso Git remoto na instalação dessa dependência.

## Permissões e custo

O primeiro pedido de autorização de script ocorre em `capturar-baseline`. Os hooks de `scripts/guard.mjs` conferem plano, checklist, análise, testes e veredito de convergência. O coletor `scripts/coletar-diff.mjs` registra a base e gera evidência após os testes. Scripts e hooks são resolvidos no pacote e executados no diretório de trabalho do projeto. O mock padrão simula essas ações.

Na execução real, revise o código antes de confirmar em `--permissions ask` (padrão). Para automatizar após auditoria, configure `mode = "rules"` em `[permissions]` de `~/.devx/config.toml` com `allow_scripts` restrito ou `trusted_workflows` para IDs integralmente confiáveis. Revise as regras após atualizar o pacote. A política local é ignorada. Escrita e shell exigem autorização própria. Com `-y` ou sem TTY, ações sem autorização prévia são recusadas. Gates obrigatórios continuam exigindo decisão humana.

Defina o orçamento conforme o projeto com `--max-credits` e `--max-calls` ou `[budget]` em `config.toml` (além dos limites `max_attempts` por etapa no manifesto). Cada flag substitui o limite correspondente.

## Execução em worktree Git

Na raiz limpa do repositório com HEAD válido, confira `.gitignore` e execute

```sh
devx doctor --worktree -w spec-kit-devx
devx run "Descreva a mudança" -w spec-kit-devx --worktree
```

Deixe a branch e os commits sob controle do devx. O motor registra checkpoints por etapa raiz. Nos gates, compare o diff da etapa com o acumulado. Revisar com reversão restaura apenas a etapa corrente ou todo o bloco `parallel`. Reverter a revisão preserva a implementação anterior e pode manter a memória de `reuse_session`. Em falha, a worktree fica disponível para `devx resume <runId>`. Confira arquivos e testes ao retomar.

**Antes de aplicar**, use `devx worktree list` e `devx worktree diff <runId>`. O filtro do coletor protege apenas o relatório. Os checkpoints usam `git add -A` e `apply` aplica o patch integral, inclusive arquivos rastreados e novos não ignorados como `.devx/specs/`. Evite segredos. Os arquivos novos já incluídos em checkpoints aparecem no patch do coletor. Os ainda não rastreados aparecem por nome. Se a baseline estiver inválida ou o Git mudar de disponibilidade, confira a origem e restaure a base correta antes de continuar.

Na conclusão, escolha `keep` (padrão com `-y`), `apply` ou `discard`. Se mantiver a worktree, use depois `devx worktree apply <runId>` para aplicar ou `devx worktree discard <runId>` para descartar. Sem `--worktree`, o coletor continua ativo e `--track-changes` oferece rastreamento experimental do SDK.

## Perímetro e inventário

Fonte inventariada: 1100 arquivos fora de .git (410 tests, 308 src, 149 docs, 60 extensions, 49 .github, 27 presets, 18 scripts, 15 templates, 8 workflows e demais documentos/recursos). A listagem completa e evidências de validação ficam fora deste pacote.
Leitura integral do núcleo convertido: `workflows/speckit/workflow.yml`; nove comandos em `templates/commands/` (constitution, specify, clarify, plan, tasks, checklist, analyze, implement, converge); cinco templates de constituição, spec, plano, tarefas e checklist. README.md, AGENTS.md e spec-driven.md foram lidos para contexto. Os comandos concretos prevalecem sobre exemplos históricos da metodologia quando divergirem.
Excluídos: fluxos independentes bugfix e assess e suas extensões; extensões comunitárias, presets e sua composição/overlays, bundles, catálogos, instalador/engine Python, integrações com assistentes, scripts de infraestrutura Bash/PowerShell/Python, testes e documentação geral, CI, publicação Git/PR e criação de branches/worktrees. Inventariar esses módulos não significa leitura integral ou conversão deles. O template de configuração VS Code não participa do núcleo.

## Mapeamento e custo

| Fonte | Etapa devx / decisão |
|---|---|
| Constituição por projeto | constitution, opcional |
| Spec e revisão | spec com gate |
| Clarificação | clarify, delta opcional |
| Plano e pesquisa/modelo/contratos/quickstart | plan, uma captura com seções |
| Decomposição | tasks |
| Checklist adicional | checklist, opcional, decisão do revisor |
| Análise | analysis, opcional, somente leitura |
| Implementação | implementation, progresso separado de tasks |
| Testes | verify → builtin:verify-and-test |
| Convergência | convergence, delta e retorno à implementação |

12 etapas raiz definidas (`constitution`, `spec`, `clarify`, `plan`, `tasks`, `checklist`, `analysis`, `capturar-baseline`, `implementation`, `verify`, `coletar-diff`, `convergence`), quatro opcionais puladas por padrão (`constitution`, `clarify`, `checklist`, `analysis`). Entrevistas e esclarecimentos em `constitution`, `spec`, `clarify` e `checklist` usam `ask_user = true` na própria sessão com persistência em `{{user_inputs}}`. `plan`, `analysis` e `convergence` usam `[stages.on]` para rotear por veredito preservando achados publicados e abrindo gate humano obrigatório (`gate_allow_skip = false`) para bloqueio da análise ou escalonamento da convergência. `implementation` usa `reuse_session = true` em loops de remediação e consome `clarify` + delta publicado em `convergence`, enquanto `scripts/coletar-diff.mjs` fornece o diff pós-testes à convergência e `scripts/guard.mjs` valida `VERDICT: pass`, IDs únicos `CHKxxx`, linhas `- [ ]` malformadas e `WAIVER: CHKxxx | motivo`.

## Operação e decisões humanas

Todos os artefatos usam `.devx/specs/<execução>/`; documentos somente leitura são capturados pelo motor, sem saídas file fictícias. O plano reúne desenho e requisitos efetivos, evitando cópias inline de toda a especificação. Entradas opcionais são required=false. Sem routing automático, stack fixa, MCP ou credenciais.
Não há escrita no store ou no perfil pelo próprio pacote. A proposta de constituição é capturada por execução; adoção permanente exige ação do mantenedor.
Responda às perguntas na própria sessão. No gate, edite o candidato antes de aprovar ou rejeite com orientações. O plano sempre passa por aprovação, inclusive antes de retornar à spec por `revisar`. Rejeite um bloqueio com decisões para regenerar o plano. Somente `VERDICT: pass` no plano e na análise executada libera a implementação.

O checklist opcional exige itens CHK001 a CHK040 únicos e avaliados ou uma dispensa individual `WAIVER: CHK001 | motivo` por item pendente. O hook confere formato e referências. A autoria da decisão depende da revisão humana. O pacote não lê todos os checklists externos de uma árvore .specify.

A convergência conserva tasks.md e publica o delta para a implementação com `remediar`. O progresso acumulado deve acompanhar as notas e os novos IDs. Não há append automático. A rota custa 9 passos por padrão e 13 com todas as opcionais, contando o tester. Cada remediação custa mais 5. Os limites de tentativas das etapas controlam as repetições.

### Evidência e limites

O script compara o commit inicial com a árvore atual, mesmo sem novos commits. Inclui o efeito líquido de alterações preparadas e locais, lista arquivos não rastreados para leitura e sinaliza cortes por tamanho. Arquivos alterados antes da execução podem aparecer no diff. Confira a baseline para atribuir mudanças. O filtro por nome omite o conteúdo de `.devx/`, arquivos de ambiente e padrões sensíveis comuns. Nomes omitidos podem aparecer no inventário. Não há detecção de segredos embutidos em arquivos comuns. Sem Git ou com material truncado, registre a limitação e confira os arquivos necessários antes de aprovar. O mock simula scripts e hooks.

Uma pendência histórica comprovadamente resolvida pelo relatório atual é registrada na revisão. Se faltar apenas evidência, `VERDICT: reverificar` encaminha o parecer para `verify` e preserva a implementação. Falhas de código ou testes continuam voltando ao implementador.
