'use strict';

// Relatório mensal / período: quando a base publicada está disponível, o
// Apps Script lê as conversas criadas no período direto do snapshot mantido
// pelo worker no Supabase, sem varrer o Chatwoot (que estourava o tempo no
// relatório de todos os chamados do mês). Sem a base, cai na busca direta.

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.resolve(__dirname, '..');
const codigo = fs.readFileSync(path.join(ROOT, 'Codigo.gs'), 'utf8');

function extractFn(text, name) {
  const re = new RegExp('(?:^|\\n)function ' + name + '\\([\\s\\S]*?\\n\\}');
  const m = text.match(re);
  if (!m) throw new Error('função não encontrada: ' + name);
  return m[0];
}

const nomes = [
  'periodoRelatorio_',
  'periodoConversasDaBase_',
  'periodoInicioDiaMs_',
  'parseData',
  'formataData',
  'idsCancelados',
  'cisuComoCancelado'
];
const src = nomes.map(function (n) { return extractFn(codigo, n); }).join('\n');

function criarSandbox(opcoes) {
  const opt = opcoes || {};
  const estado = {
    buscaPaginas: [],
    warns: [],
    planilha: opt.planilha || {},
    base: opt.base,
    baseChamadas: 0
  };
  const sandbox = {
    console: { warn: function (m) { estado.warns.push(String(m)); }, log: function () {} },
    Utilities: {
      formatDate: function (d) { return new Date(d).toISOString().slice(0, 10); }
    },
    saidaJson: function (obj) { return obj; },
    idsCanceladosPlanilha: function () { return estado.planilha; },
    cisuConversasDiario_: function () {
      estado.baseChamadas++;
      if (opt.baseErro) throw new Error(opt.baseErro);
      return estado.base;
    },
    buscaPaginas: function (base, headers, filtro, ordem, maxPaginas) {
      estado.buscaPaginas.push({ base: base, headers: headers, filtro: filtro, ordem: ordem, maxPaginas: maxPaginas });
      if (opt.buscaErro) return { erro: opt.buscaErro, itens: [], truncado: false };
      return opt.buscaResposta || { itens: [], truncado: false };
    }
  };
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(src, sandbox);
  return { sandbox: sandbox, estado: estado };
}

function plain(x) { return JSON.parse(JSON.stringify(x)); }

function ts(ano, mes, dia, hora, minuto, segundo) {
  return Date.UTC(ano, mes - 1, dia, hora || 0, minuto || 0, segundo || 0) / 1000;
}

function conversa(id, criadoSeg, extra) {
  const ex = extra || {};
  return Object.assign({
    id: id,
    created_at: criadoSeg,
    status: ex.status || 'resolved',
    meta: { assignee: { name: ex.emissor || ('Emissor ' + id) } },
    custom_attributes: Object.assign({
      cisu_abertura: '2026-12-01 08:00 F',
      unidade_operacional: 'ETA Teste'
    }, ex.custom_attributes || {})
  }, ex.conv || {});
}

let ok = 0;
async function grupo(nome, fn) {
  try {
    await fn();
    ok++;
  } catch (e) {
    console.error('FALHOU: ' + nome);
    throw e;
  }
}

