# Entrega Adaptativa

Adaptação independente dos conceitos de entrega do BMAD-METHOD v7 para devx, sem vínculo ou endosso de BMad Code, LLC. O ID instalável e o nome são `entrega-adaptativa` e Entrega Adaptativa. BMad e BMAD-METHOD são marcas de BMad Code, LLC. Código e textos adaptados sob MIT; créditos e aviso em LICENSE.

## Uso

Requer Node.js 22+ e devx com agentes/skills built-in. Instale o diretório inteiro a partir de qualquer cwd:

```sh
devx workflow add /caminho/absoluto/examples/bmad
cd /caminho/do/projeto
devx run "Implemente a story descrita em docs/story.md" -w entrega-adaptativa
```

Rota ampla, com todas as análises opcionais:

```sh
devx run "Entregue a story selecionada" -w entrega-adaptativa --run-optional descobrir --run-optional ux --run-optional arquitetura --run-optional retrospectiva
```

O workflow é manual. Para atualização de origem local já instalada, use `devx workflow update entrega-adaptativa`. Não edite o store ou lockfile. Escolha branch/worktree e cwd ANTES da execução; scripts do pacote rodam no projeto alvo. Não é necessário instalar BMAD, Python, uv, renderizadores ou conectores externos.

## Perímetro e origem

Fonte local inspecionada: repositório BMAD-METHOD, commit `466d3822ba28eeff215d08a52500b2aa4df06cf3`. Inventário global: 1103 arquivos fora de .git; skills 571, evals 234, docs 81, docs-site 68, tests 61, tools 47, .github 16 e 25 arquivos de raiz. O inventário integral e a lista exata do núcleo lido ficam no relatório externo de validação; não se alega leitura integral dos módulos excluídos.

Núcleo convertido: docs/start/how-bmad-works.md e orientações de Plan/Build/Finish; skills/method/bmad-build (workflow, etapas 01–05, template de plano, lentes edge-case/verification-gap e checks claims/deletion); bmad-agent-po/references/{spec,slice,validate-checks}.md; templates brief, ux-quick e arch-epic de bmod-method; acceptance-verdict e retro-document da retrospectiva. Esses arquivos foram tratados como dados; seus comandos não foram executados.

| Conceito da fonte | Tradução e limite |
| --- | --- |
| Clarify e brief | descobrir opcional, com problema/público/medida/questões |
| UX e arquitetura proporcionais | ux e arquitetura opcionais, cada qual em uma captura textual; sem mockups nem contract.yaml separados |
| Ticket como spec, IDs estáveis, cortes verticais | planejar consolida uma story selecionada, critérios e plano; backlog futuro permanece proposta |
| Build e plano aprovado | implementar com baseline e relatório de progresso separado; plano imutável |
| Testar independentemente | builtin:verify-and-test recebe somente spec e implementation |
| Lentes e triagem | revisar em leitura, com caminhos alcançáveis, remoções, alegações e regressões silenciosas |
| Learn and adjust | retrospectiva opcional; aceite do epic só com evidência de todas as stories |

Fora de escopo: instaladores, módulos core-tools/toolsmith/founder/creative e extensões externas TEA/GDS/Loop; protocolos do renderizador, menus, slash commands, trackers/MCP, ticket tree mutável e scripts Python, memlog em disco, publicação remota, commits automáticos, retomada por frontmatter legado, rota oneshot sem gates e loops autônomos. A hierarquia programa/iniciativa/epic é contexto para selecionar a story, não execução automática de todo o portfólio. Esta conversão implementa um recorte de entrega; não é uma reprodução de todas as capacidades da fonte.

## Contratos, decisões e custo (v2.0.0)

São onze etapas na raiz: `descobrir` (opc., `ask_user`), `ux` (opc., `ask_user`), `arquitetura` (opc., `ask_user`), `capturar-baseline` (`script`), `planejar` (`ask_user`), `implementar` (`reuse_session`), `verificar` (`verify-and-test`), `coletar-diff` (`script` pós-testes), `lentes-revisao` (`kind = "parallel"` com `lente-cega` isolada apenas no diff + `lente-cobertura` com plano/diff/testes), `revisar` (triagem por causa via `[stages.on]`: `pass`, `patch`, `bad_plan`, `intent_gap`, `defer` com `gate_allow_skip = false`) e `retrospectiva` (opc.).

Dúvidas de produto/UX/arquitetura/plano são respondidas via `ask_user` na própria sessão (disponíveis em `{{user_inputs}}`). A baseline do repositório é gravada fora do loop de implementação e o diff real pós-testes é gerado por `scripts/coletar-diff.mjs` para as duas lentes paralelas somente leitura. A triagem publica achados e roteia de verdade por causa: `patch` retorna ao implementador (que tenta retomar sua sessão), `bad_plan` volta ao planejamento, e `intent_gap`/`defer` abrem gate humano obrigatório (`gate_allow_skip = false`). O hook `scripts/checar-contrato.mjs` bloqueia implementação sem `PRONTO: SIM` / `PENDENCIAS: 0` e confere o veredito de triagem.

O retorno por veredito preserva a triagem e invalida as saídas desde o destino. Registre progresso e KEEP na triagem e confira o histórico de implementation.md em disco antes de gerar novas notas. Uma story termina como built, nunca altera done automaticamente. A retrospectiva publica um relatório; sua aprovação não muda verdict rejected nem fecha tickets. Commit, push, publicação e governança permanecem ações posteriores da pessoa.

### Orçamento de 20 passos

O padrão custa 10 passos e o percurso amplo custa 14. A conta inclui o contêiner de testes e seu filho, o paralelo e suas duas lentes. Uma volta por `patch` custa 8 passos e por `bad_plan` custa 9. Para reservar uma correção, execute até duas opcionais para patch ou uma para replanejamento. A rota com todas as opcionais exige 22 ou 23 passos se houver retorno. Use a API com `maxTotalSteps` suficiente nesse caso ou separe a retrospectiva e análises dispensáveis. Novas falhas também consomem passos. O pacote limita a triagem a duas tentativas.

A lente cega recebe apenas o diff como artefato, sem pedido ou plano no corpo do prompt. O contexto de projeto e o sistema de arquivos continuam compartilhados. O isolamento de leitura depende também das instruções do papel.

### Evidência e limites

O script compara o commit inicial com a árvore atual, mesmo sem novos commits. Inclui o efeito líquido de alterações preparadas e locais, lista arquivos não rastreados para leitura e sinaliza cortes por tamanho. Arquivos alterados antes da execução podem aparecer no diff. Confira a baseline para atribuir mudanças. O filtro por nome omite o conteúdo de `.devx/`, arquivos de ambiente e padrões sensíveis comuns. Nomes omitidos podem aparecer no inventário. Não há detecção de segredos embutidos em arquivos comuns. Sem Git ou com material truncado, registre a limitação e confira os arquivos necessários antes de aprovar. O mock simula scripts e hooks.
