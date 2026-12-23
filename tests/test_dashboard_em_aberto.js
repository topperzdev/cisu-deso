const path = require('path');
const ROOT = path.resolve(__dirname, '..');
const fs = require('fs');
const vm = require('vm');
const assert = require('assert');

const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');

function extractFn(name) {
  const re = new RegExp('(?:^|\\n)( {8})(?:async )?function ' + name + '\\([\\s\\S]*?\\n\\1\\}');
  const m = html.match(re);
  if (!m) throw new Error('função não encontrada: ' + name);
  return m[0];
}

const fns = [
  'dashChatwootIdNumerico',
  'dashBaseCisu',
  'dashEhRecorrencia',
  'dashCalcularEmAberto',
  'renderDashboard'
].map(extractFn).join('\n');

const sandbox = {
  console,
  dashRegistros: [],
  dashPeriodo: { inicio: '2026-12-01', fim: '2026-12-21' },
  elMap: {},
  document: {
    getElementById: function (id) {
      if (!sandbox.elMap[id]) sandbox.elMap[id] = { id: id, textContent: '', innerHTML: '' };
      return sandbox.elMap[id];
    }
  },
  parseDuracaoHoras: function (texto) {
    const m = /^(\d{1,3}):(\d{2})(?::(\d{2}))?$/.exec(String(texto || '').trim());
    if (!m) return 0;
    return Number(m[1]) + Number(m[2]) / 60 + Number(m[3] || 0) / 3600;
  },
  formatarHorasDashboard: function (h) { return (Math.round(h * 10) / 10) + 'h'; },
  dashNormalizarResp: function (valor) {
    const s = String(valor == null ? '' : valor).trim().toUpperCase();
    if (!s) return 'NÃO INFORMADA';
    if (s === 'IGUA') return 'IGUÁ';
    return s;
  },
  formatDate: function (v) {
    const s = String(v || '').trim();
    const p = s.split('-');
    return p.length === 3 ? p[2] + '/' + p[1] + '/' + p[0] : s;
  },
  repEsc: function (v) {
    return String(v == null ? '' : v)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }
};

vm.createContext(sandbox);
vm.runInContext(fns + '\n;globalThis.__dashBaseCisu = dashBaseCisu; globalThis.__dashCalcularEmAberto = dashCalcularEmAberto; globalThis.__renderDashboard = renderDashboard; globalThis.__dashChatwootIdNumerico = dashChatwootIdNumerico;', sandbox);

const base = sandbox.__dashBaseCisu;
const calc = sandbox.__dashCalcularEmAberto;
const render = sandbox.__renderDashboard;
const idNum = sandbox.__dashChatwootIdNumerico;

const plain = a => JSON.parse(JSON.stringify(a));
let ok = 0;
function check(name, fn) { fn(); ok++; }

check('dashChatwootIdNumerico', () => {
  assert.strictEqual(idNum('12345'), '12345');
  assert.strictEqual(idNum('#12.345-6'), '123456');
  assert.strictEqual(idNum(''), '');
  assert.strictEqual(idNum(null), '');
});

check('dashBaseCisu', () => {
  assert.strictEqual(base('641A-2026'), '641-2026');
  assert.strictEqual(base('641F-2026'), '641-2026');
  assert.strictEqual(base('641C-2026'), '641-2026');
  assert.strictEqual(base('641-2026'), '641-2026');
  assert.strictEqual(base('1138F.2026'), '1138.2026');
  assert.strictEqual(base('1138A.2026'), '1138.2026');
  assert.strictEqual(base('1138C.2026'), '1138.2026');
  assert.strictEqual(base('1536.2026'), '1536.2026');
  assert.strictEqual(base('123A/456-2026'), '123/456-2026');
  assert.strictEqual(base('  cisu com cisu 641.2026a '), '641.2026');
  assert.strictEqual(base('641.2026F'), '641.2026');
  assert.strictEqual(base(''), '');
  assert.strictEqual(base(null), '');
});

check('calcular: abertura sem fechamento fica em aberto', () => {
  const regs = [
    { id: 1, estagio: 'INICIAL', chatwoot_id: '100', registro_cco: '101A-2026', data_emissao: '2026-12-05' }
  ];
  const out = plain(calc(regs, regs));
  assert.strictEqual(out.length, 1);
  assert.strictEqual(out[0].registro_cco, '101A-2026');
});

