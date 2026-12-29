'use strict';

// PDF do DMP Evolução: inclui o gráfico selecionado na tela (linha ou barras).
// Verifica a captura do canvas (com fundo branco e fallback toBase64Image), a
// passagem das opções do botão PDF até repPdfDocumento e o desenho da seção do
// gráfico no PDF (tamanho, proporção e quebra de página).

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');

function extractFn(text, name) {
    const re = new RegExp('(?:^|\\n)( {8})(?:async )?function ' + name + '\\([\\s\\S]*?\\n\\1\\}');
    const m = text.match(re);
    if (!m) throw new Error('função não encontrada: ' + name);
    return m[0].trim();
}

// ---------------- captura do gráfico (repDmpCapturarGrafico) ----------------

function criarContextoCaptura() {
    const canvasCtx = {
        fillStyle: '',
        fillRectArgs: null,
        drawImageArgs: null,
        fillRect: function (x, y, w, h) { this.fillRectArgs = [x, y, w, h]; },
        drawImage: function (img, x, y) { this.drawImageArgs = [img, x, y]; }
    };
    const canvasCopia = {
        width: 0,
        height: 0,
        ultimoDataUrl: 'image/png',
        getContext: function (tipo) { return tipo === '2d' ? canvasCtx : null; },
        toDataURL: function (tipo) { return 'data:' + (tipo || 'image/png') + ';base64,ABC'; }
    };
    const criarElemento = function (tag) {
        if (tag === 'canvas') return canvasCopia;
        return null;
    };
    const warnings = [];
    const ctx = {
        document: { createElement: criarElemento },
        console: { warn: function () { warnings.push(Array.prototype.slice.call(arguments)); }, log: function () {} },
        warnings: warnings,
        canvasCtx: canvasCtx,
        canvasCopia: canvasCopia
    };
    vm.createContext(ctx);
    vm.runInContext(
        "let dmpChartEvolucaoInstance = null;\n" +
        "let dmpChartTipo = 'line';\n" +
        "function __setDmp(inst, tipo) { dmpChartEvolucaoInstance = inst; if (tipo) dmpChartTipo = tipo; }\n" +
        extractFn(html, 'repDmpCapturarGrafico'),
        ctx
    );
    return ctx;
}

