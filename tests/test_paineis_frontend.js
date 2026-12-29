'use strict';

// Teste da aba "Painéis" no frontend (index.html):
// menu/seção, switchTab, helpers puros, renderização com fixture do contrato,
// fallback sem Chart.js, estado vazio, erro escapado e carregamento único.

const assert = require('assert');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.resolve(__dirname, '..');
const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');

let ok = 0;
function check(name, fn) {
    try {
        fn();
        ok++;
        console.log('ok - ' + name);
    } catch (e) {
        console.error('FALHOU: ' + name);
        throw e;
    }
}

function countExact(needle) {
    let n = 0, i = 0;
    while ((i = html.indexOf(needle, i)) >= 0) { n++; i += needle.length; }
    return n;
}

function extractFn(text, name) {
    const re = new RegExp('(?:^|\\n)( {8})(?:async )?function ' + name + '\\([\\s\\S]*?\\n\\1\\}');
    const m = text.match(re);
    if (!m) throw new Error('função não encontrada: ' + name);
    return m[0].trim();
}

// ------------------------------------------------------------------
// Extração dos trechos novos
// ------------------------------------------------------------------
const inicioBloco = html.indexOf('// PAINÉIS (GRAFANA NATIVO)');
const fimBloco = html.indexOf('// FIM PAINÉIS', inicioBloco);
assert.ok(inicioBloco > 0 && fimBloco > inicioBloco, 'bloco JS dos painéis encontrado');
const blocoPaineis = html.slice(inicioBloco, fimBloco);

const secaoTag = html.match(/<section[^>]*id="paineis-tab"[^>]*>/);
assert.ok(secaoTag, 'seção paineis-tab encontrada');
const secaoInicio = html.indexOf(secaoTag[0]);
const secaoFim = html.indexOf('</section>', secaoInicio);
const secaoPaineis = html.slice(secaoInicio, secaoFim);

// ------------------------------------------------------------------
// DOM e Chart mockados
// ------------------------------------------------------------------
function makeClassList(initial) {
    const set = new Set(initial || []);
    return {
        add: function () { for (const c of arguments) set.add(c); },
        remove: function () { for (const c of arguments) set.delete(c); },
        contains: c => set.has(c),
        toggle: function (c, force) {
            const on = force === undefined ? !set.has(c) : !!force;
            if (on) set.add(c); else set.delete(c);
            return on;
        },
        _set: set
    };
}

const els = {};
function makeEl(id, classes) {
    return {
        id: id || '',
        value: '',
        textContent: '',
        innerHTML: '',
        disabled: false,
        classList: makeClassList(classes),
        children: []
    };
}
function getEl(id) {
    if (!els[id]) els[id] = makeEl(id, []);
    return els[id];
}

const canvasMocks = {};
function getCanvas(id) {
    if (!canvasMocks[id]) {
        canvasMocks[id] = { id: id, getContext: function () { return { canvasId: id }; } };
    }
    return canvasMocks[id];
}

const documentMock = {
    getElementById: function (id) {
        if (String(id).indexOf('paineisChart') === 0) return getCanvas(id);
        return getEl(id);
    }
};

let chartInstances = [];
function ChartMock(ctx, config) {
    if (ChartMock.throwOnNew) throw new Error('boom');
    this.ctx = ctx;
    this.config = config;
    this.destroyed = false;
    chartInstances.push(this);
}
ChartMock.throwOnNew = false;
ChartMock.prototype.destroy = function () {
    if (this.destroyed) throw new Error('destroy chamado duas vezes');
    this.destroyed = true;
};

const fixture = {
    meta: {
        carga: '2026-12-28T12:00:00Z',
        atualizada_em: '2026-12-28T12:00:00Z',
        concluida_em: '2026-12-28T12:01:00Z',
        inicio: '2026-01-01',
        fim: '2026-12-28',
        gerado_em: '2026-12-28T12:02:00Z',
        fuso: 'America/Maceio',
        aproximado: ['ocorrencias_abertas'],
        listas_truncadas: ['cisu_abertura'],
        total_conversas: 1234
    },
    cisu_abertura: [
        { id: 101, chamado: '#101', ocorrencia_programada: 'Sim', unidade_operacional: 'ETA A <b>', hora_ocorrencia: '08:00', data_ocorrencia: '27/12/2026', atraso_segundos: 72274 }
    ],
    cisu_fechamento: [
        { id: 102, chamado: '#102', unidade_operacional: 'UD B', cisu_abertura: '500A-2026', hora_ocorrencia: '10:00', data_ocorrencia: '27/12/2026', data_retorno: null, hora_retorno: null, atraso_segundos: 5400 }
    ],
    responsabilidade: [
        { responsavel: 'DESO', total: 3 },
        { responsavel: 'Iguá', total: 2 },
        { responsavel: 'Terceiros', total: 1 },
        { responsavel: 'Manancial', total: 0 },
        { responsavel: 'Não identificado', total: 4 }
    ],
    dmp: { qd002: 5, qd003_segundos: 120000, dmp_segundos: 72274 },
    dmp_gerencia: [
        { gerencia: 'GRCO', qd002: 2, qd003_segundos: 50000, dmp_segundos: 25000 },
        { gerencia: 'GRSU', qd002: 3, qd003_segundos: 70000, dmp_segundos: 30000 }
    ],
    ocorrencias_abertas: [
        { tipo_ocorrencia: 'Parada', total: 4 },
        { tipo_ocorrencia: 'Vazamento <script>', total: 2 }
    ],
    em_execucao: [
        { id: 9, conversation_id: '#9~C', tipo_ocorrencia: 'Parada', responsavel: 'DESO', tipo_servico: 'Manutenção', unidade_operacional: 'ETA X', hora_ocorrencia: '07:15', data_ocorrencia: '28/12/2026', data_retorno: '', hora_retorno: '', duracao_segundos: 3600, maior_duracao_segundos: 7200, programada_flag: 0, cisu_alerta: 1, equipe: 'Equipe A' },
        { id: 10, conversation_id: '#10~I', tipo_ocorrencia: 'Parada', responsavel: 'Iguá', tipo_servico: 'Manutenção', unidade_operacional: 'ETA Y', hora_ocorrencia: '06:00', data_ocorrencia: '28/12/2026', data_retorno: '28/12/2026', hora_retorno: '12:00', duracao_segundos: 21600, maior_duracao_segundos: 7200, programada_flag: 1, cisu_alerta: 4, equipe: 'Equipe B' },
        { id: 11, conversation_id: '#11~N', tipo_ocorrencia: 'Vazamento', responsavel: 'Não identificado', tipo_servico: 'Reparo', unidade_operacional: 'UD Z', hora_ocorrencia: '05:00', data_ocorrencia: '28/12/2026', data_retorno: null, hora_retorno: null, duracao_segundos: 5400, maior_duracao_segundos: 7200, programada_flag: 0, cisu_alerta: 3, equipe: '' },
        { id: 12, conversation_id: '#12~P', tipo_ocorrencia: 'Parada', responsavel: 'DESO', tipo_servico: 'Manutenção', unidade_operacional: 'ETA W', hora_ocorrencia: '04:00', data_ocorrencia: '28/12/2026', data_retorno: '', hora_retorno: '', duracao_segundos: 7200, maior_duracao_segundos: 7200, programada_flag: 1, cisu_alerta: 0, equipe: 'Equipe C' },
        { id: 13, conversation_id: '#13', tipo_ocorrencia: 'Parada', responsavel: 'DESO', tipo_servico: 'Manutenção', unidade_operacional: 'ETA V', hora_ocorrencia: '03:00', data_ocorrencia: '28/12/2026', data_retorno: null, hora_retorno: null, duracao_segundos: 0, maior_duracao_segundos: 7200, programada_flag: 0, cisu_alerta: 0, equipe: 'Equipe D' }
    ],
    soma_nao_programadas: { qd002: 5, qd003_segundos: 120000, dmp_segundos: 72274 },
    soma_nao_programadas_criacao: { qd002: 3, qd003_horas: 33.33, dmp_horas: 6.666 }
};

let repGetCalls = [];
let repGetImpl = async function () { return JSON.parse(JSON.stringify(fixture)); };

// Timers falsos: o ciclo de atualização automática é controlado pelos testes.
let timerSeq = 0;
const timersAtivos = new Map();
const clearTimeoutCalls = [];
function fakeSetTimeout(fn, delay) {
    const id = ++timerSeq;
    timersAtivos.set(id, { id: id, fn: fn, delay: delay });
    return id;
}
function fakeClearTimeout(id) {
    clearTimeoutCalls.push(id);
    timersAtivos.delete(id);
}
function dispararTimer(id) {
    const t = timersAtivos.get(id);
    if (!t) throw new Error('timer não está ativo: ' + id);
    timersAtivos.delete(id);
    t.fn();
}

