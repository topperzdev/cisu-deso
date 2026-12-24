'use strict';

// Porte fiel das funções puras de projeção de Relatorios.gs usadas pela
// Consulta Padrão. O worker grava em cisu_padrao_linhas o mesmo objeto que o
// Apps Script gravaria, para que relatórios e auditoria continuem idênticos.

var FUSO_HORAS = -3;

var REL_UNIDADES_GERENCIA = {
  'GRSU': ['ETA BOQUIM', 'ETA DIONÍSIO M.', 'ETA PEDRINHAS', 'ETA PIAUIT. I', 'ETA PIAUIT. II', 'UD BRASÍLIA', 'UD ESTANCINHA', 'UD JENIPAPO', 'UD MARIQUITA- P1', 'UD MARIQUITA- P2', 'UD MARIQUITA - P1', 'UD MARIQUITA - P2', 'UD QUIRINO', 'UD PASTOR', 'UD SALGADO', 'UD URUBU GRANDE', 'UD MANGUE GRANDE', 'ETA ÁGUA BRANCA', 'ETA ARAUÁ', 'ETA CRASTO', 'ETA CRISTINÁPOLIS', 'UD CASA CAIADA', 'UD CONVENTO', 'UD POÇOS', 'UD PONTAL', 'UD SANTA LUZIA', 'UD TABULEIRO', 'UD TERRA CAÍDA', 'ETA UMBAÚBA', 'UD INDIAROBA', 'ETA JABIBERI', 'ETA TOBIAS BARRETO', 'UD AMARGOSA', 'UD JUREMINHA', 'UD POÇO VERDE', 'UD RAINHA ANJOS', 'UD RIO REAL', 'UD ZUMBI'],
  'GRCO': ['ETA AREIA BRANCA', 'ETA CAJAÍBA', 'ETA MALHADOR', 'ETA RIBEIRA', 'UD ADIQUE', 'UD ALECRIM', 'UD CANDEIAS', 'UD MB4', 'UD MOITA BONITA', 'UD PEDRINHAS - A. BRANCA', 'UD RIBEIRÓPOLIS P12', 'UD RIBEIRÓPOLIS P14', 'UD RIBEIRÓPOLIS', 'UD S. MACHADO - P18', 'UD S. MACHADO - P9', 'UD MULUNGU', 'UD RIB18', 'UD RIB19', 'ETA N. S. DORES', 'ETA SIRIRI', 'UD BORDA MATA - DORES', 'UD STA ROSA LIMA', 'UD C. GRANDE P1', 'UD C. GRANDE P2', 'UD DIVINA PASTORA', 'UD MATA DO CIPÓ', 'UD GINÁSIO/LAGOA CARÃO', 'UD LAGOA TAMBORINS', 'UD FONTE PADRES', 'ETA RIACHUELO', 'UD BALNEÁRIO - ROSÁRIO', 'UD GENERAL MAYNARD', 'UD LAR10', 'UD LARANJEIRAS', 'UD MARUIM', 'UD PASTORA', 'UD ROSÁRIO', 'UD CIPÓ'],
  'GRPM': ['ETA CABRITA', 'ETA IBURA 1', 'ETA IBURA 2', 'ETA JATOBÁ', 'ETA JOÃO EDNALDO R0', 'ETA O. TEIXEIRA/SIRI', 'ETA POXIM', 'UD OITEIROS', 'UD POÇO 02- 17DE MARÇO', 'UD POÇO 05- 17DE MARÇO', 'ETA ABAÍS', 'ETA CAUEIRA', 'ETA ITAPORANGA', 'ETA SACO', 'ETA SAPÉ', 'UD DOM HELDER', 'UD LUIZA MAHIN', 'UD PE JOSIMO/DARCY RIBEIRO', 'ETA LAGOA REDONDA', 'ETA PIRAMBU', 'ETA STO AMARO BROTAS', 'UD AGUILHADAS', 'UD ALAGAMAR', 'UD BADAJÓS', 'UD FORGES', 'UD MUNDO NOVO', 'UD JAPARATUBA (PRATA)', 'UD SIBALDI', 'UD TUBARÃO', 'UD CAMARÁ'],
  'GRNO': ['ETA ALTO SERTÃO (EE1)', 'UD ILHA DO OURO', 'ETA ASS. CAJUEIRO', 'ETA BONSUCESSO', 'ETA BRANDÃO/ESCURIAL', 'ETA CAJUEIRO', 'ETA CANINDÉ SF', 'ETA CURRALINHO 1 (VELHA)', 'ETA CURRALINHO 2 (NOVA)', 'ETA GARARU', 'ETA GENIPATUBA/CABACEIRO', 'ETA JACARÉ-CURITUBA', 'ETA LAGOA PRIMEIRA', 'ETA NITERÓI/MUCAMBO', 'ETA SEMIÁRIDO (EE1A)', 'ETA BORDA MATA - CANHOBA', 'ETA SERTANEJA (A200)', 'ETA PROPRIÁ', 'ETA SANTA CRUZ', 'ETA MALHADA DOS BOIS', 'UD CÁGADOS', 'UD CURRALINHO', 'UD MURIBECA', 'UD POÇO DOS BOIS', 'UD SÃO FRANCISCO', 'UD TATU', 'UD SANTANA SF', 'UD POXIM', 'UD P. MANGUES', 'UD PACATUBA', 'UD EST. DO RAPOUSO', 'UD ESPINHEIRO', 'UD ÁGUA VERMELHA', 'ETA SERRÃO/JENIPAPO', 'ETA SAÚDE', 'ETA SARAMEM', 'ETA PINDOBA', 'ETA NEÓPOLIS', 'ETA JAPOATÃ', 'UD LADEIRINHAS - P1', 'UD LADEIRINHAS - P2', 'ETA ILHA DAS FLORES', 'ETA BREJO GRANDE', 'ETA BREJÃO DOS NEGROS', 'ETA ALTO STO ANTÔNIO']
};

