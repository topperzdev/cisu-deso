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
  'enriquecerResponsabilidadesDashboard',
  'dashRespVazia',
  'dashChatwootIdNumerico',
  'dashBaseCisu',
  'dashEhRecorrencia',
  'dashCalcularEmAberto'
].map(extractFn).join('\n');

let requestedUrls = [];
let payload = { encontrado: true, total: 0, mapa: {}, cisu: {} };
let renderCount = 0;
const statusEl = { textContent: '' };

const sandbox = {
  console,
  dashRegistros: [],
  dashRespEnriquecendo: false,
  document: {
    getElementById(id) { return id === 'dashAtualizadoEm' ? statusEl : null; }
  },
  URL,
  Date,
  obterBaseAppsScriptRelatorios() { return 'https://script.google.com/macros/s/abc/exec'; },
  async cisuBuscar(url) {
    requestedUrls.push(url);
    return { ok: true, status: 200, json: async () => payload };
  },
  normalizaResponsabilidade(valor) {
    const s = String(valor == null ? '' : valor).trim().toUpperCase();
    if (s === 'IGUA') return 'IGUÁ';
    return s;
  },
  renderDashboard() { renderCount++; },
  JSON, Object, Array, String, Number, Error
};

vm.createContext(sandbox);
vm.runInContext(fns + '\n;globalThis.__enriquecer = enriquecerResponsabilidadesDashboard; globalThis.__calc = dashCalcularEmAberto;', sandbox);

const plain = v => JSON.parse(JSON.stringify(v));

(async () => {
  let ok = 0;
  async function check(name, fn) { await fn(); ok++; }

  await check('consulta Chatwoot para INICIAL mesmo com responsabilidade preenchida e envia detalhes=1', async () => {
    requestedUrls = [];
    renderCount = 0;
    statusEl.textContent = '';
    sandbox.dashRegistros = [
      { id: 1, estagio: 'INICIAL', chatwoot_id: '100', responsabilidade_operacional: '', registro_cco: '101A-2026', data_emissao: '2026-12-05' },
      { id: 2, estagio: 'INICIAL', chatwoot_id: '200', responsabilidade_operacional: 'IGUÁ', registro_cco: '201A-2026', data_emissao: '2026-12-06' },
      { id: 3, estagio: 'FINAL', chatwoot_id: '300', responsabilidade_operacional: 'DESO', registro_cco: '301F-2026', data_emissao: '2026-12-07' },
      { id: 4, estagio: 'INICIAL', chatwoot_id: '', responsabilidade_operacional: 'DESO', registro_cco: '401A-2026', data_emissao: '2026-12-08' }
    ];
    payload = {
      encontrado: true,
      total: 2,
      mapa: { 100: 'DESO' },
      cisu: {
        100: { abertura: '101A.2026', fechamento: '', fechado: false, cancelado: false },
        200: { abertura: '201A.2026', fechamento: '', fechado: false, cancelado: false, status: 'resolved', resolvido: true }
      }
    };
    const recuperados = await sandbox.__enriquecer();
    assert.strictEqual(recuperados, 1);
    assert.strictEqual(requestedUrls.length, 1);
    const u = new URL(requestedUrls[0]);
    assert.strictEqual(u.searchParams.get('acao'), 'responsabilidades');
    assert.strictEqual(u.searchParams.get('detalhes'), '1');
    assert.strictEqual(u.searchParams.get('ids'), '100,200');

    const [r1, r2, r3, r4] = sandbox.dashRegistros;
    assert.strictEqual(r1.responsabilidade_operacional, 'DESO');
    assert.strictEqual(r1._respRecuperada, true);
    assert.strictEqual(r1._cisuConsultada, true);
    assert.strictEqual(r1._cisuChatwoot.fechado, false);
    assert.strictEqual(r2._respConsultada, undefined);
    assert.strictEqual(r2._cisuConsultada, true);
    assert.strictEqual(r2._cisuChatwoot.resolvido, true);
    assert.strictEqual(r2._cisuChatwoot.status, 'resolved');
    assert.strictEqual(r3._cisuConsultada, undefined, 'FINAL não consulta CISU');
    assert.strictEqual(r4._cisuConsultada, undefined, 'sem chatwoot_id não consulta');
    assert.ok(renderCount >= 1, 'renderDashboard chamado quando a CISU chega');
    assert.ok(statusEl.textContent.startsWith('Atualizado em'), 'status final: ' + statusEl.textContent);
    assert.ok(statusEl.textContent.includes('1 responsabilidade(s) completada(s) pelo Chatwoot'));

    // Com a checagem do Chatwoot: 200 (resolvido no Chatwoot) sai da lista;
    // 100 (aberto no Chatwoot) e 401A-2026 (sem chamado) continuam em aberto.
    const abertos = plain(sandbox.__calc(sandbox.dashRegistros, sandbox.dashRegistros));
    assert.deepStrictEqual(abertos.map(d => d.id), [1, 4]);
  });

  await check('backend sem cisu (versão antiga) não entra em laço e mantém fallback da planilha', async () => {
    requestedUrls = [];
    renderCount = 0;
    statusEl.textContent = '';
    sandbox.dashRegistros = [
      { id: 1, estagio: 'INICIAL', chatwoot_id: '100', responsabilidade_operacional: 'DESO', registro_cco: '101A-2026', data_emissao: '2026-12-05' }
    ];
    payload = { encontrado: true, total: 1, mapa: {} }; // sem campo cisu
    const rec = await sandbox.__enriquecer();
    assert.strictEqual(rec, 0);
    assert.strictEqual(requestedUrls.length, 1);
    assert.strictEqual(sandbox.dashRegistros[0]._cisuConsultada, true);
    const abertos = plain(sandbox.__calc(sandbox.dashRegistros, sandbox.dashRegistros));
    assert.deepStrictEqual(abertos.map(d => d.id), [1]);

    // Segunda chamada não repete a consulta
    await sandbox.__enriquecer();
    assert.strictEqual(requestedUrls.length, 1);
    assert.strictEqual(renderCount, 0);
    assert.ok(statusEl.textContent.startsWith('Atualizado em'));
  });

  await check('CANCELADO no Chatwoot encerra a CISU', async () => {
    sandbox.dashRegistros = [
      { id: 1, estagio: 'INICIAL', chatwoot_id: '500', responsabilidade_operacional: 'DESO', registro_cco: '501A-2026', data_emissao: '2026-12-05' }
    ];
    payload = {
      encontrado: true,
      total: 1,
      mapa: {},
      cisu: { 500: { abertura: '501A.2026', fechamento: '', fechado: false, cancelado: true } }
    };
    await sandbox.__enriquecer();
    const abertos = plain(sandbox.__calc(sandbox.dashRegistros, sandbox.dashRegistros));
    assert.strictEqual(abertos.length, 0);
  });

  console.log('ENRIQUECER CHATWOOT EM ABERTO: ' + ok + ' grupos ALL PASSED');
})().catch(err => { console.error(err); process.exit(1); });
