// Somente o Apps Script acessa o banco. As rotas web usam as permissões do CISU.
function padraoConfigurado_() {
  var props = PropertiesService.getScriptProperties();
  return !!(props.getProperty('CISU_SUPABASE_URL') || props.getProperty('CISU_SUPABASE_SECRET'));
}

function padraoApi_(rota, metodo, corpo, preferencia) {
  var props = PropertiesService.getScriptProperties();
  var base = (props.getProperty('CISU_SUPABASE_URL') || '').trim().replace(/\/+$/, '');
  var chave = (props.getProperty('CISU_SUPABASE_SECRET') || '').trim();
  if (!/^https:\/\/[a-z0-9-]+\.supabase\.co$/.test(base) || !chave) {
    throw new Error('Confira CISU_SUPABASE_URL e CISU_SUPABASE_SECRET nas propriedades do script.');
  }
  var headers = { apikey: chave };
  if (chave.indexOf('sb_secret_') !== 0) headers.Authorization = 'Bearer ' + chave;
  if (preferencia) headers.Prefer = preferencia;
  var req = { method: metodo || 'get', headers: headers, muteHttpExceptions: true };
  if (corpo !== undefined) {
    req.contentType = 'application/json';
    var payload = JSON.stringify(corpo);
    // O Postgres/JSONB recusa \u0000 e surrogates soltos vindos do conteúdo do Chatwoot.
    req.payload = String(payload == null ? '' : payload)
      .replace(/\\u0000/g, '')
      .replace(/\\ud[89a-f][0-9a-f]{2}/gi, '');
  }
  var url = base + '/rest/v1/' + rota;
  var ultimoErro = null;
  for (var tentativa = 1; tentativa <= 3; tentativa++) {
    var resp;
    try {
      resp = UrlFetchApp.fetch(url, req);
    } catch (errRede) {
      var msgRede = errRede && errRede.message ? errRede.message : String(errRede);
      ultimoErro = new Error('Falha no Supabase (erro de rede: ' + msgRede + ').');
      ultimoErro.rede = true;
      if (tentativa < 3) {
        Utilities.sleep(1200 * tentativa);
        continue;
      }
      throw ultimoErro;
    }
    var codigo = resp.getResponseCode();
    var texto = resp.getContentText();
    if (codigo >= 200 && codigo < 300) {
      return texto ? JSON.parse(texto) : null;
    }
    var corpoErro = String(texto || '').replace(/\s+/g, ' ').trim();
    var errHttp = new Error('Falha no Supabase (HTTP ' + codigo +
      (corpoErro ? ': ' + corpoErro.slice(0, 300) : '') +
      '). Confira a configuração e a migração SQL.');
    errHttp.httpStatus = codigo;
    errHttp.body = corpoErro;
    var transitorio = codigo === 408 || codigo === 425 || codigo === 429 ||
      (codigo >= 500 && codigo <= 599);
    if (transitorio && tentativa < 3) {
      ultimoErro = errHttp;
      Utilities.sleep(1200 * tentativa);
      continue;
    }
    throw errHttp;
  }
  throw ultimoErro || new Error('Falha no Supabase.');
}


// Leitura comum dos objetos da carga publicada. Os relatórios usam esta base
// para evitar novas consultas ao Chatwoot a cada exportação.
var CISU_CARGA_PUBLICADA_CACHE_ = null;
function cisuCargaPublicada_() {
  if (CISU_CARGA_PUBLICADA_CACHE_) return CISU_CARGA_PUBLICADA_CACHE_;
  var linhas = padraoApi_('cisu_padrao_publicacao?id=eq.1&select=carga,concluida_em');
  if (!linhas.length) throw new Error('A carga inicial do Chatwoot ainda não foi publicada no Supabase.');
  CISU_CARGA_PUBLICADA_CACHE_ = linhas[0];
  return CISU_CARGA_PUBLICADA_CACHE_;
}

function cisuObjetosPublicados_(tipo, filtroExtra) {
  var carga = cisuCargaPublicada_().carga;
  var saida = [];
  var offset = 0;
  while (true) {
    var rota = 'cisu_chatwoot_objetos?carga=eq.' + encodeURIComponent(carga) +
      '&tipo=eq.' + encodeURIComponent(tipo) + '&select=id,conversa_id,dados&order=id.asc&limit=1000&offset=' + offset;
    if (filtroExtra) rota += '&' + filtroExtra;
    var pagina = padraoApi_(rota);
    saida = saida.concat(pagina);
    if (pagina.length < 1000) break;
    offset += pagina.length;
    if (offset > 2000000) throw new Error('A leitura da base do Chatwoot excedeu o limite de segurança.');
  }
  return saida;
}

