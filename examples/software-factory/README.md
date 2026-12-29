# Fábrica de Software (`software-factory`)

Workflow auto-contido para o `devx` baseado no playbook *"Como construir uma fábrica de software"* de Shubh Jain (`@shubh19`): **Isolar → Construir → Provar → Classificar → Revisar → Entregar → Placar**.

> *"Os agents fazem o trabalho. Os scripts guardam as chaves."*

## Instalação e uso

Requer Node.js 22+, Git e `devx` (o pacote já traz seus 4 agentes próprios em `agents/`: `especificador-fabrica`, `construtor-fabrica`, `revisor-fabrica` e `curador-fabrica`, além da skill built-in `repo-analysis`).

```sh
devx workflow add ./examples/software-factory
cd /caminho/do/seu-projeto
```

### Uso recomendado com isolamento por worktree (`Estação 1: Isolar`)

```sh
devx doctor --worktree -w software-factory
devx run 'O total do carrinho ignora quantidade: duas canecas de $5 devem custar $10' \
  -w software-factory --worktree
```

Para usar um **segundo modelo diferente** no revisor independente (recomendado pelo playbook):

```sh
devx models set construtor-fabrica=claude-sonnet-4.5
devx models set revisor-fabrica=gpt-5.4
```

Para rodar com um pedido já escrito (pulando a entrevista de `pedido`):

```sh
# Em checkout local (sem --worktree) ou com arquivos já versionados na worktree limpa:
devx run 'Corrigir total do carrinho' -w software-factory \
  --from-stage construir \
  -a baseline=orders/baseline.md \
  -a order=orders/cart-total.md
```

Para habilitar a etapa opcional de aprendizado no final (linha azul do mapa — *"o que deu errado vira uma regra nova"*):

```sh
devx run 'Sua tarefa' -w software-factory --worktree --run-optional fechar-circulo
```

## Arquitetura do fluxo (11 etapas padrão + 1 opcional)

| Etapa | Tipo | Papel no playbook |
| --- | --- | --- |
| `capturar-baseline` | `script` | Fixa `BASE_HEAD`, branch e arquivos pré-existentes fora do loop de correção |
| `pedido` | `agent` (`especificador-fabrica`, `ask_user`, gate) | Estrutura o pedido (`Quem sofre`, `Agora`, `Quero`, `Prova`, `Não faça`, `Tamanho`) ou bloqueia se ambíguo |
| `construir` | `agent` (`construtor-fabrica`, `reuse_session`) | Implementa a mudança e o teste de prova (`TEST_FILE:` + `RUNNER:` opcional) |
| `checar-limites` | `script` (`guarda-limites.mjs`) | Impede editar `factory/`, `.factory-risk.json`, `.factory-prove.json`, links simbólicos fora do repo ou remover/desativar (`.skip`/`.todo`) asserções de testes existentes contra `BASE_HEAD` |
| `provar` | `script` (`provar.mjs`) | Roda o teste novo em worktree `--detach` no `BASE_HEAD` (**exigindo falha funcional real**, recusando erros de sintaxe/módulo ausente/0 testes), no código atual (**exigindo sucesso com ≥1 teste**) e na suíte completa; aplica o **freio de mesmo problema 2×** (`VERDICT: travado -> block`) |
| `coletar-diff` | `script` (`baseline-e-diff.mjs`) | Gera diff filtrado pós-prova (excluindo `.devx/` e padrões de segredos) para o revisor somente leitura |
| `classificar-risco` | `script` (`classificar-risco.mjs`) | Classifica `low` / `medium` / `high` (>400 linhas, caminhos sensíveis `auth`/`pay`/`migrations`/`secret`/`.github/`/`factory/`, binários/symlinks ou remoção de linhas em testes); política customizada (`factory/risk.json` ou `.factory-risk.json`) é lida exclusivamente via `git show BASE_HEAD:...` (JSON corrompido falha fechado como `high`) |
| `revisar` | `agent` (`revisor-fabrica`, `isolated = true`, `read_only = true`) | Segundo leitor sem histórico da construção; responde às 3 perguntas, atribui `SCORE: 1..5`, sem comentar estilo |
| `julgar-revisao` | `script` (`julgar-revisao.mjs`) | Valida determinísticamente `SCORE: 1..5` e itens `- <arquivo>:<linha> — <mudança>`, roteia `5 -> next`, `< 5 -> construir`, `BLOCK_HUMAN -> block` e aplica o **freio de mesma recusa 2×** (`VERDICT: travado -> block`) |
| `entregar` | `script` (`gerar-cartao.mjs`, `gate_allow_skip = false`) | Gera o **Cartão de 10 segundos** (`card.md`, com comando `gh pr create` com escape POSIX seguro) e exige aprovação humana obrigatória (`on_reject -> construir`) |
| `registrar-placar` | `script` (`registrar-placar.mjs`) | Executa **somente após a aprovação humana** de `entregar`, gravando uma única linha idempotente no placar `log.csv` |
| `fechar-circulo` | `agent` (`curador-fabrica`, `optional = true`) | Propõe até 1 regra nova concreta (para `AGENTS.md`, classificador ou testes) a partir das falhas da execução |