const sandbox = {
    document: documentMock,
    Chart: ChartMock,
    console: console,
    Date: Date,
    Intl: Intl,
    setTimeout: fakeSetTimeout,
    clearTimeout: fakeClearTimeout,
    repGet: function (acao, params) {
        repGetCalls.push({ acao: acao, params: JSON.parse(JSON.stringify(params || {})) });
        return repGetImpl(acao, params);
    }
};
vm.createContext(sandbox);
vm.runInContext(blocoPaineis, sandbox, { filename: 'paineis-inline.js' });

function vmGet(expr) { return vm.runInContext(expr, sandbox); }
function vmRun(code) { return vm.runInContext(code, sandbox); }
const plain = x => JSON.parse(JSON.stringify(x));

// ------------------------------------------------------------------
// 1. Checagens estáticas do HTML e do JS
// ------------------------------------------------------------------
check('botão Painéis presente no menu, sem hidden e com rótulo', () => {
    const nav = html.match(/<nav class="app-nav"[\s\S]*?<\/nav>/);
    assert.ok(nav, 'nav .app-nav encontrada');
    assert.ok(nav[0].includes('id="btn-paineis-tab"'), 'botão painéis dentro da navegação');
    const m = html.match(/<button[^>]*id="btn-paineis-tab"[^>]*>/);
    assert.ok(m, 'botão btn-paineis-tab não encontrado');
    const tag = m[0];
    assert.ok(tag.includes("onclick=\"switchTab('paineis-tab')\""), 'onclick do botão deve chamar switchTab');
    const cls = (tag.match(/class="([^"]*)"/) || ['', ''])[1].split(/\s+/);
    assert.ok(!cls.includes('hidden'), 'btn-paineis-tab não pode ter hidden');
    const pos = html.indexOf('id="btn-paineis-tab"');
    const fim = html.indexOf('</button>', pos);
    const botao = html.slice(pos, fim);
    assert.ok(botao.includes('Painéis'), 'rótulo Painéis no botão');
    assert.ok(botao.includes('nav-ico'), 'ícone no padrão nav-ico');
});

check('seção paineis-tab é tab-content oculta e sem bloqueio "SEM ACESSO"', () => {
    const cls = (secaoTag[0].match(/class="([^"]*)"/) || ['', ''])[1].split(/\s+/);
    assert.ok(cls.includes('tab-content'), 'seção deve ter classe tab-content');
    assert.ok(cls.includes('hidden'), 'seção deve iniciar oculta');
    assert.ok(!cls.includes('block'), 'seção não deve iniciar visível');
    assert.ok(!/SEM ACESSO/i.test(secaoPaineis), 'seção de painéis não pode exibir SEM ACESSO');
    assert.ok(!/SEM ACESSO/i.test(blocoPaineis), 'JS dos painéis não pode exibir SEM ACESSO');
    assert.ok(!/SEM ACESSO/i.test(html.slice(html.indexOf('function paineisRender'), html.indexOf('// FIM PAINÉIS'))));
});

check('switchTab mantém reports-tab inicial e chama paineisIniciar no gancho', () => {
    const switchSrc = extractFn(html, 'switchTab');
    assert.ok(switchSrc.includes("tabId = 'reports-tab';"), 'guard de permissões deve voltar para reports-tab');
    assert.ok(!/paineis-tab[^\n]*permissoesUsuario|permissoesUsuario[^\n]*paineis-tab/.test(switchSrc), 'painéis não podem ter bloqueio por papel');
    const hook = switchSrc.match(/if \(tabId === 'paineis-tab'[^\n]*\)\s*paineisIniciar\(\);/);
    assert.ok(hook, 'gancho de painels-tab ausente em switchTab');
    assert.ok(switchSrc.includes("typeof paineisIniciar === 'function'"), 'gancho deve usar typeof paineisIniciar');
    const unhook = switchSrc.match(/if \(tabId !== 'paineis-tab'[^\n]*\)\s*paineisDesativar\(\);/);
    assert.ok(unhook, 'gancho de saída da aba de painéis ausente em switchTab');
    assert.ok(switchSrc.includes("typeof paineisDesativar === 'function'"), 'gancho de saída deve usar typeof paineisDesativar');
    const reportsTag = html.match(/<section[^>]*id="reports-tab"[^>]*>/);
    assert.ok(reportsTag, 'seção reports-tab encontrada');
    const rc = (reportsTag[0].match(/class="([^"]*)"/) || ['', ''])[1].split(/\s+/);
    assert.ok(rc.includes('block') && !rc.includes('hidden'), 'reports-tab continua sendo a aba inicial visível');
    assert.strictEqual((html.match(/switchTab\('form-tab'\)/g) || []).length, 1, 'única chamada a form-tab permanece no menu');
});

check('IDs dos filtros, botão e containers únicos e presentes na seção', () => {
    const ids = [
        'paineis-inicio', 'paineis-fim', 'paineis-btn-atualizar', 'paineis-status',
        'paineis-atualizado', 'paineis-auto-atualizacao', 'paineis-avisos', 'paineis-conteudo', 'paineis-resumo',
        'paineis-criacao', 'paineis-dmp-gerencia-grafico', 'paineis-dmp-gerencia-tabela',
        'paineis-ocorrencias-abertas-grafico', 'paineis-ocorrencias-abertas',
        'paineis-responsabilidade', 'paineis-cisu-abertura', 'paineis-cisu-fechamento',
        'paineis-em-execucao', 'paineis-dmp-legenda', 'paineis-dmp-periodo', 'paineis-criacao-periodo'
    ];
    ids.forEach(id => {
        assert.strictEqual(countExact('id="' + id + '"'), 1, 'id único: ' + id);
        assert.ok(secaoPaineis.includes('id="' + id + '"'), 'id dentro da seção: ' + id);
    });
    assert.ok(/<input[^>]*type="date"[^>]*id="paineis-inicio"[^>]*>/.test(secaoPaineis), 'input date de início');
    assert.ok(/<input[^>]*type="date"[^>]*id="paineis-fim"[^>]*>/.test(secaoPaineis), 'input date de fim');
    assert.ok(/<button[^>]*id="paineis-btn-atualizar"[^>]*>/.test(secaoPaineis), 'botão atualizar');
    assert.ok(secaoPaineis.includes('onsubmit="paineisAtualizar(event)"'), 'form de filtros chama paineisAtualizar');
    assert.ok(secaoPaineis.includes('Snapshot SGO') && secaoPaineis.includes('~5 minutos'), 'aviso de snapshot SGO');
    assert.ok(secaoPaineis.includes('Atualização automática a cada 5 min'), 'texto visível da atualização automática');
    assert.ok(secaoPaineis.includes('id="paineis-auto-atualizacao"') && secaoPaineis.includes('enquanto esta aba estiver aberta'), 'aviso de renovação na aba');
    assert.ok(secaoPaineis.includes('aproximado — derivado das conversas abertas do snapshot'), 'aviso de ocorrências abertas aproximado');
    assert.ok(secaoPaineis.includes('Ranking DMP por gerência'), 'título do ranking DMP');
    assert.ok(secaoPaineis.includes('base por data de criação'), 'título da base de criação');
    assert.ok(secaoPaineis.includes('created_at'), 'subtítulo cita created_at (painel 10)');
});

check('Ocorrências em execução é o primeiro painel dentro de paineis-conteudo', () => {
    const inicioConteudo = secaoPaineis.indexOf('id="paineis-conteudo"');
    const posExecucao = secaoPaineis.indexOf('id="paineis-em-execucao"');
    const posDmp = secaoPaineis.indexOf('id="paineis-resumo"');
    const posCriacao = secaoPaineis.indexOf('id="paineis-criacao"');
    assert.ok(inicioConteudo > -1 && posExecucao > inicioConteudo, 'em execução dentro de paineis-conteudo');
    assert.ok(posExecucao < posDmp, 'em execução deve vir antes dos cards DMP');
    assert.ok(posExecucao < posCriacao, 'em execução deve vir antes da soma não programadas');
    assert.ok(secaoPaineis.indexOf('Ocorrências em execução') > inicioConteudo, 'título dentro do conteúdo');
});

