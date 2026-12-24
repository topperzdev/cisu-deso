/**********************************************************************
 * DASHBOARD.GS — Planilha de controle, numeração de CISU e resumo 3h
 * --------------------------------------------------------------------
 * Arquivo NOVO, para ser adicionado ao MESMO projeto do Código.gs e do
 * Relatorios.gs. Ele NÃO substitui nenhum arquivo existente.
 *
 * Rotas necessárias no doGet (ver PATCH_Codigo.md):
 *   GET acao=registros       -> acaoRegistros(e)       (linhas da planilha)
 *   GET acao=proximo_cisu    -> acaoProximoCisu()      (próximo Nº sequencial)
 *   GET acao=paradas_longas  -> acaoParadasLongas(e)   (resumo > 3h)
 *
 * Também expõe proximoCisuPlanilha(), usada pela validação de gravação
 * do Código.gs quando a abertura ainda não tem CISU no Chatwoot.
 **********************************************************************/

var DASH_MAX_LINHAS = 5000;

/* Aba de controle (Página1), definida em config(). */
function dashAbaRegistros_() {
  var conf = relConfig_();
  var ss = SpreadsheetApp.openById(conf.PLANILHA_ID);
  var aba = ss.getSheetByName(conf.ABA_REGISTROS);
  if (!aba) throw new Error('Aba "' + conf.ABA_REGISTROS + '" não encontrada na planilha.');
  return aba;
}

function dashDataISO(valor) {
  if (valor instanceof Date) {
    try { return Utilities.formatDate(valor, Session.getScriptTimeZone(), 'yyyy-MM-dd'); } catch (e) { return ''; }
  }
  var s = relTexto(valor);
  var m = s.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (m) return m[1] + '-' + m[2] + '-' + m[3];
  var m2 = s.match(/^(\d{2})\/(\d{2})\/(\d{4})/);
  if (m2) return m2[3] + '-' + m2[2] + '-' + m2[1];
  return '';
}

function dashDataHora(valor) {
  if (valor instanceof Date) {
    try { return Utilities.formatDate(valor, Session.getScriptTimeZone(), "yyyy-MM-dd'T'HH:mm"); } catch (e) { return ''; }
  }
  return relTexto(valor);
}

function dashLinhaVazia(row) {
  if (!row) return true;
  for (var i = 1; i <= 3; i++) {
    if (relTexto(row[i])) return false;
  }
  return true;
}

/* =====================================================================
 * 1. LEITURA DA PLANILHA DE CONTROLE
 * ===================================================================== */

function acaoRegistros(e) {
  try {
    var p = (e && e.parameter) || {};
    var aba = dashAbaRegistros_();
    var ultima = aba.getLastRow();
    var valores = ultima >= 2 ? aba.getRange(2, 1, ultima - 1, Math.min(20, aba.getLastColumn())).getValues() : [];

    var ini = relDataISO(p.inicio || p.data_ini || '');
    var fim = relDataISO(p.fim || p.data_fim || '');
    var limite = Math.min(Math.max(Number(p.limite) || DASH_MAX_LINHAS, 1), DASH_MAX_LINHAS);

    var linhas = [];
    var truncado = false;

    // Da última linha para a primeira: o painel mostra o mais recente primeiro.
    for (var i = valores.length - 1; i >= 0; i--) {
      var row = valores[i];
      if (dashLinhaVazia(row)) continue;

      var dataEmissao = dashDataISO(row[4]);
      if (ini && (!dataEmissao || dataEmissao < ini)) continue;
      if (fim && (!dataEmissao || dataEmissao > fim)) continue;

      if (linhas.length >= limite) { truncado = true; break; }

      linhas.push({
        id: 900000000 + i,
        criado_em: dashDataHora(row[0]),
        chatwoot_id: relTexto(row[1]),
        registro_cco: relTexto(row[2]),
        estagio: relTexto(row[3]).toUpperCase(),
        data_emissao: dataEmissao,
        tipo_intermitencia: relTexto(row[5]),
        identificacao_ocorrencia: relTexto(row[17]) ? relTexto(row[6]) : '',
        tipo_ocorrencia: relTexto(row[17]) || relTexto(row[6]),
        percentual_reducao: relTexto(row[7]),
        especificacao: relTexto(row[8]),
        sistema_upstream: relTexto(row[9]),
        cidade: relTexto(row[10]),
        inicio_dt: dashDataHora(row[11]),
        fim_dt: dashDataHora(row[12]),
        fim_previsto_dt: dashDataHora(row[18]),
        duracao: relTexto(row[13]),
        nome_emissor: relTexto(row[14]),
        responsabilidade_operacional: relTexto(row[15]),
        pe_afetado: relTexto(row[16]),
        causa_detalhada: relTexto(row[19]) || relTexto(row[8])
      });
    }

    return {
      encontrado: true,
      total: linhas.length,
      linhas: linhas,
      truncado: truncado,
      atualizado_em: dashDataHora(new Date())
    };
  } catch (err) {
    return { encontrado: false, erro: err.message || String(err) };
  }
}