function grupoCaptura() {
    const ctx = criarContextoCaptura();
    assert.strictEqual(ctx.repDmpCapturarGrafico(), null, 'sem gráfico desenhado retorna null');

    ctx.__setDmp({ canvas: { width: 800, height: 300 } }, 'line');
    const linha = ctx.repDmpCapturarGrafico();
    assert.ok(linha, 'captura com canvas disponível');
    assert.strictEqual(linha.dataUrl, 'data:image/png;base64,ABC');
    assert.strictEqual(linha.titulo, 'Gráfico — DMP por mês (linhas)');
    assert.strictEqual(linha.legenda, 'Horas por chamado enquadrado (QD003 / QD002), por regional');
    assert.strictEqual(ctx.canvasCopia.width, 800);
    assert.strictEqual(ctx.canvasCopia.height, 300);
    assert.strictEqual(ctx.canvasCtx.fillStyle, '#ffffff', 'fundo branco aplicado antes do gráfico');
    assert.deepStrictEqual(ctx.canvasCtx.fillRectArgs, [0, 0, 800, 300]);
    assert.strictEqual(ctx.canvasCtx.drawImageArgs[0].width, 800, 'desenha o canvas original');
    assert.deepStrictEqual(ctx.canvasCtx.drawImageArgs.slice(1), [0, 0]);

    ctx.__setDmp({ canvas: { width: 800, height: 300 } }, 'bar');
    const barra = ctx.repDmpCapturarGrafico();
    assert.strictEqual(barra.titulo, 'Gráfico — DMP por mês (barras)', 'tipo selecionado refletido no título');

    // Sem canvas utilizável: cai no fallback toBase64Image da instância.
    ctx.__setDmp({ toBase64Image: function (tipo) { return 'data:image/png;base64,FALLBACK'; } }, 'line');
    const fallback = ctx.repDmpCapturarGrafico();
    assert.ok(fallback);
    assert.strictEqual(fallback.dataUrl, 'data:image/png;base64,FALLBACK');

    // Canvas quebrado + toBase64Image funciona: usa o fallback.
    ctx.document.createElement = function () { return null; };
    ctx.__setDmp({ canvas: { width: 800, height: 300 }, toBase64Image: function () { return 'data:image/png;base64,FALLBACK2'; } }, 'bar');
    const fallback2 = ctx.repDmpCapturarGrafico();
    assert.ok(fallback2);
    assert.strictEqual(fallback2.dataUrl, 'data:image/png;base64,FALLBACK2');
    assert.strictEqual(fallback2.titulo, 'Gráfico — DMP por mês (barras)');
    ctx.document.createElement = criarContextoCaptura().document.createElement;

    // Retorno inválido: null, sem lançar.
    ctx.__setDmp({ toBase64Image: function () { return 'nao-e-data-url'; } }, 'line');
    assert.strictEqual(ctx.repDmpCapturarGrafico(), null);

    // Exceção: null + warn.
    const antes = ctx.warnings.length;
    ctx.__setDmp({ get canvas() { throw new Error('boom'); }, toBase64Image: function () { return 'data:image/png;base64,X'; } }, 'line');
    assert.strictEqual(ctx.repDmpCapturarGrafico(), null);
    assert.strictEqual(ctx.warnings.length, antes + 1, 'falha gera warn');
    assert.ok(/não foi possível capturar o gráfico/i.test(ctx.warnings[ctx.warnings.length - 1][0]));
}

// ---------------- repPdfDocumento com a seção do gráfico ----------------

function criarDocFake(opcoes) {
    const o = opcoes || {};
    const doc = {
        chamadas: [],
        paginas: 1,
        textos: [],
        imagens: [],
        addPage: function () { doc.paginas += 1; },
        setPage: function (n) { doc.chamadas.push(['setPage', n]); },
        getNumberOfPages: function () { return doc.paginas; },
        setFont: function () { doc.chamadas.push(['setFont'].concat(Array.prototype.slice.call(arguments))); },
        setFontSize: function () { doc.chamadas.push(['setFontSize'].concat(Array.prototype.slice.call(arguments))); },
        setTextColor: function () {},
        setDrawColor: function () {},
        setFillColor: function () {},
        setLineWidth: function () {},
        getTextWidth: function (t) { return String(t == null ? '' : t).length * 1.6; },
        splitTextToSize: function (t) { return [String(t == null ? '' : t)]; },
        text: function (t, x, y, opts) { doc.textos.push({ t: t, x: x, y: y, opts: opts }); },
        line: function () {},
        rect: function () {},
        roundedRect: function () { doc.chamadas.push(['roundedRect'].concat(Array.prototype.slice.call(arguments))); },
        getImageProperties: function () { return o.props || { width: 800, height: 300 }; },
        addImage: function () { doc.imagens.push(Array.prototype.slice.call(arguments)); },
        save: function (nome) { doc.salvo = nome; }
    };
    return doc;
}

function criarContextoPdf() {
    const ctx = { console: console };
    vm.createContext(ctx);
    const prelude = [
        "const REP_PDF_AZUL = [15, 71, 97];",
        "const REP_PDF_VERDE = [35, 150, 76];",
        "const REP_PDF_CINZA = [100, 116, 139];",
        "const REP_PDF_LINHA = [226, 232, 240];",
        "const REP_PDF_ZEBRA = [248, 250, 252];"
    ].join('\n') + '\n';
    const fns = ['repPdfTexto', 'repPdfTextoSimples', 'repPdfCorTexto',
        'repFmtValor', 'repMetaTexto', 'repPdfDocumento']
        .map(function (nome) { return extractFn(html, nome); })
        .join('\n');
    vm.runInContext(prelude + fns, ctx);
    return ctx;
}

