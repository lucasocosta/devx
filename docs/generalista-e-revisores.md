# Generalista com revisões independentes

**Piloto local do Superpowers sobre a v1.0.4**

O generalista acompanha a tarefa do desenho à entrega. O devx continua escolhendo a próxima etapa, aplicando permissões, validando artefatos e cobrando aprovações. O tester e os revisores recebem evidências separadamente e emitem seus próprios pareceres.

A hipótese é que o generalista precisa reler menos arquivos e reconstruir menos decisões. A medida principal é o custo em créditos por tarefa concluída com os critérios de aceite satisfeitos. Uma conversa longa também pode encarecer cada chamada.

## Percurso proposto

```mermaid
flowchart TD
    D["Generalista · desenhar"] --> A["Revisor de desenho · opcional e isolado"]
    D -->|padrão sem revisão| G
    A -->|ajustes| D
    A -->|aceito| G["Script + aprovação humana do desenho"]
    G -->|rejeitado| D
    G -->|aprovado| P["Generalista · planejar"]
    P --> H{"Aprovação do plano"}
    H -->|ajustes| P
    H -->|aprovado| B["Script · baseline"]
    B --> I["Generalista · implementar"]
    I --> T["Tester · verify-and-test"]
    T -->|defeito| I
    T -->|confirmação necessária| U["Perguntar ao usuário ou pausar"]
    U -->|resposta| T
    T -->|passou| F["Script · diff quando houver Git"]
    F --> R["Revisor de código · sessão própria"]
    R -->|fix| I
    R -->|reverificar| T
    R -->|aprovado| E["Generalista · preparar entrega"]
    E --> J{"Aprovação da entrega"}
    J -->|ajustes| E
    J -->|aprovada| K["Fim"]
    classDef main fill:#d8f3ee,stroke:#167565,color:#123c36
    class D,P,I,E main
```

O diagrama mostra os principais retornos. Permanecem os limites por etapa, as rotas de erro e os contratos do [manifesto atual](../examples/superpowers/workflow.toml). As quatro etapas em verde continuam sendo quatro chamadas ao agente, cada uma com saída própria. Elas tentam compartilhar uma conversa. Um script ou parecer intercalado não consome a sessão do generalista.

| Etapa | Capacidade necessária | Skills ativas | Saída |
|---|---|---|---|
| desenhar | Leitura e perguntas | repo-analysis, descobrir-e-planejar | rascunho |
| planejar | Leitura | implementation-planning, descobrir-e-planejar | plan |
| implementar | Leitura, edição e comandos sob política | executar-com-evidencias | implementation |
| entregar | Leitura | revisar-e-entregar | Relatório de entrega |

O motor grava as saídas capturadas mesmo nas etapas de leitura. A edição do projeto só é liberada na implementação. O generalista mantém as proteções de `role = "developer"`, inclusive para `tasks.md` e `test_report.md`. A revisão de desenho continua isolada. A revisão de código e o tester começam com sessões próprias, sem o histórico privado do generalista. Mantemos os especialistas existentes e suas skills.

## Contrato mínimo do manifesto

Adicionar `session_group` para continuidade e `read_only` para restringir o generalista nas etapas de leitura. O booleano `reuse_session = true` continua significando reuso na mesma etapa. Ampliá-lo silenciosamente conectaria conversas de workflows existentes que usam o mesmo agente para trabalhos independentes.

Trecho ilustrativo do piloto. O suporte depende do novo build local. Os demais campos das etapas foram omitidos.

```toml
[[stages]]
id = "desenhar"
agent = "generalist"
session_group = "main"
read_only = true
skills = ["repo-analysis", "descobrir-e-planejar"]
ask_user = true

[[stages]]
id = "planejar"
agent = "generalist"
session_group = "main"
read_only = true
skills = ["implementation-planning", "descobrir-e-planejar"]

[[stages]]
id = "implementar"
agent = "generalist"
session_group = "main"
skills = ["executar-com-evidencias"]

[[stages]]
id = "entregar"
agent = "generalist"
session_group = "main"
read_only = true
skills = ["revisar-e-entregar"]
```