check('calcular: FINAL mesmo chatwoot_id fecha (inclusive se fechamento fora do período)', () => {
  const ini = { id: 1, estagio: 'INICIAL', chatwoot_id: '100', registro_cco: '101A-2026', data_emissao: '2026-12-05' };
  const fimFora = { id: 2, estagio: 'FINAL', chatwoot_id: '100', registro_cco: '999F-2026', data_emissao: '2026-12-25' };
  const todos = [ini, fimFora];
  const filtrados = [ini]; // fim fora do período
  assert.strictEqual(plain(calc(todos, filtrados)).length, 0);
});

check('calcular: FINAL mesma base CISU fecha mesmo com chatwoot_id diferente', () => {
  const ini = { id: 1, estagio: 'INICIAL', chatwoot_id: '100', registro_cco: '101A-2026', data_emissao: '2026-12-05' };
  const fim = { id: 2, estagio: 'FINAL', chatwoot_id: '999', registro_cco: '101F-2026', data_emissao: '2026-12-06' };
  assert.strictEqual(plain(calc([ini, fim], [ini, fim])).length, 0);
});

check('calcular: CANCELADO encerra por id ou por base', () => {
  const ini1 = { id: 1, estagio: 'INICIAL', chatwoot_id: '100', registro_cco: '101A-2026', data_emissao: '2026-12-05' };
  const canc1 = { id: 2, estagio: 'CANCELADO', chatwoot_id: '100', registro_cco: '555C-2026', data_emissao: '2026-12-05' };
  assert.strictEqual(plain(calc([ini1, canc1], [ini1, canc1])).length, 0);

  const ini2 = { id: 3, estagio: 'INICIAL', chatwoot_id: '200', registro_cco: '202A-2026', data_emissao: '2026-12-07' };
  const canc2 = { id: 4, estagio: 'CANCELADO', chatwoot_id: '999', registro_cco: '202C-2026', data_emissao: '2026-12-07' };
  assert.strictEqual(plain(calc([ini2, canc2], [ini2, canc2])).length, 0);
});

check('calcular: fechamento de outra CISU não encerra; só filtra INICIAL; período restringe aberturas', () => {
  const registros = [
    { id: 1, estagio: 'INICIAL', chatwoot_id: '100', registro_cco: '101A-2026', data_emissao: '2026-12-10' },
    { id: 2, estagio: 'FINAL', chatwoot_id: '200', registro_cco: '202F-2026', data_emissao: '2026-12-11' },
    { id: 3, estagio: 'INICIAL', chatwoot_id: '300', registro_cco: '301A-2026', data_emissao: '2026-11-30' },
    { id: 4, estagio: 'inicial', chatwoot_id: '400', registro_cco: '401A-2026', data_emissao: ' 2026-12-02 ' },
    { id: 5, estagio: 'FINAL', chatwoot_id: '500', registro_cco: '501F-2026', data_emissao: '2026-12-12' }
  ];
  const filtrados = registros.filter(d => {
    const dt = String(d.data_emissao || '').trim().slice(0, 10);
    return dt >= '2026-12-01' && dt <= '2026-12-21';
  });
  const out = plain(calc(registros, filtrados));
  assert.deepStrictEqual(out.map(d => d.id), [4, 1]); // ordenado por data (04 depois 10)
  assert.deepStrictEqual(out.map(d => d.estagio), ['inicial', 'INICIAL']);
});

check('calcular: ordenação por data asc e id asc', () => {
  const regs = [
    { id: 30, estagio: 'INICIAL', chatwoot_id: '30', registro_cco: '30A-2026', data_emissao: '2026-12-10T08:00' },
    { id: 10, estagio: 'INICIAL', chatwoot_id: '10', registro_cco: '10A-2026', data_emissao: '2026-12-02' },
    { id: 20, estagio: 'INICIAL', chatwoot_id: '20', registro_cco: '20A-2026', data_emissao: '2026-12-10' }
  ];
  const out = plain(calc(regs, regs));
  assert.deepStrictEqual(out.map(d => d.id), [10, 20, 30]);
});

check('recorrência (e-mail) fica fora da lista e da contagem de Em aberto', () => {
  const regs = [
    { id: 1, estagio: 'INICIAL', chatwoot_id: '#RECORRÊNCIA (E-MAIL)', registro_cco: '1536.2026', data_emissao: '2026-12-01' },
    { id: 2, estagio: 'INICIAL', chatwoot_id: 'RECORRÊNCIA (E-MAIL)', registro_cco: '1537.2026', data_emissao: '2026-12-02' },
    { id: 3, estagio: 'INICIAL', chatwoot_id: '900', is_recorrencia: 'true', registro_cco: '1538.2026', data_emissao: '2026-12-03' },
    { id: 4, estagio: 'INICIAL', chatwoot_id: '901', registro_cco: '1539.2026', data_emissao: '2026-12-04' }
  ];
  const out = plain(calc(regs, regs));
  assert.deepStrictEqual(out.map(d => d.id), [4]);
});