function cisuMensagensPublicadas_(ids) {
  var mapa = {};
  var unicos = [];
  var vistos = {};
  (ids || []).forEach(function (id) {
    id = String(id);
    if (/^\d+$/.test(id) && !vistos[id]) { vistos[id] = true; unicos.push(id); mapa[id] = []; }
  });
  for (var i = 0; i < unicos.length; i += 60) {
    var lote = unicos.slice(i, i + 60);
    var linhas = cisuObjetosPublicados_('mensagem', 'conversa_id=in.(' + lote.join(',') + ')');
    linhas.forEach(function (linha) {
      var id = String(linha.conversa_id);
      if (mapa[id]) mapa[id].push(linha.dados);
    });
  }
  Object.keys(mapa).forEach(function (id) {
    mapa[id].sort(function (a, b) { return Number(a.id) - Number(b.id); });
  });
  return mapa;
}

function padraoSituacao_() {
  var linhas = null;
  try {
    linhas = padraoApi_('cisu_padrao_publicacao?id=eq.1&select=concluida_em,atualizada_em');
  } catch (err) {
    // Compatibilidade enquanto o consulta_padrao.sql atualizado não foi aplicado.
    var status = err && err.httpStatus ? Number(err.httpStatus) : 0;
    if (status !== 400) throw err;
    linhas = padraoApi_('cisu_padrao_publicacao?id=eq.1&select=concluida_em');
  }
  if (!linhas.length) return relOk({ atualizado_em: null, carga_concluida_em: null });
  var pub = linhas[0];
  return relOk({
    atualizado_em: pub.atualizada_em || pub.concluida_em || null,
    carga_concluida_em: pub.concluida_em || null
  });
}

var PADRAO_COLUNAS_CHATWOOT = REL_COLS_PADRAO.filter(function (col) { return col.campo !== 'pe_afetado'; });

function padraoRelatorio_(periodo) {
  var dados = padraoApi_('rpc/cisu_consultar_padrao', 'post', { inicio: periodo.ini, fim: periodo.fim });
  if (!dados || !dados.atualizado_em || !Array.isArray(dados.linhas)) {
    throw new Error('A primeira sincronização da Consulta Padrão ainda não terminou.');
  }
  var total = dados.linhas.length;
  var atualizacao = Utilities.formatDate(new Date(dados.atualizado_em), 'America/Sao_Paulo', 'dd/MM/yyyy HH:mm');
  var observacao = 'Dados atualizados em: ' + atualizacao + ' (Sergipe)';
  if (dados.carga_concluida_em) {
    var cargaCompleta = Utilities.formatDate(new Date(dados.carga_concluida_em), 'America/Sao_Paulo', 'dd/MM/yyyy HH:mm');
    observacao += ' · Última carga completa: ' + cargaCompleta;
  }
  return relOk({
    titulo: 'Consulta Padrão',
    blocos: [{ titulo: 'Chamados iniciados e concluídos no período', colunas: PADRAO_COLUNAS_CHATWOOT, linhas: dados.linhas, total: total }],
    meta: { total: total, periodo: relDataBR(periodo.ini) + ' a ' + relDataBR(periodo.fim),
      atualizado_em: dados.atualizado_em, carga_concluida_em: dados.carga_concluida_em || null,
      observacao: observacao }
  });
}

// Busca o cabeçalho original sem gravar o histórico de mensagens no banco.
// Mantém apenas a primeira mensagem com título e a primeira com unidade.
function padraoMensagens_(conversas) {
  var infos = {};
  var fila = conversas.map(function (c) { return { id: c.id, antes: null, titulo: null, unidade: null }; });
  while (fila.length) {
    var respostas = relFetchAll(fila.map(function (item) {
      return relReqParams('/conversations/' + item.id + '/messages' + (item.antes ? '?before=' + item.antes : ''));
    }));
    var seguintes = [];
    fila.forEach(function (item, i) {
      var resp = respostas[i];
      if (!resp || resp.getResponseCode() !== 200) throw new Error('Falha ao carregar mensagens do chamado ' + item.id);
      var payload = relDados(JSON.parse(resp.getContentText())).payload;
      if (!Array.isArray(payload)) throw new Error('Lista de mensagens inválida no chamado ' + item.id);
      var menor = Infinity;
      payload.forEach(function (msg) {
        var id = Number(msg.id);
        if (!Number.isSafeInteger(id) || id <= 0) throw new Error('ID de mensagem inválido.');
        menor = Math.min(menor, id);
        var texto = String(msg.content || '');
        if (/(^|\n)\s*>\s*Titulo\s*:/i.test(texto) && (!item.titulo || id < item.titulo.id)) item.titulo = msg;
        if (/(^|\n)\s*>\s*Unidade\s*:/i.test(texto) && (!item.unidade || id < item.unidade.id)) item.unidade = msg;
      });
      if (payload.length >= 20) {
        if (item.antes !== null && menor >= item.antes) throw new Error('Paginação de mensagens sem avanço no chamado ' + item.id);
        item.antes = menor;
        seguintes.push(item);
      } else {
        infos[item.id] = relExtrairMensagem([item.titulo, item.unidade].filter(Boolean));
      }
    });
    fila = seguintes;
  }
  return infos;
}

