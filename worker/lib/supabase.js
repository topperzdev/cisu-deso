'use strict';

// Camada de acesso ao Supabase (PostgREST + RPCs da Consulta Padrão).
// O worker usa a chave service_role apenas no servidor; ela nunca vai para
// o navegador. As operações de domínio mantêm os mesmos formatos de linha e
// de objeto usados pelo Apps Script.

const { inteiroPositivo } = require('./chatwoot');

function enc(valor) {
  return encodeURIComponent(String(valor == null ? '' : valor));
}

function sanitizarJson(texto) {
  // O Postgres/JSONB recusa \u0000 e surrogates soltos vindos do Chatwoot.
  return String(texto == null ? '' : texto)
    .replace(/\\u0000/g, '')
    .replace(/\\ud[89a-f][0-9a-f]{2}/gi, '');
}

function emLotes(lista, tamanho) {
  const saida = [];
  const passo = Math.max(1, Number(tamanho) || 100);
  for (let i = 0; i < lista.length; i += passo) saida.push(lista.slice(i, i + passo));
  return saida;
}

function logSeguro(logger, nivel, mensagem) {
  try {
    const alvo = logger && typeof logger[nivel] === 'function' ? logger[nivel] : (logger && logger.log);
    if (typeof alvo === 'function') alvo.call(logger, mensagem);
  } catch (e) { /* log nunca derruba a rotina */ }
}

