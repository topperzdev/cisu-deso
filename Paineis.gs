/**********************************************************************
 * PAINEIS.GS — dados da aba "Painéis" do SGO
 * --------------------------------------------------------------------
 * Arquivo NOVO, para ser adicionado ao MESMO projeto do Codigo.gs,
 * Relatorios.gs, Dashboard.gs e ConsultaPadraoSupabase.gs.
 *
 * Rota necessária no doGet:
 *   GET acao=paineis -> acaoPaineis(e) (autenticada, todos os perfis)
 *
 * A ação apenas valida o período e repassa a consulta para a RPC
 * public.cisu_paineis(p_inicio date, p_fim date) no Supabase.
 * Nenhum indicador é recalculado no Apps Script.
 **********************************************************************/

var PAINEIS_MAX_DIAS = 366;

/* Data de hoje em Sergipe (America/Maceio), no formato AAAA-MM-DD. */
function paineisHoje_() {
  return Utilities.formatDate(new Date(), 'America/Maceio', 'yyyy-MM-dd');
}

/* Confere formato AAAA-MM-DD e existência real da data (ex.: 2026-02-31 é inválida). */
function paineisDataValida_(texto) {
  var s = String(texto == null ? '' : texto);
  var m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  if (!m) return false;

  var ano = Number(m[1]);
  var mes = Number(m[2]);
  var dia = Number(m[3]);
  if (ano < 1) return false;
  if (mes < 1 || mes > 12 || dia < 1 || dia > 31) return false;

  var d = new Date(Date.UTC(ano, mes - 1, dia, 12, 0, 0));
  if (ano >= 0 && ano < 100) d.setUTCFullYear(ano);

  return d.getUTCFullYear() === ano &&
    d.getUTCMonth() === mes - 1 &&
    d.getUTCDate() === dia;
}

/* Milissegundos de uma data AAAA-MM-DD já validada (meio-dia UTC evita fuso/DST). */
function paineisDiaMs_(texto) {
  var partes = String(texto).split('-');
  var ano = Number(partes[0]);
  var d = new Date(Date.UTC(ano, Number(partes[1]) - 1, Number(partes[2]), 12, 0, 0));
  if (ano >= 0 && ano < 100) d.setUTCFullYear(ano);
  return d.getTime();
}

/* Valida as duas datas, a ordem e o limite de dias do período. */
function paineisValidarPeriodo_(inicio, fim) {
  if (!paineisDataValida_(inicio)) {
    throw new Error('Data inicial inválida: informe uma data real no formato AAAA-MM-DD.');
  }
  if (!paineisDataValida_(fim)) {
    throw new Error('Data final inválida: informe uma data real no formato AAAA-MM-DD.');
  }

  var inicioMs = paineisDiaMs_(inicio);
  var fimMs = paineisDiaMs_(fim);

  if (inicioMs > fimMs) {
    throw new Error('Período inválido: a data inicial deve ser anterior ou igual à data final.');
  }

  var dias = Math.round((fimMs - inicioMs) / 86400000);
  if (dias > PAINEIS_MAX_DIAS) {
    throw new Error('Período muito grande: o máximo é de ' + PAINEIS_MAX_DIAS + ' dias entre a data inicial e a data final.');
  }
}

/* GET acao=paineis&inicio=AAAA-MM-DD&fim=AAAA-MM-DD */
function acaoPaineis(e) {
  try {
    var p = (e && e.parameter) || {};
    var inicio = String(p.inicio == null ? '' : p.inicio).trim();
    var fim = String(p.fim == null ? '' : p.fim).trim();
    var hoje = paineisHoje_();

    if (!inicio && !fim) {
      inicio = hoje.substring(0, 4) + '-01-01';
      fim = hoje;
    } else if (!fim) {
      if (!paineisDataValida_(inicio)) {
        throw new Error('Data inicial inválida: informe uma data real no formato AAAA-MM-DD.');
      }
      fim = hoje;
    } else if (!inicio) {
      if (!paineisDataValida_(fim)) {
        throw new Error('Data final inválida: informe uma data real no formato AAAA-MM-DD.');
      }
      inicio = fim.substring(0, 4) + '-01-01';
    }

    paineisValidarPeriodo_(inicio, fim);

    var retorno = padraoApi_('rpc/cisu_paineis', 'post', { p_inicio: inicio, p_fim: fim });
    var resultado = retorno;

    if (Array.isArray(resultado)) {
      if (!resultado.length) throw new Error('A RPC cisu_paineis não retornou dados para o período informado.');
      resultado = resultado[0];
    }

    if (!resultado || typeof resultado !== 'object' || Array.isArray(resultado)) {
      throw new Error('A RPC cisu_paineis não retornou dados válidos para o período informado.');
    }

    return relOk(resultado);
  } catch (err) {
    return relErro(err);
  }
}