var REL_UNIDADES_COORDENACAO = {
  'CNLA': ['ETA BOQUIM', 'ETA DIONÍSIO M.', 'ETA PEDRINHAS', 'ETA PIAUIT. I', 'ETA PIAUIT. II', 'UD BRASÍLIA', 'UD ESTANCINHA', 'UD JENIPAPO', 'UD MARIQUITA- P1', 'UD MARIQUITA- P2', 'UD MARIQUITA - P1', 'UD MARIQUITA - P2', 'UD QUIRINO', 'UD PASTOR', 'UD SALGADO', 'UD URUBU GRANDE', 'UD MANGUE GRANDE'],
  'CNUM': ['ETA ÁGUA BRANCA', 'ETA ARAUÁ', 'ETA CRASTO', 'ETA CRISTINÁPOLIS', 'UD CASA CAIADA', 'UD CONVENTO', 'UD POÇOS', 'UD PONTAL', 'UD SANTA LUZIA', 'UD TABULEIRO', 'UD TERRA CAÍDA', 'ETA UMBAÚBA', 'UD INDIAROBA', 'ETA JABIBERI'],
  'CNTB': ['ETA TOBIAS BARRETO', 'UD AMARGOSA', 'UD JUREMINHA', 'UD POÇO VERDE', 'UD RAINHA ANJOS', 'UD RIO REAL', 'UD ZUMBI'],
  'CNAB': ['ETA AREIA BRANCA', 'ETA CAJAÍBA', 'ETA MALHADOR', 'ETA RIBEIRA', 'UD ADIQUE', 'UD ALECRIM', 'UD CANDEIAS', 'UD MB4', 'UD MOITA BONITA', 'UD PEDRINHAS - A. BRANCA', 'UD RIBEIRÓPOLIS P12', 'UD RIBEIRÓPOLIS P14', 'UD RIBEIRÓPOLIS', 'UD S. MACHADO - P18', 'UD S. MACHADO - P9', 'UD MULUNGU', 'UD RIB18', 'UD RIB19'],
  'CNDO': ['ETA N. S. DORES', 'ETA SIRIRI', 'UD BORDA MATA - DORES', 'UD STA ROSA LIMA', 'UD C. GRANDE P1', 'UD C. GRANDE P2', 'UD DIVINA PASTORA', 'UD MATA DO CIPÓ', 'UD GINÁSIO/LAGOA CARÃO', 'UD LAGOA TAMBORINS', 'UD FONTE PADRES', 'ETA RIACHUELO'],
  'CNMA': ['UD BALNEÁRIO - ROSÁRIO', 'UD GENERAL MAYNARD', 'UD LAR10', 'UD LARANJEIRAS', 'UD MARUIM', 'UD PASTORA', 'UD ROSÁRIO', 'UD CIPÓ'],
  'CNAJ': ['ETA CABRITA', 'ETA IBURA 1', 'ETA IBURA 2', 'ETA JATOBÁ', 'ETA JOÃO EDNALDO R0', 'ETA O. TEIXEIRA/SIRI', 'ETA POXIM', 'UD OITEIROS', 'UD POÇO 02- 17DE MARÇO', 'UD POÇO 05- 17DE MARÇO'],
  'CNIT': ['ETA ABAÍS', 'ETA CAUEIRA', 'ETA ITAPORANGA', 'ETA SACO', 'ETA SAPÉ', 'UD DOM HELDER', 'UD LUIZA MAHIN', 'UD PE JOSIMO/DARCY RIBEIRO', 'ETA LAGOA REDONDA'],
  'CNPI': ['ETA PIRAMBU', 'ETA STO AMARO BROTAS', 'UD AGUILHADAS', 'UD ALAGAMAR', 'UD BADAJÓS', 'UD FORGES', 'UD MUNDO NOVO', 'UD JAPARATUBA (PRATA)', 'UD SIBALDI', 'UD TUBARÃO', 'UD CAMARÁ'],
  'CNGL': ['ETA ALTO SERTÃO (EE1)', 'UD ILHA DO OURO', 'ETA ASS. CAJUEIRO', 'ETA BONSUCESSO', 'ETA BRANDÃO/ESCURIAL', 'ETA CAJUEIRO', 'ETA CANINDÉ SF', 'ETA CURRALINHO 1 (VELHA)', 'ETA CURRALINHO 2 (NOVA)', 'ETA GARARU', 'ETA GENIPATUBA/CABACEIRO', 'ETA JACARÉ-CURITUBA', 'ETA LAGOA PRIMEIRA', 'ETA NITERÓI/MUCAMBO', 'ETA SEMIÁRIDO (EE1A)'],
  'CNPR': ['ETA BORDA MATA - CANHOBA', 'ETA SERTANEJA (A200)', 'ETA PROPRIÁ', 'ETA SANTA CRUZ', 'ETA MALHADA DOS BOIS', 'UD CÁGADOS', 'UD CURRALINHO', 'UD MURIBECA', 'UD POÇO DOS BOIS', 'UD SÃO FRANCISCO', 'UD TATU'],
  'CNNE': ['UD SANTANA SF', 'UD POXIM', 'UD P. MANGUES', 'UD PACATUBA', 'UD EST. DO RAPOUSO', 'UD ESPINHEIRO', 'UD ÁGUA VERMELHA', 'ETA SERRÃO/JENIPAPO', 'ETA SAÚDE', 'ETA SARAMEM', 'ETA PINDOBA', 'ETA NEÓPOLIS', 'ETA JAPOATÃ', 'UD LADEIRINHAS - P1', 'UD LADEIRINHAS - P2', 'ETA ILHA DAS FLORES', 'ETA BREJO GRANDE', 'ETA BREJÃO DOS NEGROS', 'ETA ALTO STO ANTÔNIO']
};