check('renderDashboard: recorriência fora do card e da tabela', () => {
  sandbox.dashPeriodo = { inicio: '2026-12-01', fim: '2026-12-21' };
  sandbox.dashRegistros = [
    { id: 1, estagio: 'INICIAL', chatwoot_id: '#RECORRÊNCIA (E-MAIL)', registro_cco: '1536.2026', data_emissao: '2026-12-01', duracao: '' },
    { id: 2, estagio: 'INICIAL', chatwoot_id: '200', registro_cco: '201A-2026', data_emissao: '2026-12-02', duracao: '' }
  ];
  sandbox.elMap = {};
  render();
  const el = id => sandbox.elMap[id];
  assert.strictEqual(String(el('dash-kpi-em-aberto').textContent), '1');
  const corpo = el('dashEmAbertoCorpo').innerHTML;
  assert.ok(corpo.includes('201A-2026'));
  assert.ok(!corpo.includes('1536.2026'));
});

check('renderDashboard: KPIs, resumo e lista com escape', () => {
  sandbox.dashPeriodo = { inicio: '2026-12-01', fim: '2026-12-21' };
  sandbox.dashRegistros = [
    { id: 1, estagio: 'INICIAL', chatwoot_id: '100', registro_cco: '101A-2026', data_emissao: '2026-12-10', tipo_intermitencia: 'Não Programada', sistema_upstream: 'IGUA', cidade: 'Aracaju', nome_emissor: 'Ana', responsabilidade_operacional: 'IGUA', duracao: '01:00:00' },
    { id: 2, estagio: 'INICIAL', chatwoot_id: '200', registro_cco: '202A-2026', data_emissao: '2026-12-03', tipo_intermitencia: 'Programada', sistema_upstream: 'DESO', cidade: 'Barra', nome_emissor: '<b>Bia</b>', responsabilidade_operacional: 'DESO', duracao: '00:30:00' },
    { id: 3, estagio: 'FINAL', chatwoot_id: '100', registro_cco: '101F-2026', data_emissao: '2026-12-11', tipo_intermitencia: 'Não Programada', sistema_upstream: 'IGUA', cidade: 'Aracaju', nome_emissor: 'Ana', responsabilidade_operacional: 'IGUA', duracao: '02:00:00' },
    { id: 4, estagio: 'CANCELADO', chatwoot_id: '400', registro_cco: '400C-2026', data_emissao: '2026-12-12', tipo_intermitencia: 'Programada', sistema_upstream: 'DESO', cidade: 'Barra', nome_emissor: 'Caio', responsabilidade_operacional: 'DESO', duracao: '' }
  ];
  sandbox.elMap = {};
  render();
  const el = id => sandbox.elMap[id];
  assert.strictEqual(String(el('dash-kpi-total').textContent), '4');
  assert.strictEqual(String(el('dash-kpi-inicial').textContent), '2');
  assert.strictEqual(String(el('dash-kpi-final').textContent), '1');
  assert.strictEqual(String(el('dash-kpi-cancelado').textContent), '1');
  assert.strictEqual(String(el('dash-kpi-em-aberto').textContent), '1');
  assert.strictEqual(el('dashEmAbertoResumo').textContent, '1 CISU em aberto');
  const corpo = el('dashEmAbertoCorpo').innerHTML;
  assert.ok(corpo.includes('202A-2026'), 'CISU aberto presente');
  assert.ok(!corpo.includes('101A-2026'), 'CISU fechado não aparece');
  assert.ok(corpo.includes('#200'), 'chamado do aberto');
  assert.ok(corpo.includes('&lt;b&gt;Bia&lt;/b&gt;') && !corpo.includes('<b>Bia</b>'), 'escape aplicado no nome');
  assert.ok(corpo.includes('03/12/2026'), 'data formatada');
  assert.ok(corpo.includes('DESO') && corpo.includes('Programada'));
});