check('bloco JS: funções, contrato, prefixo e sem var/console.log', () => {
    const nomes = [
        'paineisEscapar', 'paineisDataHora', 'paineisDataBR', 'paineisDuracaoHMS',
        'paineisDuracaoHM', 'paineisHorasDecimais', 'paineisIniciar', 'paineisCarregar',
        'paineisRender', 'paineisAtualizar', 'paineisMostrarStatus', 'paineisDestruirGraficos',
        'paineisCancelarTimer', 'paineisAgendarProxima', 'paineisTimerDisparou', 'paineisDesativar'
    ];
    nomes.forEach(n => { assert.ok(extractFn(html, n), 'função presente: ' + n); });
    const carregar = extractFn(html, 'paineisCarregar');
    assert.ok(/repGet\('paineis',\s*\{\s*inicio:\s*inicio,\s*fim:\s*fim\s*\}\)/.test(carregar), 'repGet("paineis", {inicio, fim})');
    assert.ok(!/\bvar\s/.test(blocoPaineis), 'bloco de painéis não deve usar var');
    assert.ok(!/console\.log/.test(blocoPaineis), 'bloco de painéis não deve usar console.log');
    assert.ok(blocoPaineis.includes('paineisGraficos'), 'mapa de instâncias dos gráficos');
    assert.ok(blocoPaineis.includes('typeof Chart'), 'checagem de Chart.js');
    assert.ok(blocoPaineis.includes('maintainAspectRatio: false'), 'gráficos com maintainAspectRatio false');
    [
        'atualizada_em', 'aproximado', 'listas_truncadas', 'cisu_abertura', 'cisu_fechamento',
        'responsabilidade', 'dmp_segundos', 'qd003_segundos', 'qd002', 'dmp_gerencia',
        'ocorrencias_abertas', 'em_execucao', 'conversation_id', 'programada_flag', 'cisu_alerta',
        'atraso_segundos', 'soma_nao_programadas', 'soma_nao_programadas_criacao', 'qd003_horas', 'dmp_horas'
    ].forEach(chave => {
        assert.ok(blocoPaineis.includes(chave), 'chave do contrato referenciada: ' + chave);
    });
    const posPaineis = html.indexOf('// PAINÉIS (GRAFANA NATIVO)');
    const posResultado = html.indexOf('        function repResultadoParaLinhas(prefixo) {');
    assert.ok(posPaineis > posResultado, 'bloco de painéis inserido depois de repResultadoParaLinhas');
});

check('timer usa setTimeout de 300000 ms, clearTimeout e nunca setInterval', () => {
    assert.strictEqual(vmGet('paineisIntervaloAtualizacaoMs'), 300000, 'intervalo de atualização de 5 min');
    assert.ok(!/\bsetInterval\b/.test(blocoPaineis), 'bloco de painéis não pode usar setInterval');
    const agendar = extractFn(html, 'paineisAgendarProxima');
    assert.ok(agendar.includes('setTimeout(paineisTimerDisparou, paineisIntervaloAtualizacaoMs)'), 'agendamento com setTimeout de 5 min');
    assert.ok(agendar.includes('paineisCancelarTimer()'), 'agendar cancela timer anterior');
    const cancelar = extractFn(html, 'paineisCancelarTimer');
    assert.ok(cancelar.includes('clearTimeout(paineisEstado.timer)'), 'cancelamento com clearTimeout');
    assert.ok(cancelar.includes('paineisEstado.timer = null'), 'referência do timer zerada');
    const carregar = extractFn(html, 'paineisCarregar');
    assert.ok(/finally\s*\{[\s\S]*paineisAgendarProxima\(\);[\s\S]*\}/.test(carregar), 'paineisCarregar reagenda no finally');
    const disparou = extractFn(html, 'paineisTimerDisparou');
    assert.ok(disparou.includes('paineisEstado.carregando'), 'timer verifica carga em andamento antes de disparar');
    assert.ok(disparou.includes('paineisEstado.abaAtiva'), 'timer verifica aba ativa antes de disparar');
    const desativar = extractFn(html, 'paineisDesativar');
    assert.ok(desativar.includes('paineisEstado.abaAtiva = false'), 'desativar marca aba inativa');
    assert.ok(desativar.includes('paineisCancelarTimer()'), 'desativar cancela o timer');
});

check('funções de permissões não citam painéis (aba liberada para todos os perfis)', () => {
    ['aplicarPermissoesNaTela', 'carregarPermissoes', 'renderizarListaPermissoes'].forEach(nome => {
        const src = extractFn(html, nome);
        assert.ok(!/paineis|Painéis/i.test(src), nome + ' não deve bloquear painéis');
    });
});

check('bloco DMP entre dmpChartEvolucaoInstance e repResultadoParaLinhas inalterado', () => {
    const s = html.indexOf('        let dmpChartEvolucaoInstance = null;');
    const e = html.indexOf('        function repResultadoParaLinhas(prefixo) {', s);
    assert.ok(s > 0 && e > s, 'marcadores do bloco DMP encontrados');
    const blocoDmp = html.slice(s, e);
    const hash = crypto.createHash('sha256').update(blocoDmp).digest('hex');
    assert.strictEqual(hash, 'b10c477d67b5feede1cd4dd63fb3e34a740c7bcebd3ca76e389e65578cb0b000', 'bloco DMP inalterado');
    assert.ok(!/paineis/i.test(blocoDmp), 'bloco DMP sem código de painéis');
});

// ------------------------------------------------------------------
// 2. Helpers puros
// ------------------------------------------------------------------
check('helpers de duração e horas decimais', () => {
    assert.strictEqual(sandbox.paineisDuracaoHMS(72274), '20:04:34');
    assert.strictEqual(sandbox.paineisDuracaoHMS(0), '00:00:00');
    assert.strictEqual(sandbox.paineisDuracaoHMS(360000), '100:00:00');
    assert.strictEqual(sandbox.paineisDuracaoHMS(null), '—');
    assert.strictEqual(sandbox.paineisDuracaoHMS(undefined), '—');
    assert.strictEqual(sandbox.paineisDuracaoHMS('abc'), '—');
    assert.strictEqual(sandbox.paineisDuracaoHMS(NaN), '—');
    assert.strictEqual(sandbox.paineisDuracaoHM(3541440), '983:44');
    assert.strictEqual(sandbox.paineisDuracaoHM(5400), '01:30');
    assert.strictEqual(sandbox.paineisDuracaoHM(null), '—');
    assert.strictEqual(sandbox.paineisHorasDecimais(12.346, 2), '12.35');
    assert.strictEqual(sandbox.paineisHorasDecimais(3.14159, 4), '3.1416');
    assert.strictEqual(sandbox.paineisHorasDecimais(null, 2), '—');
    assert.strictEqual(sandbox.paineisHorasDecimais(undefined, 4), '—');
    assert.strictEqual(sandbox.paineisHorasDecimais(NaN, 2), '—');
});

check('Chart em execução sem sufixo de alerta (id; fallback remove ~C/~I/~P/~N)', () => {
    assert.strictEqual(sandbox.paineisChartExecucao({ id: 11, conversation_id: '#11~N' }), '#11');
    assert.strictEqual(sandbox.paineisChartExecucao({ id: '42', conversation_id: '#42~C' }), '#42');
    assert.strictEqual(sandbox.paineisChartExecucao({ conversation_id: '#11~N' }), '#11');
    assert.strictEqual(sandbox.paineisChartExecucao({ id: 0, conversation_id: '#13~P' }), '#13');
    assert.strictEqual(sandbox.paineisChartExecucao({ id: '', conversation_id: '#13' }), '#13');
    assert.strictEqual(sandbox.paineisChartExecucao({ id: 7.5, conversation_id: '#7~I' }), '#7');
    assert.strictEqual(sandbox.paineisChartExecucao({ conversation_id: 'texto~I' }), 'texto');
    assert.strictEqual(sandbox.paineisChartExecucao(null), '');
    const bloco = extractFn(html, 'paineisRenderEmExecucao');
    assert.ok(bloco.includes('paineisChartExecucao(o)'), 'render usa o helper de Chart');
    assert.ok(!bloco.includes('o && o.conversation_id'), 'render não exibe conversation_id cru');
});

