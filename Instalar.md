# Consulta Padrão do SGO

## Instalação

1. Abra o projeto Supabase destinado ao **SGO**. No **SQL Editor**, abra uma consulta, cole o conteúdo de `consulta_padrao.sql` e execute. O script cria as tabelas e funções do relatório e da base bruta do Chatwoot. Pode executar novamente para aplicar atualizações; ele não apaga a carga publicada. Nesta versão, o script atualiza `cisu_publicar_padrao` (publicação rápida, sem DELETE gigante), cria `cisu_limpar_cargas_antigas`, que apaga as cargas antigas em lotes, cria a tabela `cisu_execucoes` e a função `cisu_registrar_execucao`, usadas pela tela de saúde das automações, e adiciona o suporte ao worker da Fase 3: coluna `atualizada_em` em `cisu_padrao_publicacao`, tabela `cisu_worker_estado` e função `cisu_worker_ultima_mensagem`. A função `cisu_consultar_padrao` passa a devolver `atualizado_em` e `carga_concluida_em`. Em uma base que já recebeu a versão anterior, execute a atualização idempotente `supabase/migrations/20261224000000_endurecer_worker.sql` (índices, checagens `NOT VALID`, grant da sequence, `atualizada_em` obrigatória e RPC transacional `cisu_remover_conversas`).
2. No mesmo projeto Google Apps Script do SGO, substitua **Relatorios** pelo arquivo `Relatorios.gs` deste pacote, substitua **ConsultaPadraoSupabase** pelo `ConsultaPadraoSupabase.gs` atualizado e substitua **Codigo** pelo `Codigo.gs` atualizado. Adicione também um novo arquivo de script chamado **Dashboard** e cole o conteúdo de `Dashboard.gs`: ele fornece as rotas `registros`, `proximo_cisu` e `paradas_longas` do dashboard e a função `proximoCisuPlanilha`, usada pelo `Codigo.gs` para numerar o CISU. Salve os arquivos.
3. Em **Configurações do projeto → Propriedades do script**, defina `CISU_SUPABASE_URL` com a URL HTTPS do projeto Supabase e `CISU_SUPABASE_SECRET` com a chave de servidor desse mesmo projeto (secret key ou a chave legada service_role). O script usa a propriedade `CHATWOOT_API_TOKEN` que o SGO já possui. A chave do Supabase fica apenas no Apps Script.
4. Pelo editor, execute **instalarSincronizacaoConsultaPadrao** com a conta que administra a implantação. A função instala um gatilho de 5 minutos e inicia uma carga nova imediatamente (ignorando a janela de 12h e descartando progresso antigo). A cada carga completa concluída, uma nova carga é iniciada 12 horas depois. Para instalar o backup diário com alerta por e-mail, execute também **instalarBackupDiario** uma vez. Em **Execuções**, você pode acompanhar as tentativas. No Supabase, a primeira linha de `cisu_padrao_publicacao` indica que a carga completa está disponível. Esse é o modelo antigo (carga completa de 12 em 12 horas). Ao adotar o worker em tempo real da Fase 3, mantenha o gatilho apenas até a primeira carga terminar e o worker ser validado; depois execute **desinstalarSincronizacaoConsultaPadrao** para removê-lo, conforme a seção **Worker em tempo real (Fase 3)**.
5. Para conferir antes da publicação, execute **conferirConsultaPadrao** no editor. Por padrão ela compara o dia anterior em Sergipe. Para escolher um período conhecido com chamados, defina as propriedades opcionais `CISU_CONFERIR_INICIO` e `CISU_CONFERIR_FIM` no formato AAAA-MM-DD. O registro de execução informa as duas contagens, quantas diferenças encontrou e os primeiros protocolos e colunas divergentes. Use um período fechado com dados e confira se `total_diferencas` é zero. Alterações na origem após a carga podem aparecer na comparação.
6. Em **Implantar → Gerenciar implantações**, edite a implantação web existente, selecione uma nova versão e implante para manter a URL usada pelo SGO. No projeto do **frontend SGO**, publique o `index.html` deste pacote pelo fluxo que a equipe já utiliza. Os relatórios prontos e o construtor passam a ler a carga publicada no Supabase.

## Uso

Em **Consultas do banco**, selecione **Consulta Padrão Banco de Dados para Análise**, informe o período e clique em **Exportar CSV** ou **Exportar PDF**. Início e conclusão precisam cair dentro do intervalo, inclusive nas datas de borda. A tela e o arquivo incluem a data da última atualização (`atualizada_em`) e, quando houver carga completa registrada, a data da última carga completa. O botão Executar consulta também permite visualizar o resultado. Para forçar uma carga nova pelo editor do Apps Script, execute **forcarSincronizacaoConsultaPadrao**.

