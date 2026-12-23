const path = require('path');
const ROOT = path.resolve(__dirname, '..');
const fs = require('fs');
const vm = require('vm');
const assert = require('assert');

const relPath = path.join(ROOT, 'Relatorios.gs');
const rel = fs.readFileSync(relPath, 'utf8');

function extractFn(text, name) {
  const start = text.indexOf('function ' + name + '(');
  if (start < 0) throw new Error('function not found: ' + name);
  const end = text.indexOf('\n}\n', start);
  if (end < 0) throw new Error('function end not found: ' + name);
  return text.slice(start, end + 3);
}

const fnSrc = extractFn(rel, 'relRelatorioDmpEvolucao') + '\n' + extractFn(rel, 'relMesesPeriodo_');

// Fixture: [gerencia, data_conclusao, duracao_seg]
// > 4h entra como QD002; > 6h soma horas no QD003.
const regs = [
  { gerencia: 'GRCO', data_conclusao: '2026-11-10', duracao_seg: 28800 }, // 8h -> qtd+horas (GRCO, nov)
  { gerencia: 'GRCO', data_conclusao: '2026-11-20', duracao_seg: 18000 }, // 5h -> qtd só (GRCO, nov)
  { gerencia: 'GRSU', data_conclusao: '2026-12-05', duracao_seg: 25200 }, // 7h -> qtd+horas (GRSU, dez)
  { gerencia: 'GRNO', data_conclusao: '2026-10-01', duracao_seg: 14400 }, // exatamente 4h -> excluído
  { gerencia: 'GRXX', data_conclusao: '2026-12-08', duracao_seg: 21600 }  // exatamente 6h -> qtd, sem horas (OUTRAS, dez)
];

let coletaArgs = null;
const ctx = {
  relPeriodo: def => ({ ini: def.inicio, fim: def.fim }),
  relColetar: (periodo, filtro, flag) => {
    coletaArgs = { periodo, flag, filtroType: typeof filtro };
    return { regs: regs, meta: 'stub' };
  },
  relFiltroDMP: () => true,
  relFmtHM: h => {
    const min = Math.round(h * 60);
    return String(Math.floor(min / 60)).padStart(2, '0') + ':' + String(min % 60).padStart(2, '0');
  },
  relMeta: (coleta, periodo, txt) => txt,
  relOk: o => Object.assign({ encontrado: true }, o),
  console: console
};
vm.createContext(ctx);
vm.runInContext(fnSrc, ctx);

const plain = x => JSON.parse(JSON.stringify(x));
const out = ctx.relRelatorioDmpEvolucao({ inicio: '2026-10-01', fim: '2026-12-31' });
assert.strictEqual(out.encontrado, true);
assert.strictEqual(out.titulo, 'DMP Evolução');
assert.strictEqual(out.meta, 'DMP = QD003 / QD002 — horas por chamado enquadrado');
assert.strictEqual(coletaArgs.flag, true);
assert.strictEqual(coletaArgs.filtroType, 'function');

assert.strictEqual(Array.isArray(out.blocos), true);
assert.strictEqual(out.blocos.length, 1, 'deve retornar exatamente 1 bloco (sem QD002)');
assert.strictEqual(/QD002/i.test(out.blocos.map(b => b.titulo).join('|')), false, 'nenhum bloco QD002');
assert.strictEqual(out.blocos[0].titulo, 'DMP por mês (horas)');

const bloco = out.blocos[0];
assert.deepStrictEqual(plain(bloco.colunas.map(c => c.campo)), ['linha', 'm202610', 'm202611', 'm202612', 'total']);
assert.deepStrictEqual(plain(bloco.colunas.map(c => c.rotulo)), ['Regional', 'out/26', 'nov/26', 'dez/26', 'Período']);
assert.strictEqual(bloco.total, 6);
assert.deepStrictEqual(plain(bloco.linhas.map(l => l.linha)), ['GERAL', 'GRCO', 'GRSU', 'GRNO', 'GRPM', 'OUTRAS REGIONAIS']);

const byLinha = Object.fromEntries(bloco.linhas.map(l => [l.linha, l]));
assert.deepStrictEqual(plain(byLinha['GERAL']), { linha: 'GERAL', m202610: '—', m202611: '04:00 h', m202612: '03:30 h', total: '03:45 h' });
assert.deepStrictEqual(plain(byLinha['GRCO']), { linha: 'GRCO', m202610: '—', m202611: '04:00 h', m202612: '—', total: '04:00 h' });
assert.deepStrictEqual(plain(byLinha['GRSU']), { linha: 'GRSU', m202610: '—', m202611: '—', m202612: '07:00 h', total: '07:00 h' });
assert.deepStrictEqual(plain(byLinha['GRNO']), { linha: 'GRNO', m202610: '—', m202611: '—', m202612: '—', total: '—' });
assert.deepStrictEqual(plain(byLinha['GRPM']), { linha: 'GRPM', m202610: '—', m202611: '—', m202612: '—', total: '—' });
assert.deepStrictEqual(plain(byLinha['OUTRAS REGIONAIS']), { linha: 'OUTRAS REGIONAIS', m202610: '—', m202611: '—', m202612: '00:00 h', total: '00:00 h' });

// Período vazio (sem regs): apenas 4 regionais fixas + GERAL, sem OUTRAS REGIONAIS.
ctx.relColetar = () => ({ regs: [], meta: 'stub' });
const vazio = ctx.relRelatorioDmpEvolucao({ inicio: '2026-11-01', fim: '2026-11-30' });
assert.strictEqual(vazio.blocos.length, 1);
assert.strictEqual(vazio.blocos[0].total, 5);
assert.deepStrictEqual(plain(vazio.blocos[0].linhas.map(l => l.linha)), ['GERAL', 'GRCO', 'GRSU', 'GRNO', 'GRPM']);
assert.deepStrictEqual(plain(vazio.blocos[0].linhas[0]), { linha: 'GERAL', m202611: '—', total: '—' });

console.log('BACKEND DMP EVOLUCAO: ALL PASSED');
console.log('Exemplo saida bloco:', JSON.stringify(out.blocos[0].linhas.slice(0, 3)));