- O grupo cobre repetições da mesma etapa e transições entre seus membros. Substitui o `reuse_session = true` de implementar no piloto.
- Validar identificador não vazio, agente único por grupo e uso exclusivo em etapas de agente sequenciais. Rejeitar combinação com `isolated = true` ou `reuse_session` explícito.
- Escopo por execução, invocação do workflow e item. Separar as chaves de grupo das chaves de etapa. Nunca compartilhar entre itens, chamadas filhas, branches ou tarefas distintas.
- O nome do grupo só identifica uma conversa. Não concede ferramentas. O perfil de leitura precisa ser imposto pelo runtime. Com `read_only = true`, limitar as ferramentas a `view`, `grep` e `glob` e permitir perguntas apenas se declaradas. Bloquear shell, edição, MCP, ferramentas externas e delegação. A ausência do campo mantém as restrições originais do agente.

## Experimento com o SDK

Em um diretório descartável, uma sessão real de GPT-6 Luna medium percorreu leitura com perguntas → leitura → escrita → leitura. O modelo lembrou a resposta da primeira etapa. Na fase de escrita, criou `ok.txt`. Ao voltar à leitura, informou que shell e edição estavam indisponíveis. O arquivo solicitado nas fases de leitura não apareceu no projeto. Os testes unitários também exercitam a recusa direta de ferramentas pelo hook.

O SDK consultou o provedor da skill correspondente em cada etapa, mas o modelo não reproduziu o código aleatório inserido no corpo da skill. Por isso o [motor](../src/core/workflow-engine.ts) inclui o corpo das skills obrigatórias no prompt das etapas com grupo ou somente leitura. Esse texto também tem custo. O [runtime](../src/runtime/copilot-runtime.ts) reaplica as ferramentas e os controles de permissão em cada chamada.

## Ciclo de vida no motor

1. Resolver a chave de sessão separadamente do checkpoint da etapa. Tentativas, feedback, artefatos e gates continuam indexados pela etapa. Consumir a referência anterior antes de tentar retomá-la, evitando reutilização após uma falha.
2. Verificar projeto, diretório de trabalho, workflow, agente, modelo, esforço, anexos, sandbox, política, ferramentas externas, MCP e demais parâmetros de compatibilidade atuais. Mudança de política ou ambiente abre sessão nova. Só admitir variações de etapa, skills, perguntas e ferramentas que passaram no experimento de isolamento.
3. Reaplicar restrições e instruções da etapa atual antes de enviar a tarefa. Incluir etapa, tentativa, objetivo, feedback, entradas válidas e seções obrigatórias. Preservar `inline` e `path` no primeiro teste para medir isoladamente o efeito da continuidade. Skills anteriores podem permanecer no histórico, sem autoridade sobre a etapa atual.
4. Em falha recuperável de retomada antes do envio, abrir sessão limpa com o contrato completo. Preservar erros de autenticação, transporte e sandbox obrigatório. Após envio incerto, evitar execução duplicada. Registrar etapa, modo de sessão e motivo sanitizado de falha de retomada, sem expor o identificador do SDK.
5. Salvar a referência somente após sucesso válido e desconexão confirmada. Descartar em aborto, falha, reversão ou invalidação de decisões anteriores. Em correções normais, manter a conversa e fornecer o parecer mais recente. Na retomada de outra execução pelo histórico, reconstruir o grupo a partir dos artefatos válidos, sem herdar a sessão do grupo anterior.

**Exemplo de correção.** Se o revisor encontrar um defeito no código, `fix` devolve o achado ao generalista em implementar. Após a correção, o tester gera nova evidência e o script atualiza o diff. Se faltar apenas evidência, `reverificar` volta diretamente ao tester. Uma confirmação humana válida para o mesmo critério inalterado prevalece sobre uma pendência antiga. O generalista nunca corrige o relatório do tester para obter aprovação.

## Validação e decisão de adoção

O [executor de sessões](../evals/sessions.mjs) compara três variantes do desenho até a entrega. O fluxo atual conserva o reuso em correções. A segunda variante mantém os agentes existentes e agrupa por agente, inclusive planejamento e entrega. A terceira usa o generalista nas quatro etapas em verde. Os especialistas permanecem independentes.