(async function main() {
  await grupo('base disponível: filtra no fuso de Sergipe e não consulta o Chatwoot', async function () {
    const dentroInicio = conversa(101, ts(2026, 12, 1, 3, 0, 0), { emissor: 'Ana' }); // 00:00 local de 01/12
    const dentroMeio = conversa(102, ts(2026, 12, 4, 15, 0, 0), { custom_attributes: { cancelado: 'Sim' } });
    const dentroFim = conversa(103, ts(2026, 12, 8, 2, 59, 59)); // 23:59:59 local de 07/12
    const foraAntes = conversa(104, ts(2026, 12, 1, 2, 59, 59)); // 23:59:59 local de 30/11
    const foraDepois = conversa(105, ts(2026, 12, 8, 3, 0, 0)); // 00:00 local de 08/12
    const semCriacao = { id: 106, status: 'open', custom_attributes: {} };
    const semId = { created_at: ts(2026, 12, 2, 12, 0, 0), custom_attributes: {} };
    const s = criarSandbox({ base: { cargaEpoch: Date.UTC(2026, 11, 20), conversas: [foraAntes, dentroInicio, dentroMeio, dentroFim, foraDepois, semCriacao, semId, null] } });
    const r = s.sandbox.periodoRelatorio_(
      { parameter: { data_ini: '2026-12-01', data_fim: '2026-12-07', todos: '1' } },
      { FUSO_HORAS: -3, MAX_PAGINAS: 40 }, 'https://chat.exemplo/conv', { api_access_token: 'x' }, 366
    );

    assert.strictEqual(r.encontrado, true);
    assert.strictEqual(r.fonte, 'base');
    assert.strictEqual(r.truncado, false);
    assert.strictEqual(r.varridos, 3);
    assert.strictEqual(r.total, 3);
    assert.deepStrictEqual(plain(r.lista.map(function (x) { return x.chatwoot_id; })), [101, 102, 103]);
    assert.strictEqual(s.estado.buscaPaginas.length, 0, 'não pode varrer o Chatwoot com a base disponível');
    assert.strictEqual(r.lista[0].nome_emissor, 'Ana');
    assert.strictEqual(r.lista[0].custom_attributes.status_chamado, 'resolved');
    assert.strictEqual(r.lista[0].custom_attributes.situacao_chamado, '');
    assert.strictEqual(r.lista[1].custom_attributes.situacao_chamado, 'CANCELADO');
    assert.strictEqual(r.lista[1].custom_attributes.status_chamado, 'resolved');
    assert.strictEqual(dentroInicio.custom_attributes.situacao_chamado, undefined,
      'o objeto original da conversa não pode ser alterado');
  });

  await grupo('sem todos=1: só CISUs; cancelados manuais e da planilha', async function () {
    const s = criarSandbox({
      planilha: { '103': true },
      base: {
        cargaEpoch: Date.UTC(2026, 11, 20),
        conversas: [
          conversa(101, ts(2026, 12, 2, 12, 0, 0), { custom_attributes: { cisu_abertura: 'AA F', cisu_fechamento: 'AB F' } }),
          conversa(102, ts(2026, 12, 3, 12, 0, 0), { custom_attributes: { cisu_abertura: '', cisu_fechamento: 'AC F' } }),
          conversa(103, ts(2026, 12, 4, 12, 0, 0), { custom_attributes: { cisu_abertura: 'AD F' } }),
          conversa(104, ts(2026, 12, 5, 12, 0, 0), { custom_attributes: { cisu_abertura: '', cisu_fechamento: '' } })
        ]
      }
    });
    const r = s.sandbox.periodoRelatorio_(
      { parameter: { data_ini: '2026-12-01', data_fim: '2026-12-07', cancelados: '#101, 102' } },
      { FUSO_HORAS: -3, MAX_PAGINAS: 40 }, 'base', {}, 366
    );

    assert.strictEqual(r.fonte, 'base');
    assert.strictEqual(r.varridos, 4);
    assert.strictEqual(r.total, 3);
    assert.deepStrictEqual(plain(r.lista.map(function (x) { return x.chatwoot_id; })), [101, 102, 103]);
    assert.deepStrictEqual(plain(r.cancelados_encontrados), ['101', '102']);
    assert.strictEqual(r.lista[0].custom_attributes.situacao_cisu, 'CANCELADO');
    assert.strictEqual(r.lista[0].custom_attributes.cisu_abertura, 'AA C');
    assert.strictEqual(r.lista[0].custom_attributes.cisu_fechamento, 'AB C');
    assert.strictEqual(r.lista[1].custom_attributes.situacao_cisu, 'CANCELADO');
    assert.strictEqual(r.lista[1].custom_attributes.cisu_fechamento, 'AC C');
    assert.strictEqual(r.lista[2].custom_attributes.situacao_cisu, 'CANCELADO');
    assert.strictEqual(r.lista[2].custom_attributes.cisu_abertura, 'AD C');
    assert.strictEqual(r.lista[0].custom_attributes.situacao_chamado, undefined, 'sem todos=1 não marca situação do chamado');
    assert.strictEqual(r.lista[0].custom_attributes.status_chamado, undefined);
  });

  await grupo('sem a base: cai na busca direta no Chatwoot com o mesmo contrato', async function () {
    const deChatwoot = [conversa(201, ts(2026, 12, 2, 12, 0, 0))];
    const s = criarSandbox({ base: null, buscaResposta: { itens: deChatwoot, truncado: true } });
    const r = s.sandbox.periodoRelatorio_(
      { parameter: { data_ini: '2026-12-01', data_fim: '2026-12-07', todos: '1' } },
      { FUSO_HORAS: -3, MAX_PAGINAS: 40 }, 'https://chat.exemplo/conv', { api_access_token: 'tok' }, 366
    );

    assert.strictEqual(r.encontrado, true);
    assert.strictEqual(r.fonte, 'chatwoot');
    assert.strictEqual(r.truncado, true);
    assert.strictEqual(r.varridos, 1);
    assert.strictEqual(r.total, 1);
    assert.strictEqual(s.estado.buscaPaginas.length, 1);
    const chamada = s.estado.buscaPaginas[0];
    assert.strictEqual(chamada.base, 'https://chat.exemplo/conv');
    assert.deepStrictEqual(plain(chamada.headers), { api_access_token: 'tok' });
    assert.strictEqual(chamada.maxPaginas, 40);
    assert.deepStrictEqual(plain(chamada.filtro), [
      { attribute_key: 'created_at', filter_operator: 'is_greater_than', values: ['2026-11-30'], query_operator: 'AND' },
      { attribute_key: 'created_at', filter_operator: 'is_less_than', values: ['2026-12-08'], query_operator: null }
    ]);
  });

  await grupo('erro na leitura da base cai no Chatwoot; erro no Chatwoot é repassado', async function () {
    const s = criarSandbox({
      baseErro: 'Supabase fora do ar',
      buscaResposta: { itens: [conversa(301, ts(2026, 12, 2, 12, 0, 0))], truncado: false }
    });
    const r = s.sandbox.periodoRelatorio_(
      { parameter: { data_ini: '2026-12-01', data_fim: '2026-12-07', todos: '1' } },
      { FUSO_HORAS: -3, MAX_PAGINAS: 40 }, 'base', {}, 366
    );
    assert.strictEqual(r.fonte, 'chatwoot');
    assert.strictEqual(r.total, 1);
    assert.ok(s.estado.warns.some(function (w) { return w.indexOf('Relatório por período sem a base publicada') !== -1; }));

    const s2 = criarSandbox({ base: null, buscaErro: 'Chatwoot respondeu 500' });
    const r2 = s2.sandbox.periodoRelatorio_(
      { parameter: { data_ini: '2026-12-01', data_fim: '2026-12-07' } },
      { FUSO_HORAS: -3, MAX_PAGINAS: 40 }, 'base', {}, 366
    );
    assert.deepStrictEqual(JSON.parse(JSON.stringify(r2)), { encontrado: false, erro: 'Chatwoot respondeu 500' });
  });

  await grupo('sem cisuConversasDiario_ no projeto cai no Chatwoot', async function () {
    const s = criarSandbox({ buscaResposta: { itens: [], truncado: false } });
    delete s.sandbox.cisuConversasDiario_;
    const r = s.sandbox.periodoRelatorio_(
      { parameter: { data_ini: '2026-12-01', data_fim: '2026-12-07' } },
      { FUSO_HORAS: -3, MAX_PAGINAS: 40 }, 'base', {}, 366
    );
    assert.strictEqual(r.encontrado, true);
    assert.strictEqual(r.fonte, 'chatwoot');
    assert.strictEqual(r.total, 0);
    assert.strictEqual(s.estado.buscaPaginas.length, 1);
  });

  await grupo('período vazio na base não consulta o Chatwoot', async function () {
    const s = criarSandbox({ base: { cargaEpoch: 1, conversas: [conversa(401, ts(2026, 11, 20, 12, 0, 0))] } });
    const r = s.sandbox.periodoRelatorio_(
      { parameter: { data_ini: '2026-12-01', data_fim: '2026-12-07', todos: '1' } },
      { FUSO_HORAS: -3, MAX_PAGINAS: 40 }, 'base', {}, 366
    );
    assert.strictEqual(r.encontrado, true);
    assert.strictEqual(r.fonte, 'base');
    assert.strictEqual(r.varridos, 0);
    assert.strictEqual(r.total, 0);
    assert.deepStrictEqual(plain(r.lista), []);
    assert.strictEqual(s.estado.buscaPaginas.length, 0);
  });

  await grupo('período inválido e acima do limite continuam recusados', async function () {
    const s = criarSandbox({ base: { cargaEpoch: 1, conversas: [] } });
    const cfg = { FUSO_HORAS: -3, MAX_PAGINAS: 40 };
    const invalido = s.sandbox.periodoRelatorio_({ parameter: { data_ini: '2026-02-30', data_fim: '2026-03-01' } }, cfg, 'b', {}, 366);
    assert.strictEqual(invalido.encontrado, false);
    assert.strictEqual(invalido.erro, 'Período inválido');

    const invertido = s.sandbox.periodoRelatorio_({ parameter: { data_ini: '2026-12-08', data_fim: '2026-12-01' } }, cfg, 'b', {}, 366);
    assert.strictEqual(invertido.encontrado, false);
    assert.strictEqual(invertido.erro, 'Período inválido');

    const grande = s.sandbox.periodoRelatorio_({ parameter: { data_ini: '2026-01-01', data_fim: '2027-01-02' } }, cfg, 'b', {}, 366);
    assert.strictEqual(grande.encontrado, false);
    assert.strictEqual(grande.erro, 'Período muito grande (máx. 366 dias)');
    assert.strictEqual(s.estado.baseChamadas, 0, 'período inválido não deve ler a base');
    assert.strictEqual(s.estado.buscaPaginas.length, 0, 'período inválido não deve consultar o Chatwoot');
  });

  await grupo('periodoInicioDiaMs_ converte o dia local', async function () {
    const s = criarSandbox({});
    assert.strictEqual(s.sandbox.periodoInicioDiaMs_('2026-12-01', -3), Date.UTC(2026, 11, 1, 3, 0, 0));
    assert.strictEqual(s.sandbox.periodoInicioDiaMs_('2026-12-01', 0), Date.UTC(2026, 11, 1, 0, 0, 0));
    assert.strictEqual(s.sandbox.periodoInicioDiaMs_('2026-12-01', 2), Date.UTC(2026, 10, 30, 22, 0, 0));
    assert.strictEqual(s.sandbox.periodoInicioDiaMs_('01/12/2026', -3), null);
    assert.strictEqual(s.sandbox.periodoInicioDiaMs_('', -3), null);
  });

  await grupo('Codigo.gs: doGet delega o modo período para periodoRelatorio_', async function () {
    assert.ok(/return periodoRelatorio_\(e, cfg, base, headers, LIMITE_DIAS\);/.test(codigo),
      'doGet deve chamar periodoRelatorio_');
    assert.ok(codigo.indexOf('function periodoRelatorio_(') !== -1);
    assert.ok(codigo.indexOf('function periodoConversasDaBase_(') !== -1);
    assert.ok(codigo.indexOf('periodoRelatorio_(e, cfg, base, headers, LIMITE_DIAS)') !== -1);
  });

  console.log('RELATORIO MENSAL BASE: ' + ok + ' grupos ALL PASSED');
})().catch(function (err) {
  console.error(err && err.stack ? err.stack : err);
  process.exit(1);
});
