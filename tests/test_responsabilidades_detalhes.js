const path = require('path');
const ROOT = path.resolve(__dirname, '..');
﻿const fs = require('fs');
const vm = require('vm');
const assert = require('assert');

const codigo = fs.readFileSync(path.join(ROOT, 'Codigo.gs'), 'utf8');

function extractFn(text, name) {
  const re = new RegExp('(?:^|\\n)function ' + name + '\\([\\s\\S]*?\\n\\}');
  const m = text.match(re);
  if (!m) throw new Error('função não encontrada: ' + name);
  return m[0];
}

const src = [
  extractFn(codigo, 'acaoResponsabilidades'),
  extractFn(codigo, 'auditoriaExtrairConversaDetalhe'),
  extractFn(codigo, 'auditoriaValor'),
  extractFn(codigo, 'auditoriaEhCancelado')
].join('\n');

// ---------- mocks ----------
let cacheStore = {};
let putCalls = [];
let fetchCalls = [];
let fetchMode = 'ok';
let conversations = {};

function makeResponse(code, body) {
  return {
    getResponseCode() { return code; },
    getContentText() { return typeof body === 'string' ? body : JSON.stringify(body); }
  };
}

const sandbox = {
  console,
  cfg: { CHATWOOT_URL: 'https://cw.example', ACCOUNT_ID: '1', API_TOKEN: 'tok' },
  CacheService: {
    getScriptCache() {
      return {
        getAll(keys) {
          const out = {};
          keys.forEach(k => { if (Object.prototype.hasOwnProperty.call(cacheStore, k)) out[k] = cacheStore[k]; });
          return out;
        },
        putAll(obj, ttl) {
          putCalls.push({ obj: Object.assign({}, obj), ttl });
          Object.keys(obj).forEach(k => { cacheStore[k] = obj[k]; });
        }
      };
    }
  },
  UrlFetchApp: {
    fetchAll(reqs) {
      fetchCalls.push(reqs.map(r => r.url));
      return reqs.map(r => {
        const m = /=147/.test('') ? null : null;
        const idMatch = /\/conversations\/(\d+)$/.exec(r.url);
        const id = idMatch ? idMatch[1] : '';
        if (fetchMode === 'throw') throw new Error('rede');
        const conv = conversations[id];
        if (!conv) return makeResponse(404, { error: 'not found' });
        if (conv.__status && conv.__status !== 200) return makeResponse(conv.__status, { error: 'x' });
        return makeResponse(200, { id: Number(id), status: conv.__conversaStatus || 'open', custom_attributes: conv });
      });
    }
  },
  calcularResponsabilidade(atributos) {
    return (atributos && atributos._resp) || '';
  }
};

vm.createContext(sandbox);
vm.runInContext(src + '\nglobalThis.__acao = acaoResponsabilidades;', sandbox);
const acao = (e, cfg) => JSON.parse(JSON.stringify(sandbox.__acao(e, cfg)));

let ok = 0;
function check(name, fn) { fn(); ok++; }
function reset() {
  cacheStore = {};
  putCalls = [];
  fetchCalls = [];
  fetchMode = 'ok';
  conversations = {};
  sandbox.cfg = { CHATWOOT_URL: 'https://cw.example', ACCOUNT_ID: '1', API_TOKEN: 'tok' };
}
function req(ids, detalhes) {
  return { parameter: { ids: ids, ...(detalhes ? { detalhes: '1' } : {}) } };
}

check('sem detalhes=1 mantém o formato antigo e não devolve cisu', () => {
  reset();
  conversations['100'] = { _resp: 'DESO', cisu_abertura: '1138A.2026' };
  const r = acao(req('100'), sandbox.cfg);
  assert.strictEqual(r.encontrado, true);
  assert.strictEqual(r.total, 1);
  assert.strictEqual(r.mapa['100'], 'DESO');
  assert.strictEqual('cisu' in r, false);
  assert.strictEqual(fetchCalls.length, 1);
});