// Uma passagem por criação inclui chamados antigos corrigidos, reabertos e excluídos.
// Carrega títulos somente dos chamados com ambas as datas da Consulta Padrão.
function padraoPrepararPagina_(conversas, carga, publicada) {
  var anteriores = {};
  if (publicada) {
    var ids = conversas.map(function (c) {
      if (!Number.isSafeInteger(c.id) || c.id <= 0) throw new Error('ID de chamado inválido.');
      return c.id;
    });
    var rota = 'cisu_padrao_linhas?carga=eq.' + encodeURIComponent(publicada)
      + '&chamado=in.(' + ids.join(',') + ')&select=chamado,revisao,cabecalho,lido_em';
    padraoApi_(rota).forEach(function (r) { anteriores[r.chamado] = r; });
  }
  return conversas.map(function (conv) {
    if (!Number.isSafeInteger(conv.id) || conv.id <= 0) throw new Error('ID de chamado inválido.');
    var registro = relRegistro(conv);
    var revisao = conv.updated_at ? String(conv.updated_at) + '/' + String(conv.last_activity_at || '') : '';
    var linha = { carga: carga, chamado: conv.id, dados: {}, revisao: revisao, cabecalho: null, lido_em: null };
    if (registro.data_inicio && registro.data_conclusao) {
      linha.dados = relProjetar([registro], PADRAO_COLUNAS_CHATWOOT)[0];
      var anterior = anteriores[conv.id];
      if (revisao && anterior && anterior.revisao === revisao && anterior.cabecalho &&
          Date.parse(anterior.lido_em) > Date.now() - 24 * 3600000) {
        linha.cabecalho = anterior.cabecalho;
        linha.lido_em = anterior.lido_em;
        if (linha.cabecalho.titulo) linha.dados.titulo = linha.cabecalho.titulo;
        if (linha.cabecalho.resumo) linha.dados.resumo = linha.cabecalho.resumo;
      }
    }
    return linha;
  });
}

function padraoAtualizarCabecalho_(carga, conversaId, mensagensCandidatas) {
  var info = relExtrairMensagem(mensagensCandidatas || []);
  var rota = 'cisu_padrao_linhas?carga=eq.' + encodeURIComponent(carga)
    + '&chamado=eq.' + encodeURIComponent(conversaId) + '&select=carga,chamado,dados,revisao';
  var existentes = padraoApi_(rota);
  if (!existentes.length) return;
  var linha = existentes[0];
  var cabecalho = { titulo: info.titulo || '', resumo: info.resumo || '' };
  if (cabecalho.titulo) linha.dados.titulo = cabecalho.titulo;
  if (cabecalho.resumo) linha.dados.resumo = cabecalho.resumo;
  try {
    padraoEnviarLotes_('cisu_padrao_linhas?on_conflict=carga,chamado',
      'resolution=merge-duplicates,return=minimal', [{
        carga: carga, chamado: Number(conversaId), dados: linha.dados,
        revisao: linha.revisao || '', cabecalho: cabecalho, lido_em: new Date().toISOString()
      }], 'cabecalho', function (l) { return String(l.chamado); });
  } catch (err) {
    var status = err && err.httpStatus ? Number(err.httpStatus) : 0;
    if (status === 400 || status === 413 || status === 422) {
      try {
        console.warn('Consulta Padrão: cabeçalho do chamado ' + conversaId + ' ignorado: ' +
          (err && err.message ? err.message : String(err)));
      } catch (e) {}
      return;
    }
    throw err;
  }
}

// Envia upserts em lotes. Se o banco recusar um lote por causa de algum
// registro inválido (HTTP 400/413/422), divide o lote até isolar os
// registros problemáticos e ignora apenas esses, sem travar a carga.
function padraoEnviarLotes_(rota, preferencia, linhas, rotulo, chaveDe) {
  var lista = [];
  var vistos = {};
  (linhas || []).forEach(function (linha) {
    if (!linha) return;
    var chave = String(chaveDe(linha));
    if (!chave || vistos[chave]) return;
    vistos[chave] = true;
    lista.push(linha);
  });
  if (!lista.length) return;
  var ignorados = 0;
  var primeiroErro = null;

  function enviar(parte) {
    try {
      padraoApi_(rota, 'post', parte, preferencia);
    } catch (err) {
      var status = err && err.httpStatus ? Number(err.httpStatus) : 0;
      var erroDeDados = status === 400 || status === 413 || status === 422;
      if (erroDeDados && parte.length > 1) {
        var meio = Math.ceil(parte.length / 2);
        enviar(parte.slice(0, meio));
        enviar(parte.slice(meio));
        return;
      }
      if (erroDeDados) {
        if (!primeiroErro) primeiroErro = err;
        ignorados++;
        try {
          console.warn('Consulta Padrão: registro ignorado em ' + rotulo + ' (' +
            chaveDe(parte[0]) + '): ' + (err && err.message ? err.message : String(err)));
        } catch (e) {}
        return;
      }
      throw err;
    }
  }

  enviar(lista);
  if (ignorados) {
    var resumo = new Date().toISOString() + ' ' + ignorados + ' de ' + lista.length +
      ' registro(s) ignorado(s) em ' + rotulo + ' por erro de dados: ' +
      (primeiroErro && primeiroErro.message ? primeiroErro.message : '');
    try { PropertiesService.getScriptProperties().setProperty('CISU_PADRAO_ULTIMO_ERRO', resumo); } catch (e) {}
    try { console.warn('Consulta Padrão: ' + resumo); } catch (e) {}
  }
  if (ignorados === lista.length) {
    throw primeiroErro || new Error('Nenhum registro foi salvo em ' + rotulo + '.');
  }
}

