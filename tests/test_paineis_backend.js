'use strict';

// Teste do backend da aba "Painéis" (Paineis.gs + rota no Codigo.gs).
// Carrega o Paineis.gs em vm com mocks de relOk/relErro/padraoApi_/Utilities.

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.resolve(__dirname, '..');
const paineisSrc = fs.readFileSync(path.join(ROOT, 'Paineis.gs'), 'utf8');
const codigoSrc = fs.readFileSync(path.join(ROOT, 'Codigo.gs'), 'utf8');

const HOJE = '2026-12-28';
let apiCalls = [];
let formatCalls = [];
let apiHandler = null;

function rpcPayload() {
  return {
    meta: { inicio: '2026-01-01', fim: '2026-12-31', gerado_em: '2026-12-28T12:00:00Z' },
    cisu_abertura: [{ mes: '2026-01', total: 3 }],
    cisu_fechamento: [{ mes: '2026-01', total: 2 }],
    responsabilidade: [{ nome: 'IGUÁ', total: 1 }],
    dmp: [{ mes: '2026-01', total: 1 }],
    dmp_gerencia: [{ gerencia: 'GRCO', total: 1 }],
    ocorrencias_abertas: [{ total: 4 }],
    em_execucao: [{ total: 1 }],
    soma_nao_programadas: [{ total: 5 }],
    soma_nao_programadas_criacao: [{ total: 6 }]
  };
}

apiHandler = function () { return rpcPayload(); };

const sandbox = {
  console: console,
  relOk: function (obj) {
    var saida = obj || {};
    saida.encontrado = true;
    return saida;
  },
  relErro: function (err) {
    return {
      encontrado: false,
      erro: (err && err.message) ? err.message : String(err)
    };
  },
  padraoApi_: function (rota, metodo, corpo) {
    apiCalls.push({
      rota: rota,
      metodo: metodo,
      corpo: corpo === undefined ? undefined : JSON.parse(JSON.stringify(corpo))
    });
    return apiHandler(rota, metodo, corpo);
  },
  Utilities: {
    formatDate: function (data, tz, fmt) {
      formatCalls.push({ tz: tz, fmt: fmt });
      if (fmt === 'yyyy-MM-dd') return HOJE;
      if (fmt === 'yyyy') return HOJE.slice(0, 4);
      return '';
    }
  }
};

vm.createContext(sandbox);
vm.runInContext(paineisSrc, sandbox, { filename: 'Paineis.gs' });

const plain = x => JSON.parse(JSON.stringify(x));
let ok = 0;
function check(name, fn) {
  try {
    apiCalls = [];
    formatCalls = [];
    apiHandler = function () { return rpcPayload(); };
    fn();
    ok++;
  } catch (e) {
    console.error('FALHOU: ' + name);
    throw e;
  }
}

check('período explícito válido repassa a RPC e devolve os campos', function () {
  const out = sandbox.acaoPaineis({ parameter: { inicio: '2026-01-01', fim: '2026-12-31' } });
  assert.strictEqual(apiCalls.length, 1);
  assert.strictEqual(apiCalls[0].rota, 'rpc/cisu_paineis');
  assert.strictEqual(apiCalls[0].metodo, 'post');
  assert.deepStrictEqual(apiCalls[0].corpo, { p_inicio: '2026-01-01', p_fim: '2026-12-31' });
  assert.strictEqual(out.encontrado, true);
  const dados = plain(out);
  assert.deepStrictEqual(dados, Object.assign({ encontrado: true }, rpcPayload()));
});

check('datas ausentes usam 1º de janeiro do ano corrente até hoje em America/Maceio', function () {
  const out = sandbox.acaoPaineis({ parameter: {} });
  assert.strictEqual(out.encontrado, true);
  assert.strictEqual(apiCalls.length, 1);
  assert.deepStrictEqual(apiCalls[0].corpo, { p_inicio: '2026-01-01', p_fim: HOJE });
  assert.ok(formatCalls.length >= 1);
  assert.strictEqual(formatCalls[0].tz, 'America/Maceio');
  assert.strictEqual(formatCalls[0].fmt, 'yyyy-MM-dd');
});

