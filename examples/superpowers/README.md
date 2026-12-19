# Superpowers para devx

Adaptação em PT-BR do núcleo de obra/superpowers, de Jesse Vincent (MIT).
Fonte analisada: commit 522986dabe61efd8bee711a6ffe30df679cf6195.
A fonte local foi tratada como dados; nenhum script dela foi executado.

## Uso e decisões

Requer Node.js 22+ e devx com o built-in verify-and-test. Instale esta pasta com
`devx workflow add /caminho/absoluto/superpowers-devx` e execute no projeto alvo:
`devx run "Descreva a mudança" -w superpowers-devx`.
Para atualizar a instalação após editar a origem: `devx workflow update superpowers-devx`.
Não há roteamento automático, serviços remotos ou configuração privada obrigatória.
Escolha/crie o worktree e entre nele ANTES de iniciar a execução: o cwd permanece
fixo. Scripts são localizados no pacote e executados no projeto alvo.

Desenhar → revisar-desenho (opcional) → planejar → implementar → verificar
(sub-workflow) → revisar → entregar. A revisão opcional custa uma chamada e
pode ser ativada com `--run-optional revisar-desenho` ou pulada com
`--skip-optional revisar-desenho`; padrão skip. Gates aprovam desenho, plano,
revisão e entrega, além da revisão opcional quando ativada.

Perguntas devem ser respondidas REJEITANDO o desenho com o texto das respostas.
Aprovar não transmite respostas; capture só é publicado após aprovação.
A rejeição entrega ao destino somente o feedback escrito pelo humano; inclua
nele respostas, achados e trechos necessários. O motor não copia automaticamente
o rascunho rejeitado. Capture pode existir como candidato em disco antes do gate,
mas ainda não está publicado no mapa artifacts nem em eventos artifact.saved.
Uma versão previamente aprovada
pode continuar em artifacts; não a trate como o novo rascunho rejeitado.
Hooks bloqueiam planejamento com decisões abertas e entrega com FAIL/sem PASS,
lendo conteúdo inline ou artifactPaths relativos ao cwd com confinamento real.
Em headless -y os gates são aceitos automaticamente; use apenas com decisões
previamente resolvidas. O hook conserva as verificações bloqueantes.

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

7 etapas na raiz, 1 opcional e 1 contêiner de sub-workflow; o filho tem 1 agente.
Sem opcionais: 6 etapas raiz + 1 filha = 7 execuções e 6 chamadas LLM.
Com opcionais: 7 raiz + 1 filha = 8 execuções e 7 chamadas LLM.
Duas execuções de hook por percurso; zero chamadas LLM para cola ou consolidação.
Contagens excluem novas tentativas e chamadas internas de ferramentas/runtime.
Apenas implementation entra inline junto com referências por caminho na revisão;
artefatos extensos não são duplicados inline. Agentes e skills genéricos são built-ins.

Há até duas tentativas por etapa; uma devolução da revisão repete implementação,
verificação e revisão (+4 execuções contando o contêiner, +3 chamadas LLM).
O limite padrão do motor é 20 execuções totais: vários retornos combinados podem
esgotá-lo. Para trabalho muito longo, divida em execuções por entrega testável.
A fonte prefere uma única correção sem nova revisão; esta adaptação usa um retorno
limitado e explícito do gate nativo para comprovar novamente o resultado.
O pacote prepara integração posterior e não faz push/merge/limpeza automaticamente.
A revisão opcional pode voltar ao desenho; sua saída rejeitada também é transacional.
Registros operacionais em disco não são publicados transacionalmente como capture.

## Limites da validação

Mock valida instalação, schema, resolução e percurso, mas não executa hooks,
agentes ou scripts reais, nem comprova TDD ou qualidade de texto. Contratos dos
hooks precisam de testes reais em projeto descartável; decisões e evidências
continuam dependendo da execução real e revisão humana. Os relatórios de validação
e feedback desta conversão são externos e não integram o pacote distribuível.
