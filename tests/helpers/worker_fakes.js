'use strict';

// Fakes em memória para testar o worker da Fase 3 sem rede. Reproduzem o
// formato de dados que o store e o cliente Chatwoot reais devolvem/gravam.

const crypto = require('crypto');
const { EventEmitter } = require('events');

function clone(valor) {
  if (valor === undefined || valor === null) return valor;
  return JSON.parse(JSON.stringify(valor));
}

function numeroId(valor) {
  const s = String(valor === null || valor === undefined ? '' : valor).trim();
  if (!/^\d+$/.test(s)) return 0;
  const n = Number(s);
  return Number.isSafeInteger(n) && n > 0 ? n : 0;
}

function criarFakeChatwoot(opcoes) {
  const opt = opcoes || {};
  const estado = {
    conversas: [],
    detalhes: new Map(),
    mensagens: new Map(),
    contatos: new Map(),
    notas: new Map(),
    times: Array.isArray(opt.times) ? clone(opt.times) : [],
    tamanhoPagina: opt.tamanhoPagina || 20,
    tamanhoPaginaContatos: opt.tamanhoPaginaContatos || 15,
    limiteAfter: opt.limiteAfter || 100,
    limiteBefore: opt.limiteBefore || 20,
    erros: {
      listarConversas: new Set(),
      obterConversa: new Set(),
      listarMensagens: new Set(),
      obterContato: new Set(),
      listarNotas: new Set(),
      listarTimes: new Set(),
      listarContatos: new Set()
    },
    chamadas: {
      listarConversas: 0,
      obterConversa: 0,
      listarMensagens: 0,
      obterContato: 0,
      listarNotas: 0,
      listarTimes: 0,
      listarContatos: 0
    },
    paginasListadas: [],
    mensagensPedidas: [],
    conversasPedidas: [],
    paginasContatosListadas: []
  };

  function falha(mapa, chave, mensagem) {
    if (mapa.has('*') || mapa.has(chave)) throw new Error(mensagem);
  }

  async function listarConversas(pagina) {
    const p = numeroId(pagina) || 1;
    estado.chamadas.listarConversas++;
    estado.paginasListadas.push(p);
    falha(estado.erros.listarConversas, p, 'Falha simulada em listarConversas pagina ' + p);
    const inicio = (p - 1) * estado.tamanhoPagina;
    return clone(estado.conversas.slice(inicio, inicio + estado.tamanhoPagina));
  }

  async function obterConversa(id) {
    const n = numeroId(id);
    estado.chamadas.obterConversa++;
    estado.conversasPedidas.push(n);
    falha(estado.erros.obterConversa, n, 'Falha simulada no chamado ' + n);
    if (!estado.detalhes.has(n)) {
      throw Object.assign(new Error('Chamado ' + n + ' não encontrado no Chatwoot (404).'), { httpStatus: 404, status: 404 });
    }
    return clone(estado.detalhes.get(n));
  }

  async function listarMensagens(id, opcoes) {
    const n = numeroId(id);
    const o = opcoes || {};
    estado.chamadas.listarMensagens++;
    estado.mensagensPedidas.push({ id: n, after: numeroId(o.after), before: numeroId(o.before) });
    falha(estado.erros.listarMensagens, n, 'Falha simulada nas mensagens do chamado ' + n);
    let lista = (estado.mensagens.get(n) || []).slice()
      .sort((a, b) => Number(a.id) - Number(b.id));
    const after = numeroId(o.after);
    const before = numeroId(o.before);
    if (after) {
      lista = lista.filter(m => Number(m.id) > after).slice(0, estado.limiteAfter);
      return clone(lista);
    }
    if (before) {
      lista = lista.filter(m => Number(m.id) < before).slice(-estado.limiteBefore);
      return clone(lista);
    }
    return clone(lista.slice(-estado.limiteBefore));
  }

  async function listarTimes() {
    estado.chamadas.listarTimes++;
    if (estado.erros.listarTimes.size > 0) throw new Error('Falha simulada em listarTimes');
    return clone(estado.times);
  }

  async function obterContato(id) {
    const n = numeroId(id);
    estado.chamadas.obterContato++;
    falha(estado.erros.obterContato, n, 'Falha simulada no contato ' + n);
    if (!estado.contatos.has(n)) {
      throw Object.assign(new Error('Fake sem contato ' + n), { httpStatus: 404, status: 404 });
    }
    return clone(estado.contatos.get(n));
  }

  async function listarContatos(pagina) {
    const p = numeroId(pagina) || 1;
    estado.chamadas.listarContatos++;
    estado.paginasContatosListadas.push(p);
    falha(estado.erros.listarContatos, p, 'Falha simulada em listarContatos pagina ' + p);
    const ordenados = Array.from(estado.contatos.entries())
      .sort((a, b) => a[0] - b[0])
      .map(par => par[1]);
    const inicio = (p - 1) * estado.tamanhoPaginaContatos;
    return clone(ordenados.slice(inicio, inicio + estado.tamanhoPaginaContatos));
  }

  async function listarNotasContato(id) {
    const n = numeroId(id);
    estado.chamadas.listarNotas++;
    falha(estado.erros.listarNotas, n, 'Falha simulada nas notas do contato ' + n);
    return clone(estado.notas.get(n) || []);
  }

  const api = {
    estado,
    listarConversas,
    listarTimes,
    obterConversa,
    listarMensagens,
    obterContato,
    listarNotasContato,
    definirTimes(lista) { estado.times = clone(Array.isArray(lista) ? lista : []); },
    definirDetalhe(id, detalhe) { estado.detalhes.set(numeroId(id), clone(detalhe)); },
    definirMensagens(id, lista) { estado.mensagens.set(numeroId(id), clone(lista || [])); },
    definirContato(id, contato) { estado.contatos.set(numeroId(id), clone(contato)); },
    definirNotas(id, notas) { estado.notas.set(numeroId(id), clone(notas || [])); }
  };
  // A listagem de contatos só existe nos testes que a habilitam; os demais
  // cenários seguem cobrindo workers/fakes sem essa capacidade.
  if (opt.listarContatos === true) api.listarContatos = listarContatos;
  return api;
}