const BLOCO = {
    titulo: 'DMP por mês (horas)',
    colunas: [
        { campo: 'linha', rotulo: 'Regional', tipo: 'texto' },
        { campo: 'm202611', rotulo: 'nov/26', tipo: 'texto' },
        { campo: 'total', rotulo: 'Período', tipo: 'texto' }
    ],
    linhas: [{ linha: 'GERAL', m202611: '04:00 h', total: '04:00 h' }],
    total: 1
};
const DADOS = { titulo: 'DMP Evolução', meta: { periodo: '01/10/2026 a 31/12/2026' }, blocos: [BLOCO] };
const GRAFICO = {
    dataUrl: 'data:image/png;base64,CHART',
    titulo: 'Gráfico — DMP por mês (linhas)',
    legenda: 'Horas por chamado enquadrado (QD003 / QD002), por regional'
};

function grupoPdfComGrafico() {
    const ctx = criarContextoPdf();
    const doc = criarDocFake();
    function JsPDF() { return doc; }
    const saida = ctx.repPdfDocumento(DADOS, JsPDF, null, { grafico: GRAFICO });
    assert.strictEqual(saida, doc);
    assert.strictEqual(doc.imagens.length, 1, 'gráfico incluído uma vez');
    const img = doc.imagens[0];
    assert.strictEqual(img[0], GRAFICO.dataUrl);
    assert.strictEqual(img[1], 'PNG');
    assert.strictEqual(img[2], 43.5, 'x centralizado (margem 16 + (265-210)/2)');
    assert.ok(img[3] > 30 && img[3] < 120, 'y do gráfico dentro da área útil');
    assert.strictEqual(img[4], 210, 'largura de 210 mm');
    assert.strictEqual(img[5], 78.75, 'altura proporcional (210 * 300/800)');
    assert.ok(doc.textos.some(function (t) { return String(t.t).indexOf('DMP por mês (linhas)') !== -1; }),
        'título do gráfico desenhado');
    assert.ok(doc.textos.some(function (t) { return String(t.t).indexOf('Horas por chamado enquadrado') !== -1; }),
        'legenda do gráfico desenhada');
    assert.ok(doc.chamadas.some(function (c) { return c[0] === 'setPage'; }), 'numeração de páginas aplicada');
}

function grupoPdfSemGrafico() {
    const ctx = criarContextoPdf();
    const doc = criarDocFake();
    function JsPDF() { return doc; }
    ctx.repPdfDocumento(DADOS, JsPDF, null);
    assert.strictEqual(doc.imagens.length, 0, 'sem opções não inclui gráfico');

    const doc2 = criarDocFake();
    function JsPDF2() { return doc2; }
    ctx.repPdfDocumento(DADOS, JsPDF2, null, { grafico: null });
    assert.strictEqual(doc2.imagens.length, 0, 'gráfico nulo não inclui imagem');
    assert.ok(!doc2.textos.some(function (t) { return /Gráfico/i.test(String(t.t)); }),
        'sem gráfico não desenha o título da seção');
}

function grupoPdfGraficoNaoCabeNovaPagina() {
    const ctx = criarContextoPdf();
    const doc = criarDocFake({ props: { width: 100, height: 200 } });
    function JsPDF() { return doc; }
    ctx.repPdfDocumento(DADOS, JsPDF, null, { grafico: GRAFICO });
    assert.strictEqual(doc.imagens.length, 1);
    assert.strictEqual(doc.paginas, 2, 'gráfico alto demais vai para uma nova página');
    assert.strictEqual(doc.imagens[0][4], 210);
    assert.strictEqual(doc.imagens[0][5], 420, 'altura proporcional 100x200');
    assert.ok(doc.chamadas.some(function (c) { return c[0] === 'setPage' && c[1] === 2; }));
}

// ---------------- propagação das opções (botão PDF -> repPdfBaixar) ----------------