## Worker em tempo real (Fase 3)

O worker externo (`worker/`) mantém a carga publicada em quase tempo real, sem refazer a varredura completa a cada atualização:

- recebe os webhooks assinados do Chatwoot (`conversation_*`, `message_*`, `contact_*`) e atualiza a conversa ou o contato no Supabase em segundos;
- executa uma sincronização incremental a cada 5 minutos, olhando apenas o que mudou desde o cursor salvo em `cisu_worker_estado`;
- faz uma reconciliação completa uma vez por dia (ou quando solicitada) para detectar divergências e remover conversas que sumiram do Chatwoot;
- registra execuções em `cisu_execucoes` (`sync_incremental`, `reconciliacao_chatwoot`, `webhook_chatwoot`) e aparece no card **Saúde das automações** em "Worker em tempo real";
- atualiza `cisu_padrao_publicacao.atualizada_em`, exibido como "Dados atualizados em".

Ordem de implantação (detalhes de variáveis, rotas e webhook em `worker/README.md`):

1. Execute o `consulta_padrao.sql` atualizado no Supabase.
2. Atualize `Codigo.gs`, `ConsultaPadraoSupabase.gs`, `Relatorios.gs` e `Dashboard.gs` (arquivo **Dashboard** no projeto) e publique uma nova versão da implantação web.
3. Suba o worker (Node 20+) com as variáveis do Chatwoot e do Supabase. Valide com `GET /health`, `GET /status` e `node worker/cli.js incremental`.
4. Cadastre o webhook do Chatwoot apontando para `https://<worker>/webhook/chatwoot` e defina `CHATWOOT_WEBHOOK_SECRET`.
5. Confirme que uma alteração de teste em um chamado atualiza `cisu_padrao_linhas` e `atualizada_em`. Execute então **desinstalarSincronizacaoConsultaPadrao** no Apps Script para remover o gatilho de carga completa (o uso manual de `forcarSincronizacaoConsultaPadrao` continua disponível).
6. Publique o `index.html` atualizado e recarregue com Ctrl+F5.

Para voltar ao modelo antigo, execute **instalarSincronizacaoConsultaPadrao** e pare o worker.

## Atualização (modelo antigo, sem worker)

O gatilho percorre os chamados em páginas e guarda o progresso entre execuções. A carga percorre conversas, todas as páginas de mensagens, contatos e notas de contato do Chatwoot. O detalhe individual de cada conversa é sempre consultado no Chatwoot (em lotes), porque o resumo da listagem pode trazer atributos personalizados desatualizados; se o detalhe falhar, o resumo é usado como reserva e a ocorrência fica registrada em `CISU_PADRAO_ULTIMO_ERRO`. Os objetos completos da API ficam na tabela `cisu_chatwoot_objetos` (tipos `conversa`, `mensagem`, `contato` e `nota_contato`); a Consulta Padrão mantém também sua projeção pronta em `cisu_padrao_linhas`. A carga não importa arquivos binários anexados; preserva os metadados de anexo que vierem dentro das mensagens. Não consulta a planilha para preencher dados.

A primeira carga pode exigir muitas execuções; deixe o gatilho ativo até a publicação. O progresso é salvo para retomar conversas, mensagens e contatos sem reiniciar do começo. O horário exibido corresponde ao fim da última passagem completa. A carga completa é refeita a cada 12 horas. Se uma leitura falhar, os relatórios continuam consultando a publicação anterior e o gatilho retoma a página pendente; falhas passageiras são repetidas automaticamente e um chamado problemático é pulado após três tentativas, para não travar a atualização. Registros recusados pelo banco por conteúdo inválido (por exemplo, JSONB com caractere incompatível) são isolados e ignorados sem interromper a carga; a mensagem detalhada fica na propriedade `CISU_PADRAO_ULTIMO_ERRO`. A publicação troca apenas a carga ativa; a remoção das cargas antigas é feita em lotes logo depois, sem prender a publicação. Se o progresso ficar parado por mais de 2 horas, ele é descartado e a carga recomeça. Antes da primeira publicação, a tela informa que aguarda a carga. Um período vazio após a publicação retorna zero registros.

As consultas são atendidas pelo Apps Script com o login Google e as permissões de **Consultas do banco**. O DMP atual continua usando sua implementação existente.