check('detalhes=1 devolve cisu com fechado/cancelado/abertura/status/resolvido', () => {
  reset();
  conversations['100'] = { _resp: 'DESO', cisu_abertura: '1138A.2026', cisu_fechamento: '1138F.2026', cancelado: 'Não' };
  conversations['200'] = { _resp: 'IGUÁ', cisu_abertura: '1200A.2026', cisu_fechamento: '', cancelado: 'Não' };
  conversations['300'] = { _resp: 'DESO', cisu_abertura: '1300A.2026', cisu_fechamento: '', cancelado: 'Sim' };
  conversations['400'] = { _resp: 'IGUÁ', cisu_abertura: '1400A.2026', cisu_fechamento: '', cancelado: 'Não', __conversaStatus: 'resolved' };
  const r = acao(req('100,200,300,400', true), sandbox.cfg);
  assert.strictEqual(r.encontrado, true);
  assert.strictEqual(r.total, 4);
  assert.strictEqual(r.mapa['100'], 'DESO');
  assert.strictEqual(r.mapa['200'], 'IGUÁ');
  assert.strictEqual(r.mapa['300'], 'DESO');
  assert.strictEqual(r.mapa['400'], 'IGUÁ');
  assert.deepStrictEqual(r.cisu['100'], { abertura: '1138A.2026', fechamento: '1138F.2026', fechado: true, cancelado: false, status: 'open', resolvido: false });
  assert.deepStrictEqual(r.cisu['200'], { abertura: '1200A.2026', fechamento: '', fechado: false, cancelado: false, status: 'open', resolvido: false });
  assert.deepStrictEqual(r.cisu['300'], { abertura: '1300A.2026', fechamento: '', fechado: false, cancelado: true, status: 'open', resolvido: false });
  assert.deepStrictEqual(r.cisu['400'], { abertura: '1400A.2026', fechamento: '', fechado: false, cancelado: false, status: 'resolved', resolvido: true });
});

check('cache: fechado/cancelado/resolvido 6h, aberto 2min, resp 6h; segunda chamada não busca', () => {
  reset();
  conversations['100'] = { _resp: 'DESO', cisu_abertura: '1138A.2026', cisu_fechamento: '1138F.2026' };
  conversations['200'] = { _resp: 'IGUÁ', cisu_abertura: '1200A.2026', cisu_fechamento: '' };
  conversations['300'] = { _resp: 'IGUÁ', cisu_abertura: '1300A.2026', cisu_fechamento: '', cancelado: 'Não', __conversaStatus: 'resolved' };
  acao(req('100,200,300', true), sandbox.cfg);
  assert.strictEqual(putCalls.length, 2, 'dois putAll (fixos e temporários)');
  const fixos = putCalls.find(p => p.obj['resp_100'] !== undefined);
  const temporarios = putCalls.find(p => p.obj['resp_200'] === undefined);
  assert.strictEqual(fixos.ttl, 21600);
  assert.ok(fixos.obj['resp_100'] === 'DESO' && fixos.obj['resp_200'] === 'IGUÁ' && fixos.obj['resp_300'] === 'IGUÁ');
  assert.ok(typeof fixos.obj['cisu_100'] === 'string' && JSON.parse(fixos.obj['cisu_100']).fechado === true);
  assert.ok(typeof fixos.obj['cisu_300'] === 'string' && JSON.parse(fixos.obj['cisu_300']).resolvido === true);
  assert.strictEqual(Object.prototype.hasOwnProperty.call(fixos.obj, 'cisu_200'), false);
  assert.strictEqual(temporarios.ttl, 120);
  assert.ok(typeof temporarios.obj['cisu_200'] === 'string' && JSON.parse(temporarios.obj['cisu_200']).fechado === false);

  const antes = fetchCalls.length;
  const r2 = acao(req('100,200,300', true), sandbox.cfg);
  assert.strictEqual(fetchCalls.length, antes, 'não deve buscar de novo com cache');
  assert.strictEqual(r2.mapa['100'], 'DESO');
  assert.strictEqual(r2.cisu['100'].fechado, true);
  assert.strictEqual(r2.cisu['200'].fechado, false);
  assert.strictEqual(r2.cisu['300'].resolvido, true);
});