## Modelo de confiança para comandos de prova (`provar.mjs`)

O construtor (`implementation.md`) **nunca** pode injetar comandos arbitrários de shell (`TEST_CMD`/`SUITE_CMD` escritos pelo agente são ignorados):

1. **Política na base (`git show BASE_HEAD:factory/prove.json` ou `.factory-prove.json`)**: permite definir `test_argv` (com o argumento exato `"{{test_file}}"`) e `suite_argv` como arrays de strings versionados na base do repositório (JSON corrompido falha fechado).
2. **Pedido aprovado pelo humano (`order.md`)**: pode declarar `TEST_CMD:` e `SUITE_CMD:` usando apenas nomes exatos de executáveis permitidos (`node`, `npm`, `npx`, `pnpm`, `yarn`, `vitest`, `jest`, `pytest`, `python`, `python3`, `go`, `cargo`, `mvn`, `gradle`, `dotnet`, `rspec`, `phpunit` — sem caminhos arbitrários nem flags de código inline `-e`/`--eval`/`-c`/`--require`).
3. **Presets seguros integrados**: `node-test`, `python-unittest`, `pytest`, `vitest` ou `npm-test` (selecionados automaticamente pelo tipo do projeto ou por `RUNNER:` em `implementation.md`).

> **Importante sobre fronteira de execução:** `provar.mjs` executa os testes do repositório com as permissões do usuário atual (não substitui contêiner/VM). Para tickets externos não confiáveis ou CI com segredos, rode a fábrica em contêiner/VM descartável sem credenciais no ambiente do host.

## Três freios de segurança

1. **Máximo de 3 rodadas**: `max_attempts = 3` em `construir` (com orçamento dedicado nas etapas de verificação e revisão).
2. **Mesmo problema duas vezes**: `provar.mjs` e `julgar-revisao.mjs` persistem assinaturas normalizadas de recusa em `{{artifacts_dir}}/loop-state.json`. Se a mesma recusa se repetir (na prova ou na revisão), o workflow bloqueia cedo (`status = "blocked"`).
3. **Orçamento de dinheiro/chamadas**: configure `--max-credits` e `--max-calls` na CLI ou `[budget]` em `~/.devx/config.toml`.

## Permissões e limites conhecidos

- **Scripts locais**: o primeiro script roda em `capturar-baseline`. Em `--permissions ask` (padrão), revise os scripts antes de autorizar; para automação com `--permissions rules`, prefira `allow_scripts` restrito aos scripts auditados e **não** aplique aprovação irrestrita para tarefas externas não confiáveis.
- **Nunca faz push/merge sozinho**: `entregar` gera `card.md` com o comando `gh pr create --title '...' --body-file '...'` pronto para execução humana.
- **Modo cron / headless e códigos de saída**: como `entregar` possui `gate_allow_skip = false`, execuções sem TTY ou com `-y` param nesse gate obrigatório em vez de aprovar automaticamente. Bloqueios controlados (`status = "blocked"`, como pedido incompleto ou freio 2×) encerram a CLI com código de saída **`2`** (distinto de erro técnico `1` e sucesso `0`).
- **Placar `log.csv` e custo de IA**: `registrar-placar.mjs` só grava `log.csv` depois da aprovação humana, evitando linhas duplicadas em caso de rejeição no gate. O script recebe `runId` e `usage` (`aiCredits`) diretamente no `stdin` e grava ambos automaticamente no placar (recorrendo a `pending` apenas quando o runtime não reportou créditos).
- **Worktree por ticket e segredos de Jira/GitHub**: para operar via cron/Jira, crie o lock por ticket e a worktree no wrapper externo (`git worktree add -b feat/<KEY> ... origin/main`) e invoque `devx run ... -w software-factory --cwd <worktree>`. O `CopilotSdkRuntime` executa em processo filho com ambiente sanitizado (não herda `JIRA_*`, `GH_TOKEN`, `GITHUB_TOKEN`, etc.), mantendo credenciais restritas a etapas `kind = "script"` que as declarem explicitamente em `env = [...]`.