check('evento nulo também usa o período padrão', function () {
  const out = sandbox.acaoPaineis(null);
  assert.strictEqual(out.encontrado, true);
  assert.strictEqual(apiCalls.length, 1);
  assert.deepStrictEqual(apiCalls[0].corpo, { p_inicio: '2026-01-01', p_fim: HOJE });
});

check('somente início preenche o fim com hoje', function () {
  const out = sandbox.acaoPaineis({ parameter: { inicio: '2026-03-01', fim: '' } });
  assert.strictEqual(out.encontrado, true);
  assert.strictEqual(apiCalls.length, 1);
  assert.deepStrictEqual(apiCalls[0].corpo, { p_inicio: '2026-03-01', p_fim: HOJE });
});

check('somente fim preenche o início com 1º de janeiro do ano do fim', function () {
  const out = sandbox.acaoPaineis({ parameter: { inicio: '   ', fim: '2025-08-15' } });
  assert.strictEqual(out.encontrado, true);
  assert.strictEqual(apiCalls.length, 1);
  assert.deepStrictEqual(apiCalls[0].corpo, { p_inicio: '2025-01-01', p_fim: '2025-08-15' });
});

check('data com formato inválido retorna erro sem chamar a RPC', function () {
  const out = sandbox.acaoPaineis({ parameter: { inicio: '01/01/2026', fim: '2026-12-31' } });
  assert.strictEqual(out.encontrado, false);
  assert.ok(/Data inicial inválida/i.test(out.erro), out.erro);
  assert.strictEqual(apiCalls.length, 0);
});

check('data final com formato inválido retorna erro sem chamar a RPC', function () {
  const out = sandbox.acaoPaineis({ parameter: { inicio: '2026-01-01', fim: '2026-1-31' } });
  assert.strictEqual(out.encontrado, false);
  assert.ok(/Data final inválida/i.test(out.erro), out.erro);
  assert.strictEqual(apiCalls.length, 0);
});

check('data inexistente (2026-02-31) é recusada sem chamar a RPC', function () {
  const out = sandbox.acaoPaineis({ parameter: { inicio: '2026-02-31', fim: '2026-03-31' } });
  assert.strictEqual(out.encontrado, false);
  assert.ok(/Data inicial inválida/i.test(out.erro), out.erro);
  assert.strictEqual(apiCalls.length, 0);
});

check('data final inexistente (2025-02-29) é recusada sem chamar a RPC', function () {
  const out = sandbox.acaoPaineis({ parameter: { inicio: '2025-01-01', fim: '2025-02-29' } });
  assert.strictEqual(out.encontrado, false);
  assert.ok(/Data final inválida/i.test(out.erro), out.erro);
  assert.strictEqual(apiCalls.length, 0);
});

check('ano 0000 é recusado (Postgres não aceita ano zero) sem chamar a RPC', function () {
  const outInicio = sandbox.acaoPaineis({ parameter: { inicio: '0000-01-01', fim: '2026-12-31' } });
  assert.strictEqual(outInicio.encontrado, false);
  assert.ok(/Data inicial inválida/i.test(outInicio.erro), outInicio.erro);
  assert.strictEqual(apiCalls.length, 0);

  const outFim = sandbox.acaoPaineis({ parameter: { inicio: '2026-01-01', fim: '0000-01-01' } });
  assert.strictEqual(outFim.encontrado, false);
  assert.ok(/Data final inválida/i.test(outFim.erro), outFim.erro);
  assert.strictEqual(apiCalls.length, 0);
});

check('29/02 de ano bissexto é aceito', function () {
  const out = sandbox.acaoPaineis({ parameter: { inicio: '2024-02-29', fim: '2024-03-01' } });
  assert.strictEqual(out.encontrado, true);
  assert.strictEqual(apiCalls.length, 1);
});

check('período invertido retorna erro sem chamar a RPC', function () {
  const out = sandbox.acaoPaineis({ parameter: { inicio: '2026-12-31', fim: '2026-01-01' } });
  assert.strictEqual(out.encontrado, false);
  assert.ok(/Período inválido/i.test(out.erro), out.erro);
  assert.strictEqual(apiCalls.length, 0);
});

