const path = require('path');
const ROOT = path.resolve(__dirname, '..');
const fs = require('fs');
const vm = require('vm');
const assert = require('assert');

const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
const start = html.indexOf('        const atividadesCisu = (() => {');
const endMark = '        // Toda chamada ao Apps Script leva o token do login';
const end = html.indexOf(endMark);
assert.ok(start > 0 && end > start, 'bloco novo localizado');
const block = html.slice(start, end) + '\n;globalThis.__atividadesCisu = atividadesCisu; globalThis.__cisuBuscar = cisuBuscar;\n';

const panel = { hidden: true };
const etapa = { textContent: '' };
const quantidade = { textContent: '' };
const attrLog = [];
const trilho = {
  attrs: {},
  firstElementChild: { style: { width: '' } },
  setAttribute(k, v) { this.attrs[k] = String(v); attrLog.push([k, String(v)]); },
  removeAttribute(k) { delete this.attrs[k]; }
};
const els = {
  'cisu-atividade': panel,
  'cisu-etapa': etapa,
  'cisu-quantidade': quantidade,
  'cisu-trilho': trilho
};
const documentMock = {
  readyState: 'complete',
  getElementById: id => els[id] || null
};
const windowMock = {
  fetch: async () => new Response('fallback', { status: 200 }),
  addEventListener: () => {}
};
const ctx = {
  document: documentMock,
  window: windowMock,
  console,
  Response,
  TransformStream,
  Headers,
  setTimeout,
  clearTimeout
};
vm.createContext(ctx);
vm.runInContext(block, ctx);

const sleep = ms => new Promise(r => setTimeout(r, ms));

(async () => {
  // 1) básico: mostrar após 160ms, avançar e encerrar
  const t1 = ctx.__atividadesCisu('Teste manual');
  assert.strictEqual(panel.hidden, true, 'não aparece imediatamente');
  await sleep(200);
  assert.strictEqual(panel.hidden, false, 'painel aparece após 160ms');
  assert.strictEqual(etapa.textContent, 'Teste manual');
  t1.avancar('Recebendo dados', '50%', 50);
  assert.strictEqual(etapa.textContent, 'Recebendo dados');
  assert.strictEqual(quantidade.textContent, '50%');
  assert.strictEqual(trilho.attrs['aria-valuenow'], '50');
  assert.strictEqual(trilho.firstElementChild.style.width, '50%');
  t1.avancar('Recebendo dados', '', null);
  assert.strictEqual(trilho.attrs['aria-valuenow'], undefined, 'remove aria-valuenow no modo indeterminado');
  t1.encerrar();
  assert.strictEqual(panel.hidden, true);

  // 2) prioridade escolhe a tarefa prioritária
  const t2 = ctx.__atividadesCisu('Comum');
  const t3 = ctx.__atividadesCisu('Prioritária', true);
  await sleep(200);
  assert.strictEqual(panel.hidden, false);
  assert.strictEqual(etapa.textContent, 'Prioritária');
  t2.encerrar();
  assert.strictEqual(etapa.textContent, 'Prioritária');
  t3.encerrar();
  assert.strictEqual(panel.hidden, true);

  // 3) cisuBuscar: resposta ok com Content-Length/identity, corpo preservado e % medido
  attrLog.length = 0;
  const resp = new Response('0123456789', {
    status: 200,
    headers: { 'Content-Length': '10', 'Content-Encoding': 'identity' }
  });
  const out = await ctx.__cisuBuscar('http://exemplo', {}, async () => resp);
  assert.strictEqual(out.status, 200);
  assert.strictEqual(out.ok, true);
  assert.strictEqual(await out.text(), '0123456789');
  assert.ok(attrLog.some(([k, v]) => k === 'aria-valuenow' && v === '100'), 'progresso chega a 100%');
  assert.strictEqual(quantidade.textContent, '100%');
  await sleep(200);
  assert.strictEqual(panel.hidden, true, 'painel some após concluir');

  // 4) cisuBuscar: streaming em dois pedaços (50% e 100%)
  attrLog.length = 0;
  const enc = new TextEncoder();
  const stream = new ReadableStream({
    start(ctrl) {
      ctrl.enqueue(enc.encode('01234'));
      ctrl.enqueue(enc.encode('56789'));
      ctrl.close();
    }
  });
  const respStream = new Response(stream, {
    status: 200,
    headers: { 'Content-Length': '10', 'Content-Encoding': 'identity' }
  });
  const outStream = await ctx.__cisuBuscar('http://exemplo', {}, async () => respStream);
  assert.strictEqual(await outStream.text(), '0123456789');
  const valores = attrLog.filter(([k]) => k === 'aria-valuenow').map(([, v]) => v);
  assert.ok(valores.includes('50') && valores.includes('100'), 'progresso intermediário e final: ' + valores.join(','));

  // 5) cisuBuscar: resposta não-ok retorna a original
  const respErro = new Response('falha', { status: 500 });
  const outErro = await ctx.__cisuBuscar('http://exemplo', {}, async () => respErro);
  assert.strictEqual(outErro, respErro);
  assert.strictEqual(outErro.status, 500);

  // 6) cisuBuscar: body nulo (204) retorna a original
  const resp204 = new Response(null, { status: 204 });
  const out204 = await ctx.__cisuBuscar('http://exemplo', {}, async () => resp204);
  assert.strictEqual(out204, resp204);

  // 7) cisuBuscar: painel aparece enquanto espera e erro encerra a tarefa
  let resolver;
  const pendente = new Promise(r => { resolver = r; });
  const p = ctx.__cisuBuscar('http://exemplo', {}, async () => {
    await pendente;
    return new Response('ok', { status: 200 });
  });
  await sleep(200);
  assert.strictEqual(panel.hidden, false, 'painel visível aguardando servidor');
  assert.strictEqual(etapa.textContent, 'Aguardando o servidor');
  resolver();
  const outP = await p;
  assert.strictEqual(await outP.text(), 'ok');
  await sleep(200);
  assert.strictEqual(panel.hidden, true);

  await assert.rejects(() => ctx.__cisuBuscar('http://exemplo', {}, async () => { throw new Error('rede caiu'); }), /rede caiu/);
  await sleep(200);
  assert.strictEqual(panel.hidden, true, 'erro encerra a tarefa');

  // 8) transporte padrão = window.fetch (dinâmico)
  let recebeu = null;
  ctx.window.fetch = async (input, opts) => { recebeu = [input, opts]; return new Response('via-window', { status: 200 }); };
  const outWin = await ctx.__cisuBuscar('http://janela', { method: 'POST' });
  assert.strictEqual(await outWin.text(), 'via-window');
  assert.deepStrictEqual(recebeu, ['http://janela', { method: 'POST' }]);

  console.log('USER CHANGES (atividadesCisu + cisuBuscar): ALL PASSED');
})().catch(err => { console.error('FALHOU:', err); process.exit(1); });