/* =====================================================================
 * 2. NUMERAÇÃO SEQUENCIAL DE CISU
 * ===================================================================== */

function proximoCisuPlanilha() {
  var ano = Number(Utilities.formatDate(new Date(), 'Etc/GMT+3', 'yyyy'));
  var maior = 0;

  var aba = dashAbaRegistros_();
  var ultima = aba.getLastRow();
  if (ultima >= 2) {
    var valores = aba.getRange(2, 3, ultima - 1, 1).getValues(); // coluna C = Registro da CISU
    for (var i = 0; i < valores.length; i++) {
      var m = /(\d+)\.(\d{4})/.exec(relTexto(valores[i][0]));
      if (!m) continue;
      if (Number(m[2]) !== ano) continue;
      if (Number(m[1]) > maior) maior = Number(m[1]);
    }
  }

  return (maior + 1) + '.' + ano;
}

function acaoProximoCisu() {
  try {
    return { encontrado: true, numero: proximoCisuPlanilha() };
  } catch (err) {
    return { encontrado: false, erro: err.message || String(err) };
  }
}

/* =====================================================================
 * 3. RESUMO DO GRUPO ESTRATÉGICO — PARADAS ACIMA DE 3 HORAS
 * ===================================================================== */

function acaoParadasLongas(e) {
  try {
    var p = (e && e.parameter) || {};
    var data = relDataISO(p.inicio || p.data || '');
    if (!parseData(data)) throw new Error('Informe uma data válida para o plantão.');
    relIniciarPrazo();

    var coleta = relColetar({ ini: relAddDias(data, -1), fim: relAddDias(data, 1) }, null, false);
    var fuso = Number(relConfig_().FUSO_HORAS || 0);
    var agora = Date.now() + fuso * 3600000;
    var plantaoIni = relTs(data, '08:00');
    var plantaoFim = plantaoIni + 24 * 3600000;
    return dashResumoParadasLongas(coleta.regs, data, plantaoIni, plantaoFim, agora, coleta.truncado);
  } catch (err) {
    return { encontrado: false, erro: err.message || String(err) };
  }
}

function dashResumoParadasLongas(regs, data, plantaoIni, plantaoFim, agora, truncado) {
  var itens = [];

  regs.forEach(function (r) {
    var tipo = relNorm(r.tipo_ocorrencia);
    if (tipo !== 'parada' && tipo !== 'parada total') return;
    if (relSim(r.cancelado)) return;

    var inicio = relTs(r.data_inicio, r.hora_inicio);
    if (!inicio) return;

    var fim = relTs(r.data_conclusao, r.hora_conclusao);
    var emAndamento = !fim;
    if (emAndamento) fim = agora;
    if (fim < inicio) return;

    var horas = (fim - inicio) / 3600000;
    if (horas <= 3) return;
    if (inicio >= plantaoFim || fim <= plantaoIni) return;

    itens.push({
      id: r.id,
      protocolo: r.protocolo,
      unidade: r.unidade || 'Sem Unidade',
      gerencia: r.gerencia || '',
      inicio: r.data_inicio + ' ' + (r.hora_inicio || ''),
      duracao: relFmtHM(horas),
      duracao_horas: Math.round(horas * 100) / 100,
      em_andamento: emAndamento,
      status: r.status,
      cisu: r.cisu_abertura || '',
      tipo_servico: r.tipo_servico || ''
    });
  });

  itens.sort(function (a, b) { return String(a.inicio) < String(b.inicio) ? -1 : 1; });

  var linhas = itens.map(function (it) {
    var txt = 'CHAMADO ' + String(it.protocolo).replace('#', '') +
      ' - ' + String(it.unidade).toUpperCase() +
      ' - INÍCIO ' + dashDataBRHora(it.inicio) +
      ' - DURAÇÃO ' + it.duracao + 'h' +
      (it.em_andamento ? ' (EM ANDAMENTO)' : '');
    if (it.cisu) txt += ' - CISU ' + it.cisu;
    return txt;
  });

  var texto = 'PARADAS COM MAIS DE 3 HORAS — RESUMO GRUPO ESTRATÉGICO\n\n' +
    (linhas.length ? linhas.join('\n') : 'Nenhuma parada acima de 3 horas no plantão.');

  return {
    encontrado: true,
    data: data,
    total: itens.length,
    texto: texto,
    linhas: itens,
    truncado: truncado === true
  };
}

function dashDataBRHora(valor) {
  var s = relTexto(valor);
  var m = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})/.exec(s);
  if (m) return m[3] + '/' + m[2] + '/' + m[1] + ' ' + m[4] + ':' + m[5];
  var d = relDataISO(s);
  if (!d) return s;
  var p = d.split('-');
  return p[2] + '/' + p[1] + '/' + p[0];
}
