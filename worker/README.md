# Worker da Consulta Padrão (Fase 3)

Worker Node.js (sem dependências externas, Node 20+) que mantém a carga publicada da Consulta Padrão quase em tempo real:

- **Webhook do Chatwoot** (`/webhook/chatwoot`): valida a assinatura HMAC, busca o detalhe da conversa e as mensagens novas (`?after=<último id>`) e atualiza `cisu_chatwoot_objetos` e `cisu_padrao_linhas` no lugar.
- **Sincronização incremental** (a cada 5 minutos, ou via `POST /sync/incremental`): lista as conversas por `last_activity_at_desc`, para quando passa do cursor e só consulta o detalhe das conversas cuja revisão mudou.
- **Reconciliação completa** (a cada 15 minutos, ou via `POST /sync/reconcile`): varre todas as conversas, corrige divergências de revisão e remove da carga publicada as conversas que não existem mais no Chatwoot. É a rotina que captura alterações que não mexem em `last_activity_at` (atributos personalizados como os campos de CISU, status, equipe) e por isso não aparecem na listagem incremental. Na mesma passada, lista os contatos (`GET /contacts?page=N`), compara os campos de cadastro com o snapshot (nome, e-mail, telefone, identificador, bloqueio e atributos adicionais/personalizados, incluindo a biografia) e atualiza apenas os contatos novos ou alterados, com as notas do contato; contatos que sumiram do Chatwoot são revalidados antes de serem removidos. O resultado fica em `contatos_*` no estado/execução. Não bloqueia a atualização em tempo real.
- **Observabilidade**: registra `sync_incremental`, `reconciliacao_chatwoot` e falhas de `webhook_chatwoot` em `cisu_execucoes`; o estado fica em `cisu_worker_estado` e aparece no card **Saúde das automações** do SGO.

A carga completa de 12 horas do Apps Script deixa de ser necessária depois que o worker está validado: a base publicada passa a ser mantida pelo worker. O relógio “Dados atualizados em” usa `cisu_padrao_publicacao.atualizada_em`; “Última carga completa” continua mostrando `concluida_em`.

## 1. Pré-requisitos

1. Aplicar o `consulta_padrao.sql` atualizado no SQL Editor do Supabase (idempotente; mantém a carga publicada). Ele adiciona `atualizada_em`, a tabela `cisu_worker_estado` e as RPCs `cisu_worker_ultima_mensagem` e `cisu_remover_conversas`, além de índices e checagens de integridade. Em uma base que já tinha a versão anterior, a atualização equivalente e idempotente está em `supabase/migrations/20261224000000_endurecer_worker.sql` (índices, checagens `NOT VALID`, grant da sequence e RPC transacional de remoção).
2. Ter à mão:
   - URL e Account ID do Chatwoot e um token de API com acesso às conversas, mensagens e contatos;
   - URL do projeto Supabase e a chave `service_role`/secret (somente no servidor do worker);
   - um segredo para o webhook (gerado pelo próprio Chatwoot ao criar o webhook ou escolhido por você);
   - um token aleatório para as rotas administrativas (`WORKER_ADMIN_TOKEN`).
3. Hospedagem com processo Node 20+ de longa duração e HTTPS (Render, Railway, Fly.io, VPS com Nginx/PM2 etc.). O agendador interno usa `setInterval`; em funções serverless use apenas os endpoints `/sync/incremental` e `/sync/reconcile` disparados por cron externo e desligue o agendador com `WORKER_SCHEDULER=0`.

## 2. Variáveis de ambiente