function padraoSalvarLinhas_(linhas) {
  if (!linhas || !linhas.length) return;
  padraoEnviarLotes_('cisu_padrao_linhas?on_conflict=carga,chamado',
    'resolution=merge-duplicates,return=minimal', linhas, 'linhas', function (l) {
      return String(l.chamado);
    });
}

// A trava compartilhada com a ficha é usada só para reservar a execução.
// A leitura de rede acontece fora dela. Uma execução interrompida expira.
function padraoSalvarObjetos_(carga, tipo, objetos, conversaId) {
  var linhas = [];
  (objetos || []).forEach(function (obj) {
    if (!obj || obj.id == null || String(obj.id) === '') return;
    linhas.push({
      carga: carga,
      tipo: tipo,
      id: String(obj.id),
      conversa_id: conversaId == null ? null : Number(conversaId),
      dados: obj
    });
  });
  if (!linhas.length) return;
  padraoEnviarLotes_('cisu_chatwoot_objetos?on_conflict=carga,tipo,id',
    'resolution=merge-duplicates,return=minimal', linhas, 'objetos', function (l) {
      return l.tipo + ':' + l.id;
    });
}

// A carga completa roda a cada 12 horas. O gatilho continua a cada 5 minutos
// apenas para retomar o progresso salvo; uma carga em andamento pode levar
// várias execuções. Se o progresso ficar parado por muito tempo (por exemplo,
// um chamado problemático no Chatwoot), ele é descartado e a carga reinicia.
// A limpeza das cargas antigas é feita em lotes depois da publicação, para
// não prender a publicação em um DELETE gigante no Supabase.
var CISU_PADRAO_INTERVALO_MS = 12 * 60 * 60 * 1000;
var CISU_PADRAO_PROGRESSO_VALIDO_MS = 2 * 60 * 60 * 1000;
var CISU_PADRAO_MAX_TENTATIVAS = 3;

// Leitura do Chatwoot com uma nova tentativa em caso de falha passageira.
function padraoDadosReq_(caminho) {
  var ultimoErro = null;
  for (var tentativa = 0; tentativa < 2; tentativa++) {
    try {
      return relDados(relReq(caminho));
    } catch (err) {
      ultimoErro = err;
      if (tentativa === 0) Utilities.sleep(1500);
    }
  }
  throw ultimoErro;
}

function padraoDetalheDaResposta_(resp) {
  if (!resp || typeof resp.getResponseCode !== 'function') return null;
  var codigo = resp.getResponseCode();
  if (codigo < 200 || codigo >= 300) return null;
  var texto = resp.getContentText();
  if (!texto) return null;
  var bruto = null;
  try { bruto = JSON.parse(texto); } catch (e) { return null; }
  return auditoriaExtrairConversaDetalhe(bruto) || null;
}

// Busca o detalhe individual de todas as conversas da página, em lotes.
// Se o detalhe falhar, tenta de novo por padraoDadosReq_ e, em último caso,
// mantém o resumo da listagem registrando a ocorrência.
function padraoBuscarDetalhesConversas_(entradas, props, chaveErro) {
  var conversas = [];
  var LOTE = 40;
  for (var i = 0; i < entradas.length; i += LOTE) {
    var bloco = entradas.slice(i, i + LOTE);
    var requisicoes = bloco.map(function (entrada) {
      try {
        return relReqParams('/conversations/' + encodeURIComponent(entrada.id));
      } catch (eReq) {
        return null;
      }
    });
    var validas = [];
    var pedidos = [];
    requisicoes.forEach(function (req, indice) {
      if (req) { validas.push(indice); pedidos.push(req); }
    });
    var respostas = pedidos.length ? relFetchAll(pedidos) : [];
    var porIndice = {};
    validas.forEach(function (indiceOriginal, pos) {
      porIndice[indiceOriginal] = respostas && respostas[pos] ? respostas[pos] : null;
    });
    bloco.forEach(function (entrada, indiceBloco) {
      var resumo = entrada.resumo;
      var detalhe = padraoDetalheDaResposta_(porIndice[indiceBloco]);
      if (!detalhe) {
        try {
          detalhe = auditoriaExtrairConversaDetalhe(
            padraoDadosReq_('/conversations/' + encodeURIComponent(entrada.id))
          ) || null;
        } catch (errDetalhe) {
          detalhe = null;
        }
      }
      var convValida;
      if (detalhe) {
        convValida = {};
        Object.keys(resumo).forEach(function (k) { convValida[k] = resumo[k]; });
        Object.keys(detalhe).forEach(function (k) {
          if (detalhe[k] !== undefined) convValida[k] = detalhe[k];
        });
      } else {
        convValida = resumo;
        var msgDetalhe = 'detalhe do chamado ' + entrada.id + ' indisponível; usando o resumo da listagem';
        try { console.warn('Consulta Padrão: ' + msgDetalhe); } catch (e) {}
        try { props.setProperty(chaveErro, new Date().toISOString() + ' ' + msgDetalhe); } catch (e) {}
      }
      convValida.id = entrada.id;
      conversas.push(convValida);
    });
  }
  return conversas;
}