check('helpers de data, escape, período e responsabilidade', () => {
    assert.strictEqual(sandbox.paineisDataHora('2026-12-28T12:00:00Z'), '28/12/2026 09:00');
    assert.strictEqual(sandbox.paineisDataHora('2026-12-28T02:00:00Z'), '27/12/2026 23:00');
    assert.strictEqual(sandbox.paineisDataHora(null), '—');
    assert.strictEqual(sandbox.paineisDataHora(''), '—');
    assert.strictEqual(sandbox.paineisDataHora('data-invalida'), '—');
    assert.strictEqual(sandbox.paineisDataBR('2026-12-28'), '28/12/2026');
    assert.strictEqual(sandbox.paineisDataBR('28/12/2026'), '28/12/2026');
    assert.strictEqual(sandbox.paineisDataBR(null), '—');
    assert.strictEqual(sandbox.paineisDataBR(''), '—');
    assert.strictEqual(sandbox.paineisDataISO(new Date(2026, 11, 28)), '2026-12-28');

    // Fuso padrão dos painéis: "hoje" e ano corrente em America/Maceio, não no fuso do navegador.
    const dateOriginal = sandbox.Date;
    const intlOriginal = sandbox.Intl;
    const instanteVirada = Date.UTC(2027, 0, 1, 1, 30, 0); // 2026-12-31 22:30 em America/Maceio
    function DataCongelada(...args) {
        return args.length ? new Date(...args) : new Date(instanteVirada);
    }
    sandbox.Date = DataCongelada;
    try {
        assert.strictEqual(sandbox.paineisHojeISO(), '2026-12-31', 'hoje em America/Maceio na virada do dia/ano');
        assert.strictEqual(sandbox.paineisInicioAnoISO(), '2026-01-01', 'ano corrente em America/Maceio');
        let opcoesIntl = null;
        function DateTimeFormatEspiao(locale, options) {
            opcoesIntl = { locale: locale, options: options };
            return new intlOriginal.DateTimeFormat(locale, options);
        }
        sandbox.Intl = { DateTimeFormat: DateTimeFormatEspiao };
        assert.strictEqual(sandbox.paineisHojeISO(), '2026-12-31', 'fuso America/Maceio aplicado via Intl');
        assert.ok(opcoesIntl && opcoesIntl.options && opcoesIntl.options.timeZone === 'America/Maceio', 'Intl recebe timeZone America/Maceio');
        sandbox.Intl = undefined;
        const local = new Date(instanteVirada);
        const localISO = local.getFullYear() + '-' + String(local.getMonth() + 1).padStart(2, '0') + '-' + String(local.getDate()).padStart(2, '0');
        assert.strictEqual(sandbox.paineisHojeISO(), localISO, 'sem Intl usa fallback do fuso local');
        assert.strictEqual(sandbox.paineisInicioAnoISO(), local.getFullYear() + '-01-01', 'sem Intl usa fallback do ano local');
    } finally {
        sandbox.Date = dateOriginal;
        sandbox.Intl = intlOriginal;
    }

    assert.strictEqual(sandbox.paineisEscapar('<script>alert("x")</script>'), '&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt;');
    assert.strictEqual(sandbox.paineisEscapar("a'b&c"), 'a&#39;b&amp;c');
    assert.strictEqual(sandbox.paineisEscapar(null), '');
    assert.strictEqual(sandbox.paineisChaveResponsavel('IGUÁ'), 'Iguá');
    assert.strictEqual(sandbox.paineisChaveResponsavel('igua'), 'Iguá');
    assert.strictEqual(sandbox.paineisChaveResponsavel('DESO'), 'DESO');
    assert.strictEqual(sandbox.paineisChaveResponsavel('???'), 'Não identificado');
    assert.strictEqual(sandbox.paineisPeriodoValido('2026-01-01', '2026-12-31'), '');
    assert.ok(sandbox.paineisPeriodoValido('2026-12-31', '2026-01-01').length > 0);
    assert.ok(sandbox.paineisPeriodoValido('', '2026-01-01').length > 0);
    assert.strictEqual(sandbox.paineisCorGerencia('GRCO - GMEL', 0), '#0284c7');
    assert.strictEqual(sandbox.paineisCorGerencia('Desconhecida', 0), '#db2777');
});

// ------------------------------------------------------------------
// 3. Renderização com fixture do contrato + Chart mockado
// ------------------------------------------------------------------
function linhaDe(htmlTabela, marcador) {
    const linhas = String(htmlTabela).split('<tr');
    return linhas.find(l => l.includes(marcador)) || '';
}

