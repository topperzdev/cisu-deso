'use strict';

const crypto = require('crypto');
const { validarAssinatura, extrairEvento } = require('./webhook');

function tokenIgual(recebido, esperado) {
  if (!recebido || !esperado) return false;
  const a = Buffer.from(String(recebido), 'utf8');
  const b = Buffer.from(String(esperado), 'utf8');
  if (a.length !== b.length) return false;
  try {
    return crypto.timingSafeEqual(a, b);
  } catch (e) {
    return false;
  }
}

function tokenDaRequisicao(req) {
  const headers = (req && req.headers) || {};
  const auth = headers.authorization || headers.Authorization;
  if (typeof auth === 'string') {
    const m = auth.match(/^Bearer\s+(.+)$/i);
    if (m) return m[1].trim();
  }
  const x = headers['x-worker-token'] || headers['X-Worker-Token'];
  if (Array.isArray(x)) return String(x[0] || '').trim();
  return x ? String(x).trim() : '';
}

function headerTexto(req, nome) {
  const headers = (req && req.headers) || {};
  const valor = headers[nome] !== undefined ? headers[nome] : headers[nome.toLowerCase()];
  if (Array.isArray(valor)) return String(valor[0] || '');
  return valor === undefined || valor === null ? '' : String(valor);
}

function lerCorpo(req, limite) {
  return new Promise(function (resolve, reject) {
    const headers = (req && req.headers) || {};
    const declarado = Number(headers['content-length']);
    if (Number.isFinite(declarado) && declarado > limite) {
      const erro = new Error('Corpo da requisição excede o limite permitido.');
      erro.status = 413;
      try { if (typeof req.resume === 'function') req.resume(); } catch (e) { /* ignora */ }
      reject(erro);
      return;
    }
    const pedacos = [];
    let total = 0;
    let excedeu = false;
    req.on('data', function (pedaco) {
      const buf = Buffer.isBuffer(pedaco) ? pedaco : Buffer.from(pedaco);
      total += buf.length;
      if (total > limite) { excedeu = true; return; }
      pedacos.push(buf);
    });
    req.on('end', function () {
      if (excedeu) {
        const erro = new Error('Corpo da requisição excede o limite permitido.');
        erro.status = 413;
        reject(erro);
        return;
      }
      resolve(Buffer.concat(pedacos));
    });
    req.on('error', function (err) { reject(err); });
  });
}

function enviarJson(res, status, corpo) {
  if (!res || res.writableEnded) return;
  let texto;
  try { texto = JSON.stringify(corpo); } catch (e) { texto = '{"ok":false,"erro":"Falha ao serializar resposta."}'; status = 500; }
  try {
    res.statusCode = status;
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Content-Length', Buffer.byteLength(texto));
  } catch (e) { /* headers já enviados */ }
  res.end(texto);
}

function erroJson(status, mensagem, extra) {
  return Object.assign({ ok: false, erro: mensagem }, extra || {});
}

const HEALTH_MAX_IDLE_PADRAO_MS = 900000;
const DATA_MAX_MS = 8.64e15;

function parseTempoMs(valor) {
  if (typeof valor === 'number') return Number.isFinite(valor) ? valor : NaN;
  if (typeof valor !== 'string') return NaN;
  const texto = valor.trim();
  if (!texto) return NaN;
  if (/^\d{11,}$/.test(texto)) {
    const n = Number(texto);
    return Number.isFinite(n) ? n : NaN;
  }
  return Date.parse(texto);
}

function dataMaisRecenteMs(valores) {
  let maior = null;
  for (let i = 0; i < valores.length; i++) {
    const ms = parseTempoMs(valores[i]);
    if (!Number.isFinite(ms) || Math.abs(ms) > DATA_MAX_MS) continue;
    if (maior === null || ms > maior) maior = ms;
  }
  return maior;
}

function isoDeMs(ms) {
  if (ms === null || ms === undefined || !Number.isFinite(ms)) return null;
  try {
    return new Date(ms).toISOString();
  } catch (e) {
    return null;
  }
}