function relTexto(valor) {
  if (valor === null || valor === undefined) return '';
  return String(valor).replace(/\u00a0/g, ' ').trim();
}

function relNorm(valor) {
  var s = relTexto(valor);
  if (s.normalize) s = s.normalize('NFD');
  s = s.replace(/[\u0300-\u036f]/g, '');
  s = s.replace(/[\u2013\u2014]/g, '-');
  return s.toLowerCase().replace(/\s+/g, ' ').trim();
}

function relChave(valor) {
  return relNorm(valor).replace(/\s+/g, '');
}

function relPad2(n) {
  return (n < 10 ? '0' : '') + n;
}

function relDataISO(valor) {
  var s = relTexto(valor);
  var m = s.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (m) return m[1] + '-' + m[2] + '-' + m[3];
  var m2 = s.match(/^(\d{2})\/(\d{2})\/(\d{4})/);
  if (m2) return m2[3] + '-' + m2[2] + '-' + m2[1];
  return '';
}

function relHora(valor) {
  var s = relTexto(valor);
  var m = s.match(/(\d{1,2}):(\d{2})(?::(\d{2}))?/);
  if (!m) return '';
  return relPad2(Number(m[1])) + ':' + m[2] + (m[3] ? ':' + m[3] : '');
}

function relTs(iso, hora) {
  var d = relDataISO(iso);
  if (!d) return 0;
  var p = d.split('-');
  var h = (relHora(hora) || '00:00:00').split(':');
  return Date.UTC(Number(p[0]), Number(p[1]) - 1, Number(p[2]), Number(h[0] || 0), Number(h[1] || 0), Number(h[2] || 0));
}