check('cache expirado do aberto: reconsulta e percebe fechamento', () => {
  reset();
  conversations['200'] = { _resp: 'IGUÁ', cisu_abertura: '1200A.2026', cisu_fechamento: '' };
  acao(req('200', true), sandbox.cfg);
  assert.strictEqual(acao(req('200', true), sandbox.cfg).cisu['200'].fechado, false);
  assert.strictEqual(fetchCalls.length, 1);

  delete cacheStore['cisu_200']; // simula expiração do temporário
  conversations['200'] = { _resp: 'IGUÁ', cisu_abertura: '1200A.2026', cisu_fechamento: '1200F.2026' };
  const r = acao(req('200', true), sandbox.cfg);
  assert.strictEqual(r.cisu['200'].fechado, true);
  assert.strictEqual(r.cisu['200'].fechamento, '1200F.2026');
  assert.strictEqual(fetchCalls.length, 2);
});

check('chamado resolved sem cisu_fechamento também é resolvido e fica 6h em cache', () => {
  reset();
  conversations['500'] = { _resp: 'DESO', cisu_abertura: '1500A.2026', cisu_fechamento: '', cancelado: 'Não', __conversaStatus: 'resolved' };
  const r = acao(req('500', true), sandbox.cfg);
  assert.strictEqual(r.cisu['500'].fechado, false);
  assert.strictEqual(r.cisu['500'].status, 'resolved');
  assert.strictEqual(r.cisu['500'].resolvido, true);
  const fixos = putCalls.find(p => p.ttl === 21600);
  assert.ok(fixos && JSON.parse(fixos.obj['cisu_500']).resolvido === true);
  const antes = fetchCalls.length;
  acao(req('500', true), sandbox.cfg);
  assert.strictEqual(fetchCalls.length, antes);
});

check('404: sentinela em resp_ e cisu_, sem entrada nos mapas, e não repete', () => {
  reset();
  conversations['999'] = undefined;
  const r = acao(req('999', true), sandbox.cfg);
  assert.deepStrictEqual(r.mapa, {});
  assert.deepStrictEqual(r.cisu, {});
  assert.strictEqual(cacheStore['resp_999'], '__VAZIO__');
  assert.strictEqual(cacheStore['cisu_999'], '__VAZIO__');
  const antes = fetchCalls.length;
  const r2 = acao(req('999', true), sandbox.cfg);
  assert.deepStrictEqual(r2.mapa, {});
  assert.deepStrictEqual(r2.cisu, {});
  assert.strictEqual(fetchCalls.length, antes);
});

check('resp já em cache (versão antiga) + detalhes=1 consulta só o que falta da CISU', () => {
  reset();
  cacheStore['resp_100'] = 'DESO';
  conversations['100'] = { _resp: 'DESO', cisu_abertura: '1138A.2026', cisu_fechamento: '1138F.2026' };
  const r = acao(req('100', true), sandbox.cfg);
  assert.strictEqual(r.mapa['100'], 'DESO');
  assert.strictEqual(r.cisu['100'].fechado, true);
  assert.strictEqual(fetchCalls.length, 1);
});

check('erro de rede no lote não quebra e não grava cache', () => {
  reset();
  fetchMode = 'throw';
  const r = acao(req('100', true), sandbox.cfg);
  assert.deepStrictEqual(r.mapa, {});
  assert.deepStrictEqual(r.cisu, {});
  assert.strictEqual(putCalls.length, 0);
});

check('entrada vazia devolve cisu vazio quando detalhes=1', () => {
  reset();
  const r = acao(req('', true), sandbox.cfg);
  assert.deepStrictEqual(r, { encontrado: true, total: 0, mapa: {}, cisu: {} });
  const r2 = acao(req(''), sandbox.cfg);
  assert.deepStrictEqual(r2, { encontrado: true, total: 0, mapa: {} });
});

check('limite de 100 ids e deduplicação', () => {
  reset();
  const ids = [];
  for (let i = 1; i <= 105; i++) ids.push('1' + String(i).padStart(3, '0'));
  const r = acao(req(ids.join(',') + ',1001', true), sandbox.cfg);
  assert.strictEqual(r.total, 100);
  assert.strictEqual(fetchCalls[0].length, 40);
  assert.strictEqual(fetchCalls.length, 3); // 40 + 40 + 20
});

console.log('RESPONSABILIDADES DETALHES: ' + ok + ' grupos ALL PASSED');
