const path = require('path');
const ROOT = path.resolve(__dirname, '..');
const fs = require('fs');
const vm = require('vm');
const assert = require('assert');

const htmlPath = path.join(ROOT, 'index.html');
const html = fs.readFileSync(htmlPath, 'utf8');
const plain = x => JSON.parse(JSON.stringify(x));

function countExact(needle) {
  let n = 0, i = 0;
  while ((i = html.indexOf(needle, i)) >= 0) { n++; i += needle.length; }
  return n;
}
assert.strictEqual(countExact('id="dmpReportCharts"'), 1, 'id dmpReportCharts único');
assert.strictEqual(countExact('id="dmpChartEvolucao"'), 1, 'id dmpChartEvolucao único');
assert.strictEqual(countExact('id="dmpChartVolume"'), 0, 'sem canvas de volume');

// Extrai bloco JS das funções de gráfico
const startMarker = '        let dmpChartEvolucaoInstance = null;';
const endMarker = '        function repResultadoParaLinhas(prefixo) {';
const s = html.indexOf(startMarker);
const e = html.indexOf(endMarker, s);
assert.ok(s > 0 && e > s, 'bloco JS encontrado');
const src = html.slice(s, e);

function makeClassList() {
  const set = new Set();
  return { add: c => set.add(c), remove: c => set.delete(c), contains: c => set.has(c), _set: set };
}

const statusCalls = [];
const els = {};
els['dmpReportCharts'] = (() => {
  const el = { classList: makeClassList(), innerHTML: '', _cards: [] };
  Object.defineProperty(el, 'innerHTML', {
    get() { return this._cards.map(c => c._innerHTML || '').join(''); },
    set(v) { if (v === '') this._cards = []; }
  });
  el.appendChild = c => el._cards.push(c);
  return el;
})();
els['dmpDateStart'] = { value: '2026-10-01' };
els['dmpDateEnd'] = { value: '2026-12-31' };
els['dmpReportResult'] = { classList: makeClassList() };
els['dmpReportResult'].classList.add('hidden');
els['dmpReportTitle'] = { textContent: '' };
els['dmpReportMeta'] = { textContent: '' };
els['dmpReportBlocks'] = { innerHTML: '' };

function makeCard() {
  const card = { className: '', _innerHTML: '', children: [], classList: makeClassList() };
  Object.defineProperty(card, 'innerHTML', {
    get() { return this._innerHTML; },
    set(v) { this._innerHTML = v; }
  });
  card.querySelector = sel => {
    if (sel === '#dmpChartEvolucao' && /id="dmpChartEvolucao"/.test(card._innerHTML)) {
      return { getContext: () => ({ mock: true }) };
    }
    return null;
  };
  card.appendChild = child => card.children.push(child);
  return card;
}

const documentMock = { getElementById: id => els[id] || null, createElement: () => makeCard() };

const ChartMock = function (ctx, config) {
  this.ctx = ctx;
  this.config = config;
  this.destroyed = false;
  ChartMock.instances.push(this);
};
ChartMock.instances = [];
ChartMock.destroyedCount = 0;
ChartMock.prototype.destroy = function () {
  if (this.destroyed) throw new Error('destroy chamado duas vezes');
  this.destroyed = true;
  ChartMock.destroyedCount++;
};

let nextResponse = null;
let lastGet = null;

const ctx = {
  document: documentMock,
  Chart: ChartMock,
  REP_STATE: { resultados: { dmp: null } },
  console: { warn: (...a) => { ctx.warnings.push(a); }, log: () => {} },
  warnings: [],
  repGet: async (acao, params) => { lastGet = { acao, params }; return JSON.parse(JSON.stringify(nextResponse)); },
  repMetaTexto: m => (m ? 'meta:' + m : ''),
  repHtmlBloco: b => '<section data-titulo="' + b.titulo + '">' + (b.linhas || []).map(l => JSON.stringify(l)).join('') + '</section>',
  repContarLinhas: d => (d.blocos || []).reduce((n, b) => n + (b.linhas || []).length, 0),
  repStatus: (...a) => statusCalls.push(['repStatus', ...a]),
  repStatusOcupado: (...a) => statusCalls.push(['repStatusOcupado', ...a]),
  repStatusParar: (...a) => statusCalls.push(['repStatusParar', ...a])
};
vm.createContext(ctx);
vm.runInContext(src, ctx);
assert.strictEqual(typeof ctx.repDmpDefinirTipoGrafico, 'function', 'função global de troca de tipo disponível');