check('período com mais de 366 dias é recusado sem chamar a RPC', function () {
  const out = sandbox.acaoPaineis({ parameter: { inicio: '2024-01-01', fim: '2025-01-02' } });
  assert.strictEqual(out.encontrado, false);
  assert.ok(/Período muito grande/i.test(out.erro), out.erro);
  assert.strictEqual(apiCalls.length, 0);
});

check('diferença de exatamente 366 dias é aceita', function () {
  const out = sandbox.acaoPaineis({ parameter: { inicio: '2024-01-01', fim: '2025-01-01' } });
  assert.strictEqual(out.encontrado, true);
  assert.strictEqual(apiCalls.length, 1);
  assert.deepStrictEqual(apiCalls[0].corpo, { p_inicio: '2024-01-01', p_fim: '2025-01-01' });
});

check('início inválido sozinho é recusado sem chamar a RPC', function () {
  const out = sandbox.acaoPaineis({ parameter: { inicio: '2026-02-31' } });
  assert.strictEqual(out.encontrado, false);
  assert.strictEqual(apiCalls.length, 0);
});

check('fim inválido sozinho é recusado sem chamar a RPC', function () {
  const out = sandbox.acaoPaineis({ parameter: { fim: '2026-13-01' } });
  assert.strictEqual(out.encontrado, false);
  assert.strictEqual(apiCalls.length, 0);
});

check('erro lançado pela RPC vira encontrado:false com mensagem', function () {
  apiHandler = function () { throw new Error('Falha no Supabase (HTTP 400: função cisu_paineis inexistente).'); };
  const out = sandbox.acaoPaineis({ parameter: { inicio: '2026-01-01', fim: '2026-01-31' } });
  assert.strictEqual(out.encontrado, false);
  assert.ok(/Falha no Supabase/.test(out.erro), out.erro);
  assert.ok(/cisu_paineis/.test(out.erro), out.erro);
  assert.strictEqual(apiCalls.length, 1);
});

check('retorno em array de um item é desembrulhado', function () {
  apiHandler = function () { return [rpcPayload()]; };
  const out = sandbox.acaoPaineis({ parameter: { inicio: '2026-01-01', fim: '2026-01-31' } });
  assert.strictEqual(out.encontrado, true);
  assert.strictEqual(Array.isArray(out), false);
  const dados = plain(out);
  assert.deepStrictEqual(dados, Object.assign({ encontrado: true }, rpcPayload()));
});

check('retorno vazio (array vazio, nulo ou indefinido) vira erro claro', function () {
  const casos = [[], null, undefined, ''];
  casos.forEach(function (valor) {
    apiCalls = [];
    apiHandler = function () { return valor; };
    const out = sandbox.acaoPaineis({ parameter: { inicio: '2026-01-01', fim: '2026-01-31' } });
    assert.strictEqual(out.encontrado, false, 'valor: ' + JSON.stringify(valor));
    assert.ok(/não retornou dados/i.test(out.erro), out.erro);
    assert.strictEqual(apiCalls.length, 1);
  });
});

check('Codigo.gs registra a rota paineis chamando acaoPaineis', function () {
  assert.ok(/acaoRel\s*===\s*["']paineis["']\s*\)\s*return\s+saidaJson\(\s*acaoPaineis\(\s*e\s*\)\s*\)\s*;/.test(codigoSrc),
    'rota acao=paineis -> saidaJson(acaoPaineis(e)) ausente no doGet');
  assert.ok(codigoSrc.indexOf('function acaoPaineis') === -1, 'acaoPaineis deve ficar em Paineis.gs');
  const posPaineis = codigoSrc.indexOf('acaoRel === "paineis"');
  const posApiToken = codigoSrc.indexOf('if (!cfg.API_TOKEN)', posPaineis);
  assert.ok(posPaineis > 0, 'rota paineis ausente');
  assert.ok(posApiToken === -1 || posPaineis < posApiToken,
    'rota paineis deve ficar junto das ações do dashboard, antes da exigência de API_TOKEN do Chatwoot');
});

console.log('PAINEIS BACKEND: ' + ok + ' verificações ALL PASSED');