function relDurSeg(isoIni, horaIni, isoFim, horaFim) {
  var a = relTs(isoIni, horaIni);
  var b = relTs(isoFim, horaFim);
  if (!a || !b || b < a) return 0;
  return Math.round((b - a) / 1000);
}

function relFmtDur(segundos) {
  var s = Number(segundos) || 0;
  if (s <= 0) return '';
  var h = Math.floor(s / 3600);
  var m = Math.floor((s % 3600) / 60);
  var seg = s % 60;
  return relPad2(h) + ':' + relPad2(m) + ':' + relPad2(seg);
}

function relEpochFmt(segundos) {
  var sec = Number(segundos);
  if (!sec) return '';
  var fuso = FUSO_HORAS;
  var d = new Date((sec + fuso * 3600) * 1000);
  return relPad2(d.getUTCDate()) + '/' + relPad2(d.getUTCMonth() + 1) + '/' + d.getUTCFullYear() +
    ' ' + relPad2(d.getUTCHours()) + ':' + relPad2(d.getUTCMinutes()) + ':' + relPad2(d.getUTCSeconds());
}

function relSim(valor) {
  var n = relNorm(valor);
  return n === 'sim' || n === 's' || n === 'true' || n === '1';
}

function relNumero(valor) {
  if (valor === null || valor === undefined || valor === '') return 0;
  if (typeof valor === 'number') return isFinite(valor) ? valor : 0;
  var s = String(valor).replace(/,/g, '.').replace(/[^0-9.\-]/g, '');
  if (!s || s === '-' || s === '.') return 0;
  var n = Number(s);
  return isFinite(n) ? n : 0;
}

function relIndexarMapa(mapa) {
  var idx = {};
  Object.keys(mapa).forEach(function (chave) {
    (mapa[chave] || []).forEach(function (item) {
      idx[relNorm(item)] = chave;
    });
  });
  return idx;
}

var REL_IDX_GERENCIA = relIndexarMapa(REL_UNIDADES_GERENCIA);
var REL_IDX_COORDENACAO = relIndexarMapa(REL_UNIDADES_COORDENACAO);

function relMapearUnidade(unidade) {
  var chave = relNorm(unidade);
  if (!chave) return { gerencia: 'OUTRAS REGIONAIS', coordenacao: '-' };
  return {
    gerencia: REL_IDX_GERENCIA[chave] || 'OUTRAS REGIONAIS',
    coordenacao: REL_IDX_COORDENACAO[chave] || '-'
  };
}