function padraoChavePasso_(carga) {
  if (!carga) return 'desconhecido';
  if (!carga.fila) {
    return (carga.fase === 'contatos' ? 'contatos' : 'conversas') + ':pagina:' + (carga.pagina || 1);
  }
  var item = carga.fila[carga.indice];
  if (carga.fase === 'conversas') {
    return 'conversa:' + item + (carga.antes ? ':antes:' + carga.antes : ':inicio');
  }
  return 'contato:' + item;
}

// Avança para o próximo item da fila depois de esgotar as tentativas.
function padraoAvancarItem_(carga) {
  if (!carga || !carga.fila) return;
  if (carga.fase === 'conversas') {
    carga.indice = (Number(carga.indice) || 0) + 1;
    carga.antes = null;
    carga.cabecalho = [];
    if (carga.indice >= carga.fila.length) {
      carga.fase = 'conversas';
      carga.pagina = (Number(carga.pagina) || 1) + 1;
      carga.fila = null;
      carga.indice = 0;
    }
  } else {
    carga.indice = (Number(carga.indice) || 0) + 1;
    if (carga.indice >= carga.fila.length) {
      carga.pagina = (Number(carga.pagina) || 1) + 1;
      carga.fila = null;
      carga.indice = 0;
    }
  }
}

function padraoLimparCargas_(props, lote) {
  var chaveLimpeza = 'CISU_PADRAO_LIMPEZA';
  var chaveErro = 'CISU_PADRAO_ULTIMO_ERRO';
  var iniciou = Date.now();
  try {
    while (Date.now() - iniciou < 20000) {
      var resposta = padraoApi_('rpc/cisu_limpar_cargas_antigas', 'post', { lote: lote, limite: 2000 });
      if (!resposta || resposta.restante !== true) {
        props.deleteProperty(chaveLimpeza);
        return true;
      }
    }
    return false;
  } catch (err) {
    var mensagem = err && err.message ? err.message : String(err);
    var status = err && err.httpStatus ? Number(err.httpStatus) : 0;
    props.deleteProperty(chaveLimpeza);
    if (status === 404) {
      try {
        console.warn('Consulta Padrão: função de limpeza ausente no Supabase; execute o consulta_padrao.sql novamente.');
      } catch (e) {}
      return true;
    }
    try { props.setProperty(chaveErro, new Date().toISOString() + ' limpeza das cargas antigas: ' + mensagem); } catch (e) {}
    try { console.warn('Consulta Padrão: limpeza das cargas antigas falhou: ' + mensagem); } catch (e) {}
    return false;
  }
}