function criarFakeStore(opcoes) {
  const opt = opcoes || {};
  const estado = {
    publicacao: opt.publicacao === null ? null : Object.assign({
      carga: 'carga-teste',
      concluida_em: '2026-12-23T12:00:00.000Z',
      atualizada_em: '2026-12-23T12:00:00.000Z'
    }, opt.publicacao || {}),
    linhas: new Map(),
    objetos: new Map(),
    estados: new Map(),
    execucoes: [],
    tocagens: [],
    removidos: [],
    contatosRemovidos: [],
    chamadas: {
      listarLinhas: 0,
      obterLinha: 0,
      obterConversaSalva: 0,
      salvarConversa: 0,
      salvarMensagens: 0,
      salvarLinha: 0,
      salvarContato: 0,
      salvarTimes: 0,
      salvarNotasContato: 0,
      listarContatoIds: 0,
      listarContatos: 0,
      removerContatos: 0
    }
  };

  function chaveObjeto(tipo, id) { return String(tipo) + ':' + String(id); }

  async function obterPublicacao() {
    return estado.publicacao ? clone(estado.publicacao) : null;
  }

  async function tocarPublicacao(iso) {
    estado.tocagens.push(iso);
    if (estado.publicacao) estado.publicacao.atualizada_em = iso;
    return true;
  }

  async function listarLinhas(carga, ids) {
    estado.chamadas.listarLinhas++;
    const mapa = new Map();
    (ids || []).forEach(id => {
      const chave = String(numeroId(id));
      if (estado.linhas.has(chave)) mapa.set(chave, clone(estado.linhas.get(chave)));
    });
    return mapa;
  }

  async function obterLinha(carga, chamado) {
    estado.chamadas.obterLinha++;
    const chave = String(numeroId(chamado));
    return estado.linhas.has(chave) ? clone(estado.linhas.get(chave)) : null;
  }

  async function obterConversaSalva(carga, id) {
    estado.chamadas.obterConversaSalva++;
    const chave = chaveObjeto('conversa', numeroId(id));
    return estado.objetos.has(chave) ? clone(estado.objetos.get(chave)) : null;
  }

  async function ultimaMensagemId(carga, conversaId) {
    const conv = numeroId(conversaId);
    let maior = 0;
    estado.objetos.forEach(obj => {
      if (obj.tipo !== 'mensagem') return;
      if (Number(obj.conversa_id) !== conv) return;
      const n = numeroId(obj.id);
      if (n > maior) maior = n;
    });
    return maior;
  }

  async function salvarConversa(carga, conversa) {
    const id = numeroId(conversa && conversa.id);
    if (!id) throw new Error('Fake store: conversa sem ID.');
    estado.chamadas.salvarConversa++;
    estado.objetos.set(chaveObjeto('conversa', id), {
      carga, tipo: 'conversa', id: String(id), conversa_id: id, dados: clone(conversa)
    });
  }

  async function salvarMensagens(carga, conversaId, mensagens) {
    const conv = numeroId(conversaId);
    estado.chamadas.salvarMensagens++;
    (mensagens || []).forEach(msg => {
      if (!msg || msg.id === null || msg.id === undefined || String(msg.id) === '') return;
      estado.objetos.set(chaveObjeto('mensagem', msg.id), {
        carga, tipo: 'mensagem', id: String(msg.id), conversa_id: conv, dados: clone(msg)
      });
    });
  }

  async function salvarLinha(linha) {
    estado.chamadas.salvarLinha++;
    estado.linhas.set(String(numeroId(linha.chamado)), clone(linha));
  }

  async function salvarContato(carga, contato) {
    const id = numeroId(contato && contato.id);
    if (!id) throw new Error('Fake store: contato sem ID.');
    estado.chamadas.salvarContato++;
    estado.objetos.set(chaveObjeto('contato', id), {
      carga, tipo: 'contato', id: String(id), conversa_id: null, dados: clone(contato)
    });
  }

  async function salvarTimes(carga, times) {
    estado.chamadas.salvarTimes++;
    let quantidade = 0;
    const vistos = new Set();
    (times || []).forEach(team => {
      const id = numeroId(team && team.id);
      if (!id) return;
      const chaveId = String(id);
      if (vistos.has(chaveId)) return;
      vistos.add(chaveId);
      estado.objetos.set(chaveObjeto('equipe', id), {
        carga, tipo: 'equipe', id: chaveId, conversa_id: null, dados: clone(team)
      });
      quantidade++;
    });
    return quantidade;
  }

  async function salvarNotasContato(carga, contatoId, notas) {
    const id = numeroId(contatoId);
    estado.chamadas.salvarNotasContato++;
    estado.objetos.forEach((obj, chave) => {
      if (obj.tipo === 'nota_contato' && Number(obj.conversa_id) === id) estado.objetos.delete(chave);
    });
    (notas || []).forEach((nota, indice) => {
      if (!nota || typeof nota !== 'object') return;
      const copia = clone(nota);
      if (copia.id === null || copia.id === undefined || String(copia.id) === '') copia.id = id + ':' + indice;
      estado.objetos.set(chaveObjeto('nota_contato', copia.id), {
        carga, tipo: 'nota_contato', id: String(copia.id), conversa_id: id, dados: copia
      });
    });
  }

  async function removerConversas(carga, ids) {
    const lista = [];
    (ids || []).forEach(id => {
      const n = numeroId(id);
      if (!n) return;
      lista.push(n);
      estado.removidos.push(n);
      estado.linhas.delete(String(n));
      estado.objetos.delete(chaveObjeto('conversa', n));
      estado.objetos.forEach((obj, chave) => {
        if (obj.tipo === 'mensagem' && Number(obj.conversa_id) === n) estado.objetos.delete(chave);
      });
    });
    return { removidos: lista.length };
  }

  async function listarChamados(carga) {
    return Array.from(estado.linhas.keys()).map(Number).sort((a, b) => a - b);
  }

  async function listarContatoIds(carga) {
    estado.chamadas.listarContatoIds++;
    const ids = [];
    estado.objetos.forEach(obj => {
      if (!obj || obj.tipo !== 'contato') return;
      const id = obj.id === null || obj.id === undefined ? '' : String(obj.id).trim();
      if (id) ids.push(id);
    });
    return ids.sort();
  }

  async function listarContatos(carga) {
    estado.chamadas.listarContatos++;
    const mapa = new Map();
    estado.objetos.forEach(obj => {
      if (!obj || obj.tipo !== 'contato') return;
      const id = obj.id === null || obj.id === undefined ? '' : String(obj.id).trim();
      if (!id) return;
      mapa.set(id, clone(obj.dados && typeof obj.dados === 'object' ? obj.dados : {}));
    });
    return mapa;
  }

  async function removerContatos(carga, ids) {
    estado.chamadas.removerContatos++;
    const lista = [];
    (ids || []).forEach(id => {
      const n = numeroId(id);
      if (!n || lista.indexOf(n) !== -1) return;
      lista.push(n);
      estado.contatosRemovidos.push(n);
      estado.objetos.delete(chaveObjeto('contato', n));
      estado.objetos.forEach((obj, chave) => {
        if (obj.tipo === 'nota_contato' && Number(obj.conversa_id) === n) estado.objetos.delete(chave);
      });
    });
    return { removidos: lista.length };
  }

  async function lerEstado(chave) {
    return estado.estados.has(String(chave)) ? clone(estado.estados.get(String(chave))) : null;
  }

  async function gravarEstado(chave, valor) {
    estado.estados.set(String(chave), clone(valor));
    return true;
  }

  async function registrarExecucao(tipo, status, inicioMs, mensagem, detalhe) {
    estado.execucoes.push({
      tipo, status, inicioMs,
      mensagem,
      detalhe: clone(detalhe || {})
    });
    return estado.execucoes.length;
  }

  function linha(id) { return estado.linhas.get(String(numeroId(id))) || null; }
  function objeto(tipo, id) { return estado.objetos.get(chaveObjeto(tipo, id)) || null; }
  function objetosDe(tipo) {
    const saida = [];
    estado.objetos.forEach(obj => { if (obj.tipo === tipo) saida.push(clone(obj)); });
    return saida;
  }
  function notasDe(contatoId) {
    const id = numeroId(contatoId);
    return objetosDe('nota_contato').filter(obj => Number(obj.conversa_id) === id);
  }
  function execucoesDe(tipo) {
    return estado.execucoes.filter(e => e.tipo === tipo);
  }
  function definirLinha(linhaObj) {
    estado.linhas.set(String(numeroId(linhaObj.chamado)), clone(linhaObj));
  }
  function definirObjeto(tipo, id, dados, conversaId, carga) {
    const c = carga || (estado.publicacao && estado.publicacao.carga) || 'carga-teste';
    estado.objetos.set(chaveObjeto(tipo, id), {
      carga: c, tipo, id: String(id),
      conversa_id: conversaId === undefined || conversaId === null ? null : Number(conversaId),
      dados: clone(dados)
    });
  }

  return {
    estado,
    obterPublicacao,
    tocarPublicacao,
    listarLinhas,
    obterLinha,
    obterConversaSalva,
    ultimaMensagemId,
    salvarConversa,
    salvarMensagens,
    salvarLinha,
    salvarContato,
    salvarTimes,
    salvarNotasContato,
    removerConversas,
    listarChamados,
    listarContatoIds,
    listarContatos,
    removerContatos,
    lerEstado,
    gravarEstado,
    registrarExecucao,
    linha,
    objeto,
    objetosDe,
    notasDe,
    execucoesDe,
    definirLinha,
    definirObjeto
  };
}