| Variável | Obrigatória | Padrão | Descrição |
|---|---|---|---|
| `CHATWOOT_URL` | sim | — | URL base do Chatwoot, ex.: `https://chatwoot.exemplo.com.br` |
| `CHATWOOT_ACCOUNT_ID` | sim | — | ID numérico da conta |
| `CHATWOOT_API_TOKEN` | sim | — | Token de API (aceita também `CHATWOOT_TOKEN`) |
| `SUPABASE_URL` | sim | — | `https://<projeto>.supabase.co` (aceita `CISU_SUPABASE_URL`) |
| `SUPABASE_SERVICE_ROLE_KEY` | sim | — | Chave de servidor (aceita `SUPABASE_SECRET`/`CISU_SUPABASE_SECRET`) |
| `CHATWOOT_WEBHOOK_SECRET` | para webhook | — | Segredo HMAC do webhook; sem ele o webhook responde 503 |
| `CHATWOOT_WEBHOOK_TOLERANCE_SECONDS` | não | `0` | Se > 0, rejeita entregas com timestamp fora dessa janela; `0` valida só a assinatura |
| `WORKER_ADMIN_TOKEN` | para rotas admin | — | Token enviado como `Authorization: Bearer <token>` (ou `x-worker-token`); sem ele essas rotas respondem 503 |
| `PORT` | não | `8787` | Porta HTTP (o Render/Railway normalmente injeta a sua) |
| `HOST` | não | `0.0.0.0` | Interface de escuta |
| `SYNC_BUDGET_MS` | não | `45000` | Orçamento de tempo de cada execução incremental |
| `RECONCILE_BUDGET_MS` | não | `900000` | Orçamento de tempo da reconciliação completa (15 min) |
| `SYNC_INCREMENTAL_INTERVAL_MS` | não | `300000` | Intervalo do agendador incremental (5 min) |
| `SYNC_RECONCILE_INTERVAL_MS` | não | `900000` | Intervalo da reconciliação (15 min) |
| `INCREMENTAL_OVERLAP_SECONDS` | não | `120` | Sobreposição de segurança do cursor incremental |
| `HEALTH_MAX_IDLE_MS` | não | `900000` | Idade máxima (ms) da última execução incremental para o `GET /health` considerá-la saudável (15 min; aceita de `60000` a `86400000`) |
| `WORKER_SCHEDULER` | não | `1` | `0` desliga o agendador interno |
| `WORKER_START_DELAY_MS` | não | `3000` | Atraso antes da primeira execução agendada |
| `HTTP_TIMEOUT_MS` | não | `15000` | Timeout das chamadas ao Chatwoot/Supabase |
| `HTTP_RETRIES` | não | `2` | Novas tentativas em erro de rede/408/425/429/5xx |
| `MAX_PAGINAS` | não | `5000` | Limite de páginas por varredura |
| `MAX_MESSAGE_PAGES` | não | `500` | Limite de páginas de mensagens por conversa |
| `MAX_HEADER_PAGES` | não | `50` | Limite de páginas ao procurar o título/resumo original |
| `LOG_LEVEL` | não | `info` | Nível de log (`info`, `warn`, `error` etc.) |

Exemplo (Linux/macOS):

```bash
export CHATWOOT_URL="https://chatwoot.exemplo.com.br"
export CHATWOOT_ACCOUNT_ID="1"
export CHATWOOT_API_TOKEN="..."
export SUPABASE_URL="https://abcdefghij.supabase.co"
export SUPABASE_SERVICE_ROLE_KEY="sb_secret_..."
export CHATWOOT_WEBHOOK_SECRET="..."
export WORKER_ADMIN_TOKEN="..."
node worker/server.js
```

## 3. Rotas HTTP

| Método e rota | Autenticação | Uso |
|---|---|---|
| `GET /health` | nenhuma | Verificação de vida e de frescor: sempre HTTP 200 quando o processo responde; campos detalhados abaixo |
| `POST /webhook/chatwoot` (ou `/webhook`) | assinatura `X-Chatwoot-Signature` + `X-Chatwoot-Timestamp` | Recebe os eventos do Chatwoot. Corpo cru é validado antes do JSON; assinatura inválida → 401; evento ignorado → 200 |
| `POST /sync/incremental` | `Authorization: Bearer <WORKER_ADMIN_TOKEN>` | Executa a sincronização incremental sob demanda; aceita `{"budgetMs": 45000}` ou `?budgetMs=` |
| `POST /sync/reconcile` | token admin | Executa a reconciliação completa sob demanda |
| `GET /status` | token admin | Publicação e estados `incremental`, `reconciliacao` e `webhook` |

Eventos assinados processados: `conversation_created`, `conversation_status_changed`, `conversation_updated`, `message_created`, `message_updated`, `contact_created`, `contact_updated`. Os demais eventos do Chatwoot são ignorados sem erro.

A assinatura esperada é `sha256=<HMAC-SHA256(secret, "<timestamp>.<corpo_cru>")>`, comparada em tempo constante. O worker responde 500 em falha temporária para o Chatwoot reenviar a entrega.

### `GET /health` e monitoramento de frescor

O `/health` responde **HTTP 200** sempre que o processo está de pé, mesmo quando a carga está atrasada ou com erro. O Render usa o status HTTP para decidir reinícios; por isso o atraso do incremental é sinalizado no corpo JSON (`saudavel: false`), e não com 5xx. Quem deve alertar é o monitor externo.

Exemplo de resposta saudável:

```json
{
  "ok": true,
  "service": "cisu-worker",
  "agora": "2026-12-23T15:00:00.000Z",
  "saudavel": true,
  "status": "ok",
  "frescor": {
    "limite_ms": 900000,
    "incremental": {
      "em": "2026-12-23T14:55:00.000Z",
      "idade_ms": 300000,
      "status": "ok",
      "atrasado": false,
      "completo": true
    },
    "reconciliacao": {
      "em": "2026-12-23T12:00:00.000Z",
      "idade_ms": 10800000,
      "status": "ok",
      "completo": true
    }
  }
}
```

- `ok` e `service`: o processo responde (liveness); não dependem do frescor.
- `agora`: horário do worker (ISO 8601, UTC).
- `saudavel`: `true` somente quando existe estado incremental com data válida, a idade dessa execução é menor ou igual a `HEALTH_MAX_IDLE_MS` e o último status incremental não é `erro`. Status `parcial` recente ainda conta como saudável (a execução ocorreu).
- `status`: `ok` (saudável), `sem_execucao` (não há estado incremental ou ele não tem data de execução válida), `erro` (último incremental terminou com `erro`), `atrasado` (última execução mais antiga que `HEALTH_MAX_IDLE_MS`) ou `desconhecido` (falha ao ler o estado incremental).
- `frescor.limite_ms`: limite configurado em `HEALTH_MAX_IDLE_MS` (padrão 15 min).
- `frescor.incremental`: `em` (data mais recente entre `ultima_execucao.em` e `atualizado_em`), `idade_ms`, `status` do último incremental, `atrasado` e `completo`. É `null` quando não há estado incremental.
- `frescor.reconciliacao`: `em` (data mais recente entre `ultima_em` e `atualizado_em`), `idade_ms`, `status` e `completo` da última reconciliação; é apenas informativo e não altera `saudavel`. É `null` quando não há estado ou a leitura falha.

Monitoramento com UptimeRobot:

1. Crie um monitor **HTTP(s)** para `https://<seu-worker>/health`. O HTTP 200 confirma que o processo está no ar; se o worker cair ou travar, o Render reinicia e o monitor alerta a indisponibilidade.
2. Para detectar também o incremental parado ou atrasado, crie um monitor do tipo **Keyword** para a mesma URL com a palavra-chave `"saudavel":true` (exatamente assim, sem espaços, como o JSON é serializado) e alerta quando a palavra-chave **não** existir. Enquanto a carga estiver fresca a keyword é encontrada; quando `saudavel` virar `false` (ou o worker parar de responder), o alerta dispara.
3. O monitor Keyword já cobre também a queda do worker, então o monitor HTTP pode ser mantido só para acompanhar disponibilidade e histórico de resposta. Ajuste `HEALTH_MAX_IDLE_MS` conforme a folga desejada acima do intervalo de `SYNC_INCREMENTAL_INTERVAL_MS` (padrão: execução a cada 5 min, alerta após 15 min sem execução bem-sucedida).
4. No plano gratuito do Render a instância é suspensa após alguns minutos sem tráfego (e pode responder 502 enquanto está suspensa). Além do UptimeRobot, o workflow `.github/workflows/keepalive.yml` faz `GET /health` a cada 5 minutos com timeout longo para aguardar o cold start, mantendo o serviço acordado. Quando o processo recebe `SIGTERM`, o worker registra `[cisu-worker] encerrando (SIGTERM).` no log. Para eliminar a suspensão, use uma instância paga no Render.

## 4. Linha de comando

Os mesmos comandos funcionam sem subir o servidor HTTP (útil para cron externo, smoke test ou diagnóstico):

```bash
node worker/cli.js incremental --budget-ms=45000
node worker/cli.js reconcile --budget-ms=900000
node worker/cli.js sync 5348
node worker/cli.js status
```

## 5. Configurar o webhook no Chatwoot

Opção A — pela interface: **Configurações → Integrações → Webhooks → Adicionar novo webhook**. Informe a URL pública `https://<seu-worker>/webhook/chatwoot`, selecione os eventos listados acima, salve e copie o **secret** exibido para `CHATWOOT_WEBHOOK_SECRET`. Reinicie/redistribua o worker depois de definir a variável.

Opção B — pela API (com token de administrador):

```bash
curl -X POST "https://<chatwoot>/api/v1/accounts/<ACCOUNT_ID>/webhooks" \
  -H "api_access_token: <CHATWOOT_API_TOKEN>" \
  -H "Content-Type: application/json" \
  -d '{
    "webhook": {
      "url": "https://<seu-worker>/webhook/chatwoot",
      "name": "SGO Consulta Padrao",
      "subscriptions": [
        "conversation_created",
        "conversation_status_changed",
        "conversation_updated",
        "message_created",
        "message_updated",
        "contact_created",
        "contact_updated"
      ]
    }
  }'
```