function relResponsabilidade(tipoServico, tipoContato) {
  var s = relNorm(tipoServico);
  if (s === 'desabastecimento/instabilidade de energia eletrica (concessionaria)' || s === 'furto de cabos e equipamentos') return 'Terceiros';
  if (s === 'captacao seca ou com baixo nivel (manancial)' || s === 'qualidade do manancial') return 'Manancial';
  var c = relNorm(tipoContato);
  if (c === 'cliente' || c === 'igua') return 'Iguá';
  if (c === 'operador' || c === 'deso') return 'Deso';
  return '';
}

function relStatusChamado(valor) {
  var s = relNorm(valor);
  if (s === 'open' || s === 'aberto' || s === '0') return 'Aberto';
  if (s === 'resolved' || s === 'resolvido' || s === '1') return 'Resolvido';
  if (s === 'pending' || s === 'pendente' || s === '2') return 'Pendente';
  if (s === 'snoozed' || s === '3') return 'Snoozed';
  return relTexto(valor);
}

function relProgramada(valor) {
  var s = relTexto(valor);
  if (relNorm(s) === 'nao') return 'Não';
  return s;
}

function relExtrairContent(content) {
  var txt = String(content || '');
  var titulo = txt.match(/Titulo\s*:\s*_?([^\r\n_]+)_?/i);
  var usuario = txt.match(/Usuario\s*:\s*_?([^\r\n_]+)_?/i);
  var empresa = txt.match(/Empresa\s*:\s*_?([^\r\n_]+)_?/i);
  var unidade = txt.match(/Unidade\s*:\s*_?([^\r\n_]+)_?/i);

  var corpo = txt.replace(/^\s*(?:>[^\r\n]*(?:\r?\n|$))+/g, '').trim();
  var resumo = corpo ? corpo.split(/\r?\n/)[0].trim() : '';

  if (!resumo) {
    var m = txt.match(/Unidade\s*:[^\r\n]*\r?\n\s*\r?\n?([^\r\n]+)/i);
    if (m) resumo = m[1].trim();
  }

  return {
    titulo: relTexto(titulo ? titulo[1] : ''),
    usuario: relTexto(usuario ? usuario[1] : ''),
    empresa: relTexto(empresa ? empresa[1] : ''),
    unidade: relTexto(unidade ? unidade[1] : ''),
    resumo: relTexto(resumo)
  };
}

function relExtrairMensagem(mensagens) {
  var lista = (mensagens || []).slice().sort(function (a, b) {
    return Number(a.id) - Number(b.id);
  });

  var comTitulo = null;
  var comUnidade = null;
  for (var i = 0; i < lista.length; i++) {
    var txt = String(lista[i].content || '');
    if (!comTitulo && /(^|\n)\s*>\s*Titulo\s*:/i.test(txt)) comTitulo = lista[i];
    if (!comUnidade && /(^|\n)\s*>\s*Unidade\s*:/i.test(txt)) comUnidade = lista[i];
    if (comTitulo && comUnidade) break;
  }

  var alvo = comTitulo || comUnidade;
  var info = alvo
    ? relExtrairContent(alvo.content)
    : { titulo: '', usuario: '', empresa: '', unidade: '', resumo: '' };

  if (!info.resumo && comUnidade && comUnidade !== alvo) {
    var aux = relExtrairContent(comUnidade.content);
    info.resumo = aux.resumo;
    if (!info.usuario) info.usuario = aux.usuario;
    if (!info.empresa) info.empresa = aux.empresa;
    if (!info.unidade) info.unidade = aux.unidade;
  }
  return info;
}