function sincronizarConsultaPadrao(forcar) {
  var inicioExecucao = Date.now();
  var props = PropertiesService.getScriptProperties();
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(1000)) return;
  try {
    if (Number(props.getProperty('CISU_PADRAO_OCUPADO')) > Date.now()) return;
    props.setProperty('CISU_PADRAO_OCUPADO', String(Date.now() + 7 * 60000));
  } finally { lock.releaseLock(); }

  try {
    var chave = 'CISU_PADRAO_PROGRESSO';
    var chaveErro = 'CISU_PADRAO_ULTIMO_ERRO';
    var chaveLimpeza = 'CISU_PADRAO_LIMPEZA';
    var agora = Date.now();
    var salvo = props.getProperty(chave);
    var carga = null;

    // Execução manual (instalarSincronizacaoConsultaPadrao ou
    // forcarSincronizacaoConsultaPadrao): descarta progresso antigo e
    // ignora a janela de 12h para publicar uma carga nova imediatamente.
    if (forcar === true) {
      salvo = null;
      carga = null;
      props.deleteProperty(chave);
    }

    // Se uma publicação anterior deixou limpeza pendente, continua em lotes.
    // Falha na limpeza não bloqueia a carga nem a publicação.
    try {
      var loteLimpeza = props.getProperty(chaveLimpeza);
      if (loteLimpeza) padraoLimparCargas_(props, loteLimpeza);
    } catch (eLimpeza) {}

    if (salvo) {
      try { carga = JSON.parse(salvo); } catch (e) { carga = null; }
      var batimento = carga && carga.atualizado_em ? Date.parse(carga.atualizado_em) : 0;
      var progressoValido = !!(carga && carga.id &&
        (carga.fase === 'conversas' || carga.fase === 'contatos') &&
        isFinite(batimento) && batimento > 0 &&
        (agora - batimento) <= CISU_PADRAO_PROGRESSO_VALIDO_MS);
      if (!progressoValido) {
        try {
          console.warn('Consulta Padrão: progresso parado/inválido descartado; a carga será reiniciada.');
        } catch (e) {}
        carga = null;
        props.deleteProperty(chave);
      }
    }

    if (!carga) {
      var ultimaPublicacao = padraoApi_('cisu_padrao_publicacao?id=eq.1&select=concluida_em');
      var concluiuEm = ultimaPublicacao.length ? Date.parse(ultimaPublicacao[0].concluida_em) : 0;
      if (forcar !== true && concluiuEm && agora - concluiuEm < CISU_PADRAO_INTERVALO_MS) return;
      carga = {
        id: Utilities.getUuid(), fase: 'conversas', pagina: 1, fila: null,
        indice: 0, antes: null, cabecalho: [], atualizado_em: new Date(agora).toISOString()
      };
    }

    props.setProperty(chave, JSON.stringify(carga));
    var estadoBanco = padraoApi_('cisu_padrao_publicacao?id=eq.1&select=carga');
    var publicada = estadoBanco.length ? estadoBanco[0].carga : null;
    if (publicada === carga.id) {
      props.deleteProperty(chave);
      return;
    }
    var iniciou = Date.now();

    while (Date.now() - iniciou < 240000) {
      var estadoAntes = JSON.stringify(carga);
      try {
        if (!carga.fila) {
          if (carga.fase === 'conversas') {
            var resposta = padraoDadosReq_('/conversations?status=all&page=' + carga.pagina);
            var conversasBrutas = resposta.payload;
            if (!Array.isArray(conversasBrutas)) throw new Error('O Chatwoot não devolveu a lista de chamados.');
            if (!conversasBrutas.length) {
              carga.fase = 'contatos';
              carga.pagina = 1;
              carga.atualizado_em = new Date().toISOString();
              delete carga.falha;
              props.setProperty(chave, JSON.stringify(carga));
              continue;
            }
            var entradas = [];
            var idsNaPagina = {};
            conversasBrutas.forEach(function (conv) {
              try {
                var idConv = conv ? Number(conv.id) : 0;
                if (!Number.isSafeInteger(idConv) || idConv <= 0) {
                  throw new Error('ID de chamado inválido.');
                }
                if (idsNaPagina[String(idConv)]) return;
                idsNaPagina[String(idConv)] = true;
                entradas.push({ id: idConv, resumo: conv });
              } catch (errConv) {
                var msgConv = errConv && errConv.message ? errConv.message : String(errConv);
                try { console.warn('Consulta Padrão: chamado ignorado na página ' + carga.pagina + ': ' + msgConv); } catch (e) {}
                try { props.setProperty(chaveErro, new Date().toISOString() + ' chamado ignorado: ' + msgConv); } catch (e) {}
              }
            });
            var conversas = padraoBuscarDetalhesConversas_(entradas, props, chaveErro);
            if (!conversas.length) {
              carga.pagina++;
              carga.atualizado_em = new Date().toISOString();
              delete carga.falha;
              props.setProperty(chave, JSON.stringify(carga));
              continue;
            }
            padraoSalvarObjetos_(carga.id, 'conversa', conversas);
            var linhas = padraoPrepararPagina_(conversas, carga.id, publicada);
            padraoSalvarLinhas_(linhas);
            carga.fila = conversas.map(function (conv) { return String(conv.id); });
            carga.indice = 0;
            carga.antes = null;
            carga.cabecalho = [];
          } else {
            var respostaContatos = padraoDadosReq_('/contacts?page=' + carga.pagina);
            var contatos = respostaContatos.payload;
            if (!Array.isArray(contatos)) throw new Error('O Chatwoot não devolveu a lista de contatos.');
            if (!contatos.length) {
              var ok = padraoApi_('rpc/cisu_publicar_padrao', 'post', { lote: carga.id });
              if (ok !== true) throw new Error('O Supabase não publicou a carga. O progresso foi mantido.');
              props.deleteProperty(chave);
              props.deleteProperty(chaveErro);
              props.setProperty(chaveLimpeza, carga.id);
              padraoLimparCargas_(props, carga.id);
              if (typeof execucaoRegistrar_ === 'function') {
                execucaoRegistrar_('carga_consulta_padrao', 'ok', inicioExecucao,
                  'Carga completa publicada no Supabase.', { carga: carga.id });
              }
              return;
            }
            padraoSalvarObjetos_(carga.id, 'contato', contatos);
            carga.fila = contatos.map(function (contato) { return String(contato.id); });
            carga.indice = 0;
            carga.antes = null;
            carga.cabecalho = [];
          }
        }

        if (carga.fase === 'conversas') {
          var conversaId = carga.fila[carga.indice];
          var rota = '/conversations/' + encodeURIComponent(conversaId) + '/messages' +
            (carga.antes ? '?before=' + encodeURIComponent(carga.antes) : '');
          var respostaMensagens = padraoDadosReq_(rota);
          var mensagens = respostaMensagens.payload;
          if (!Array.isArray(mensagens)) throw new Error('Lista de mensagens inválida no chamado ' + conversaId);
          if (mensagens.length) {
            padraoSalvarObjetos_(carga.id, 'mensagem', mensagens, conversaId);
            carga.cabecalho = carga.cabecalho || [];
            mensagens.forEach(function (msg) {
              var texto = String(msg.content || '');
              if (!/(^|\n)\s*>\s*(Titulo|Unidade)\s*:/i.test(texto)) return;
              var existente = carga.cabecalho.some(function (x) { return String(x.id) === String(msg.id); });
              if (!existente) carga.cabecalho.push(msg);
            });
            var finalizarConversa = false;
            if (mensagens.length >= 20) {
              var menor = mensagens.reduce(function (valor, msg) {
                return Math.min(valor, Number(msg.id));
              }, Infinity);
              if (!isFinite(menor) || (carga.antes && menor >= Number(carga.antes))) {
                try {
                  console.warn('Consulta Padrão: paginação não avançou no chamado ' + conversaId +
                    '; a conversa será finalizada com o que já foi lido.');
                } catch (e) {}
                finalizarConversa = true;
              } else {
                carga.antes = String(menor);
              }
            } else {
              finalizarConversa = true;
            }
            if (finalizarConversa) {
              padraoAtualizarCabecalho_(carga.id, conversaId, carga.cabecalho || []);
              carga.indice++;
              carga.antes = null;
              carga.cabecalho = [];
            }
          } else {
            padraoAtualizarCabecalho_(carga.id, conversaId, carga.cabecalho || []);
            carga.indice++;
            carga.antes = null;
            carga.cabecalho = [];
          }
          if (carga.indice >= carga.fila.length) {
            carga.fase = 'conversas';
            carga.pagina++;
            carga.fila = null;
            carga.indice = 0;
            carga.antes = null;
            carga.cabecalho = [];
          }
        } else {
          var contatoId = carga.fila[carga.indice];
          var respostaNotas = padraoDadosReq_('/contacts/' + encodeURIComponent(contatoId) + '/notes');
          var notas = Array.isArray(respostaNotas) ? respostaNotas :
            (Array.isArray(respostaNotas.payload) ? respostaNotas.payload : []);
          notas.forEach(function (nota, indice) {
            if (nota.id == null) nota.id = contatoId + ':' + indice;
          });
          padraoSalvarObjetos_(carga.id, 'nota_contato', notas, contatoId);
          carga.indice++;
          if (carga.indice >= carga.fila.length) {
            carga.pagina++;
            carga.fila = null;
            carga.indice = 0;
          }
        }

        carga.atualizado_em = new Date().toISOString();
        delete carga.falha;
        props.setProperty(chave, JSON.stringify(carga));
      } catch (err) {
        carga = JSON.parse(estadoAntes);
        var mensagem = err && err.message ? err.message : String(err);
        var chavePasso = padraoChavePasso_(carga);
        var falha = (carga.falha && carga.falha.chave === chavePasso) ? carga.falha :
          { chave: chavePasso, tentativas: 0 };
        falha.tentativas = (Number(falha.tentativas) || 0) + 1;
        falha.mensagem = mensagem;
        falha.em = new Date().toISOString();
        carga.falha = falha;
        try {
          console.warn('Consulta Padrão: falha em ' + chavePasso + ' (tentativa ' + falha.tentativas + '): ' + mensagem);
        } catch (e) {}
        try {
          props.setProperty(chaveErro, falha.em + ' ' + chavePasso + ': ' + mensagem);
        } catch (e) {}

        var podePular = falha.tentativas >= CISU_PADRAO_MAX_TENTATIVAS &&
          /^(conversa|contato):/.test(chavePasso) &&
          carga.fila && carga.indice < carga.fila.length;
        if (podePular) {
          try {
            console.warn('Consulta Padrão: item pulado após ' + falha.tentativas + ' tentativas: ' + chavePasso);
          } catch (e) {}
          delete carga.falha;
          padraoAvancarItem_(carga);
          carga.atualizado_em = new Date().toISOString();
          props.setProperty(chave, JSON.stringify(carga));
          continue;
        }
        try { props.setProperty(chave, JSON.stringify(carga)); } catch (e) {}
        if (typeof execucaoRegistrar_ === 'function') {
          execucaoRegistrar_('carga_consulta_padrao', 'erro', inicioExecucao, mensagem,
            { carga: carga.id, etapa: chavePasso, tentativas: falha.tentativas });
        }
        return;
      }
    }
    // Esgotou o orçamento de ~4 min desta execução; o próximo gatilho retoma.
    if (typeof execucaoRegistrar_ === 'function') {
      execucaoRegistrar_('carga_consulta_padrao', 'parcial', inicioExecucao,
        'Lote de 4 minutos concluído; a carga continua no próximo gatilho.',
        { carga: carga.id, fase: carga.fase, pagina: carga.pagina });
    }
  } finally {
    props.deleteProperty('CISU_PADRAO_OCUPADO');
  }
}

