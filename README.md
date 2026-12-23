# SGO / CISU

Site do SGO/CISU (`index.html`, publicado no GitHub Pages/Vercel) e backend em Google Apps Script.

## Estrutura

- `index.html`: aplicação web (dashboard, relatórios, consultas do banco, permissões e preenchimento de CISU).
- `Codigo.gs`: Web App (GET/POST), autenticação, permissões, Chatwoot, auditoria, backup diário da planilha.
- `Relatorios.gs`: catálogo e execução dos relatórios, consultas SQL salvas, relatórios da Consulta Padrão.
- `ConsultaPadraoSupabase.gs`: carga pública do Chatwoot no Supabase, retomada, limpeza e situação.
- `Diagnostico.gs`: funções auxiliares de diagnóstico no editor do Apps Script.
- `consulta_padrao.sql`: tabelas, funções RPC e permissões no Supabase (executar no SQL Editor).
- `Instalar.md`: passo a passo de instalação da Consulta Padrão.
- `tests/`: testes Node (vm) dos fluxos backend/frontend.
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

1. Apps Script (projeto do SGO): copiar o conteúdo de `Codigo.gs`, `Relatorios.gs`, `ConsultaPadraoSupabase.gs` e `Diagnostico.gs` (este último apenas se mudou) para os arquivos correspondentes e salvar.
2. Implantar → Gerenciar implantações → editar a implantação existente → Nova versão (mantém a URL `/exec`).
3. Em `Consulta Padrão`, após alterar o SQL, executar `consulta_padrao.sql` no SQL Editor do Supabase e rodar `instalarSincronizacaoConsultaPadrao` (ou `forcarSincronizacaoConsultaPadrao`) uma vez no editor do Apps Script; o gatilho de 5 minutos é reinstalado.
4. `index.html`: publicar no GitHub Pages/Vercel e recarregar com Ctrl+F5.

Detalhes de configuração e propriedades do script estão em `Instalar.md`.

## Backup diário da planilha

O gatilho `backupDiarioPlanilha` roda diariamente às 02h e copia a planilha central para a pasta `Backups CISU` no Google Drive, mantendo 30 dias. A instalação é feita executando `instalarBackupDiario` no editor do Apps Script.

## Observabilidade

As automações registram execuções na tabela `cisu_execucoes` do Supabase
(criada por `consulta_padrao.sql`) por meio da função `cisu_registrar_execucao`.
A rota `GET acao=saude` (restrita a Editores e ao Proprietário) devolve:

- a carga publicada da Consulta Padrão (`cisu_padrao_publicacao`);
- as últimas 30 execuções de cada tipo (`carga_consulta_padrao`, `backup_planilha`);
- o estado das propriedades `CISU_PADRAO_PROGRESSO`, `CISU_PADRAO_ULTIMO_ERRO`,
  `CISU_PADRAO_LIMPEZA` e `CISU_PADRAO_OCUPADO`.

O backup diário é executado por `executarBackupDiarioComRegistro`, que registra
sucesso ou erro e envia alerta por e-mail aos administradores em caso de falha
(no máximo um alerta a cada 6 horas por tipo). Para instalar ou atualizar o
gatilho do backup, execute `instalarBackupDiario` no editor do Apps Script.


Na tela **Permissões**, o card **Saúde das automações** consulta a rota `acao=saude` e mostra a última carga completa, o estado atual da carga, o backup diário e as últimas execuções registradas.
