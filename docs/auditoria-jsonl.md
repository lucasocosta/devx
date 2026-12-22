# Migração para JSON Lines e auditoria da v1.1.0

Relatório de dezembro de 2026. A base de comparação é o commit `2a0601f` (v1.1.0). Os números vêm de Linux com Node.js 22.24.0.

## Resultado

- Sessões, índice do histórico e cassettes passaram de JSON para JSON Lines. Sessões antigas são convertidas sem mudança de valores, e cassettes antigos continuam aceitos.
- Em 1.000 sessões, das quais 10 geradas pela v1.1.0 e 990 réplicas delas, a conversão preservou todos os documentos e a CLI deu respostas idênticas às da versão anterior.
- A revisão do código encontrou 43 falhas que já existiam na v1.1.0. **Nenhuma foi corrigida aqui.** Quatro têm impacto de segurança e foram relatadas em separado, porque o repositório é público.
- Nada foi testado contra o Copilot real, pois não havia credencial no ambiente.

## O que mudou no disco

| Dado | Antes | Agora |
| --- | --- | --- |
| Sessão | `~/.devx/sessions/<runId>.json` | `~/.devx/sessions/<runId>.jsonl` |
| Índice | `~/.devx/sessions/index.json` | `~/.devx/sessions/index.jsonl` |
| Cassette de `--record` | documento JSON | JSON Lines, no caminho informado |

O formato está descrito em [Arquitetura](./arquitetura.md#formato-json-lines). Continuam em JSON a saída de `--json`, que é contrato da CLI, o conteúdo das travas e o `results.json` dos evals, que é um relatório e não um log.

**Volta de versão.** A v1.1.0 não lê sessões convertidas. Copie `~/.devx/sessions/` antes de atualizar se precisar voltar.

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

A conversão ocorre em lotes de 50 para não reter a trava do histórico. Com 1.000 sessões e outra execução gravando ao mesmo tempo, a maior espera medida foi de 2,0 s, para um limite de 5 s. A mediana de uma gravação ficou em 3,8 a 4,0 ms, contra 3,3 a 3,5 ms na v1.1.0, com uma sessão no histórico. Com 200 sessões, a diferença ficou dentro da variação entre rodadas.

## Testes do sistema

| Verificação | v1.1.0 | Esta branch |
| --- | --- | --- |
| `npm test` | 489 de 489 | 513 de 513 |
| `typecheck`, `build`, `validate` e `doctor --mock` | não medido | todos com saída 0 |
| Evals `superpowers`, `bmad`, `spec-kit` e `sessions`, com runtime simulado | não medido | 4 de 4 com saída 0 |
| Matriz da CLI | 273 de 273 | 273 de 273 |

A cobertura da suíte é de 85,7% das linhas, 83,8% dos desvios e 95,4% das funções. Em `src/core/jsonl.ts` é de 100% nos três, e em `src/core/session-store.ts`, de 96,9% das linhas.

A matriz executa a CLI compilada como um processo separado, sem importar código do projeto, e confere o comportamento documentado. Cada caso teve o mesmo resultado nas duas versões. Na v1.1.0, duas rodadas seguidas foram idênticas. Nove defeitos inseridos de propósito em cópias da CLI foram todos detectados. O script não faz parte deste repositório.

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

Passar em todos os casos não prova ausência de defeitos: as 43 falhas abaixo convivem com uma suíte e uma matriz sem reprovações.

### O que não foi testado

- Execução com o Copilot real, incluindo `test:live`, evals com `--live`, `reuse_session` e sandbox nativa no serviço.
- Windows e macOS. A CI executa Windows e Linux no PR.
- Mouse, área de transferência e aparência em emuladores de terminal reais. Os atalhos, o histórico e os gates da TUI são cobertos só pela suíte, com terminal simulado.
- Instalação de workflows por `github:` ou `https://` e o uso de `npx`. A matriz usa um repositório Git local.
- Scripts `.ps1`.
- `kubernetes-sandbox.ts` e `provider.ts`, que são apenas pontos de extensão sem implementação.

## Falhas encontradas na v1.1.0

Cada subsistema foi lido por inteiro por um revisor. Outro tentou refutar cada achado e reproduziu os 44. Um foi refutado por ser comportamento documentado. As linhas se referem ao commit `2a0601f`. A tabela omite os quatro achados de segurança, um alto e três médios.

As quatro falhas altas publicadas merecem prioridade:

- **`RT-01`: perda de código.** Se o agente cria um repositório Git com commit dentro da worktree, `apply` copia só uma pasta vazia, apaga a única cópia e informa sucesso.
- **`engine-02`: perda de código.** Pular a aprovação de uma etapa em `--worktree` não gera checkpoint. Reverter a etapa seguinte apaga também o trabalho da etapa pulada.
- **`engine-03`: teste reprovado passa como aprovado.** Uma linha isolada com código entre três crases, como ` ```npm test``` `, faz o parser ignorar o `STATUS: FAIL` que vem depois.
- **`tui-cli-2`: aprovação acidental.** Se um gate aparece enquanto a pessoa digita uma orientação, a próxima letra `a` aprova, `s` pula e `q` aborta.

### Alta (4)

| ID | Falha | Local |
| --- | --- | --- |
| `engine-02` | Em --worktree, pular no gate deixa a etapa sem checkpoint e uma reversão posterior apaga o trabalho dela | `src/core/workflow-engine.ts:4318` |
| `engine-03` | Linha com código inline de três crases é lida como abertura de cerca e esconde STATUS: FAIL e VERDICT | `src/core/verdict.ts:22` |
| `RT-01` | Aplicar ou manter a worktree perde o conteúdo de repositório Git aninhado e informa sucesso | `src/sandbox/git-worktree-sandbox.ts:716` |
| `tui-cli-2` | Texto digitado no compositor ao vivo é interpretado como decisão quando um gate aparece | `src/tui/components/ApprovalPrompt.tsx:217` |

### Média (20)

| ID | Falha | Local |
| --- | --- | --- |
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

`P7` tem a mesma causa de `engine-03`, e `RT-06` a de `engine-11`. `P1` influenciou esta migração: a conversão não aplica a redação aos registros antigos, para não repetir seus falsos positivos.

### Outras observações

- **Trava do histórico sem ordem de chegada.** Um processo que grava sem pausa impede outro de obter a trava em 5 s. Ocorre também na v1.1.0.
- **Saída interrompida.** Em `devx run ... --headless | head -2`, a CLI termina com um erro `EPIPE` não tratado. Ocorre também na v1.1.0.
- **Simulação não valida o pacote.** Um workflow cujo script não existe conclui com `--mock` e saída 0. `validate` e `doctor` apontam o problema.
- **Testes instáveis sob carga.** Dois testes de `tests/tui/tui-app.test.tsx` esperam até 3 s e falham quando a CPU está saturada. Com 12 processos por versão, foram 14 falhas em 24 na v1.1.0 e 7 em 24 nesta branch. Isolados, passam.
- **Dependências de desenvolvimento.** `npm audit` aponta 2 avisos críticos e 1 moderado em `vitest`, `tinypool` e `@vitest/mocker`. Nenhuma dependência de produção aparece.