function criarLogger() {
  const linhas = [];
  function push(nivel) { return function (msg) { linhas.push({ nivel, msg: String(msg) }); }; }
  const logger = {
    info: push('info'),
    warn: push('warn'),
    error: push('error'),
    log: push('log'),
    linhas
  };
  return logger;
}

function assinarWebhook(secret, timestamp, body) {
  const texto = Buffer.isBuffer(body) ? body.toString('utf8') : String(body === undefined || body === null ? '' : body);
  const mac = crypto.createHmac('sha256', String(secret))
    .update(String(timestamp) + '.' + texto, 'utf8')
    .digest('hex');
  return 'sha256=' + mac;
}

function chamarHandler(handler, reqDef) {
  return new Promise((resolve, reject) => {
    const def = reqDef || {};
    const req = new EventEmitter();
    req.method = def.method || 'GET';
    req.url = def.url || '/';
    req.headers = {};
    Object.keys(def.headers || {}).forEach(k => { req.headers[k.toLowerCase()] = def.headers[k]; });
    req.resume = function () {};
    const res = {
      statusCode: 0,
      headers: {},
      writableEnded: false,
      setHeader(k, v) { this.headers[String(k).toLowerCase()] = v; },
      end(chunk) {
        this.writableEnded = true;
        const texto = chunk === undefined ? '' : String(chunk);
        let json = null;
        try { json = texto ? JSON.parse(texto) : null; } catch (e) { json = null; }
        resolve({ status: this.statusCode, headers: this.headers, body: texto, json });
      }
    };
    const raw = def.body === undefined || def.body === null
      ? Buffer.alloc(0)
      : (Buffer.isBuffer(def.body) ? def.body : Buffer.from(typeof def.body === 'string' ? def.body : JSON.stringify(def.body), 'utf8'));
    if (raw.length && req.headers['content-length'] === undefined) {
      req.headers['content-length'] = String(raw.length);
    }
    try {
      const p = handler(req, res);
      setImmediate(() => {
        if (raw.length) req.emit('data', raw);
        req.emit('end');
      });
      if (p && typeof p.then === 'function') p.catch(reject);
    } catch (err) {
      reject(err);
    }
  });
}

module.exports = {
  clone,
  criarFakeChatwoot,
  criarFakeStore,
  criarLogger,
  assinarWebhook,
  chamarHandler
};
