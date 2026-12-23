# Migração para JSON Lines e auditoria da v1.1.0

Relatório de dezembro de 2026. A base de comparação é o commit `2a0601f` (v1.1.0). A v1.2.0 e a v1.2.1, publicadas durante o trabalho, já estão incorporadas. Os números vêm de Linux com Node.js 22.24.0.

## Resultado

- Sessões, índice do histórico e cassettes passaram de JSON para JSON Lines. Sessões antigas são convertidas sem mudança de valores, e cassettes antigos continuam aceitos.
- Em 1.000 sessões, das quais 10 geradas pela v1.1.0 e 990 réplicas delas, a conversão preservou todos os documentos e a CLI deu respostas idênticas às da versão anterior.
- A revisão do código encontrou 43 falhas que já existiam na v1.1.0. **Todas foram corrigidas**, cada uma com verificação automática que reprova sem a correção.
- Revisores independentes atacaram as correções. As regressões e lacunas graves ou médias que eles confirmaram também foram corrigidas. O que resta está em [Limites conhecidos](#limites-conhecidos).
- Nada foi testado contra o Copilot real, pois não havia credencial no ambiente.

## O que mudou no disco

| Dado | Antes | Agora |
| --- | --- | --- |
| Sessão | `~/.devx/sessions/<runId>.json` | `~/.devx/sessions/<runId>.jsonl` |
| Índice | `~/.devx/sessions/index.json` | `~/.devx/sessions/index.jsonl` |
| Cassette de `--record` | documento JSON | JSON Lines, no caminho informado |

O formato está descrito em [Arquitetura](./arquitetura.md#formato-json-lines). Continuam em JSON a saída de `--json`, que é contrato da CLI, o conteúdo das travas e o `results.json` dos evals, que é um relatório e não um log.

**Volta de versão.** Versões até a v1.2.1 não leem sessões convertidas. Copie `~/.devx/sessions/` antes de atualizar se precisar voltar.

## Por que a conversão não perde dados

Seja `E` a codificação (`encodeJsonl`) e `D` a leitura (`decodeJsonl`), sobre documentos formados só por valores JSON.

**1. `D(E(x)) = x`.** `JSON.stringify` escapa todo caractere abaixo de U+0020, então nenhuma linha contém `\n` e a separação por `\n` recupera exatamente as linhas escritas. O cabeçalho guarda todas as chaves da raiz na ordem original, com as listas e os mapas divididos em branco. Cada item volta à sua lista ou ao seu mapa na ordem em que foi escrito. Logo, valores e ordem são os mesmos.

**2. Um arquivo truncado é recusado.** Só a última linha tem o tipo `end`, com a contagem das anteriores. Um corte no fim de outra linha deixa o arquivo sem `end`. Um corte no meio de uma linha deixa um objeto sem a chave de fechamento, que não é JSON válido. A única exceção é perder a quebra de linha final, que não carrega dados.

**3. Uma queda não perde sessões.** O original só é removido depois que a cópia é sincronizada, publicada por renomeação, relida e comparada. Em qualquer ponto, existe ao menos um arquivo completo.

As provas 1 e 2 valem para o algoritmo. Os testes verificam se o código o implementa:

| Afirmação | Verificação | Resultado |
| --- | --- | --- |
| `D(E(x)) = x`, byte a byte | 5.000 documentos aleatórios, com Unicode arbitrário e chaves como `__proto__` | 0 falhas |
| Cada linha é JSON e a contagem fecha | 2.000 documentos aleatórios | 0 falhas |
| Todo prefixo é recusado | Todos os cortes possíveis de 60 documentos | 0 aceitos |
| Linha removida ou repetida é recusada | Todas as posições de 500 documentos | 0 aceitas |
| Queda não perde nem corrompe sessões | Interrupção em cada escrita, renomeação e remoção de 6 operações, 99 pontos | 0 perdas |
| Leitura concorrente encontra a sessão | As duas intercalações possíveis com a conversão | 0 perdas |

Com 5.000 casos sem falha, a probabilidade de um documento desse gerador falhar é menor que 0,06%, com 95% de confiança (regra de três, 3/n). Isso vale para o codec e não para o sistema inteiro.

Os testes também foram testados. Remover o original antes de gravar a cópia ou desfazer a correção da leitura concorrente faz a suíte falhar.

### Comparação com a v1.1.0

`node evals/migracao-jsonl.mjs <raiz-compilada-da-v1.1.0>` gera os dados com a versão antiga e compara:

| Invariante | Resultado |
| --- | --- |
| Quantidade de sessões | 1.000 → 1.000 |
| Documentos iguais ao original | 1.000 de 1.000 (18.600 linhas) |
| Saída de `history list`, `show` e `stats` antes e depois | 26 de 26 consultas idênticas, incluindo créditos, tokens e taxa de sucesso |
| `resume` de uma falha gravada pela v1.1.0 | concluído |
| Cassettes convertidos e reproduzidos nos dois formatos | 5 de 5 equivalentes |
| Espaço em disco | -20,8% |

A conversão ocorre em lotes de 50 para não reter a trava do histórico. Com 1.000 sessões e outra execução gravando ao mesmo tempo, a maior espera medida foi de 1,3 s em três rodadas, para um limite de 5 s. Com uma sessão no histórico, a mediana de uma gravação ficou em 6,3 a 6,5 ms, contra 2,7 a 3,3 ms na v1.1.0. A diferença vem do formato, da fila e das conferências da trava antes de cada renomeação e remoção.

## Testes do sistema

| Verificação | v1.1.0 | Esta branch |
| --- | --- | --- |
| `npm test` | 489 de 489 | 1.295 de 1.296 (1 só roda no Windows) |
| `typecheck`, `build`, `validate` e `doctor --mock` | não medido | todos com saída 0 |
| Evals `superpowers`, `bmad`, `spec-kit` e `sessions`, com runtime simulado | não medido | 4 de 4 com saída 0 |
| Matriz da CLI | 273 de 273 | 273 de 273 |

A cobertura da suíte é de 88,9% das linhas, 81,3% dos desvios e 88,8% das funções. Em `src/core/jsonl.ts` é de 100% nos três, e em `src/core/session-store.ts`, de 97,6% das linhas.

A matriz executa a CLI compilada como um processo separado, sem importar código do projeto, e confere o comportamento documentado. A coluna "Esta branch" se refere à versão final, já com a v1.2.1. Na v1.1.0, duas rodadas seguidas foram idênticas. Nove defeitos inseridos de propósito em cópias da CLI foram todos detectados. O script não faz parte deste repositório.

| Área | Casos | Área | Casos | Área | Casos |
| --- | ---: | --- | ---: | --- | ---: |
| Anexos | 22 | Config e modelos | 12 | Hooks | 5 |
| Comandos de workflow | 22 | Doctor | 12 | Execução básica | 5 |
| Histórico | 18 | Scripts | 12 | Ajuda | 5 |
| Worktree | 16 | Retomada | 12 | Listagem e validação | 8 |
| Cassettes | 16 | Permissões | 10 | Exemplos | 6 |
| Etapas opcionais | 8 | Gates | 9 | `for_each` | 6 |
| Artefatos | 8 | Sub-workflows | 9 | Orçamento | 6 |
| Workflows embutidos | 8 | Vereditos | 9 | Roteamento | 4 |
| Argumentos inválidos | 7 | Contexto | 7 | Sessões de agente | 4 |
| Paralelismo | 3 | Ferramentas | 2 | TUI em terminal | 2 |

Passar em todos os casos não prova ausência de defeitos: as 43 falhas abaixo conviviam, na v1.1.0, com uma suíte e uma matriz sem reprovações.

### O que não foi testado

- Execução com o Copilot real, incluindo `test:live`, evals com `--live`, `reuse_session` e sandbox nativa no serviço.
- macOS. O Windows só é exercitado pela CI do PR.
- Login MCP em provedores, navegador e cofres reais. Os testes usam servidor OAuth local e cofre simulado. O processo auxiliar do cofre foi exercitado com o chaveiro do kernel Linux e com um D-Bus sem resposta, mas não com GNOME Keyring, KWallet, macOS ou Windows.
- Mouse, área de transferência e aparência em emuladores de terminal reais. Os atalhos, o histórico e os gates da TUI são cobertos só pela suíte, com terminal simulado.
- Instalação de workflows por `github:` ou `https://` e o uso de `npx`. A matriz usa um repositório Git local.
- Scripts `.ps1`.
- `kubernetes-sandbox.ts` e `provider.ts`, que são apenas pontos de extensão sem implementação.

## Falhas da v1.1.0 e correções

Cada subsistema foi lido por inteiro por um revisor. Outro tentou refutar cada achado e reproduziu os 44. Um foi refutado por ser comportamento documentado. As linhas se referem ao commit `2a0601f`. As mudanças que afetam o uso estão no [CHANGELOG](../CHANGELOG.md).

As falhas altas e o que passou a valer:

- **`RT-01`: perda de código.** `apply` copiava só uma pasta vazia quando havia um repositório Git dentro da worktree, apagava a única cópia e informava sucesso. Agora recusa, indica os caminhos e preserva a worktree.
- **`engine-02`: perda de código.** Reverter uma etapa apagava também o trabalho de uma etapa anterior pulada. Agora toda etapa deixada para trás gera um checkpoint.
- **`engine-03`: teste reprovado passava como aprovado.** Uma linha isolada com código entre três crases fazia o parser ignorar o `STATUS: FAIL` seguinte. Agora as cercas seguem o CommonMark.
- **`tui-cli-2`: aprovação acidental.** A letra seguinte de uma orientação em digitação decidia o gate. Agora o teclado continua na mensagem até Enter ou Esc.
- **`RT-02`: pedido de permissão incompleto.** Agora ele mostra os trechos que o shell pode executar e oculta credenciais literais. As duas exceções conhecidas estão em [Limites conhecidos](#limites-conhecidos).

### Alta (5)

| ID | Falha | Local |
| --- | --- | --- |
| `RT-02` | O pedido de permissão podia não mostrar tudo o que seria executado | `src/core/permissions.ts:127` |
| `engine-02` | Em --worktree, pular no gate deixa a etapa sem checkpoint e uma reversão posterior apaga o trabalho dela | `src/core/workflow-engine.ts:4318` |
| `engine-03` | Linha com código inline de três crases é lida como abertura de cerca e esconde STATUS: FAIL e VERDICT | `src/core/verdict.ts:22` |
| `RT-01` | Aplicar ou manter a worktree perde o conteúdo de repositório Git aninhado e informa sucesso | `src/sandbox/git-worktree-sandbox.ts:716` |
| `tui-cli-2` | Texto digitado no compositor ao vivo é interpretado como decisão quando um gate aparece | `src/tui/components/ApprovalPrompt.tsx:217` |

### Média (23)

| ID | Falha | Local |
| --- | --- | --- |
| `engine-01` | `--from-stage` e saltos por veredito não exigiam a aprovação obrigatória de sub-workflows | `src/core/workflow-engine.ts:660` |
| `P8` | Senhas em URLs que não são http(s) eram salvas sem ocultação | `src/core/redact.ts:21` |
| `tui-cli-4` | Textos de agentes e ferramentas chegavam à TUI com sequências de controle do terminal | `src/tui/feed-model.ts:417` |
| `engine-04` | for_each concluído com hook after ou contrato reprovado: novas tentativas e resume não reexecutam nada | `src/core/workflow-engine.ts:2166` |
| `engine-05` | Editar no gate um relatório mode="file" troca a resposta do agente pelo arquivo e perde o veredito | `src/core/workflow-engine.ts:4042` |
| `engine-06` | Rascunho não aprovado sobrescreve o artefato publicado e derruba a execução na etapa seguinte | `src/core/workflow-engine.ts:1696` |
| `engine-08` | Checkpoint de for_each aninhado depende da tentativa do pai e é ignorado no resume | `src/core/workflow-engine.ts:1249` |
| `engine-09` | for_each sem outputs reexecuta itens concluídos cuja saída textual foi vazia | `src/core/workflow-engine.ts:2177` |
| `engine-10` | Orientação enfileirada do desenvolvedor se perde quando a tentativa falha antes de chegar ao agente | `src/core/workflow-engine.ts:1667` |
| `P1` | Redação de `sk-…` corrompe caminhos do projeto: sessão some do histórico, resume falha e a worktree fica ingerenciável | `src/core/redact.ts:34` |
| `P2` | Redação invalida o `exportsHash` dos checkpoints de `for_each`: itens concluídos são reexecutados na retomada | `src/core/workflow-engine.ts:2176` |
| `P3` | Workflow instalado cujo ID vira built-in bloqueia todo o store, inclusive o `workflow remove` recomendado | `src/core/workflow-store.ts:838` |
| `P4` | Trava de processo morto não é recuperada por até 60 s: a execução termina sem histórico salvo | `src/core/file-lock.ts:39` |
| `P5` | `history delete`/`prune` apagam a sessão e deixam a worktree órfã, sem aviso | `src/core/session-store.ts:2093` |
| `P6` | Skill com `name` do frontmatter diferente da pasta é anunciada, mas a leitura retorna null | `src/core/skill-registry.ts:381` |
| `RT-03` | SecretFilter trata toda variável de `env` como segredo e corrompe artefatos, saídas e stageId | `src/core/permissions.ts:106` |
| `RT-04` | `allow_write` e "sempre nesta sessão" não valem quando o SDK envia `fileEdits` | `src/core/permissions.ts:362` |
| `RT-05` | `--worktree` falha em todo checkpoint de repositório com sparse-checkout | `src/sandbox/git-worktree-sandbox.ts:694` |
| `RT-06` | Execução concluída vira falha e o cassette de --record se perde se o encerramento do SDK falhar | `src/runtime/replay-runtime.ts:376` |
| `RT-07` | Abort e timeout não funcionam enquanto createSession/resumeSession está pendente, e stop() também trava | `src/runtime/copilot-runtime.ts:1137` |
| `RT-08` | Repositório aninhado quebra o checkpoint e sobrevive à reversão da etapa | `src/sandbox/git-worktree-sandbox.ts:829` |
| `tui-cli-1` | Ctrl+C é engolido em --headless após o primeiro prompt e a execução continua até o fim | `src/cli.ts:534` |
| `tui-cli-3` | Ctrl+C em formulário elicitation aborta o motor, mas deixa a TUI presa em EXECUTANDO | `src/tui/App.tsx:1364` |

### Baixa (15)

| ID | Falha | Local |
| --- | --- | --- |
| `engine-07` | Orçamento na retomada conta só a sessão anterior quando a cadeia não tinha teto | `src/core/workflow-engine.ts:744` |
| `engine-11` | Erro ao encerrar o runtime transforma uma execução concluída em falha não retomável | `src/core/workflow-engine.ts:1129` |
| `engine-12` | Rejeição humana cujo destino esgotou as tentativas descarta o parecer e não chega ao resume | `src/core/workflow-engine.ts:1616` |
| `P7` | Código inline com três crases em uma linha é tratado como abertura de bloco e rejeita artefato válido | `src/core/artifacts.ts:240` |
| `P9` | Um registro de sessão corrompido invalida o índice para sempre e não pode ser removido pela CLI | `src/core/session-store.ts:1786` |
| `P10` | Dica do doctor para workflow adulterado recomenda dois comandos que sempre falham | `src/core/doctor.ts:427` |
| `P11` | Regex de Bearer mascara prosa comum e altera a tarefa e os artefatos salvos | `src/core/redact.ts:27` |
| `P12` | Classificação de complexidade casa pedaços de palavras (`auth` em "author") | `src/core/workflow-registry.ts:102` |
| `RT-09` | Projeto aberto por symlink: toda leitura é tratada como externa e etapas read_only ficam sem leitura | `src/core/permissions.ts:324` |
| `RT-10` | Falha ao apagar a branch após remover a worktree deixa a sessão irrecuperável pelo devx | `src/sandbox/git-worktree-sandbox.ts:953` |
| `RT-11` | Regras de exemplo dos docs não cobrem comandos e URLs comuns porque `*` não atravessa `/` | `src/core/permissions.ts:235` |
| `RT-12` | Nomes de arquivo com acento aparecem como escapes octais no diff da worktree | `src/sandbox/git-worktree-sandbox.ts:87` |
| `tui-cli-5` | Formulário na TUI envia respostas que o usuário não deu e trava lista opcional com minItems | `src/tui/components/ElicitationPrompt.tsx:45` |
| `tui-cli-6` | Etapa em andamento some do feed após cerca de 200 decisões de permissão | `src/tui/App.tsx:2340` |
| `tui-cli-7` | Contador de orçamento no cabeçalho soma execuções anteriores e conta em dobro na retomada | `src/tui/App.tsx:2282` |

`P7` tinha a mesma causa de `engine-03`, e `RT-06`, a de `engine-11`. `P1` influenciou a migração: a conversão não aplica a ocultação aos registros antigos, para não repetir seus falsos positivos.

### Como as correções foram verificadas

1. **Contraprova.** Para cada commit de correção, os testes rodaram com e sem a mudança em `src/`. Os 41 commits de código com teste da primeira rodada, os 45 das rodadas seguintes, os 4 ajustes feitos ao incorporar a v1.2.0 e os 35 da última rodada reprovam sem ela. `RT-11`, que corrige a documentação, reprova com os documentos antigos.
2. **Revisão independente.** Quem não escreveu as correções repetiu a reprodução original de cada achado e tentou variantes: queda do processo em cada comando Git, comandos gerados e executados de verdade, disputa de travas entre processos e contêineres. As correções dos revisores também foram revisadas por outros.
3. **Fluxos aleatórios.** Na versão final, 250 fluxos com sub-workflows, `for_each`, rejeições, 244 quedas simuladas e retomadas, conferidos por um oráculo independente, e 250 aplicações de worktree com falhas injetadas. Nenhuma violação.
4. **Compatibilidade.** Sessões, travas e cassettes gravados pela v1.1.0 continuam sendo lidos.

A revisão encontrou problemas nas próprias correções, como uma trava que podia ter dois donos em contêineres com o mesmo nome. A CI no Windows revelou outro, também reproduzível no Linux com link simbólico: a retomada de `for_each` refazia itens prontos. Todos têm teste de regressão.

Depois da incorporação da v1.2.0, uma última rodada tratou os limites e os defeitos do login MCP que este relatório listava como abertos. Quatro frentes foram corrigidas e revisadas em separado. Uma revisão final atacou só as interações entre elas e achou outros defeitos nas próprias correções, como desfazer no projeto o patch já gravado por outro processo e perder `STATUS: FAIL` depois de um item numerado com bloco de código. Todos foram corrigidos antes da validação acima.

### Outras correções

- `devx run ... --headless | head` terminava com um erro `EPIPE` não tratado.
- Ramos de `parallel` resolviam o modelo em ordem diferente da etapa `agent`.
- `for_each` recusava um bloco `json` válido com três crases dentro de uma string.
- Descartar uma worktree por uma sessão antiga apagava o trabalho da sessão que a retomou.
- Fechar o terminal deixava o script da etapa em execução.
- A partir da segunda retomada, uma etapa com gate podia ser pulada com uma versão antiga da saída.
- No login MCP da v1.2.0, a credencial podia aparecer em pedidos, sessões e cassettes se o agente a repetisse, e um cofre sem resposta impedia o cancelamento.
- Se o terminal sumisse logo antes de a TUI fechar, o devx caía sem gravar a sessão nem encerrar o script.
- O fim de um comando com tabulações podia ficar cortado no pedido de permissão.
- No login MCP, um novo login podia ser recusado pela porta de retorno, duas execuções podiam invalidar a credencial uma da outra, e a espera do navegador escondia outros pedidos.
- `vitest` 5 elimina os 3 avisos do `npm audit`, todos em dependências de desenvolvimento.

A v1.2.1 da `main` divide credenciais grandes no cofre do Windows e foi incorporada por último. A divisão passou a rodar no processo auxiliar do cofre, e uma revisão independente dessa junção levou a quatro ajustes:

- Um Ctrl+C no instante em que o processo auxiliar nasce não perde mais a gravação da credencial. Sob uma sequência contínua de sinais, 180 de 180 gravações foram concluídas, contra cerca de 40% antes.
- Uma recusa do cofre nunca é tratada como falta de credencial.
- Se o sistema não consegue criar o processo auxiliar, o devx continua sem o cofre.
- Um logout interrompido no Windows não impede mais um novo login.

Os cenários do Windows foram simulados, com uma biblioteca de cofre falsa que impõe o limite por entrada. A medição de cobertura, a conversão de 1.000 sessões e os fluxos aleatórios são da versão anterior a essa junção, que só alterou código do login MCP.

### Revisão do mantenedor

A revisão técnica no PR apontou dez problemas e três itens menores. Cada um foi reproduzido, corrigido com um teste que reprova sem a correção e conferido por outro revisor com cenários escritos do zero.

- **Histórico:** duas cópias da mesma sessão são lidas e comparadas antes de qualquer remoção, e a que se contradiz é preservada com o final `.conflict`. O índice é refeito depois de cada conversão, também se ela parar no meio.
- **Aprovações:** a sessão registra cada aprovação obrigatória, inclusive em sub-workflows e lotes, e a retomada não passa de uma que foi acrescentada, movida ou alterada.
- **Login MCP:** a renovação só segue sem trava se o sistema não permitir criar arquivos na pasta dela. A posse é conferida antes de gravar, uma credencial removida não volta, e uma trava inválida falha na hora.
- **Worktree e travas:** uma restauração que falha preserva as cópias e indica a pasta. A trava só é renovada por quem ainda é o dono.
- **Rascunhos:** um artefato aprovado não é regravado sem o registro no histórico.
- **Vereditos e permissões:** a continuação de uma citação não vale como veredito, e o pedido mostra o arquivo real, as exceções ao sandbox e os links que saem do projeto.
- **Cofre e lotes:** os reinícios do processo auxiliar têm limite, e um lote é refeito quando só o segredo mudou.

O `devx doctor` mantém `ok` com conversões pendentes, porque as sessões continuam legíveis e são convertidas sozinhas. Ele passou a recomendar a cópia da pasta.

O que resta desta rodada:

- Em sessões gravadas por versões anteriores, uma aprovação que mudou de conteúdo sem mudar de lugar é aceita, porque o histórico delas não guarda o conteúdo aprovado. O conteúdo dos arquivos de script e de agente também não é comparado.
- Um texto que já chega como `[REDACTED]` não permite saber se o segredo mudou.
- As cópias preservadas de uma restauração que falhou ficam na pasta temporária do sistema.

### Limites conhecidos

Os limites da primeira versão deste relatório e os quatro defeitos do login MCP da v1.2.0 foram corrigidos ou reduzidos. O que resta:

**Travas**

- **Suspensão longa entre contêineres.** Um dono suspenso por mais de 60 s confere a trava antes de cada gravação e para se a perdeu. Resta a janela entre essa consulta e uma remoção, um comando do Git ou a troca de pasta da worktree. O agente também continua editando a worktree depois da perda.
- **Versões até a 1.2.1 usadas ao mesmo tempo.** Elas não conhecem a fila da trava nem a trava da credencial MCP. A v1.1.0 pode esgotar os 5 s de espera enquanto a versão nova converte um histórico grande, como já ocorria.

**Segredos e permissões**

- **Senha formada por palavras.** Não há como reconhecê-la com certeza. Use um nome de variável que indique segredo ou declare a variável em `secret_env`.
- **Conteúdo de arquivos e textos digitados.** O valor de um segredo não é filtrado em artefatos `mode = "file"`, no diff nem no que a pessoa digita. A aprovação precisa mostrar o arquivo real.
- **Leitura do ambiente.** O pedido de permissão a reconhece pelo texto do comando. Um script externo ou um comando ofuscado não é reconhecido, mas continua visível e exige decisão.

**Login MCP**

- Se o processo for morto entre a resposta do servidor e a gravação no cofre, ou se um cancelamento passar de 2 s nesse ponto, a credencial renovada se perde e é preciso novo login.
- Cada novo login pelo navegador registra outro cliente no servidor de autorização. O devx não apaga os anteriores.
- No Windows, se o processo for morto enquanto grava uma credencial dividida, vale a anterior ou a nova, conforme o instante, mas partes sem uso podem ficar no Gerenciador de Credenciais. `devx mcp logout` não as remove.
- Com o cofre sem resposta e sem cancelamento, a primeira consulta espera até 60 s, tempo reservado para desbloqueá-lo.

**Worktree e retomada**

- `--include-nested` não aceita repositórios dentro de outros, `.git` que seja arquivo ou link nem submódulos alterados. Eles continuam manuais.
- Uma queda antes de o parecer chegar ao disco ainda o perde. Sessões de versões anteriores não têm esse registro.

**Interface**

- Emojis compostos, bandeiras e escritas com marcas sem forma única ainda deslocam a borda da TUI, por limite do Ink.
- Um Ctrl+C lido no mesmo bloco que outras teclas chega como texto. Basta repeti-lo.