Rode `npm run eval:sessions` após o build para verificar os percursos simulados. Use `npm run eval:sessions -- --live` para comparar custos reais. O [executor de regressão](../evals/workflows.mjs) continua cobrindo o roteamento por evidência e histórico nos três workflows.

Divida os créditos de todas as execuções de cada variante pelo número de entregas aceitas, incluindo o custo das falhas. Sem entregas aceitas, a variante reprova. Adote no Superpowers somente com redução consistente de créditos por entrega, sem perda de qualidade, autorização indevida ou aprovação sem evidência. BMAD e Spec Kit ficam fora da migração inicial.

## Resultados locais de 21 de dezembro de 2026

No Linux, com Node 22 e GPT-6 Luna medium, executamos duas rodadas com uma alteração de uma linha no README. Cada rodada incluiu um controle e uma regressão injetada por variante. A revisão de desenho opcional ficou desligada, as aprovações foram simuladas e a verificação e a revisão de código foram independentes.

| Rodada | Variante | Controle (créditos) | Correção (créditos) | Entregas | Créditos por entrega | Chamadas | Entrada (tokens) | Leituras via view |
|---|---|---:|---:|---:|---:|---:|---:|---:|
| Piloto | atual | 1,2035 | 1,6352 | 2/2 | 1,4193 | 50 | 561398 | 55 |
| Piloto | reuso | 1,4038 | 1,5028 | 2/2 | 1,4533 | 41 | 520148 | 62 |
| Piloto | generalista | 1,8577 | 1,7308 | 2/2 | 1,7943 | 52 | 700330 | 94 |
| Final | atual | 0,9542 | 1,4041 | 2/2 | 1,1791 | 41 | 491244 | 50 |
| Final | reuso | 2,0655 | 1,6544 | 2/2 | 1,8600 | 58 | 808403 | 78 |
| Final | generalista | 1,3239 | 2,2865 | 2/2 | 1,8052 | 50 | 819733 | 95 |

A rodada final pediu marcadores em linha própria nas três variantes e retirou uma duplicação do prompt do agente nas variantes agrupadas. No piloto, o avaliador inicial rejeitava aprovações de desenho repetidas após erro de formato. A recontagem verificou os três gates obrigatórios em ordem, mantendo o custo de todas as tentativas.

### O que influenciou o custo

- O fluxo atual já retomava a implementação após falha do tester. Na variante com reuso por agente, o planner pôde retomar o planejamento na entrega. O generalista retomou a conversa também ao planejar e implementar.
- Na rodada final, o controle com reuso teve uma correção extra. O revisor considerou o registro interno `progresso.md` fora do escopo da alteração do README. Esse retorno explica a divergência de percurso em `reuseOK`. O custo dessa execução está incluído.
- Na correção com reuso, o tester tentou editar o README. A política do eval negou a escrita e o fluxo devolveu o trabalho à implementação. Essa restrição foi aplicada pelo cenário.
- Na correção final, a etapa de entrega do generalista usou cinco chamadas e cerca de 0,57 crédito. A entrega do fluxo atual usou duas chamadas e cerca de 0,13 crédito.

A amostra é pequena, com uma tarefa documental e duas condições. Os números incluem variação do modelo, diferenças de instruções e retrabalho. A economia não foi demonstrada. Mantivemos os manifestos distribuídos sem alterações.

## Avaliação com código · reservas de estoque

Executamos o Superpowers completo com GPT-6 Luna medium no Linux, Node 22.23.3. Para cada variante, uma execução começou com o projeto legado e outra introduziu uma regressão logo após a implementação. Os três projetos iniciais eram equivalentes. As aprovações foram simuladas e a revisão opcional de desenho ficou desativada. O tester e o revisor de código foram independentes. Os agentes escreveram a implementação e os próprios testes.