check('renderDashboard: sem abertos mostra mensagem e zero', () => {
  sandbox.dashRegistros = [
    { id: 1, estagio: 'INICIAL', chatwoot_id: '100', registro_cco: '101A-2026', data_emissao: '2026-12-10', duracao: '01:00:00' },
    { id: 2, estagio: 'FINAL', chatwoot_id: '100', registro_cco: '101F-2026', data_emissao: '2026-12-11', duracao: '01:00:00' }
  ];
  sandbox.elMap = {};
  render();
  const el = id => sandbox.elMap[id];
  assert.strictEqual(String(el('dash-kpi-em-aberto').textContent), '0');
  assert.strictEqual(el('dashEmAbertoResumo').textContent, '0 CISUs em aberto');
  assert.ok(el('dashEmAbertoCorpo').innerHTML.includes('Nenhuma CISU em aberto no período selecionado.'));
});

check('renderDashboard: período vazio e ESCOPO só filtra aberturas do período', () => {
  sandbox.dashPeriodo = { inicio: '2026-12-01', fim: '2026-12-05' };
  sandbox.dashRegistros = [
    { id: 1, estagio: 'INICIAL', chatwoot_id: '100', registro_cco: '101A-2026', data_emissao: '2026-12-10', duracao: '01:00:00' },
    { id: 2, estagio: 'INICIAL', chatwoot_id: '200', registro_cco: '201A-2026', data_emissao: '2026-12-02', duracao: '01:00:00' }
  ];
  sandbox.elMap = {};
  render();
  const el = id => sandbox.elMap[id];
  assert.strictEqual(String(el('dash-kpi-em-aberto').textContent), '1');
  assert.ok(el('dashEmAbertoCorpo').innerHTML.includes('201A-2026'));
  assert.ok(!el('dashEmAbertoCorpo').innerHTML.includes('101A-2026'));
});

check('calcular: fechamento/cancelamento detectado no Chatwoot encerra a CISU', () => {
  const regs = [
    { id: 1, estagio: 'INICIAL', chatwoot_id: '100', registro_cco: '101A-2026', data_emissao: '2026-12-05', _cisuChatwoot: { fechado: true, cancelado: false } },
    { id: 2, estagio: 'INICIAL', chatwoot_id: '200', registro_cco: '201A-2026', data_emissao: '2026-12-06', _cisuChatwoot: { fechado: false, cancelado: true } },
    { id: 3, estagio: 'INICIAL', chatwoot_id: '300', registro_cco: '301A-2026', data_emissao: '2026-12-07', _cisuChatwoot: { fechado: false, cancelado: false } },
    { id: 4, estagio: 'INICIAL', chatwoot_id: '400', registro_cco: '401A-2026', data_emissao: '2026-12-08' },
    { id: 5, estagio: 'INICIAL', chatwoot_id: '500', registro_cco: '501A-2026', data_emissao: '2026-12-09', _cisuChatwoot: { fechado: false, cancelado: false, status: 'resolved', resolvido: true } },
    { id: 6, estagio: 'INICIAL', chatwoot_id: '600', registro_cco: '601A-2026', data_emissao: '2026-12-09', _cisuChatwoot: { fechado: false, cancelado: false, status: 'resolved' } }
  ];
  const out = plain(calc(regs, regs));
  assert.deepStrictEqual(out.map(d => d.id), [3, 4]);
});

check('renderDashboard: CISU fechada ou resolvida só no Chatwoot sai do card e da lista', () => {
  sandbox.dashPeriodo = { inicio: '2026-12-01', fim: '2026-12-21' };
  sandbox.dashRegistros = [
    { id: 1, estagio: 'INICIAL', chatwoot_id: '100', registro_cco: '101A-2026', data_emissao: '2026-12-10', duracao: '', _cisuChatwoot: { fechado: true, cancelado: false } },
    { id: 2, estagio: 'INICIAL', chatwoot_id: '200', registro_cco: '201A-2026', data_emissao: '2026-12-11', duracao: '', _cisuChatwoot: { fechado: false, cancelado: false } },
    { id: 3, estagio: 'INICIAL', chatwoot_id: '300', registro_cco: '301A-2026', data_emissao: '2026-12-12', duracao: '', _cisuChatwoot: { fechado: false, cancelado: false, status: 'resolved', resolvido: true } }
  ];
  sandbox.elMap = {};
  render();
  const el = id => sandbox.elMap[id];
  assert.strictEqual(String(el('dash-kpi-em-aberto').textContent), '1');
  const corpo = el('dashEmAbertoCorpo').innerHTML;
  assert.ok(corpo.includes('201A-2026'));
  assert.ok(!corpo.includes('101A-2026'));
  assert.ok(!corpo.includes('301A-2026'));
});

console.log('DASHBOARD EM ABERTO: ' + ok + ' grupos ALL PASSED');