function criarStore(config, http, deps) {
  const logger = (deps && deps.logger) || console;
  const base = String(config.supabaseUrl || '').replace(/\/+$/, '') + '/rest/v1/';
  const chave = String(config.supabaseKey || '');
  let atualizadaEmAusente = false;

  function cabecalhos(preferencia) {
    const h = { apikey: chave };
    if (chave.indexOf('sb_secret_') !== 0) h.Authorization = 'Bearer ' + chave;
    if (preferencia) h.Prefer = preferencia;
    return h;
  }

  async function api(rota, opcoes) {
    const opt = opcoes || {};
    const metodo = String(opt.method || 'GET').toUpperCase();
    const req = { method: metodo, headers: cabecalhos(opt.prefer) };
    if (opt.body !== undefined) {
      // Sem Content-Type explícito o fetch envia text/plain e o PostgREST
      // recusa a gravação (PGRST102). Vale para tabelas e para RPCs.
      req.headers['Content-Type'] = 'application/json';
      req.body = sanitizarJson(JSON.stringify(opt.body));
    }
    return http.requisitar(base + rota, req);
  }

  function erroDeDados(err) {
    const status = Number(err && err.status) || 0;
    return status === 400 || status === 413 || status === 422;
  }

  async function enviarLotes(rota, preferencia, linhas, rotulo, chaveDe, tamanhoLote) {
    const lista = [];
    const vistos = new Set();
    (linhas || []).forEach(function (linha) {
      if (!linha) return;
      const ch = String(chaveDe(linha));
      if (!ch || vistos.has(ch)) return;
      vistos.add(ch);
      lista.push(linha);
    });
    if (!lista.length) return { enviados: 0, ignorados: 0 };
    let enviados = 0;
    let ignorados = 0;
    let primeiroErro = null;

    async function enviarParte(parte) {
      try {
        await api(rota, { method: 'POST', prefer: preferencia, body: parte });
        enviados += parte.length;
      } catch (err) {
        if (erroDeDados(err) && parte.length > 1) {
          const meio = Math.ceil(parte.length / 2);
          await enviarParte(parte.slice(0, meio));
          await enviarParte(parte.slice(meio));
          return;
        }
        if (erroDeDados(err)) {
          if (!primeiroErro) primeiroErro = err;
          ignorados++;
          logSeguro(logger, 'warn', 'Worker CISU: registro ignorado em ' + rotulo + ' (' +
            chaveDe(parte[0]) + '): ' + (err && err.message ? err.message : String(err)));
          return;
        }
        throw err;
      }
    }

    for (const parte of emLotes(lista, Math.min(200, Number(tamanhoLote) || 200))) {
      await enviarParte(parte);
    }
    if (ignorados === lista.length) {
      throw primeiroErro || new Error('Nenhum registro foi salvo em ' + rotulo + '.');
    }
    return { enviados: enviados, ignorados: ignorados };
  }

  async function obterPublicacao() {
    try {
      const linhas = await api('cisu_padrao_publicacao?id=eq.1&select=carga,concluida_em,atualizada_em');
      if (!linhas || !linhas.length) return null;
      const pub = linhas[0];
      return {
        carga: pub.carga,
        concluida_em: pub.concluida_em,
        atualizada_em: pub.atualizada_em || pub.concluida_em
      };
    } catch (err) {
      const status = Number(err && err.status) || 0;
      const texto = String((err && (err.body || err.message)) || '');
      if (status === 400 && texto.indexOf('atualizada_em') !== -1) {
        atualizadaEmAusente = true;
        const linhas = await api('cisu_padrao_publicacao?id=eq.1&select=carga,concluida_em');
        if (!linhas || !linhas.length) return null;
        return { carga: linhas[0].carga, concluida_em: linhas[0].concluida_em, atualizada_em: linhas[0].concluida_em };
      }
      throw err;
    }
  }

  async function tocarPublicacao(iso) {
    if (atualizadaEmAusente) return false;
    const agora = iso || new Date().toISOString();
    try {
      await api('cisu_padrao_publicacao?id=eq.1', {
        method: 'PATCH',
        prefer: 'return=minimal',
        body: { atualizada_em: agora }
      });
      return true;
    } catch (err) {
      const status = Number(err && err.status) || 0;
      if (status === 400 || status === 404) {
        atualizadaEmAusente = true;
        logSeguro(logger, 'warn', 'Worker CISU: coluna cisu_padrao_publicacao.atualizada_em ausente; execute o consulta_padrao.sql atualizado. A sincronização continua.');
        return false;
      }
      logSeguro(logger, 'warn', 'Worker CISU: não foi possível atualizar atualizada_em: ' + (err && err.message ? err.message : String(err)));
      return false;
    }
  }

  async function listarLinhas(carga, ids) {
    const unicos = [];
    const vistos = new Set();
    (ids || []).forEach(function (id) {
      const n = inteiroPositivo(id);
      if (n && !vistos.has(n)) { vistos.add(n); unicos.push(n); }
    });
    const mapa = new Map();
    for (const lote of emLotes(unicos, 100)) {
      const rota = 'cisu_padrao_linhas?carga=eq.' + enc(carga) +
        '&chamado=in.(' + lote.join(',') + ')&select=chamado,revisao';
      const linhas = await api(rota);
      (linhas || []).forEach(function (r) {
        mapa.set(String(r.chamado), { chamado: Number(r.chamado), revisao: r.revisao || '' });
      });
    }
    return mapa;
  }

  async function obterLinha(carga, chamado) {
    const alvo = inteiroPositivo(chamado);
    if (!alvo) return null;
    const linhas = await api('cisu_padrao_linhas?carga=eq.' + enc(carga) +
      '&chamado=eq.' + alvo + '&select=chamado,dados,revisao,cabecalho,lido_em&limit=1');
    return linhas && linhas.length ? linhas[0] : null;
  }

  async function obterConversaSalva(carga, id) {
    const alvo = inteiroPositivo(id);
    if (!alvo) return null;
    const linhas = await api('cisu_chatwoot_objetos?carga=eq.' + enc(carga) +
      '&tipo=eq.conversa&id=eq.' + alvo + '&select=id,dados,conversa_id&limit=1');
    return linhas && linhas.length ? linhas[0] : null;
  }

  async function ultimaMensagemId(carga, conversaId) {
    const alvo = inteiroPositivo(conversaId);
    if (!alvo) return 0;
    try {
      const resp = await api('rpc/cisu_worker_ultima_mensagem', {
        method: 'POST',
        body: { p_carga: carga, p_conversa: alvo }
      });
      let valor = resp;
      if (Array.isArray(resp) && resp.length) {
        const primeiro = resp[0];
        valor = (primeiro && typeof primeiro === 'object')
          ? (primeiro.cisu_worker_ultima_mensagem !== undefined ? primeiro.cisu_worker_ultima_mensagem : Object.values(primeiro)[0])
          : primeiro;
      }
      const n = Number(valor);
      return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
    } catch (err) {
      const status = Number(err && err.status) || 0;
      const texto = String((err && (err.body || err.message)) || '');
      const ausente = status === 404 || (status === 400 && /cisu_worker_ultima_mensagem|schema cache|function/i.test(texto));
      if (!ausente) throw err;
      logSeguro(logger, 'warn', 'Worker CISU: RPC cisu_worker_ultima_mensagem ausente; usando leitura paginada. Execute o consulta_padrao.sql atualizado.');
    }
    // Fallback sem a RPC: varre os IDs salvos e devolve o maior numérico.
    let maior = 0;
    let offset = 0;
    while (offset < 200000) {
      const linhas = await api('cisu_chatwoot_objetos?carga=eq.' + enc(carga) +
        '&tipo=eq.mensagem&conversa_id=eq.' + alvo + '&select=id&limit=1000&offset=' + offset);
      (linhas || []).forEach(function (r) {
        const n = inteiroPositivo(r.id);
        if (n > maior) maior = n;
      });
      if (!linhas || linhas.length < 1000) break;
      offset += linhas.length;
    }
    return maior;
  }

  async function salvarConversa(carga, conversa) {
    if (!conversa || inteiroPositivo(conversa.id) === 0) throw new Error('Conversa sem ID válido para salvar.');
    const id = inteiroPositivo(conversa.id);
    return enviarLotes('cisu_chatwoot_objetos?on_conflict=carga,tipo,id',
      'resolution=merge-duplicates,return=minimal', [{
        carga: carga, tipo: 'conversa', id: String(id), conversa_id: id, dados: conversa
      }], 'conversa', function (l) { return l.tipo + ':' + l.id; });
  }

  async function salvarMensagens(carga, conversaId, mensagens) {
    const conv = inteiroPositivo(conversaId);
    if (!conv) throw new Error('Conversa inválida para salvar mensagens.');
    const linhas = [];
    (mensagens || []).forEach(function (msg) {
      if (!msg || msg.id === null || msg.id === undefined || String(msg.id) === '') return;
      linhas.push({ carga: carga, tipo: 'mensagem', id: String(msg.id), conversa_id: conv, dados: msg });
    });
    return enviarLotes('cisu_chatwoot_objetos?on_conflict=carga,tipo,id',
      'resolution=merge-duplicates,return=minimal', linhas, 'mensagens', function (l) {
        return l.tipo + ':' + l.id;
      });
  }

  async function salvarLinha(linha) {
    if (!linha || !linha.carga || !inteiroPositivo(linha.chamado)) {
      throw new Error('Linha da Consulta Padrão inválida.');
    }
    return enviarLotes('cisu_padrao_linhas?on_conflict=carga,chamado',
      'resolution=merge-duplicates,return=minimal', [{
        carga: linha.carga,
        chamado: inteiroPositivo(linha.chamado),
        dados: linha.dados && typeof linha.dados === 'object' ? linha.dados : {},
        revisao: String(linha.revisao || ''),
        cabecalho: linha.cabecalho || null,
        lido_em: linha.lido_em || null
      }], 'linhas', function (l) { return String(l.chamado); });
  }

  async function salvarContato(carga, contato) {
    const id = inteiroPositivo(contato && contato.id);
    if (!id) throw new Error('Contato sem ID válido para salvar.');
    return enviarLotes('cisu_chatwoot_objetos?on_conflict=carga,tipo,id',
      'resolution=merge-duplicates,return=minimal', [{
        carga: carga, tipo: 'contato', id: String(id), conversa_id: null, dados: contato
      }], 'contato', function (l) { return l.tipo + ':' + l.id; });
  }

  async function salvarTimes(carga, times) {
    const linhas = [];
    (times || []).forEach(function (team) {
      if (!team || typeof team !== 'object' || Array.isArray(team)) return;
      const id = inteiroPositivo(team.id);
      if (!id) return;
      linhas.push({
        carga: carga, tipo: 'equipe', id: String(id), conversa_id: null, dados: team
      });
    });
    const resultado = await enviarLotes('cisu_chatwoot_objetos?on_conflict=carga,tipo,id',
      'resolution=merge-duplicates,return=minimal', linhas, 'equipes', function (l) {
        return l.tipo + ':' + l.id;
      });
    return Number(resultado && resultado.enviados) || 0;
  }

  async function salvarNotasContato(carga, contatoId, notas) {
    const id = inteiroPositivo(contatoId);
    if (!id) throw new Error('Contato inválido para salvar notas.');
    await api('cisu_chatwoot_objetos?carga=eq.' + enc(carga) +
      '&tipo=eq.nota_contato&conversa_id=eq.' + id,
      { method: 'DELETE', prefer: 'return=minimal' });
    const linhas = [];
    (notas || []).forEach(function (nota, indice) {
      if (!nota || typeof nota !== 'object') return;
      const copia = Object.assign({}, nota);
      if (copia.id === null || copia.id === undefined || String(copia.id) === '') {
        copia.id = id + ':' + indice;
      }
      linhas.push({
        carga: carga, tipo: 'nota_contato', id: String(copia.id), conversa_id: id, dados: copia
      });
    });
    const resultado = await enviarLotes('cisu_chatwoot_objetos?on_conflict=carga,tipo,id',
      'resolution=merge-duplicates,return=minimal', linhas, 'notas', function (l) {
        return l.tipo + ':' + l.id;
      });
    return resultado;
  }

  async function removerConversas(carga, ids) {
    const unicos = [];
    const vistos = new Set();
    (ids || []).forEach(function (id) {
      const n = inteiroPositivo(id);
      if (n && !vistos.has(n)) { vistos.add(n); unicos.push(n); }
    });
    if (!unicos.length) return { removidos: 0 };

    let usarFallback = false;
    try {
      const resp = await api('rpc/cisu_remover_conversas', {
        method: 'POST',
        body: { p_carga: carga, p_ids: unicos }
      });
      let valor = NaN;
      if (Array.isArray(resp)) {
        if (resp.length) {
          const primeiro = resp[0];
          valor = (primeiro && typeof primeiro === 'object')
            ? (primeiro.cisu_remover_conversas !== undefined ? primeiro.cisu_remover_conversas : Object.values(primeiro)[0])
            : primeiro;
        }
      } else if (resp && typeof resp === 'object') {
        valor = resp.cisu_remover_conversas;
      } else if (resp !== null && resp !== undefined && resp !== '') {
        valor = resp;
      }
      const n = Number(valor);
      if (valor !== null && valor !== undefined && valor !== '' && Number.isFinite(n) && n >= 0) {
        return { removidos: Math.floor(n) };
      }
      logSeguro(logger, 'warn', 'Worker CISU: resposta inesperada da RPC cisu_remover_conversas; usando remoção com DELETEs.');
      usarFallback = true;
    } catch (err) {
      const status = Number(err && (err.status || err.httpStatus)) || 0;
      // 404 = função inexistente; 400 = erro de schema/PostgREST (ex.: PGRST202,
      // função/assinatura não encontrada no schema cache).
      if (status !== 404 && status !== 400) throw err;
      logSeguro(logger, 'warn', 'Worker CISU: RPC cisu_remover_conversas indisponível (HTTP ' + status + '); usando remoção com 3 DELETEs. Execute o consulta_padrao.sql atualizado.');
      usarFallback = true;
    }

    if (usarFallback) {
      for (const lote of emLotes(unicos, 100)) {
        const lista = lote.join(',');
        await api('cisu_padrao_linhas?carga=eq.' + enc(carga) + '&chamado=in.(' + lista + ')',
          { method: 'DELETE', prefer: 'return=minimal' });
        await api('cisu_chatwoot_objetos?carga=eq.' + enc(carga) + '&tipo=eq.conversa&id=in.(' + lista + ')',
          { method: 'DELETE', prefer: 'return=minimal' });
        await api('cisu_chatwoot_objetos?carga=eq.' + enc(carga) + '&tipo=eq.mensagem&conversa_id=in.(' + lista + ')',
          { method: 'DELETE', prefer: 'return=minimal' });
      }
    }
    return { removidos: unicos.length };
  }

  async function listarChamados(carga) {
    const chamados = [];
    let offset = 0;
    while (offset <= 2000000) {
      const linhas = await api('cisu_padrao_linhas?carga=eq.' + enc(carga) +
        '&select=chamado&order=chamado.asc&limit=1000&offset=' + offset);
      (linhas || []).forEach(function (r) {
        const n = inteiroPositivo(r.chamado);
        if (n) chamados.push(n);
      });
      if (!linhas || linhas.length < 1000) break;
      offset += linhas.length;
    }
    return chamados;
  }

  async function listarContatoIds(carga) {
    const ids = [];
    let offset = 0;
    while (offset <= 2000000) {
      const linhas = await api('cisu_chatwoot_objetos?carga=eq.' + enc(carga) +
        '&tipo=eq.contato&select=id&order=id.asc&limit=1000&offset=' + offset);
      (linhas || []).forEach(function (r) {
        if (!r || r.id === null || r.id === undefined) return;
        const id = String(r.id).trim();
        if (id) ids.push(id);
      });
      if (!linhas || linhas.length < 1000) break;
      offset += linhas.length;
    }
    return ids;
  }

  async function listarContatos(carga) {
    const mapa = new Map();
    let offset = 0;
    while (offset <= 2000000) {
      const linhas = await api('cisu_chatwoot_objetos?carga=eq.' + enc(carga) +
        '&tipo=eq.contato&select=id,dados&order=id.asc&limit=1000&offset=' + offset);
      (linhas || []).forEach(function (r) {
        if (!r || r.id === null || r.id === undefined) return;
        const id = String(r.id).trim();
        if (!id) return;
        mapa.set(id, r.dados && typeof r.dados === 'object' ? r.dados : {});
      });
      if (!linhas || linhas.length < 1000) break;
      offset += linhas.length;
    }
    return mapa;
  }

  async function removerContatos(carga, ids) {
    const unicos = [];
    const vistos = new Set();
    (ids || []).forEach(function (id) {
      const n = inteiroPositivo(id);
      if (n && !vistos.has(n)) { vistos.add(n); unicos.push(n); }
    });
    if (!unicos.length) return { removidos: 0 };
    for (const lote of emLotes(unicos, 100)) {
      const lista = lote.join(',');
      await api('cisu_chatwoot_objetos?carga=eq.' + enc(carga) + '&tipo=eq.contato&id=in.(' + lista + ')',
        { method: 'DELETE', prefer: 'return=minimal' });
      await api('cisu_chatwoot_objetos?carga=eq.' + enc(carga) + '&tipo=eq.nota_contato&conversa_id=in.(' + lista + ')',
        { method: 'DELETE', prefer: 'return=minimal' });
    }
    return { removidos: unicos.length };
  }

  async function lerEstado(chave) {
    const linhas = await api('cisu_worker_estado?chave=eq.' + enc(chave) + '&select=valor&limit=1');
    return linhas && linhas.length ? linhas[0].valor : null;
  }

  async function gravarEstado(chave, valor) {
    const corpo = [{
      chave: String(chave),
      valor: valor && typeof valor === 'object' ? valor : {},
      atualizado_em: new Date().toISOString()
    }];
    await api('cisu_worker_estado?on_conflict=chave', {
      method: 'POST', prefer: 'resolution=merge-duplicates,return=minimal', body: corpo
    });
    return true;
  }

  async function registrarExecucao(tipo, status, inicioMs, mensagem, detalhe) {
    try {
      const inicio = Number(inicioMs) || Date.now();
      const fim = Date.now();
      return await api('rpc/cisu_registrar_execucao', {
        method: 'POST',
        body: {
          p_tipo: String(tipo || 'worker'),
          p_status: String(status || 'info'),
          p_inicio: new Date(inicio).toISOString(),
          p_fim: new Date(fim).toISOString(),
          p_duracao_ms: Math.max(0, fim - inicio),
          p_mensagem: String(mensagem || '').slice(0, 1000),
          p_detalhe: detalhe && typeof detalhe === 'object' ? detalhe : {}
        }
      });
    } catch (err) {
      logSeguro(logger, 'warn', 'Worker CISU: não foi possível registrar execução (' + tipo + '): ' +
        (err && err.message ? err.message : String(err)));
      return null;
    }
  }

  return {
    obterPublicacao: obterPublicacao,
    tocarPublicacao: tocarPublicacao,
    listarLinhas: listarLinhas,
    obterLinha: obterLinha,
    obterConversaSalva: obterConversaSalva,
    ultimaMensagemId: ultimaMensagemId,
    salvarConversa: salvarConversa,
    salvarMensagens: salvarMensagens,
    salvarLinha: salvarLinha,
    salvarContato: salvarContato,
    salvarTimes: salvarTimes,
    salvarNotasContato: salvarNotasContato,
    removerConversas: removerConversas,
    listarChamados: listarChamados,
    listarContatoIds: listarContatoIds,
    listarContatos: listarContatos,
    removerContatos: removerContatos,
    lerEstado: lerEstado,
    gravarEstado: gravarEstado,
    registrarExecucao: registrarExecucao,
    _enviarLotes: enviarLotes
  };
}

module.exports = { criarStore: criarStore, sanitizarJson: sanitizarJson, emLotes: emLotes };
