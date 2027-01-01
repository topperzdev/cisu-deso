# SGO / CISU

Site do SGO/CISU (`index.html`, publicado no GitHub Pages/Vercel) e backend em Google Apps Script.

## Estrutura

- `index.html`: aplicação web (dashboard, relatórios, consultas do banco, permissões e preenchimento de CISU).
- `Codigo.gs`: Web App (GET/POST), autenticação, permissões, Chatwoot, auditoria, backup diário da planilha.
- `Dashboard.gs`: rotas do dashboard (`registros`, `proximo_cisu`, `paradas_longas`) e numeração sequencial de CISU na planilha de controle.
- `Relatorios.gs`: catálogo e execução dos relatórios, consultas SQL salvas, relatórios da Consulta Padrão.
- `ConsultaPadraoSupabase.gs`: carga pública do Chatwoot no Supabase, retomada, limpeza e situação.
- `Paineis.gs`: rota autenticada `paineis` da aba Painéis (todos os perfis); valida o período e consulta a RPC `cisu_paineis` no Supabase.
- `Diagnostico.gs`: funções auxiliares de diagnóstico no editor do Apps Script.
- `consulta_padrao.sql`: tabelas, funções RPC e permissões no Supabase (executar no SQL Editor).
- `worker/`: worker Node.js da Fase 3 (webhook do Chatwoot, sincronização incremental e reconciliação completa); instruções em `worker/README.md`.
- `Instalar.md`: passo a passo de instalação da Consulta Padrão.
- `tests/`: testes Node (vm) dos fluxos backend/frontend e do worker.
- `scripts/check.js`: validação de encoding (UTF-8 sem BOM, LF, sem U+FFFD) e sintaxe (`node --check`, inclusive scripts inline do HTML).
- `.github/workflows/ci.yml`: integração contínua (check + testes).

## Desenvolvimento

Requisitos: Node 20+ (CI usa Node 24).

```bash
npm run check
npm test
```

Os arquivos `.gs` são fontes do Apps Script e não têm módulos/imports; os testes carregam cada arquivo em `vm` com mocks de `PropertiesService`, `UrlFetchApp`, `SpreadsheetApp` etc.

Padrão dos arquivos de texto: UTF-8 sem BOM, quebras LF, sem caractere de substituição (U+FFFD). O `npm run check` falha se encontrar algo fora disso.

## Publicação

1. Apps Script (projeto do SGO): copiar o conteúdo de `Codigo.gs`, `Relatorios.gs`, `ConsultaPadraoSupabase.gs` e `Diagnostico.gs` (este último apenas se mudou) para os arquivos correspondentes e salvar. O `Dashboard.gs` deve ser adicionado como um novo arquivo de script chamado `Dashboard` (cole o conteúdo e salve): ele fornece as rotas `registros`, `proximo_cisu` e `paradas_longas` usadas pelo dashboard e a função `proximoCisuPlanilha`, chamada pelo `Codigo.gs` para numerar o CISU. O `Paineis.gs` também deve ser adicionado como um novo arquivo de script chamado `Paineis` (cole o conteúdo e salve): ele fornece a rota autenticada `paineis`, disponível para todos os perfis, usada pela aba Painéis.
2. Implantar → Gerenciar implantações → editar a implantação existente → Nova versão (mantém a URL `/exec`).
3. Em `Consulta Padrão`, após alterar o SQL, executar `consulta_padrao.sql` no SQL Editor do Supabase. Para a aba **Painéis**, execute antes a migração `supabase/migrations/20261228000000_paineis_grafana.sql` no SQL Editor do Supabase (cria a RPC `cisu_paineis`). No modelo antigo (sem worker), rodar `instalarSincronizacaoConsultaPadrao` (ou `forcarSincronizacaoConsultaPadrao`) uma vez no editor do Apps Script — o gatilho de 5 minutos é reinstalado. No modelo novo (Fase 3), publicar o `worker/` conforme `worker/README.md`, validar e executar `desinstalarSincronizacaoConsultaPadrao` no Apps Script para remover a carga completa de 12 h.
4. `index.html`: publicar no GitHub Pages/Vercel e recarregar com Ctrl+F5.

Detalhes de configuração e propriedades do script estão em `Instalar.md`; o worker está descrito em `worker/README.md`.

## Backup diário da planilha

O gatilho `backupDiarioPlanilha` roda diariamente às 02h e copia a planilha central para a pasta `Backups CISU` no Google Drive, mantendo 30 dias. A instalação é feita executando `instalarBackupDiario` no editor do Apps Script.

## Observabilidade

As automações registram execuções na tabela `cisu_execucoes` do Supabase
(criada por `consulta_padrao.sql`) por meio da função `cisu_registrar_execucao`.
A rota `GET acao=saude` (restrita a Editores e ao Proprietário) devolve:

- a carga publicada da Consulta Padrão (`cisu_padrao_publicacao`: `carga`, `concluida_em` e `atualizada_em`);
- as últimas 30 execuções registradas (`carga_consulta_padrao`, `backup`, `sync_incremental`, `reconciliacao_chatwoot`, `webhook_chatwoot`);
- o estado das propriedades `CISU_PADRAO_PROGRESSO`, `CISU_PADRAO_ULTIMO_ERRO`,
  `CISU_PADRAO_LIMPEZA` e `CISU_PADRAO_OCUPADO`;
- o estado do worker da Fase 3 (`cisu_worker_estado`: incremental, reconciliação e webhook).

O backup diário é executado por `executarBackupDiarioComRegistro`, que registra
sucesso ou erro e envia alerta por e-mail aos administradores em caso de falha
(no máximo um alerta a cada 6 horas por tipo). Para instalar ou atualizar o
gatilho do backup, execute `instalarBackupDiario` no editor do Apps Script.


Na tela **Permissões**, o card **Saúde das automações** consulta a rota `acao=saude` e mostra a última carga completa, “Dados atualizados em”, o estado da carga, o worker em tempo real, o backup diário e as últimas execuções registradas.

## Worker em tempo real (Fase 3)

O worker em `worker/` recebe o webhook do Chatwoot, sincroniza mudanças de forma incremental a cada 5 minutos e roda uma reconciliação completa a cada 15 minutos para corrigir divergências (inclusive alterações de atributos personalizados e de status que não movem `last_activity_at`) e remover conversas ausentes; a reconciliação também atualiza os contatos cujo cadastro mudou (biografia, empresa, atributos personalizados e notas). A base publicada (`cisu_padrao_linhas` e `cisu_chatwoot_objetos`) é atualizada no lugar, sem esperar a carga completa de 12 horas. O relatório mensal (período) lê as conversas da base publicada e só consulta o Chatwoot diretamente se a base estiver indisponível. Configuração, variáveis de ambiente, rotas, webhook e ordem de implantação estão em `worker/README.md`.

## Painéis

A ação `paineis` (`GET acao=paineis&inicio=AAAA-MM-DD&fim=AAAA-MM-DD`) é um endpoint autenticado como as demais ações do SGO e está disponível para todos os perfis. Ela valida o período (datas reais no formato AAAA-MM-DD, `inicio <= fim` e no máximo 366 dias de diferença), repassa a consulta para a RPC `public.cisu_paineis(p_inicio, p_fim)` no Supabase e devolve o JSON da RPC. Sem datas, usa o 1º de janeiro do ano corrente até hoje em `America/Maceio`. Antes de publicar, execute a migração `supabase/migrations/20261228000000_paineis_grafana.sql` no SQL Editor do Supabase.