function instalarSincronizacaoConsultaPadrao() {
  padraoSituacao_();
  if (!relConfig_().API_TOKEN) throw new Error('Configure CHATWOOT_API_TOKEN.');
  ScriptApp.getProjectTriggers().forEach(function (t) {
    if (t.getHandlerFunction() === 'sincronizarConsultaPadrao') ScriptApp.deleteTrigger(t);
  });
  ScriptApp.newTrigger('sincronizarConsultaPadrao').timeBased().everyMinutes(5).create();
  sincronizarConsultaPadrao(true);
}

// Use pelo editor para publicar uma carga nova imediatamente, sem esperar 12h.
function forcarSincronizacaoConsultaPadrao() {
  sincronizarConsultaPadrao(true);
}

// Remove o gatilho da carga completa do Apps Script. Rode esta função no
// editor depois que o worker da Fase 3 estiver validado, para a carga de 12h
// não substituir por um snapshot antigo a base mantida em tempo real.
function desinstalarSincronizacaoConsultaPadrao() {
  var removidos = 0;
  ScriptApp.getProjectTriggers().forEach(function (t) {
    if (t.getHandlerFunction() === 'sincronizarConsultaPadrao') {
      ScriptApp.deleteTrigger(t);
      removidos++;
    }
  });
  return { removidos: removidos };
}