function criarHandler(deps) {
  const config = deps.config || {};
  const sync = deps.sync;
  const store = deps.store;
  const logger = deps.logger || console;
  const now = typeof deps.now === 'function' ? deps.now : Date.now;
  const healthMaxIdleMs = Number(config.healthMaxIdleMs) > 0 && Number.isFinite(Number(config.healthMaxIdleMs))
    ? Math.floor(Number(config.healthMaxIdleMs))
    : HEALTH_MAX_IDLE_PADRAO_MS;
  const limiteCorpo = Number(config.maxBodyBytes) > 0 ? Number(config.maxBodyBytes) : 1024 * 1024;

  function agoraMsAtual() {
    try {
      const valor = now();
      const ms = valor instanceof Date ? valor.getTime() : Number(valor);
      return Number.isFinite(ms) ? ms : Date.now();
    } catch (e) {
      return Date.now();
    }
  }

  function log(nivel, msg) {
    try {
      const fn = logger && typeof logger[nivel] === 'function' ? logger[nivel] : null;
      if (fn) fn.call(logger, msg);
    } catch (e) { /* ignora */ }
  }

  async function tratarWebhook(req, res) {
    if (!config.webhookSecret) {
      return enviarJson(res, 503, erroJson(503, 'Webhook não configurado (defina CHATWOOT_WEBHOOK_SECRET).'));
    }
    let raw;
    try {
      raw = await lerCorpo(req, limiteCorpo);
    } catch (err) {
      const status = err && err.status === 413 ? 413 : 400;
      return enviarJson(res, status, erroJson(status, err && err.message ? err.message : 'Falha ao ler o corpo.'));
    }
    const timestamp = headerTexto(req, 'x-chatwoot-timestamp');
    const assinatura = headerTexto(req, 'x-chatwoot-signature');
    const assinaturaOk = validarAssinatura({
      secret: config.webhookSecret,
      timestamp: timestamp,
      signature: assinatura,
      rawBody: raw,
      toleranceSeconds: Number(config.webhookToleranceSeconds) || 0
    });
    if (!assinaturaOk) {
      return enviarJson(res, 401, erroJson(401, 'Assinatura do webhook inválida.'));
    }
    let payload;
    try {
      payload = JSON.parse(raw.toString('utf8') || 'null');
    } catch (e) {
      return enviarJson(res, 400, erroJson(400, 'JSON inválido.'));
    }
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
      return enviarJson(res, 400, erroJson(400, 'Payload do webhook inválido.'));
    }
    const info = extrairEvento(payload);
    if (!info.relevante) {
      return enviarJson(res, 200, {
        ok: true, ignorado: true, evento: info.evento || '', motivo: info.motivo || 'evento_ignorado'
      });
    }
    try {
      const resultado = await sync.processarEvento(info, payload);
      return enviarJson(res, 200, {
        ok: true,
        evento: info.evento,
        tipo: info.tipo,
        resultado: resultado && resultado.resultado ? resultado.resultado : null
      });
    } catch (err) {
      log('error', 'Webhook ' + info.evento + ' falhou: ' + (err && err.message ? err.message : String(err)));
      return enviarJson(res, 500, erroJson(500, 'Não foi possível processar o webhook.'));
    }
  }

  function exigirAdmin(req, res) {
    if (!config.adminToken) {
      enviarJson(res, 503, erroJson(503, 'Rota administrativa desabilitada (defina WORKER_ADMIN_TOKEN).'));
      return false;
    }
    const token = tokenDaRequisicao(req);
    if (!tokenIgual(token, config.adminToken)) {
      enviarJson(res, 401, erroJson(401, 'Token administrativo inválido.'));
      return false;
    }
    return true;
  }

  async function lerBudget(req, url, padrao) {
    let raw = Buffer.alloc(0);
    try {
      raw = await lerCorpo(req, limiteCorpo);
    } catch (err) {
      if (err && err.status === 413) throw err;
      throw Object.assign(new Error('Falha ao ler o corpo.'), { status: 400 });
    }
    let body = {};
    if (raw.length) {
      try {
        const parsed = JSON.parse(raw.toString('utf8'));
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) body = parsed;
      } catch (e) {
        throw Object.assign(new Error('JSON inválido.'), { status: 400 });
      }
    }
    let bruto = body.budgetMs;
    if (bruto === undefined || bruto === null || bruto === '') bruto = url.searchParams.get('budgetMs');
    if (bruto === undefined || bruto === null || bruto === '') return padrao;
    const n = Number(bruto);
    if (!Number.isFinite(n) || n <= 0) throw Object.assign(new Error('budgetMs inválido.'), { status: 400 });
    return Math.min(Math.floor(n), 30 * 60 * 1000);
  }

  async function tratarSync(req, res, url, tipo) {
    if (!exigirAdmin(req, res)) return;
    const padrao = tipo === 'incremental' ? config.syncBudgetMs : config.reconcileBudgetMs;
    let budgetMs;
    try {
      budgetMs = await lerBudget(req, url, padrao);
    } catch (err) {
      const status = err && err.status === 413 ? 413 : 400;
      return enviarJson(res, status, erroJson(status, err && err.message ? err.message : 'Requisição inválida.'));
    }
    try {
      const resultado = tipo === 'incremental'
        ? await sync.executarIncremental({ budgetMs: budgetMs })
        : await sync.executarReconciliacao({ budgetMs: budgetMs });
      const status = resultado && resultado.status === 'erro' ? 500 : 200;
      return enviarJson(res, status, {
        ok: !!(resultado && resultado.ok),
        resultado: resultado
      });
    } catch (err) {
      return enviarJson(res, 500, erroJson(500, err && err.message ? err.message : String(err)));
    }
  }

  async function tratarStatus(req, res) {
    if (!exigirAdmin(req, res)) return;
    const saida = {
      ok: true,
      service: 'cisu-worker',
      agora: new Date().toISOString(),
      publicacao: null,
      estado: { incremental: null, reconciliacao: null, webhook: null },
      erros: []
    };
    const tarefas = [
      store.obterPublicacao ? store.obterPublicacao() : Promise.resolve(null),
      store.lerEstado ? store.lerEstado('incremental') : Promise.resolve(null),
      store.lerEstado ? store.lerEstado('reconciliacao') : Promise.resolve(null),
      store.lerEstado ? store.lerEstado('webhook') : Promise.resolve(null)
    ];
    const nomes = ['publicacao', 'incremental', 'reconciliacao', 'webhook'];
    const respostas = await Promise.allSettled(tarefas);
    respostas.forEach(function (r, i) {
      const nome = nomes[i];
      if (r.status === 'fulfilled') {
        if (nome === 'publicacao') saida.publicacao = r.value;
        else saida.estado[nome] = r.value;
      } else {
        saida.erros.push(nome + ': ' + (r.reason && r.reason.message ? r.reason.message : String(r.reason)));
      }
    });
    if (saida.erros.length) saida.ok = false;
    return enviarJson(res, 200, saida);
  }

  async function lerEstadoHealth(chave) {
    try {
      if (!store || typeof store.lerEstado !== 'function') return { ok: true, valor: null };
      const valor = await store.lerEstado(chave);
      const objeto = valor && typeof valor === 'object' && !Array.isArray(valor) ? valor : null;
      return { ok: true, valor: objeto };
    } catch (err) {
      log('warn', 'Falha ao ler estado "' + chave + '" para /health: ' + (err && err.message ? err.message : String(err)));
      return { ok: false, valor: null };
    }
  }

  async function tratarHealth(req, res) {
    const agoraMs = agoraMsAtual();
    const frescor = { limite_ms: healthMaxIdleMs, incremental: null, reconciliacao: null };
    let saudavel = false;
    let status = 'desconhecido';
    try {
      // Leituras independentes em paralelo; falha em uma não impede a outra.
      const leituras = await Promise.all([
        lerEstadoHealth('incremental'),
        lerEstadoHealth('reconciliacao')
      ]);
      const leituraInc = leituras[0];
      const leituraRec = leituras[1];

      if (leituraRec.ok && leituraRec.valor) {
        const rec = leituraRec.valor;
        const recEmMs = dataMaisRecenteMs([rec.ultima_em, rec.atualizado_em]);
        frescor.reconciliacao = {
          em: isoDeMs(recEmMs),
          idade_ms: recEmMs === null ? null : Math.max(0, agoraMs - recEmMs),
          status: typeof rec.status === 'string' ? rec.status : null,
          completo: rec.completo === true
        };
      }

      if (!leituraInc.ok) {
        saudavel = false;
        status = 'desconhecido';
      } else if (!leituraInc.valor) {
        saudavel = false;
        status = 'sem_execucao';
      } else {
        const inc = leituraInc.valor;
        const ultima = inc.ultima_execucao && typeof inc.ultima_execucao === 'object' && !Array.isArray(inc.ultima_execucao)
          ? inc.ultima_execucao
          : null;
        const emMs = dataMaisRecenteMs([ultima && ultima.em, inc.atualizado_em]);
        const idadeMs = emMs === null ? null : Math.max(0, agoraMs - emMs);
        const statusUltimo = ultima && typeof ultima.status === 'string' ? ultima.status : null;
        const atrasado = emMs === null ? true : idadeMs > healthMaxIdleMs;
        frescor.incremental = {
          em: isoDeMs(emMs),
          idade_ms: idadeMs,
          status: statusUltimo,
          atrasado: atrasado,
          completo: !!(ultima && ultima.completo === true)
        };
        if (statusUltimo === 'erro') {
          saudavel = false;
          status = 'erro';
        } else if (emMs === null) {
          saudavel = false;
          status = 'sem_execucao';
        } else if (atrasado) {
          saudavel = false;
          status = 'atrasado';
        } else {
          saudavel = true;
          status = 'ok';
        }
      }
    } catch (err) {
      log('error', 'Falha inesperada ao montar /health: ' + (err && err.message ? err.message : String(err)));
      saudavel = false;
      status = 'desconhecido';
      frescor.incremental = null;
      frescor.reconciliacao = null;
    }
    return enviarJson(res, 200, {
      ok: true,
      service: 'cisu-worker',
      agora: isoDeMs(agoraMs) || new Date().toISOString(),
      saudavel: saudavel,
      status: status,
      frescor: frescor
    });
  }

  return async function handler(req, res) {
    try {
      const metodo = String((req && req.method) || 'GET').toUpperCase();
      const url = new URL((req && req.url) || '/', 'http://localhost');
      const caminho = url.pathname.replace(/\/+$/, '') || '/';

      if (caminho === '/health') {
        if (metodo !== 'GET') return enviarJson(res, 405, erroJson(405, 'Método não permitido.'));
        return await tratarHealth(req, res);
      }
      if (caminho === '/webhook/chatwoot' || caminho === '/webhook') {
        if (metodo !== 'POST') return enviarJson(res, 405, erroJson(405, 'Método não permitido.'));
        return await tratarWebhook(req, res);
      }
      if (caminho === '/sync/incremental') {
        if (metodo !== 'POST') return enviarJson(res, 405, erroJson(405, 'Método não permitido.'));
        return await tratarSync(req, res, url, 'incremental');
      }
      if (caminho === '/sync/reconcile') {
        if (metodo !== 'POST') return enviarJson(res, 405, erroJson(405, 'Método não permitido.'));
        return await tratarSync(req, res, url, 'reconcile');
      }
      if (caminho === '/status') {
        if (metodo !== 'GET') return enviarJson(res, 405, erroJson(405, 'Método não permitido.'));
        return await tratarStatus(req, res);
      }
      return enviarJson(res, 404, erroJson(404, 'Rota não encontrada.'));
    } catch (err) {
      log('error', 'Erro inesperado no worker: ' + (err && err.stack ? err.stack : String(err)));
      return enviarJson(res, 500, erroJson(500, 'Erro interno do worker.'));
    }
  };
}

module.exports = { criarHandler: criarHandler, lerCorpo: lerCorpo, enviarJson: enviarJson };
