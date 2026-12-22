# Histórico de alterações

Este arquivo segue o formato [Keep a Changelog](https://keepachangelog.com/pt-BR/1.1.0/).
As versões publicadas seguem [Versionamento Semântico](https://semver.org/lang/pt-BR/).

## [Não lançado]

### Alterado

- Sessões, índice do histórico e cassettes de `--record` usam JSON Lines (`.jsonl`), com um registro por linha e um marcador final que permite recusar arquivos truncados.
- Sessões em JSON são convertidas em lotes no próximo uso do histórico. Cada original só é removido depois que a cópia é relida e comparada com ele. Registros inválidos são mantidos. Versões anteriores do devx não leem sessões convertidas.
- `--replay` continua aceitando cassettes em JSON. A saída de `--json` não mudou.

### Adicionado

- `devx history migrate [cassette.json...] [--dry-run] [--json]` converte sessões ou cassettes. O `devx doctor` informa conversões pendentes.

## [1.2.0] - 2026-12-22

- Os comandos `devx mcp list`, `devx mcp login <id>` e `devx mcp logout <id>` permitem listar servidores e gerenciar o login OAuth pelo navegador para MCP HTTP sem headers estáticos.
- A TUI pede confirmação antes de abrir o navegador e continua a etapa após o login. Esc cancela a execução.
- O devx guarda as credenciais por servidor e URL no cofre do sistema. Quando o servidor responde com 401, tenta renovar a credencial se houver token de renovação.

## [1.1.0] - 2026-12-21

- `session_group` permite retomar uma conversa entre etapas sequenciais do mesmo agente. O comportamento de `reuse_session` continua restrito à mesma etapa.
- `read_only` limita as ferramentas do agente à leitura e às perguntas declaradas. A integração reconhece buscas `rg` quando `grep` está autorizado e envia recusas no formato aceito pelo SDK nativo.
- A skill de autoria e a documentação incluem exemplos, restrições e medições. O generalista é experimental. Os fluxos distribuídos do Superpowers, BMAD e Spec Kit permanecem inalterados.
- O repositório inclui evals de continuidade com cenários de documentação e código. As execuções reais são opcionais e consomem créditos.

## [1.0.4] - 2026-12-21

- O motor lista todas as seções obrigatórias de saída mesmo quando os títulos aparecem em documentos de entrada.
- Quando falta uma seção obrigatória ou o hook de testes rejeita o formato do status, o agente pode corrigir a resposta uma vez dentro do limite da etapa. Se o formato continuar inválido, a execução para.
- Superpowers 2.0.2, BMAD 2.0.1 e Spec Kit 2.0.1 distinguem pendências históricas resolvidas de lacunas atuais. O veredito `reverificar` devolve uma lacuna de evidência ao tester. Atualize os workflows instalados separadamente.
- As avaliações offline dos três fluxos integram a CI. As rodadas com GPT-6 Luna são opcionais.

## [1.0.3] - 2026-12-21

### Corrigido

- O tester pode pedir confirmação humana de critérios que exigem interação externa. Adiar interrompe a execução na verificação, sem repetir a implementação.
- O diagnóstico apresenta a causa registrada pelo tester e as orientações priorizam ferramentas equivalentes disponíveis no ambiente.
- O motor protege os arquivos de tarefas e relatórios independentes contra pedidos de edição do implementador e detecta alterações durante a etapa.
- Superpowers, BMAD e Spec Kit recebem a correção pelo `verify-and-test` embutido. Não é necessário reinstalar esses workflows quando utilizam essa dependência.

## [1.0.2] - 2026-12-20

### Alterado

- O motor usa os limites de tentativas de cada etapa e os orçamentos configurados. A API mantém `maxTotalSteps` opcional e remove o teto padrão de 20 passos.
- A CLI e a TUI informam o motivo da parada. Após uma interrupção, `Ctrl+R` retoma com novas tentativas e `Ctrl+A` permite escolher a etapa e incluir uma orientação.
- Se um limite bloquear o retorno solicitado pelo revisor, a retomada recupera o destino e o parecer, inclusive em sessões da v1.0.0 e v1.0.1.
- O Superpowers 2.0.1 dispensa o diff em projetos sem Git e revisa diretamente o código e os testes. Atualize a instalação do workflow com `devx workflow update superpowers-devx`.

## [1.0.1] - 2026-12-20

### Alterado

- A TUI agrupa aprovações automáticas por etapa e tentativa. `Ctrl+D` exibe cada decisão com caminhos relativos ao projeto. Recusas e aprovações manuais continuam visíveis.
- A etapa em execução abre automaticamente e se recolhe ao terminar, respeitando a escolha manual.
- Rolar para cima pausa o acompanhamento. Voltar ao final com o mouse, `PgDn` ou `End` retoma a rolagem automática.

## [1.0.0] - 2026-12-20

### Adicionado

- Base de publicação da v1.0.0: CI em Linux e Windows com Node.js 22, licença MIT e guias atualizados.
- Redação de formatos claros de credenciais no histórico e nos cassettes, preservando hashes Git, UUIDs e caminhos comuns.

### Corrigido

- `reuse_session = true` preserva o handle da sessão limpa após uma revisão humana sem reversão no gate, permitindo entregar o feedback na sessão retomada.
- No Windows, a retomada de sessões reconhece caminhos equivalentes e a instalação de workflows via Git usa uma configuração global isolada.
- Fixtures de testes com permissões POSIX, links simbólicos e URLs Git ajustados para execução multiplataforma.

### Contrato de estabilidade da v1.0.0

- São estáveis os comandos documentados da CLI, os manifestos TOML de workflows/agentes/tools, os contratos de artefatos, scripts e hooks, os gates, o roteamento por vereditos e as políticas documentadas de configuração e permissões. Mudanças incompatíveis nesses contratos exigem uma versão principal.
- A estrutura persistida de sessões/cassettes é versionada; a retomada respeita validação de compatibilidade, recursos disponíveis e integridade da worktree. Não há garantia de disponibilidade indefinida de handles externos do SDK.
- `--sandbox`, `--track-changes` e `rewind` permanecem **experimentais**, dependentes das capacidades e políticas do Copilot SDK/CLI. Podem mudar em versões secundárias; `--sandbox required` falha quando a proteção exigida não pode ser aplicada. O rewind exige confirmação humana.
- A sandbox Git de `--worktree` oferece isolamento de alterações e checkpoints; processos continuam com os acessos do usuário. Respostas de modelos, catálogo, preços e disponibilidade dos serviços externos não integram a garantia de estabilidade do devx.

## [0.14.0]

### Adicionado

- Piloto automático alternável na TUI, configuração global de modelo e atualização do fluxo de autoria e dos exemplos.

## [0.13.1]

### Corrigido

- Exibição e rolagem de todas as etapas de workflows longos na TUI.

## [0.13.0]

### Adicionado

- Sandbox Git por worktree, checkpoints de etapas, prévia de diff, reversão parcial, retomada e aplicação das alterações.

## [0.12.0]

### Adicionado

- Anexos nativos de arquivos, seleções e imagens; formulários de elicitation.

## [0.11.0]

### Adicionado

- Política unificada de permissões, autenticação de shell com entrada mascarada e sandbox opcional do SDK.

## [0.10.0]

### Adicionado

- Steering durante execução, `max_tool_turns`, orçamento `[budget]` e compactação configurável.

## [0.9.0]

### Adicionado

- Vereditos `[stages.on]`, `ask_user`, `for_each`, branches `parallel` e reuso de sessões; exemplos de workflows v2.0.0.

## [0.8.1]

### Adicionado

- Pacotes instaláveis de exemplo: Superpowers, BMAD e Spec Kit.

## [0.8.0]

### Adicionado

- Workflow `workflow-author`, skill portátil de autoria, verificação independente e recursos sem dependência de uma stack específica.

## [0.7.0]

### Adicionado

- Contexto automático do projeto e diagnóstico preflight `devx doctor`.

## [0.6.0]

### Adicionado

- Etapas opcionais com decisão antes da execução, custo zero ao pular e opções correspondentes na CLI.

## [0.5.1]

### Corrigido

- Resumo atual no accordion recolhido após recuperação de erros.

## [0.5.0]

### Adicionado

- Histórico de sessões, métricas de gastos, retomada e visualizador na TUI.

## [0.4.0]

### Adicionado

- Workflows autocontidos, composição com sub-workflows e distribuição por Git.

## [0.3.1]

### Corrigido

- Ordem fixa da lista de workflows ao mover o seletor na TUI.

## [0.3.0]

### Adicionado

- Etapas de script, hooks `before`/`after`, tools customizadas, servidores MCP e guias de uso.

## [0.2.7]

### Adicionado

- Artefatos TOML declarativos, entrega inline/por caminho, retomada com artefatos pré-carregados e workflow SDD.

## [0.2.6]

### Adicionado

- Feed agrupado por agente, inspetor com janela de contexto e cliques do mouse.

## [0.2.5]

### Corrigido

- Limpeza da tela cheia, dimensionamento ConPTY e contagem de AI Credits por sessão.

## [0.2.4]

### Adicionado

- TUI em tela cheia e uso de AI Credits por sessão; ajustes de largura no Windows.

## [0.2.3]

### Adicionado

- Seleção de esforço de raciocínio e correções de bloqueios no fluxo da TUI.

## [0.2.2]

### Corrigido

- Distribuição de `dist/` pré-compilado e remoção de `prepare` para instalação global pelo GitHub.

## [0.2.1]

### Adicionado

- Execução via npx/GitHub e instalação global no PATH.

## [0.2.0]

### Adicionado

- TUI em PT-BR com streaming, seletor de modelo, configuração persistente e robustez de execução.

## [0.1.0]

### Adicionado

- Harness inicial CLI/TUI com workflows TOML, agentes e skills sob demanda e integração com Copilot SDK 2.0.