// Conferência pelo editor. Usa o dia anterior, ou as datas opcionais nas propriedades.
function relPadraoChatwoot_(periodo) {
  var coleta = relColetar(periodo, function (r) {
    return !!r.data_inicio && r.data_inicio >= periodo.ini && r.data_inicio <= periodo.fim &&
      !!r.data_conclusao && r.data_conclusao >= periodo.ini && r.data_conclusao <= periodo.fim;
  }, true);
  var regs = coleta.regs.slice().sort(function (a, b) { return a.id - b.id; });
  return { blocos: [relBloco('Comparacao', PADRAO_COLUNAS_CHATWOOT, regs)],
    meta: { truncado: coleta.truncado, mensagens_parciais: coleta.mensagensParciais } };
}

function conferirConsultaPadrao() {
  relIniciarPrazo();
  var props = PropertiesService.getScriptProperties();
  var ontem = Utilities.formatDate(new Date(Date.now() - 86400000), 'America/Sao_Paulo', 'yyyy-MM-dd');
  var periodo = relPeriodo({ data_inicio: props.getProperty('CISU_CONFERIR_INICIO') || ontem,
    data_fim: props.getProperty('CISU_CONFERIR_FIM') || ontem });
  var nova = padraoRelatorio_(periodo);
  var antiga = relPadraoChatwoot_(periodo);
  var bloco = antiga.blocos[0];
  if (antiga.meta.truncado || antiga.meta.mensagens_parciais || bloco.total !== bloco.linhas.length) {
    throw new Error('Conferência inconclusiva: a consulta original retornou dados parciais. Escolha um período menor.');
  }
  var porProtocolo = {};
  nova.blocos[0].linhas.forEach(function (r) { porProtocolo[r.protocolo] = r; });
  var diferencas = [];
  bloco.linhas.forEach(function (r) {
    var copia = porProtocolo[r.protocolo];
    if (!copia) {
      diferencas.push(r.protocolo + ' ausente na carga');
      return;
    }
    PADRAO_COLUNAS_CHATWOOT.forEach(function (col) {
      if (r[col.campo] !== copia[col.campo]) diferencas.push(r.protocolo + ' / ' + col.rotulo);
    });
    delete porProtocolo[r.protocolo];
  });
  Object.keys(porProtocolo).forEach(function (id) { diferencas.push(id + ' somente na carga'); });
  var resultado = { periodo: periodo, original: bloco.total, supabase: nova.meta.total,
    atualizado_em: nova.meta.atualizado_em, total_diferencas: diferencas.length, exemplos: diferencas.slice(0, 20) };
  console.log(JSON.stringify(resultado));
  return resultado;
}