function grupoBotaoPdfPassaGrafico() {
    const chamadas = [];
    const ctx = {
        REP_STATE: { resultados: { dmp: { titulo: 'DMP Evolução', blocos: [BLOCO] }, db: { titulo: 'DB', blocos: [BLOCO] } } },
        repNomeArquivo: function (p) { return 'rel_' + p + '.csv'; },
        repStatus: function () { chamadas.push(['repStatus'].concat(Array.prototype.slice.call(arguments))); },
        repDmpCapturarGrafico: function () { return GRAFICO; },
        repPdfBaixar: async function (dados, nomeBase, elStatus, opcoes) {
            chamadas.push(['repPdfBaixar', dados, nomeBase, elStatus, opcoes]);
        }
    };
    vm.createContext(ctx);
    vm.runInContext(extractFn(html, 'baixarResultadoRelatorioPDF'), ctx);

    return (async function () {
        await ctx.baixarResultadoRelatorioPDF('dmp');
        assert.strictEqual(chamadas.length, 1);
        assert.strictEqual(chamadas[0][0], 'repPdfBaixar');
        assert.strictEqual(chamadas[0][2], 'rel_dmp');
        assert.strictEqual(chamadas[0][3], 'dmpReportStatus');
        assert.strictEqual(chamadas[0][4].grafico, GRAFICO, 'DMP recebe o gráfico capturado');

        await ctx.baixarResultadoRelatorioPDF('db');
        assert.strictEqual(chamadas.length, 2);
        assert.strictEqual(chamadas[1][2], 'rel_db');
        assert.strictEqual(chamadas[1][3], 'dbReportStatus');
        assert.strictEqual(chamadas[1][4], undefined, 'outros relatórios não recebem gráfico');

        ctx.REP_STATE.resultados.dmp = null;
        await ctx.baixarResultadoRelatorioPDF('dmp');
        assert.strictEqual(chamadas.length, 3);
        assert.deepStrictEqual(chamadas[2], ['repStatus', 'dmpReportStatus', 'Execute a consulta antes de baixar o PDF.', 'aviso']);
    })();
}

function grupoRepPdfBaixarRepassaOpcoes() {
    const registro = [];
    const doc = criarDocFake();
    doc.salvo = null;
    const ctx = {
        document: { querySelectorAll: function () { return []; } },
        window: {},
        DESO_TIMBRADO_PNG: 'data:image/png;base64,TIMBRE',
        repStatus: function () {},
        repStatusParar: function () {},
        repPdfDocumento: function (dados, JsPDF, timbrado, opcoes) {
            registro.push({ dados: dados, timbrado: timbrado, opcoes: opcoes });
            return doc;
        },
        setTimeout: function (fn) { fn(); }
    };
    vm.createContext(ctx);
    vm.runInContext(extractFn(html, 'repPdfBaixar'), ctx);

    return (async function () {
        const opcoes = { grafico: GRAFICO };
        await ctx.repPdfBaixar(DADOS, 'dmp.pdf', 'dmpReportStatus', opcoes);
        assert.strictEqual(registro.length, 1);
        assert.strictEqual(registro[0].dados, DADOS);
        assert.strictEqual(registro[0].timbrado, 'data:image/png;base64,TIMBRE');
        assert.strictEqual(registro[0].opcoes, opcoes, 'opções repassadas ao montar o PDF');
        assert.strictEqual(doc.salvo, 'dmp.pdf');
    })();
}

(async function main() {
    grupoCaptura();
    grupoPdfComGrafico();
    grupoPdfSemGrafico();
    grupoPdfGraficoNaoCabeNovaPagina();
    await grupoBotaoPdfPassaGrafico();
    await grupoRepPdfBaixarRepassaOpcoes();
    console.log('DMP PDF GRAFICO: 6 grupos ALL PASSED');
})().catch(function (err) {
    console.error(err && err.stack ? err.stack : err);
    process.exit(1);
});