function relRegistro(c, infoMensagem) {
  var a = (c && c.custom_attributes) || {};
  var aa = (c && c.additional_attributes) || {};
  var info = infoMensagem || {};

  var unidade = relTexto(a.unidade_operacional);
  var map = relMapearUnidade(unidade);
  var dataInicio = relDataISO(a.data_ocorrencia);
  var dataConclusao = relDataISO(a.data_conclusao);
  var horaInicio = relHora(a.hora_ocorrencia);
  var horaConclusao = relHora(a.hora_conclusao);
  var duracaoSeg = relDurSeg(dataInicio, horaInicio, dataConclusao, horaConclusao);
  var pctBruto = a.percentual_reducao;
  var pctVazio = (pctBruto === null || pctBruto === undefined || relTexto(pctBruto) === '');
  var canceladoSim = relSim(a.cancelado);

  return {
    id: c.id,
    protocolo: '#' + c.id,
    status: relStatusChamado(c.status),
    status_api: relTexto(c.status),
    cancelado: relTexto(a.cancelado) || 'Não',
    programada: relProgramada(a.ocorrencia_programada),
    tipo_contato: relTexto(a.tipo_contato),
    tipo_ocorrencia: relTexto(a.tipo_ocorrencia),
    percentual_reducao: pctVazio ? '' : relTexto(pctBruto).replace(',', '.'),
    percentual_num: pctVazio ? 0 : relNumero(pctBruto),
    percentual_vazio: pctVazio,
    titulo: relTexto(info.titulo) || relTexto(aa.titulo) || '--- Sem Titulo Informado ---',
    resumo: relTexto(info.resumo) || '--- Sem descrição relatada ---',
    gerencia: map.gerencia,
    coordenacao: map.coordenacao,
    unidade: unidade,
    tipo_servico: relTexto(a.tipo_servico),
    data_inicio: dataInicio,
    data_ocorrencia: dataInicio,
    hora_inicio: horaInicio,
    data_retorno: relDataISO(a.data_retorno),
    hora_retorno: relHora(a.hora_retorno),
    data_conclusao: dataConclusao,
    hora_conclusao: horaConclusao,
    duracao_seg: duracaoSeg,
    duracao: (canceladoSim && duracaoSeg === 0) ? 'Cancelado' : relFmtDur(duracaoSeg),
    responsabilidade: relResponsabilidade(a.tipo_servico, a.tipo_contato),
    concessionaria: relTexto(a.concessionaria_energia || a.concessionaria_de_energia),
    protocolo_energia: relTexto(a.protocolo_energia),
    cisu_abertura: relTexto(a.cisu_abertura),
    cisu_fechamento: relTexto(a.cisu_fechamento),
    criado_em: relEpochFmt(c.created_at),
    criado_ts: Number(c.created_at) || 0,
    informacoes_adicionais: relTexto(a.informacoes_adicionais || a.informaes_adicionais),
    usuario: relTexto(info.usuario),
    empresa: relTexto(info.empresa),
    unidade_msg: relTexto(info.unidade),
    labels: (c.labels || []).join(', '),
    inbox_id: c.inbox_id
  };
}

function relProjetar(regs, colunas) {
  var cols = colunas || [];
  return (regs || []).map(function (r) {
    var o = {};
    for (var i = 0; i < cols.length; i++) o[cols[i].campo] = r[cols[i].campo];
    return o;
  });
}

