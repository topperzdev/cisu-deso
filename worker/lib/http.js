'use strict';

// Cliente HTTP mínimo para Chatwoot e Supabase REST/RPC. Usa o fetch nativo
// do Node 20+, com timeout, retentativa em falhas passageiras e erro que
// carrega o status HTTP para quem chama decidir o que fazer.

class ErroHttp extends Error {
  constructor(mensagem, dados) {
    super(mensagem);
    this.name = 'ErroHttp';
    const d = dados || {};
    this.status = Number(d.status) || 0;
    this.httpStatus = this.status;
    this.body = d.body || '';
    this.rede = !!d.rede;
    this.timeout = !!d.timeout;
    this.url = d.url || '';
  }
}

function sleep(ms) {
  return new Promise(function (resolve) { setTimeout(resolve, Math.max(0, Number(ms) || 0)); });
}

function ehTransitorio(status) {
  return status === 408 || status === 425 || status === 429 || (status >= 500 && status <= 599);
}

function criarHttp(opcoes) {
  const opt = opcoes || {};
  const fetchImpl = opt.fetchImpl || globalThis.fetch;
  const timeoutPadrao = Number(opt.timeoutMs) > 0 ? Number(opt.timeoutMs) : 15000;
  const retriesPadrao = Number.isInteger(opt.retries) ? opt.retries : 2;
  const delayPadrao = Number(opt.retryDelayMs) >= 0 ? Number(opt.retryDelayMs) : 500;
  const sleepImpl = opt.sleepImpl || sleep;
  if (typeof fetchImpl !== 'function') throw new Error('fetch indisponível neste ambiente (use Node 20+).');

  async function requisitar(url, opcoesRequisicao) {
    const req = opcoesRequisicao || {};
    const metodo = String(req.method || 'GET').toUpperCase();
    const timeoutMs = Number(req.timeoutMs) > 0 ? Number(req.timeoutMs) : timeoutPadrao;
    const retries = Number.isInteger(req.retries) ? req.retries : retriesPadrao;
    const delayBase = Number(req.retryDelayMs) >= 0 ? Number(req.retryDelayMs) : delayPadrao;
    const headers = Object.assign({ Accept: 'application/json' }, req.headers || {});
    const init = { method: metodo, headers: headers };
    if (req.body !== undefined && req.body !== null) init.body = req.body;

    let ultimoErro = null;
    for (let tentativa = 0; tentativa <= retries; tentativa++) {
      const controller = new AbortController();
      let estourou = false;
      const timer = setTimeout(function () {
        estourou = true;
        try { controller.abort(); } catch (e) { /* ignora */ }
      }, timeoutMs);
      let resposta;
      try {
        init.signal = controller.signal;
        resposta = await fetchImpl(url, init);
      } catch (err) {
        clearTimeout(timer);
        const detalhe = err && err.message ? err.message : String(err);
        const msg = estourou
          ? 'Tempo esgotado ao chamar ' + url + ' (' + timeoutMs + ' ms).'
          : 'Falha de rede ao chamar ' + url + ': ' + detalhe;
        ultimoErro = new ErroHttp(msg, { rede: true, timeout: estourou, url: url });
        if (tentativa < retries) {
          await sleepImpl(delayBase * (tentativa + 1));
          continue;
        }
        throw ultimoErro;
      }
      clearTimeout(timer);

      let texto = '';
      try {
        texto = await resposta.text();
      } catch (errLeitura) {
        const msg = 'Falha ao ler a resposta de ' + url + ': ' + (errLeitura && errLeitura.message ? errLeitura.message : String(errLeitura));
        throw new ErroHttp(msg, { rede: true, status: resposta.status, url: url });
      }

      if (resposta.status >= 200 && resposta.status < 300) {
        if (!texto) return null;
        try {
          return JSON.parse(texto);
        } catch (errJson) {
          throw new ErroHttp('Resposta JSON inválida de ' + url + ': ' + texto.slice(0, 180), {
            status: resposta.status, body: texto.slice(0, 500), url: url
          });
        }
      }

      const corpo = String(texto || '').replace(/\s+/g, ' ').trim().slice(0, 500);
      ultimoErro = new ErroHttp('HTTP ' + resposta.status + ' em ' + url + (corpo ? ': ' + corpo : ''), {
        status: resposta.status, body: corpo, url: url
      });
      if (ehTransitorio(resposta.status) && tentativa < retries) {
        await sleepImpl(delayBase * (tentativa + 1));
        continue;
      }
      throw ultimoErro;
    }
    throw ultimoErro || new ErroHttp('Falha ao chamar ' + url, { url: url });
  }

  return { requisitar: requisitar, timeoutMs: timeoutPadrao, retries: retriesPadrao };
}

module.exports = { criarHttp, ErroHttp, sleep, ehTransitorio };