const blocoDmp = {
  titulo: 'DMP por mês (horas)',
  colunas: [
    { campo: 'linha', rotulo: 'Regional', tipo: 'texto' },
    { campo: 'm202611', rotulo: 'nov/26', tipo: 'texto' },
    { campo: 'm202612', rotulo: 'dez/26', tipo: 'texto' },
    { campo: 'total', rotulo: 'Período', tipo: 'texto' }
  ],
  linhas: [
    { linha: 'GERAL', m202611: '04:00 h', m202612: '03:30 h', total: '03:45 h' },
    { linha: 'GRCO', m202611: '04:00 h', m202612: '—', total: '04:00 h' },
    { linha: 'GRSU', m202611: '—', m202612: '07:00 h', total: '07:00 h' },
    { linha: 'OUTRAS REGIONAIS', m202611: '—', m202612: '00:00 h', total: '00:00 h' }
  ],
  total: 4
};
const blocoQd = {
  titulo: 'QD002 por mês (quantidade)',
  colunas: blocoDmp.colunas,
  linhas: [
    { linha: 'GERAL', m202611: '10', m202612: '12', total: '22' },
    { linha: 'GRCO', m202611: '4', m202612: '5', total: '9' }
  ],
  total: 2
};

(async () => {
  // A1: backend antigo (2 blocos) -> QD002 descartado; gráfico de DMP em linha (padrão)
  nextResponse = {
    titulo: 'DMP Evolução',
    meta: 'DMP = QD003 / QD002 — horas por chamado enquadrado',
    blocos: [blocoDmp, blocoQd]
  };
  await ctx.repExecutarDmpEvolucao();

  assert.deepStrictEqual(plain(lastGet), { acao: 'executar_relatorio', params: { id: 'dmp_evolucao', inicio: '2026-10-01', fim: '2026-12-31' } });
  const dmpData = ctx.REP_STATE.resultados.dmp;
  assert.strictEqual(dmpData.blocos.length, 1);
  assert.strictEqual(dmpData.blocos[0].titulo, 'DMP por mês (horas)');
  assert.strictEqual(/QD002/.test(els['dmpReportBlocks'].innerHTML), false, 'QD002 fora da tabela');
  assert.strictEqual(els['dmpReportBlocks'].innerHTML.includes('DMP por mês (horas)'), true);
  assert.strictEqual(els['dmpReportResult'].classList.contains('hidden'), false);
  assert.strictEqual(els['dmpReportTitle'].textContent, 'DMP Evolução');
  assert.strictEqual(els['dmpReportMeta'].textContent, 'meta:DMP = QD003 / QD002 — horas por chamado enquadrado');
  assert.strictEqual(els['dmpReportCharts'].classList.contains('hidden'), false);
  assert.strictEqual(els['dmpReportCharts']._cards.length, 1);

  let cardHtml = els['dmpReportCharts']._cards[0].innerHTML;
  assert.ok(/id="dmpChartEvolucao"/.test(cardHtml));
  assert.ok(/id="dmpChartTipoLine"[^>]*aria-pressed="true"/.test(cardHtml), 'botão Linha ativo por padrão');
  assert.ok(/id="dmpChartTipoBar"[^>]*aria-pressed="false"/.test(cardHtml), 'botão Barras inativo por padrão');
  assert.ok(cardHtml.includes('aria-label="Tipo de gráfico do DMP"'));
  assert.ok(cardHtml.includes('aria-label="Gráfico de linhas da evolução mensal do DMP em horas por chamado, por regional."'));
  assert.ok(cardHtml.includes("onclick=\"repDmpDefinirTipoGrafico('line')\""));
  assert.ok(cardHtml.includes("onclick=\"repDmpDefinirTipoGrafico('bar')\""));

  assert.strictEqual(ChartMock.instances.length, 1);
  const inst = ChartMock.instances[0];
  const conf = inst.config;
  assert.strictEqual(conf.type, 'line');
  assert.deepStrictEqual(plain(conf.data.labels), ['nov/26', 'dez/26']);
  assert.deepStrictEqual(plain(conf.data.datasets.map(d => d.label)), ['GERAL', 'GRCO', 'GRSU', 'OUTRAS REGIONAIS']);
  assert.deepStrictEqual(plain(conf.data.datasets.map(d => d.data)), [[4, 3.5], [4, null], [null, 7], [null, 0]]);
  assert.strictEqual(conf.data.datasets[0].borderColor, '#0f172a');
  assert.strictEqual(conf.data.datasets[0].borderWidth, 3);
  assert.strictEqual(conf.data.datasets[1].borderColor, '#0284c7');
  assert.strictEqual(conf.data.datasets[2].borderColor, '#16a34a');
  assert.strictEqual(conf.data.datasets[3].borderColor, '#64748b');
  assert.strictEqual(conf.data.datasets[1].spanGaps, false);
  assert.strictEqual(conf.data.datasets[1].tension, 0.3);
  assert.strictEqual(conf.data.datasets[1].borderRadius, undefined);
  assert.strictEqual(conf.options.maintainAspectRatio, false);
  assert.strictEqual(conf.options.plugins.legend.position, 'bottom');
  assert.strictEqual(conf.options.scales.x.stacked, false);
  assert.strictEqual(conf.options.scales.y.stacked, false);
  assert.strictEqual(conf.options.scales.y.beginAtZero, true);
  assert.strictEqual(conf.options.scales.y.title.text, 'DMP (horas por chamado)');
  assert.strictEqual(conf.options.scales.y.ticks.callback(1.5), '01:30');
  assert.strictEqual(conf.options.scales.y.ticks.callback(3.5), '03:30');
  assert.strictEqual(conf.options.plugins.tooltip.callbacks.label({ dataset: { label: 'GRCO' }, parsed: { y: 4 } }), 'GRCO: 04:00 h');
  assert.strictEqual(conf.options.plugins.tooltip.callbacks.label({ dataset: { label: 'GRSU' }, parsed: { y: null } }), 'GRSU: —');
  let lastStatus = statusCalls[statusCalls.length - 1];
  assert.deepStrictEqual(lastStatus, ['repStatusParar', 'dmpReportStatus', 'Consulta concluída: 4 linha(s).', 'sucesso']);

  // A1b: alternar para Barras
  ctx.repDmpDefinirTipoGrafico('bar');
  assert.strictEqual(ChartMock.instances.length, 2);
  assert.strictEqual(inst.destroyed, true, 'instância de linha destruída');
  assert.strictEqual(ChartMock.destroyedCount, 1);
  const instBar = ChartMock.instances[1];
  const confBar = instBar.config;
  assert.strictEqual(confBar.type, 'bar');
  assert.deepStrictEqual(plain(confBar.data.labels), ['nov/26', 'dez/26']);
  assert.deepStrictEqual(plain(confBar.data.datasets.map(d => d.label)), ['GERAL', 'GRCO', 'GRSU', 'OUTRAS REGIONAIS']);
  assert.deepStrictEqual(plain(confBar.data.datasets.map(d => d.data)), [[4, 3.5], [4, null], [null, 7], [null, 0]]);
  assert.strictEqual(confBar.data.datasets[0].backgroundColor, '#0f172a');
  assert.strictEqual(confBar.data.datasets[0].borderColor, '#0f172a');
  assert.strictEqual(confBar.data.datasets[0].borderWidth, 0);
  assert.strictEqual(confBar.data.datasets[0].borderRadius, 4);
  assert.strictEqual(confBar.data.datasets[0].maxBarThickness, 42);
  assert.strictEqual(confBar.data.datasets[0].tension, undefined);
  assert.strictEqual(confBar.data.datasets[0].pointRadius, undefined);
  assert.strictEqual(confBar.data.datasets[0].spanGaps, undefined);
  assert.strictEqual(confBar.options.maintainAspectRatio, false);
  assert.strictEqual(confBar.options.scales.x.stacked, false);
  assert.strictEqual(confBar.options.scales.y.stacked, false);
  assert.strictEqual(confBar.options.scales.y.ticks.callback(1.5), '01:30');
  assert.strictEqual(confBar.options.plugins.tooltip.callbacks.label({ dataset: { label: 'GRCO' }, parsed: { y: 4 } }), 'GRCO: 04:00 h');
  cardHtml = els['dmpReportCharts']._cards[0].innerHTML;
  assert.ok(/id="dmpChartTipoLine"[^>]*aria-pressed="false"/.test(cardHtml), 'Linha inativo');
  assert.ok(/id="dmpChartTipoBar"[^>]*aria-pressed="true"/.test(cardHtml), 'Barras ativo');
  assert.ok(cardHtml.includes('aria-label="Gráfico de barras da evolução mensal do DMP em horas por chamado, por regional."'));
  assert.strictEqual(els['dmpReportCharts']._cards.length, 1);

  // A1b-2: escolher Barras de novo não recria nada
  ctx.repDmpDefinirTipoGrafico('bar');
  assert.strictEqual(ChartMock.instances.length, 2);
  assert.strictEqual(ChartMock.destroyedCount, 1);

  // A1b-3: valor inválido cai em Linha
  ctx.repDmpDefinirTipoGrafico('outro');
  assert.strictEqual(ChartMock.instances.length, 3);
  assert.strictEqual(instBar.destroyed, true);
  assert.strictEqual(ChartMock.destroyedCount, 2);
  assert.strictEqual(ChartMock.instances[2].config.type, 'line');
  assert.ok(/id="dmpChartTipoLine"[^>]*aria-pressed="true"/.test(els['dmpReportCharts']._cards[0].innerHTML));

  // A2: somente bloco DMP, mas sem valores -> destrói gráfico antigo, esconde container, tabela continua
  const blocoVazio = JSON.parse(JSON.stringify(blocoDmp));
  blocoVazio.linhas.forEach(l => { l.m202611 = '—'; l.m202612 = '—'; l.total = '—'; });
  nextResponse = { titulo: 'DMP Evolução', meta: '', blocos: [blocoVazio] };
  await ctx.repExecutarDmpEvolucao();
  assert.strictEqual(ChartMock.instances.length, 3, 'nenhum gráfico novo sem dados');
  assert.strictEqual(ChartMock.instances[2].destroyed, true, 'instância anterior destruída');
  assert.strictEqual(ChartMock.destroyedCount, 3);
  assert.strictEqual(els['dmpReportCharts'].classList.contains('hidden'), true);
  assert.strictEqual(els['dmpReportCharts']._cards.length, 0);
  assert.strictEqual(els['dmpReportBlocks'].innerHTML.includes('DMP por mês (horas)'), true);

  // A3: reaparece com dados -> novo gráfico (linha, pois estado atual é line)
  nextResponse = { titulo: 'DMP Evolução', meta: 'x', blocos: [blocoDmp] };
  await ctx.repExecutarDmpEvolucao();
  assert.strictEqual(ChartMock.instances.length, 4);
  assert.strictEqual(ChartMock.instances[3].config.type, 'line');
  assert.strictEqual(els['dmpReportCharts'].classList.contains('hidden'), false);
  assert.strictEqual(els['dmpReportCharts']._cards.length, 1);

  // A3b/A3c: escolher Barras e reexecutar mantém Barras
  ctx.repDmpDefinirTipoGrafico('bar');
  assert.strictEqual(ChartMock.instances.length, 5);
  assert.strictEqual(ChartMock.instances[4].config.type, 'bar');
  assert.strictEqual(ChartMock.instances[3].destroyed, true);
  assert.strictEqual(ChartMock.destroyedCount, 4);
  await ctx.repExecutarDmpEvolucao();
  assert.strictEqual(ChartMock.instances.length, 6);
  assert.strictEqual(ChartMock.instances[5].config.type, 'bar', 'tipo escolhido persiste na nova consulta');
  assert.strictEqual(ChartMock.instances[4].destroyed, true);
  assert.strictEqual(ChartMock.destroyedCount, 5);
  assert.ok(/id="dmpChartTipoBar"[^>]*aria-pressed="true"/.test(els['dmpReportCharts']._cards[0].innerHTML));

  // A4: Chart ausente -> não quebra; tabela permanece; container hidden/vazio
  const realChart = ctx.Chart;
  ctx.Chart = undefined;
  nextResponse = { titulo: 'DMP Evolução', meta: 'x', blocos: [blocoDmp] };
  await ctx.repExecutarDmpEvolucao();
  assert.strictEqual(ChartMock.instances[5].destroyed, true);
  assert.strictEqual(ChartMock.destroyedCount, 6);
  assert.strictEqual(els['dmpReportCharts'].classList.contains('hidden'), true);
  assert.strictEqual(els['dmpReportCharts']._cards.length, 0);
  assert.strictEqual(els['dmpReportBlocks'].innerHTML.includes('DMP por mês (horas)'), true);
  assert.strictEqual(ChartMock.instances.length, 6);

  // A5: Chart lança exceção -> catch com warn; tabela permanece; container hidden/vazio
  ctx.Chart = function () { throw new Error('boom'); };
  ctx.warnings.length = 0;
  nextResponse = { titulo: 'DMP Evolução', meta: 'x', blocos: [blocoDmp] };
  await ctx.repExecutarDmpEvolucao();
  assert.strictEqual(ctx.warnings.length, 1);
  assert.strictEqual(ctx.warnings[0][0], 'DMP Evolução: não foi possível desenhar os gráficos.');
  assert.strictEqual(els['dmpReportCharts'].classList.contains('hidden'), true);
  assert.strictEqual(els['dmpReportCharts']._cards.length, 0);
  assert.strictEqual(els['dmpReportBlocks'].innerHTML.includes('DMP por mês (horas)'), true);
  assert.strictEqual(els['dmpReportResult'].classList.contains('hidden'), false);
  assert.strictEqual(ChartMock.instances.length, 6);
  ctx.Chart = realChart;

  // A6: resposta sem blocos (período vazio)
  nextResponse = { titulo: 'DMP Evolução', meta: '' };
  await ctx.repExecutarDmpEvolucao();
  assert.strictEqual(els['dmpReportBlocks'].innerHTML, '<p class="text-sm text-slate-500">Sem dados no período.</p>');
  assert.strictEqual(els['dmpReportCharts'].classList.contains('hidden'), true);
  assert.strictEqual(els['dmpReportCharts']._cards.length, 0);

  // A7: período inválido
  els['dmpDateStart'].value = '2026-12-31';
  els['dmpDateEnd'].value = '2026-10-01';
  const callsBefore = statusCalls.length;
  await ctx.repExecutarDmpEvolucao();
  assert.strictEqual(statusCalls.length, callsBefore + 1);
  assert.deepStrictEqual(statusCalls[statusCalls.length - 1], ['repStatus', 'dmpReportStatus', 'Informe um período válido.', 'erro']);

  console.log('FRONTEND DMP CHARTS (LINHA/BARRAS): ALL PASSED');
  console.log('Chart instances:', ChartMock.instances.length, 'destroyed:', ChartMock.destroyedCount);
})().catch(err => { console.error('FAILED:', err); process.exit(1); });