var REL_COLS_PADRAO = [
  { campo: 'protocolo', rotulo: 'Protocolo/Chamado', tipo: 'texto', grupo: 'Chamado' },
  { campo: 'status', rotulo: 'Status Chamado', tipo: 'texto', grupo: 'Chamado' },
  { campo: 'cancelado', rotulo: 'Cancelado', tipo: 'texto', grupo: 'Chamado' },
  { campo: 'programada', rotulo: 'Ocorrência Programada', tipo: 'texto', grupo: 'Chamado' },
  { campo: 'tipo_contato', rotulo: 'Aberto por', tipo: 'texto', grupo: 'Chamado' },
  { campo: 'tipo_ocorrencia', rotulo: 'Tipo de Ocorrência', tipo: 'texto', grupo: 'Chamado' },
  { campo: 'percentual_reducao', rotulo: 'Percentual de redução', tipo: 'texto', grupo: 'Chamado' },
  { campo: 'titulo', rotulo: 'Titulo', tipo: 'texto', grupo: 'Chamado' },
  { campo: 'resumo', rotulo: 'Resumo da Ocorrência', tipo: 'texto', grupo: 'Chamado' },
  { campo: 'gerencia', rotulo: 'Gerência', tipo: 'texto', grupo: 'Local' },
  { campo: 'coordenacao', rotulo: 'Coordenação', tipo: 'texto', grupo: 'Local' },
  { campo: 'unidade', rotulo: 'Unidade Operacional', tipo: 'texto', grupo: 'Local' },
  { campo: 'tipo_servico', rotulo: 'Tipo Serviço', tipo: 'texto', grupo: 'Chamado' },
  { campo: 'data_inicio', rotulo: 'Data de Início', tipo: 'data', grupo: 'Datas' },
  { campo: 'hora_inicio', rotulo: 'Hora de início', tipo: 'hora', grupo: 'Datas' },
  { campo: 'data_retorno', rotulo: 'Data prevista de retorno', tipo: 'data', grupo: 'Datas' },
  { campo: 'hora_retorno', rotulo: 'Hora prevista de retorno', tipo: 'hora', grupo: 'Datas' },
  { campo: 'data_conclusao', rotulo: 'Data de finalização', tipo: 'data', grupo: 'Datas' },
  { campo: 'hora_conclusao', rotulo: 'Hora de finalização', tipo: 'hora', grupo: 'Datas' },
  { campo: 'duracao', rotulo: 'Duração', tipo: 'duracao', grupo: 'Datas' },
  { campo: 'responsabilidade', rotulo: 'Responsabilidade', tipo: 'texto', grupo: 'Chamado' },
  { campo: 'concessionaria', rotulo: 'Concessionária de Energia', tipo: 'texto', grupo: 'Energia' },
  { campo: 'protocolo_energia', rotulo: 'Protocolo de serviço de Energia', tipo: 'texto', grupo: 'Energia' },
  { campo: 'cisu_abertura', rotulo: 'CISU de Abertura', tipo: 'texto', grupo: 'CISU' },
  { campo: 'cisu_fechamento', rotulo: 'CISU de Fechamento', tipo: 'texto', grupo: 'CISU' },
  { campo: 'pe_afetado', rotulo: 'Pontos de Entrega Afetados', tipo: 'texto', grupo: 'CISU' },
  { campo: 'criado_em', rotulo: 'Criado em', tipo: 'texto', grupo: 'Registro' },
  { campo: 'informacoes_adicionais', rotulo: 'Informações Adicionais', tipo: 'texto', grupo: 'Registro' }
];

var PADRAO_COLUNAS_CHATWOOT = REL_COLS_PADRAO.filter(function (col) { return col.campo !== 'pe_afetado'; });

module.exports = {
  FUSO_HORAS: FUSO_HORAS,
  relTexto: relTexto,
  relNorm: relNorm,
  relChave: relChave,
  relPad2: relPad2,
  relDataISO: relDataISO,
  relHora: relHora,
  relTs: relTs,
  relDurSeg: relDurSeg,
  relFmtDur: relFmtDur,
  relEpochFmt: relEpochFmt,
  relSim: relSim,
  relNumero: relNumero,
  relMapearUnidade: relMapearUnidade,
  relResponsabilidade: relResponsabilidade,
  relStatusChamado: relStatusChamado,
  relProgramada: relProgramada,
  relExtrairContent: relExtrairContent,
  relExtrairMensagem: relExtrairMensagem,
  relRegistro: relRegistro,
  relProjetar: relProjetar,
  REL_COLS_PADRAO: REL_COLS_PADRAO,
  PADRAO_COLUNAS_CHATWOOT: PADRAO_COLUNAS_CHATWOOT
};