check('paineisRender desenha todos os painéis, cartões, tabelas e gráficos', () => {
    getEl('paineis-conteudo').classList.add('hidden');
    sandbox.paineisRender(JSON.parse(JSON.stringify(fixture)));

    assert.strictEqual(getEl('paineis-conteudo').classList.contains('hidden'), false, 'conteúdo visível após render');

    // Frescor e avisos
    const atualizado = getEl('paineis-atualizado').textContent;
    assert.ok(atualizado.includes('Dados atualizados em 28/12/2026 09:00'), 'frescor em America/Maceio: ' + atualizado);
    assert.ok(atualizado.includes('America/Maceio'), 'fuso no frescor');
    assert.ok(atualizado.includes('1234 conversa(s)'), 'total de conversas');
    const avisos = getEl('paineis-avisos');
    assert.strictEqual(avisos.classList.contains('hidden'), false, 'avisos visíveis');
    assert.ok(avisos.innerHTML.includes('aproximado'), 'aviso aproximado');
    assert.ok(avisos.innerHTML.includes('derivado das conversas abertas do snapshot'), 'detalhe do aviso aproximado');
    assert.ok(avisos.innerHTML.includes('Listas limitadas a 1.000 registros: CISU de abertura'), 'aviso listas truncadas');

    // Cards DMP
    const resumo = getEl('paineis-resumo').innerHTML;
    assert.ok(resumo.includes('DMP &gt; 06hrs'), 'card DMP > 06hrs');
    assert.ok(resumo.includes('20:04:34'), 'DMP em HH:MM:SS');
    assert.ok(resumo.includes('text-red-600'), 'DMP em vermelho');
    assert.ok(resumo.includes('QD002: 5') && resumo.includes('QD003: 33:20:00'), 'subtítulo com qd002/qd003');
    assert.ok(resumo.includes('Soma da Quantidade Não programadas &gt;04h'), 'card quantidade não programadas');
    assert.ok(resumo.includes('text-blue-700'), 'quantidade em azul');
    assert.ok(/Soma da Quantidade Não programadas &gt;04h<\/p><p[^>]*text-blue-700">3<\/p>/.test(resumo),
        'card quantidade usa soma_nao_programadas_criacao.qd002 (3), não soma_nao_programadas.qd002 (5)');
    assert.ok(resumo.includes('base por data de criação'), 'subtítulo do card quantidade indica base por data de criação');
    assert.ok(resumo.includes('Soma da Duração Não Programadas &gt;06h'), 'card duração não programadas');
    assert.ok(resumo.includes('33:20'), 'soma da duração em HH:MM');
    assert.ok(resumo.includes('text-orange-600'), 'duração em laranja');
    assert.ok(resumo.includes('data de conclusão'), 'card de duração indica base por data de conclusão');
    assert.ok(getEl('paineis-dmp-legenda').textContent.includes('Período: 01/01/2026 a 28/12/2026'), 'período nos painéis DMP');
    assert.ok(getEl('paineis-dmp-legenda').textContent.includes('(data de conclusão).'), 'legenda DMP indica data de conclusão');

    // Cards base criação (painel 10)
    const criacao = getEl('paineis-criacao').innerHTML;
    assert.ok(criacao.includes('Soma não programadas (base do card)'), 'rótulo base do card');
    assert.ok(/Soma não programadas \(base do card\) — QD002 &gt;4h<\/p><p[^>]*text-blue-700">3<\/p>/.test(criacao),
        'card da base de criação exibe qd002=3');
    assert.ok(criacao.includes('Base por data de criação'), 'subtítulo da base de criação');
    assert.ok(getEl('paineis-criacao-periodo').textContent.includes('(data de criação).'), 'rótulo da base de criação indica data de criação');
    assert.ok(criacao.includes('QD002 &gt;4h'), 'QD002 >4h');
    assert.ok(criacao.includes('QD003 Horas &gt;6h'), 'QD003 Horas >6h');
    assert.ok(criacao.includes('33.33 h'), 'QD003 Horas com 2 casas e sufixo h');
    assert.ok(criacao.includes('DMP Horas/Ocorrência'), 'DMP Horas/Ocorrência');
    assert.ok(criacao.includes('6.6660 h'), 'DMP Horas com 4 casas e sufixo h');
    assert.ok(getEl('paineis-criacao-periodo').textContent.includes('Período: 01/01/2026 a 28/12/2026'), 'período na base de criação');

    // DMP por gerência
    const tabelaDmp = getEl('paineis-dmp-gerencia-tabela').innerHTML;
    assert.ok(tabelaDmp.includes('Gerência') && tabelaDmp.includes('QD002 (&gt;4h)') && tabelaDmp.includes('QD003 (&gt;6h)') && tabelaDmp.includes('DMP'), 'cabeçalhos da tabela DMP');
    assert.ok(tabelaDmp.includes('GRCO') && tabelaDmp.includes('GRSU'), 'gerências');
    assert.ok(tabelaDmp.includes('13:53:20') && tabelaDmp.includes('19:26:40'), 'QD003 HH:MM:SS');
    assert.ok(tabelaDmp.includes('06:56:40') && tabelaDmp.includes('08:20:00'), 'DMP HH:MM:SS');
    assert.ok(getEl('paineis-dmp-gerencia-grafico').innerHTML.includes('id="paineisChartDmpGerencia"'), 'canvas do gráfico DMP por gerência');
    assert.ok(getEl('paineis-dmp-periodo').textContent.includes('Período: 01/01/2026 a 28/12/2026 (data de conclusão).'), 'período do DMP por gerência');

    // Ocorrências abertas
    const tabAbertas = getEl('paineis-ocorrencias-abertas').innerHTML;
    assert.ok(tabAbertas.includes('Parada') && tabAbertas.includes('4'), 'tipo e total de ocorrências abertas');
    assert.ok(tabAbertas.includes('Vazamento &lt;script&gt;'), 'tipo escapado na tabela');
    assert.ok(!tabAbertas.includes('Vazamento <script>'), 'sem HTML cru na tabela');
    assert.ok(getEl('paineis-ocorrencias-abertas-grafico').innerHTML.includes('id="paineisChartOcorrenciasAbertas"'), 'canvas das ocorrências abertas');

    // Responsabilidade
    const resp = getEl('paineis-responsabilidade').innerHTML;
    ['DESO', 'Iguá', 'Terceiros', 'Manancial', 'Não identificado'].forEach(k => {
        assert.ok(resp.includes(k), 'categoria de responsabilidade: ' + k);
    });
    assert.ok(resp.includes('Chamados abertos: 10'), 'total por responsabilidade');
    assert.ok(resp.includes('30%') && resp.includes('20%') && resp.includes('10%') && resp.includes('40%') && resp.includes('0%'), 'percentuais');
    assert.ok(resp.includes('id="paineisChartResponsabilidade"'), 'canvas do doughnut');

    // CISU abertura
    const aber = getEl('paineis-cisu-abertura').innerHTML;
    assert.ok(aber.includes('#101') && aber.includes('Sim') && aber.includes('ETA A &lt;b&gt;'), 'campos da CISU de abertura com escape');
    assert.ok(!aber.includes('ETA A <b>'), 'sem HTML cru na CISU de abertura');
    assert.ok(aber.includes('08:00') && aber.includes('27/12/2026') && aber.includes('20:04:34'), 'hora, data e atraso da CISU de abertura');

    // CISU fechamento
    const fech = getEl('paineis-cisu-fechamento').innerHTML;
    assert.ok(fech.includes('#102') && fech.includes('UD B') && fech.includes('500A-2026'), 'campos da CISU de fechamento');
    assert.ok(fech.includes('10:00') && fech.includes('27/12/2026') && fech.includes('01:30:00'), 'hora, data e atraso (01:30:00)');
    assert.ok(fech.includes('—'), 'data_retorno/hora_retorno nulos viram —');

    // Ocorrências em execução
    const exec = getEl('paineis-em-execucao').innerHTML;
    ['Chart', 'Tipo Ocorrência', 'Responsável', 'Tipo Serviço', 'Unidade Operacional', 'Hora Oco', 'Data de Início', 'Data Retorno', 'Hora Ret.', 'Duração'].forEach(col => {
        assert.ok(exec.includes('>' + col + '<'), 'coluna: ' + col);
    });
    assert.ok(exec.includes('>#9<') && exec.includes('>#13<'), 'Chart exibe #id sem sufixo de alerta');
    assert.ok(!/#\d+~[A-Za-z]/.test(exec), 'coluna Chart não pode conter sufixo ~C/~I/~P/~N');
    assert.ok(!/conversation_id/.test(exec), 'coluna Chart não expõe conversation_id cru');
    const r9 = linhaDe(exec, '>#9<');
    assert.ok(r9.includes('paineis-linha-vermelha') && r9.includes('CISU necessário'), 'alerta 1 vermelho CISU necessário');
    assert.ok(r9.includes('01:00:00'), 'duração formatada');
    const r10 = linhaDe(exec, '>#10<');
    assert.ok(r10.includes('paineis-linha-roxa') && r10.includes('Origem=Destino'), 'alerta 4 roxo Origem=Destino');
    assert.ok(r10.includes('Programada'), 'programada junto com alerta');
    const r11 = linhaDe(exec, '>#11<');
    assert.ok(r11.includes('paineis-linha-laranja') && r11.includes('Não atribuído'), 'alerta 3 laranja Não atribuído');
    assert.ok(!r11.includes('~'), 'linha não atribuída sem sufixo ~N visível');
    const r12 = linhaDe(exec, '>#12<');
    assert.ok(r12.includes('paineis-linha-amarela') && r12.includes('Programada'), 'programada em amarelo');
    assert.ok(!r12.includes('paineis-badge-verde'), 'programada não recebe badge Normal');
    assert.ok(!r12.includes('~'), 'linha programada sem sufixo ~P visível');
    const r13 = linhaDe(exec, '>#13<');
    assert.ok(!/paineis-linha-/.test(r13) && r13.includes('Normal'), 'linha normal sem cor de alerta');
    assert.ok(r13.includes('—'), 'retorno nulo vira —');

    // Gráficos criados (3)
    assert.strictEqual(chartInstances.length, 3, 'três gráficos criados');
    const porCanvas = {};
    chartInstances.forEach(inst => { porCanvas[inst.ctx.canvasId] = inst; });
    const gDmp = porCanvas['paineisChartDmpGerencia'];
    const gAbertas = porCanvas['paineisChartOcorrenciasAbertas'];
    const gResp = porCanvas['paineisChartResponsabilidade'];
    assert.ok(gDmp && gAbertas && gResp, 'instâncias por canvas');

    assert.strictEqual(gDmp.config.type, 'bar');
    assert.deepStrictEqual(plain(gDmp.config.data.labels), ['GRCO', 'GRSU']);
    assert.deepStrictEqual(plain(gDmp.config.data.datasets[0].data), [25000, 30000]);
    assert.deepStrictEqual(plain(gDmp.config.data.datasets[0].backgroundColor), ['#0284c7', '#16a34a']);
    assert.strictEqual(gDmp.config.options.maintainAspectRatio, false);
    assert.strictEqual(gDmp.config.options.indexAxis, 'y');
    assert.strictEqual(gDmp.config.options.scales.x.ticks.callback(25000), '06:56');
    assert.strictEqual(gDmp.config.options.plugins.tooltip.callbacks.label({ dataIndex: 0, raw: 25000, parsed: { x: 25000 } }), 'GRCO: DMP 06:56:40 · QD002 2');

    assert.strictEqual(gAbertas.config.type, 'bar');
    assert.deepStrictEqual(plain(gAbertas.config.data.labels), ['Parada', 'Vazamento <script>']);
    assert.deepStrictEqual(plain(gAbertas.config.data.datasets[0].data), [4, 2]);
    assert.strictEqual(gAbertas.config.options.maintainAspectRatio, false);
    assert.strictEqual(gAbertas.config.options.plugins.tooltip.callbacks.label({ dataIndex: 0 }), 'Parada: 4 conversa(s) aberta(s)');

    assert.strictEqual(gResp.config.type, 'doughnut');
    assert.deepStrictEqual(plain(gResp.config.data.labels), ['DESO', 'Iguá', 'Terceiros', 'Não identificado']);
    assert.deepStrictEqual(plain(gResp.config.data.datasets[0].data), [3, 2, 1, 4]);
    assert.strictEqual(gResp.config.options.maintainAspectRatio, false);
    assert.strictEqual(gResp.config.options.plugins.tooltip.callbacks.label({ parsed: 3, label: 'DESO' }), 'DESO: 3 (30%)');
});

check('nova renderização destrói as instâncias anteriores dos gráficos', () => {
    const primeiras = chartInstances.slice();
    sandbox.paineisRender(JSON.parse(JSON.stringify(fixture)));
    assert.strictEqual(primeiras.length, 3);
    assert.ok(primeiras.every(i => i.destroyed), 'instâncias antigas destruídas');
    assert.strictEqual(chartInstances.length, 6, 'novas instâncias criadas');
    assert.ok(chartInstances.slice(3).every(i => !i.destroyed), 'instâncias novas ativas');
});

check('sem Chart.js: não quebra e mantém tabelas e totais', () => {
    const antes = chartInstances.length;
    const chartReal = sandbox.Chart;
    sandbox.Chart = undefined;
    try {
        sandbox.paineisRender(JSON.parse(JSON.stringify(fixture)));
        assert.ok(chartInstances.every(i => i.destroyed), 'instâncias antigas destruídas mesmo sem Chart');
        assert.strictEqual(chartInstances.length, antes, 'nenhum gráfico novo sem Chart');
        assert.ok(getEl('paineis-dmp-gerencia-grafico').innerHTML.includes('Chart.js não carregado'), 'fallback no gráfico DMP');
        assert.ok(getEl('paineis-dmp-gerencia-tabela').innerHTML.includes('GRCO'), 'tabela DMP permanece');
        assert.ok(getEl('paineis-ocorrencias-abertas-grafico').innerHTML.includes('Chart.js não carregado'), 'fallback no gráfico de abertas');
        assert.ok(getEl('paineis-ocorrencias-abertas').innerHTML.includes('Parada'), 'tabela de abertas permanece');
        assert.ok(getEl('paineis-responsabilidade').innerHTML.includes('Chart.js não carregado'), 'fallback no doughnut');
        assert.ok(getEl('paineis-responsabilidade').innerHTML.includes('Não identificado'), 'legenda de responsabilidade permanece');
    } finally {
        sandbox.Chart = chartReal;
    }
});

check('Chart.js lançando exceção não derruba a renderização', () => {
    const antes = chartInstances.length;
    ChartMock.throwOnNew = true;
    try {
        sandbox.paineisRender(JSON.parse(JSON.stringify(fixture)));
        assert.strictEqual(chartInstances.length, antes, 'instâncias não criadas quando Chart lança');
        assert.ok(getEl('paineis-dmp-gerencia-tabela').innerHTML.includes('GRCO'), 'tabela DMP permanece');
        assert.ok(getEl('paineis-cisu-abertura').innerHTML.includes('#101'), 'CISU de abertura permanece');
    } finally {
        ChartMock.throwOnNew = false;
    }
});

check('estado vazio: mensagens próprias, zeros formatados e nenhum gráfico novo', () => {
    const antes = chartInstances.length;
    const vazio = {
        meta: {
            carga: 'c', atualizada_em: '2026-12-28T12:00:00Z', inicio: '2026-01-01', fim: '2026-12-28',
            fuso: 'America/Maceio', aproximado: [], listas_truncadas: [], total_conversas: 0
        },
        cisu_abertura: [], cisu_fechamento: [], responsabilidade: [],
        dmp: { qd002: 0, qd003_segundos: 0, dmp_segundos: 0 },
        dmp_gerencia: [], ocorrencias_abertas: [], em_execucao: [],
        soma_nao_programadas: { qd002: 0, qd003_segundos: 0, dmp_segundos: 0 },
        soma_nao_programadas_criacao: { qd002: 0, qd003_horas: 0, dmp_horas: 0 }
    };
    sandbox.paineisRender(vazio);
    assert.ok(chartInstances.every(i => i.destroyed), 'instâncias anteriores destruídas');
    assert.strictEqual(chartInstances.length, antes, 'nenhum gráfico em estado vazio');
    assert.ok(getEl('paineis-cisu-abertura').innerHTML.includes('Nenhum CISU de abertura pendente.'), 'vazio CISU abertura');
    assert.ok(getEl('paineis-cisu-fechamento').innerHTML.includes('Nenhum CISU de fechamento pendente.'), 'vazio CISU fechamento');
    assert.ok(getEl('paineis-responsabilidade').innerHTML.includes('Nenhum chamado aberto por responsabilidade no momento.'), 'vazio responsabilidade');
    assert.ok(getEl('paineis-ocorrencias-abertas').innerHTML.includes('Nenhuma ocorrência aberta no snapshot.'), 'vazio ocorrências abertas');
    assert.strictEqual(getEl('paineis-ocorrencias-abertas-grafico').innerHTML, '', 'sem canvas de abertas no vazio');
    assert.ok(getEl('paineis-em-execucao').innerHTML.includes('Nenhuma ocorrência em execução no snapshot.'), 'vazio em execução');
    assert.ok(getEl('paineis-dmp-gerencia-tabela').innerHTML.includes('Nenhuma DMP enquadrada no período.'), 'vazio DMP gerência');
    assert.strictEqual(getEl('paineis-dmp-gerencia-grafico').innerHTML, '', 'sem canvas de DMP no vazio');
    assert.ok(getEl('paineis-resumo').innerHTML.includes('00:00:00') && getEl('paineis-resumo').innerHTML.includes('00:00'), 'zeros formatados nos cards DMP');
    assert.ok(getEl('paineis-criacao').innerHTML.includes('0.00 h') && getEl('paineis-criacao').innerHTML.includes('0.0000 h'), 'zeros formatados na base de criação');
    assert.ok(getEl('paineis-avisos').classList.contains('hidden'), 'avisos ocultos no vazio');
    assert.strictEqual(getEl('paineis-avisos').innerHTML, '', 'sem avisos no vazio');
    assert.ok(getEl('paineis-atualizado').textContent.includes('Dados atualizados em 28/12/2026 09:00'), 'frescor no vazio');
});

// ------------------------------------------------------------------
// 4. Ciclo de vida: iniciar, carregar, validar, erro escapado
// ------------------------------------------------------------------
async function esperarCarregar() {
    for (let i = 0; i < 50; i++) {
        if (!vmGet('paineisEstado.carregando')) return;
        await new Promise(resolve => setImmediate(resolve));
    }
    throw new Error('timeout aguardando paineisCarregar');
}

(async () => {
    vmRun('paineisEstado.carregado = false; paineisEstado.carregando = false; paineisEstado.dados = null; paineisEstado.inicio = ""; paineisEstado.fim = "";');
    repGetCalls = [];
    repGetImpl = async function () { return JSON.parse(JSON.stringify(fixture)); };
    getEl('paineis-inicio').value = '';
    getEl('paineis-fim').value = '';
    getEl('paineis-btn-atualizar').disabled = false;

    const agora = new Date();
    const partesMaceio = {};
    new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Maceio', year: 'numeric', month: '2-digit', day: '2-digit' })
        .formatToParts(agora).forEach(p => { partesMaceio[p.type] = p.value; });
    const inicioEsperado = partesMaceio.year + '-01-01';
    const fimEsperado = partesMaceio.year + '-' + partesMaceio.month + '-' + partesMaceio.day;

    sandbox.paineisIniciar();
    assert.strictEqual(getEl('paineis-inicio').value, inicioEsperado, 'início padrão = 1º de janeiro do ano corrente em America/Maceio');
    assert.strictEqual(getEl('paineis-fim').value, fimEsperado, 'fim padrão = hoje em America/Maceio');
    sandbox.paineisIniciar();
    sandbox.paineisIniciar();
    assert.strictEqual(repGetCalls.length, 1, 'carrega uma única vez ao entrar, sem concorrência');
    assert.strictEqual(repGetCalls[0].acao, 'paineis');
    assert.deepStrictEqual(repGetCalls[0].params, { inicio: inicioEsperado, fim: fimEsperado });
    assert.strictEqual(getEl('paineis-status').classList.contains('hidden'), false, 'status de carregamento visível');
    assert.ok(getEl('paineis-status').innerHTML.includes('Carregando painéis'), 'mensagem de carregamento');
    assert.strictEqual(getEl('paineis-btn-atualizar').disabled, true, 'botão desabilitado durante carga');
    await esperarCarregar();
    assert.strictEqual(vmGet('paineisEstado.carregado'), true);
    assert.strictEqual(vmGet('paineisEstado.inicio'), inicioEsperado, 'período carregado registrado (início)');
    assert.strictEqual(vmGet('paineisEstado.fim'), fimEsperado, 'período carregado registrado (fim)');
    assert.strictEqual(getEl('paineis-btn-atualizar').disabled, false, 'botão reabilitado após carga');
    assert.ok(getEl('paineis-status').classList.contains('bg-emerald-50'), 'status de sucesso');
    assert.ok(getEl('paineis-status').innerHTML.includes('Painéis atualizados'), 'texto de sucesso');
    assert.ok(getEl('paineis-em-execucao').innerHTML.includes('>#9<'), 'dados renderizados após carga (Chart sem sufixo)');
    ok++;
    console.log('ok - paineisIniciar define datas padrão e carrega uma única vez');

    // Ao reentrar já carregado com o mesmo período, não busca de novo nem sobrescreve as datas.
    sandbox.paineisIniciar();
    assert.strictEqual(repGetCalls.length, 1, 'não recarrega ao reentrar com dados frescos do mesmo período');
    assert.strictEqual(getEl('paineis-inicio').value, inicioEsperado, 'datas preenchidas não são sobrescritas');
    assert.strictEqual(getEl('paineis-fim').value, fimEsperado, 'datas preenchidas não são sobrescritas');

    // Trocar o período dentro da janela de 5 min força nova consulta ao voltar para a aba.
    getEl('paineis-inicio').value = '2026-12-01';
    getEl('paineis-fim').value = '2026-12-15';
    const chamadasAntesTroca = repGetCalls.length;
    sandbox.paineisIniciar();
    assert.strictEqual(repGetCalls.length, chamadasAntesTroca + 1, 'mudança de período recarrega mesmo com cache de 5 min fresco');
    assert.strictEqual(repGetCalls[chamadasAntesTroca].acao, 'paineis');
    assert.deepStrictEqual(repGetCalls[chamadasAntesTroca].params, { inicio: '2026-12-01', fim: '2026-12-15' });
    await esperarCarregar();
    assert.strictEqual(vmGet('paineisEstado.inicio'), '2026-12-01', 'período carregado atualizado após sucesso (início)');
    assert.strictEqual(vmGet('paineisEstado.fim'), '2026-12-15', 'período carregado atualizado após sucesso (fim)');
    assert.strictEqual(getEl('paineis-inicio').value, '2026-12-01', 'datas preenchidas não são sobrescritas');
    assert.strictEqual(getEl('paineis-fim').value, '2026-12-15', 'datas preenchidas não são sobrescritas');

    // Atualizar manual usa o período informado.
    getEl('paineis-inicio').value = '2026-11-01';
    getEl('paineis-fim').value = '2026-11-30';
    await sandbox.paineisCarregar();
    assert.strictEqual(repGetCalls.length, 3, 'atualização manual consulta de novo');
    assert.deepStrictEqual(repGetCalls[2], { acao: 'paineis', params: { inicio: '2026-11-01', fim: '2026-11-30' } });
    assert.strictEqual(vmGet('paineisEstado.inicio'), '2026-11-01', 'período manual carregado registrado (início)');
    assert.strictEqual(vmGet('paineisEstado.fim'), '2026-11-30', 'período manual carregado registrado (fim)');
    ok++;
    console.log('ok - paineisCarregar envia o período escolhido em repGet("paineis", {inicio, fim})');

    // Período inválido: não consulta e mostra erro.
    getEl('paineis-inicio').value = '2026-12-31';
    getEl('paineis-fim').value = '2026-12-01';
    await sandbox.paineisCarregar();
    assert.strictEqual(repGetCalls.length, 3, 'período inválido não chama repGet');
    assert.ok(getEl('paineis-status').classList.contains('bg-red-50'), 'status de erro');
    assert.ok(getEl('paineis-status').innerHTML.includes('data inicial'), 'mensagem de validação do período');
    assert.strictEqual(vmGet('paineisEstado.inicio'), '2026-11-01', 'período inválido não altera o período carregado (início)');
    assert.strictEqual(vmGet('paineisEstado.fim'), '2026-11-30', 'período inválido não altera o período carregado (fim)');
    ok++;
    console.log('ok - paineisCarregar valida data inicial menor ou igual à final');

    // Concorrência: segunda chamada enquanto a primeira está pendente é ignorada.
    getEl('paineis-inicio').value = '2026-01-01';
    getEl('paineis-fim').value = '2026-12-31';
    let resolver = null;
    repGetImpl = function () {
        return new Promise(function (resolve) { resolver = resolve; });
    };
    const p1 = sandbox.paineisCarregar();
    const p2 = sandbox.paineisCarregar();
    assert.strictEqual(repGetCalls.length, 4, 'chamada concorrente não dispara nova consulta');
    resolver(JSON.parse(JSON.stringify(fixture)));
    await p1;
    await p2;
    assert.strictEqual(vmGet('paineisEstado.carregando'), false, 'flag de carregamento liberada');
    ok++;
    console.log('ok - paineisCarregar evita consultas concorrentes');

    // Erro do backend: mensagem escapada no status e período anterior preservado.
    const inicioAnterior = vmGet('paineisEstado.inicio');
    const fimAnterior = vmGet('paineisEstado.fim');
    const ultimaAnterior = vmGet('paineisEstado.ultimaCarga');
    getEl('paineis-inicio').value = '2026-02-01';
    getEl('paineis-fim').value = '2026-02-28';
    repGetImpl = async function () {
        throw new Error('<script>alert("x")</script>');
    };
    await sandbox.paineisCarregar();
    assert.strictEqual(vmGet('paineisEstado.inicio'), inicioAnterior, 'erro não sobrescreve o período carregado (início)');
    assert.strictEqual(vmGet('paineisEstado.fim'), fimAnterior, 'erro não sobrescreve o período carregado (fim)');
    assert.strictEqual(vmGet('paineisEstado.ultimaCarga'), ultimaAnterior, 'erro não renova o frescor');
    const statusHtml = getEl('paineis-status').innerHTML;
    assert.ok(getEl('paineis-status').classList.contains('bg-red-50'), 'status de erro no catch');
    assert.ok(statusHtml.includes('Não foi possível carregar os painéis:'), 'prefixo do erro');
    assert.ok(statusHtml.includes('&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt;'), 'err.message escapado: ' + statusHtml);
    assert.ok(!statusHtml.includes('<script>'), 'sem HTML cru no status de erro');
    assert.strictEqual(getEl('paineis-btn-atualizar').disabled, false, 'botão reabilitado após erro');
    assert.strictEqual(vmGet('paineisEstado.carregando'), false, 'flag liberada após erro');
    ok++;
    console.log('ok - erro de repGet é exibido escapado no status');

    // Após erro, o período novo não é considerado fresco: reentrar na aba recarrega.
    repGetImpl = async function () { return JSON.parse(JSON.stringify(fixture)); };
    const chamadasAntesReentradaErro = repGetCalls.length;
    sandbox.paineisIniciar();
    assert.strictEqual(repGetCalls.length, chamadasAntesReentradaErro + 1, 'período novo após erro não é tratado como fresco');
    await esperarCarregar();
    assert.strictEqual(vmGet('paineisEstado.inicio'), '2026-02-01', 'período novo registrado somente após nova carga com sucesso (início)');
    assert.strictEqual(vmGet('paineisEstado.fim'), '2026-02-28', 'período novo registrado somente após nova carga com sucesso (fim)');

    // Form submit: previne default e dispara atualização.
    repGetImpl = async function () { return JSON.parse(JSON.stringify(fixture)); };
    let prevenido = false;
    const antesSubmit = repGetCalls.length;
    sandbox.paineisAtualizar({ preventDefault: function () { prevenido = true; } });
    await esperarCarregar();
    assert.strictEqual(prevenido, true, 'paineisAtualizar chama preventDefault');
    assert.strictEqual(repGetCalls.length, antesSubmit + 1, 'paineisAtualizar dispara paineisCarregar');
    ok++;
    console.log('ok - paineisAtualizar previne o submit e recarrega');

    // ------------------------------------------------------------------
    // 5. Atualização automática a cada 5 min enquanto a aba está ativa
    // ------------------------------------------------------------------
    function resetarPaineis() {
        timersAtivos.clear();
        clearTimeoutCalls.length = 0;
        vmRun('paineisEstado.carregado = false; paineisEstado.carregando = false; paineisEstado.dados = null; paineisEstado.inicio = ""; paineisEstado.fim = ""; paineisEstado.abaAtiva = false; paineisEstado.timer = null; paineisEstado.ultimaCarga = 0;');
        repGetCalls = [];
        repGetImpl = async function () { return JSON.parse(JSON.stringify(fixture)); };
        getEl('paineis-inicio').value = '2026-01-01';
        getEl('paineis-fim').value = '2026-12-28';
        getEl('paineis-btn-atualizar').disabled = false;
    }
    const timersAtivosLista = () => Array.from(timersAtivos.values());

    resetarPaineis();
    sandbox.paineisIniciar();
    await esperarCarregar();
    assert.strictEqual(repGetCalls.length, 1, 'carga inicial única');
    assert.strictEqual(vmGet('paineisEstado.abaAtiva'), true, 'aba marcada como ativa ao iniciar');
    let ativos = timersAtivosLista();
    assert.strictEqual(ativos.length, 1, 'um único timer agendado após a carga');
    assert.strictEqual(ativos[0].delay, 300000, 'próxima atualização em 300000 ms (5 min)');
    assert.strictEqual(vmGet('paineisEstado.timer'), ativos[0].id, 'estado guarda o id do timer');
    assert.ok(vmGet('paineisEstado.ultimaCarga') > 0, 'última carga bem-sucedida registrada');
    ok++;
    console.log('ok - após paineisCarregar agenda o próximo ciclo com setTimeout de 300000 ms');

    const timerAtual = ativos[0].id;
    const disparoGuardado = ativos[0].fn;
    sandbox.paineisDesativar();
    assert.strictEqual(vmGet('paineisEstado.abaAtiva'), false, 'aba marcada como inativa ao sair');
    assert.strictEqual(vmGet('paineisEstado.timer'), null, 'referência do timer limpa ao sair');
    assert.strictEqual(timersAtivos.size, 0, 'timer pendente removido ao sair');
    assert.ok(clearTimeoutCalls.includes(timerAtual), 'clearTimeout chamado com o timer pendente');
    const antesDoDisparo = repGetCalls.length;
    disparoGuardado();
    assert.strictEqual(repGetCalls.length, antesDoDisparo, 'timer não dispara carga com aba inativa');
    assert.strictEqual(timersAtivos.size, 0, 'não reagenda com aba inativa');
    assert.strictEqual(vmGet('paineisEstado.timer'), null, 'timer continua nulo com aba inativa');
    ok++;
    console.log('ok - paineisDesativar cancela timer com clearTimeout e impede disparo com aba inativa');

    sandbox.paineisIniciar();
    ativos = timersAtivosLista();
    assert.strictEqual(repGetCalls.length, antesDoDisparo, 'dados frescos não recarregam ao voltar para a aba');
    assert.strictEqual(vmGet('paineisEstado.abaAtiva'), true, 'aba reativada ao voltar');
    assert.strictEqual(ativos.length, 1, 'timer reagendado ao voltar com dados frescos');
    assert.strictEqual(ativos[0].delay, 300000, 'reagendamento fresco em 5 min');
    assert.notStrictEqual(ativos[0].id, timerAtual, 'novo timer criado ao voltar');
    sandbox.paineisDesativar();
    vmRun('paineisEstado.ultimaCarga = Date.now() - (paineisIntervaloAtualizacaoMs - 1000);');
    const antesLimiteFresco = repGetCalls.length;
    sandbox.paineisIniciar();
    assert.strictEqual(repGetCalls.length, antesLimiteFresco, 'menos de 5 min desde a última carga ainda é fresco');
    assert.strictEqual(timersAtivos.size, 1, 'reagenda no limite fresco');
    sandbox.paineisDesativar();
    vmRun('paineisEstado.ultimaCarga = Date.now() - paineisIntervaloAtualizacaoMs - 1000;');
    const antesVencido = repGetCalls.length;
    sandbox.paineisIniciar();
    assert.strictEqual(repGetCalls.length, antesVencido + 1, 'dados vencidos recarregam ao voltar para a aba');
    await esperarCarregar();
    assert.strictEqual(vmGet('paineisEstado.carregado'), true, 'dados renovados após recarga');
    ativos = timersAtivosLista();
    assert.strictEqual(ativos.length, 1, 'reagenda após recarga de dados vencidos');
    assert.strictEqual(ativos[0].delay, 300000, 'recarga de dados vencidos reagenda em 5 min');
    ok++;
    console.log('ok - volta para a aba reagenda sem recarregar se fresco e recarrega se vencido');

    const timerAntesReentradas = vmGet('paineisEstado.timer');
    const chamadasAntesReentradas = repGetCalls.length;
    sandbox.paineisIniciar();
    sandbox.paineisIniciar();
    sandbox.paineisIniciar();
    assert.strictEqual(timersAtivos.size, 1, 'paineisIniciar repetido mantém um único timer');
    assert.strictEqual(repGetCalls.length, chamadasAntesReentradas, 'reentradas frescas não recarregam');
    assert.ok(clearTimeoutCalls.includes(timerAntesReentradas), 'timer anterior cancelado antes de reagendar');
    const timerUnico = vmGet('paineisEstado.timer');
    assert.notStrictEqual(timerUnico, timerAntesReentradas, 'reagendamento cria novo timer');
    const pA = sandbox.paineisCarregar();
    const pB = sandbox.paineisCarregar();
    assert.strictEqual(repGetCalls.length, chamadasAntesReentradas + 1, 'carga concorrente não duplica consulta');
    await pA;
    await pB;
    assert.strictEqual(timersAtivos.size, 1, 'um único timer após cargas concorrentes');
    assert.strictEqual(timersAtivosLista()[0].delay, 300000, 'timer único com 5 min');
    ok++;
    console.log('ok - chamadas repetidas de paineisIniciar/paineisCarregar não duplicam timers');

    const timerParaDisparar = vmGet('paineisEstado.timer');
    const antesDisparoAtivo = repGetCalls.length;
    dispararTimer(timerParaDisparar);
    assert.strictEqual(repGetCalls.length, antesDisparoAtivo + 1, 'timer ativo dispara nova carga');
    await esperarCarregar();
    assert.strictEqual(timersAtivos.size, 1, 'reagenda após carga disparada pelo timer');
    assert.strictEqual(timersAtivosLista()[0].delay, 300000, 'novo ciclo de 5 min após disparo');
    const timerSobreposto = timersAtivosLista()[0];
    const chamadaSobrepostaFn = timerSobreposto.fn;
    let resolverSobreposto = null;
    repGetImpl = function () {
        return new Promise(function (resolve) { resolverSobreposto = resolve; });
    };
    const antesSobreposto = repGetCalls.length;
    const pSobreposto = sandbox.paineisCarregar();
    assert.strictEqual(repGetCalls.length, antesSobreposto + 1, 'carga em andamento inicia uma consulta');
    assert.strictEqual(timersAtivos.size, 0, 'timer pendente é cancelado ao iniciar a carga');
    chamadaSobrepostaFn();
    assert.strictEqual(repGetCalls.length, antesSobreposto + 1, 'timer durante carga não abre outra consulta');
    assert.strictEqual(vmGet('paineisEstado.carregando'), true, 'carga atual continua em andamento');
    resolverSobreposto(JSON.parse(JSON.stringify(fixture)));
    await pSobreposto;
    assert.strictEqual(timersAtivos.size, 1, 'fim da carga atual reagenda um único timer');
    assert.strictEqual(timersAtivosLista()[0].delay, 300000, 'reagendamento após carga em andamento é de 5 min');
    repGetImpl = async function () { return JSON.parse(JSON.stringify(fixture)); };
    ok++;
    console.log('ok - timer dispara nova carga e não sobrepõe carregamento em andamento');

    const timerAntesManual = vmGet('paineisEstado.timer');
    const antesManual = repGetCalls.length;
    let prevenidoManual = false;
    sandbox.paineisAtualizar({ preventDefault: function () { prevenidoManual = true; } });
    assert.strictEqual(prevenidoManual, true, 'paineisAtualizar previne default no manual');
    await esperarCarregar();
    assert.strictEqual(repGetCalls.length, antesManual + 1, 'atualização manual consulta na hora');
    assert.ok(clearTimeoutCalls.includes(timerAntesManual), 'timer pendente cancelado na atualização manual');
    const ativosManual = timersAtivosLista();
    assert.strictEqual(ativosManual.length, 1, 'atualização manual agenda um único próximo ciclo');
    assert.notStrictEqual(ativosManual[0].id, timerAntesManual, 'atualização manual cria novo timer');
    assert.strictEqual(ativosManual[0].delay, 300000, 'atualização manual reagenda em 5 min');
    sandbox.paineisDesativar();
    assert.strictEqual(timersAtivos.size, 0, 'desativar limpa o timer após uso manual');
    ok++;
    console.log('ok - atualização manual pelo botão/filtro recarrega na hora e reagenda o timer');

    console.log('PAINEIS FRONTEND: ' + ok + ' grupos ALL PASSED');
})().catch(err => {
    console.error('FALHOU:', err && err.stack ? err.stack : err);
    process.exit(1);
});
