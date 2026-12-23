/**
 * Diagnóstico do relatório diário.
 *
 * Uso: no editor do Apps Script, escolha a função diagnosticoChamado na lista
 * e clique em Executar. O resultado aparece na aba "Execuções" (log).
 *
 * Roda o código SALVO no projeto, não a versão publicada. Por isso responde
 * duas coisas de uma vez:
 *  - se a base do Supabase está sendo lida (baseDisponivel);
 *  - se o chamado está na base e por qual regra ele entraria ou sairia.
 */

function diagnosticoChamado() {
  var alvo = 3925;                       // troque aqui para testar outro chamado
  var saida = { chamado: alvo };

  var daBase = (typeof cisuConversasDiario_ === 'function') ? cisuConversasDiario_() : null;
  saida.baseDisponivel = !!daBase;
  if (!daBase) {
    Logger.log(JSON.stringify(saida));
    return saida;
  }

  saida.conversasNaBase = daBase.conversas.length;
  saida.carga = new Date(daBase.cargaEpoch).toISOString();

  var c = null;
  for (var i = 0; i < daBase.conversas.length; i++) {
    if (String(daBase.conversas[i].id) === String(alvo)) { c = daBase.conversas[i]; break; }
  }
  saida.achouNaBase = !!c;
  if (!c) { Logger.log(JSON.stringify(saida)); return saida; }

  var ca = c.custom_attributes || {};
  saida.status = c.status;
  saida.cancelado = ca.cancelado;
  saida.tipo_ocorrencia = ca.tipo_ocorrencia;
  saida.tipo_servico = ca.tipo_servico;
  saida.data_ocorrencia = ca.data_ocorrencia;
  saida.hora_ocorrencia = ca.hora_ocorrencia;
  saida.data_conclusao = ca.data_conclusao;
  saida.hora_conclusao = ca.hora_conclusao;
  saida.ultima_atividade = c.last_activity_at;
  saida.criado_em = c.created_at;

  var texto = [ca.tipo_ocorrencia, ca.tipo_servico, ca.informacoes_adicionais]
    .join(' ').toLowerCase();
  saida.servicos_excluidos_no_texto = ['lavagem de filtro', 'lavagem de decantador',
    'recuperacao de nivel', 'captacao seca'].filter(function (t) { return texto.indexOf(t) >= 0; });

  var agoraLocal = Date.now() - 3 * 3600000;                 // FUSO_HORAS = -3
  var inicio = montaTs(ca.data_ocorrencia, ca.hora_ocorrencia) ||
    (c.created_at ? Date.parse(c.created_at) : null);
  var horaConclusao = ca.hora_conclusao ||
    (ca.data_conclusao ? String(ca.data_conclusao).substring(11, 16) : '');
  var fim = montaTs(ca.data_conclusao, horaConclusao);

  saida.inicio = inicio ? new Date(inicio).toISOString() : null;
  saida.fim = fim ? new Date(fim).toISOString() : null;
  saida.finalizado = (c.status === 'resolved') || (fim !== null && fim <= agoraLocal);

  Logger.log(JSON.stringify(saida));
  return saida;
}

/**
 * Conta quantos chamados mudariam de comportamento com a regra nova:
 * conversa ainda aberta no Chatwoot + data de conclusão preenchida + sem CISU
 * de Fechamento. Esses passariam a aparecer em "em andamento" (pendentes).
 * Rode antes de aplicar a correção para ver o tamanho da lista.
 */
function diagnosticoPendentes() {
  var daBase = (typeof cisuConversasDiario_ === 'function') ? cisuConversasDiario_() : null;
  if (!daBase) {
    Logger.log(JSON.stringify({ baseDisponivel: false }));
    return;
  }
  var agoraLocal = Date.now() - 3 * 3600000;
  var abertas = 0;
  var semConclusao = 0;
  var comConclusao = 0;
  var pendentes = [];
  daBase.conversas.forEach(function (c) {
    var ca = c.custom_attributes || {};
    if (String(c.status || '').toLowerCase() === 'resolved') return;
    abertas++;
    var fim = montaTs(ca.data_conclusao, ca.hora_conclusao || '');
    if (!fim) { semConclusao++; return; }
    comConclusao++;
    var fechamento = String(ca.cisu_fechamento || '').trim();
    if (!fechamento && fim <= agoraLocal) {
      pendentes.push({
        id: c.id,
        conclusao: ca.data_conclusao,
        cisu_abertura: ca.cisu_abertura,
        tipo_servico: ca.tipo_servico
      });
    }
  });
  Logger.log(JSON.stringify({
    baseDisponivel: true,
    conversasNaBase: daBase.conversas.length,
    abertas: abertas,
    abertasSemConclusao: semConclusao,
    abertasComConclusao: comConclusao,
    pendentesSemFechamento: pendentes.length,
    exemplos: pendentes.slice(0, 50)
  }));
}