A resposta inclui `secret`; guarde-o em `CHATWOOT_WEBHOOK_SECRET`.

Teste rápido de assinatura (troque `SECRET`, `TIMESTAMP` e o corpo):

```bash
BODY='{"event":"conversation_updated","id":5348}'
TS=$(date +%s)
SIG=$(printf '%s.%s' "$TS" "$BODY" | openssl dgst -sha256 -hmac "$SECRET" -hex | awk '{print $2}')
curl -X POST "https://<seu-worker>/webhook/chatwoot" \
  -H "X-Chatwoot-Timestamp: $TS" \
  -H "X-Chatwoot-Signature: sha256=$SIG" \
  -H "Content-Type: application/json" \
  --data-raw "$BODY"
```

## 6. Ordem de implantação recomendada

1. **SQL**: execute `consulta_padrao.sql` no Supabase. Confira que a carga publicada continua a mesma e que `atualizada_em` foi preenchida com `concluida_em`.
2. **Apps Script**: atualize `Codigo.gs`, `ConsultaPadraoSupabase.gs` e `Relatorios.gs` e publique uma nova versão da implantação web existente. O card **Saúde das automações** já passa a mostrar “Dados atualizados em”.
3. **Worker**: publique o diretório `worker/` no seu host Node com as variáveis acima. Verifique `GET /health`. Rode uma vez `node worker/cli.js reconcile` (ou `POST /sync/reconcile`) para conferir a base publicada e, em seguida, `node worker/cli.js status`.
4. **Webhook**: cadastre a URL no Chatwoot e configure `CHATWOOT_WEBHOOK_SECRET`. Faça uma alteração de teste em um chamado e confirme `GET /status` e `cisu_padrao_publicacao.atualizada_em` atualizados. O `cisu_execucoes` recebe `sync_incremental` a cada execução com novidades/erros e `reconciliacao_chatwoot` ao final de cada reconciliação.
5. **Desligar a carga completa do Apps Script**: no editor do Apps Script, execute **`desinstalarSincronizacaoConsultaPadrao`**. Isso remove o gatilho de 5 minutos que rodava `sincronizarConsultaPadrao`; evita que uma carga completa de várias horas substitua por um snapshot antigo a base mantida pelo worker. Não rode `forcarSincronizacaoConsultaPadrao` depois disso a menos que queira voltar ao modelo antigo.
6. **Frontend**: publique o `index.html` atualizado e recarregue com Ctrl+F5. O card **Saúde das automações** mostra “Worker em tempo real” quando a tabela `cisu_worker_estado` já tem dados.

Se precisar voltar ao modelo antigo, execute `instalarSincronizacaoConsultaPadrao` no Apps Script (ele inicia uma carga completa imediata) e pare o worker.

## 7. Como o estado é controlado

- `cisu_worker_estado.incremental`: `{ cursor, atualizado_em, ultima_execucao }`. O cursor é o maior `last_activity_at` (em segundos) coberto; cada execução começa em `cursor - INCREMENTAL_OVERLAP_SECONDS`. Se o orçamento acabar no meio (`parcial`), o cursor não avança e a próxima execução reaproveita o que já foi sincronizado (a revisão igual pula sem buscar o detalhe). Falhas por conversa limitam o novo cursor a `menor_falha + overlap`.
- `cisu_worker_estado.reconciliacao`: `{ ultima_em, carga, total, atualizados, removidos, erros, completo, status }`. A remoção de conversas ausentes só ocorre quando a varredura termina sem erros. Ao iniciar, o worker repete a reconciliação se o último estado não estiver completo ou tiver mais de `SYNC_RECONCILE_INTERVAL_MS`; o orçamento padrão de 15 min é dimensionado para a base inteira terminar em uma execução.
- `cisu_worker_estado.webhook`: último evento recebido, IDs, resultado e erro (se houver).
- Uma conversa só é considerada atualizada quando `cisu_padrao_linhas.revisao` (`updated_at/last_activity_at`) difere da listagem atual; o detalhe individual continua sendo obrigatório quando há mudança, para não herdar `custom_attributes` desatualizados da listagem.
- O relógio “Dados atualizados em” (`atualizada_em`) só muda quando alguma conversa/contato é sincronizado ou removido.