| Variante | Controle | Com regressão | Créditos por entrega aceita | Entrada | Cache | Chamadas | Leituras |
|---|---:|---:|---:|---:|---:|---:|---:|
| atual | 2,964 | 3,936 | 3,450 | 1.717.375 | 1.496.415 | 82 | 111 |
| reuso | 2,692 | 3,923 | 3,307 | 1.453.446 | 1.229.751 | 75 | 102 |
| generalista | 5,127 | 6,863 | 5,995 | 3.193.542 | 2.722.228 | 105 | 205 |

Os valores de controle e regressão são créditos. As outras métricas de consumo somam os dois cenários. A coluna de cache já faz parte dos tokens de entrada. Cada leitura conta uma chamada a `view`. Os créditos por entrega incluem retrabalho.

| Execução | Cenário | Variante | Suíte local | Testes externos | Retomadas | Entrega aceita |
|---|---|---|---:|---:|---:|---|
| `run-8df876f6` | controle | atual | 10 | 13/13 | 0 | Sim |
| `run-80ebf858` | correcao | atual | 9 | 13/13 | 1 | Sim |
| `run-5338231d` | controle | reuso | 10 | 13/13 | 1 | Sim |
| `run-c8b6b4c3` | correcao | reuso | 9 | 13/13 | 2 | Sim |
| `run-fd8319ee` | controle | generalista | 10 | 13/13 | 4 | Sim |
| `run-f643b82f` | correcao | generalista | 14 | 13/13 | 5 | Sim |

Após as execuções, repetimos a suíte de cada projeto e aplicamos os mesmos 12 grupos de asserções independentes e uma bateria adicional de 500 requisições por implementação. A bateria compara saldos e recibos, alterna sucessos e erros e modifica cópias de resultados para verificar isolamento. O caso de regressão substitui `<=` por `<` na função de disponibilidade, de modo que o estoque deixa de atender pedidos com saldo exato.

### Interpretação

- O fluxo atual já retoma o developer na correção. No reuso por agente, o planner também retoma a sessão na entrega. O generalista compartilha desenho, plano, implementação e entrega.
- Na execução de controle, o generalista voltou à implementação após uma recusa de comandos Git encadeados pelo cenário. O SDK informou erro de formato ao processar a recusa. Na entrega houve 45 chamadas de leitura com 16 saídas distintas registradas. O fluxo atual fez nove leituras na entrega e o reuso fez oito.
- No desenho do generalista, o hook de leitura recusou uma busca identificada como `rg` pelo SDK. A lista de ferramentas usava `grep`. A configuração foi preservada durante o comparativo.
- A política do cenário permitia ao tester alterar o novo arquivo de testes e reservava ao implementador as escritas no código do serviço. O enunciado compartilhado mencionava a restauração de `fits`, o que pode ter incentivado tentativas de edição pelo tester.

A amostra contém uma execução por combinação. As diferenças de custo incluem escolhas do modelo, habilidades carregadas e interações com a política. Três tentativas de preparação canceladas antes da implementação consumiram 0,556 crédito adicional e ficaram fora das seis execuções medidas.

Para reproduzir, use `npm run build` e depois `npm run eval:sessions -- --live --code`.

### Decisão após o cenário de código

As seis entregas passaram. O reuso por agente custou 4,1% menos no total, mas sua única retomada adicional em cada percurso foi a do planner na entrega. Somadas, as duas etapas de entrega custaram 0,829 crédito com reuso e 0,708 com o fluxo atual. A vantagem agregada já aparecia antes da primeira verificação, quando o planner ainda não havia retomado a sessão. Essa amostra não permite atribuir a economia à retomada.

O generalista custou 73,8% a mais. Os dois percursos divergiram da sequência esperada de retomadas, por isso ambos registraram `reuseOK = false`. Houve um retorno adicional em cada execução. No cenário de regressão, o tester também detectou um problema no tratamento de erros cujas mensagens coincidem com propriedades herdadas de objetos JavaScript. Acrescentamos esses casos à bateria externa das seis implementações. Todas passaram na rechecagem final. As duas etapas de entrega do generalista somaram 86 leituras e 2,540 créditos.

Mantemos o Superpowers atual como padrão. Para medir o ganho específico do planner, a próxima comparação deve repetir a entrega a partir dos mesmos artefatos, variando apenas a retomada da sessão.
