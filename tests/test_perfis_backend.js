const path = require('path');
const ROOT = path.resolve(__dirname, '..');
const fs = require('fs');
const vm = require('vm');
const assert = require('assert');

const codePath = path.join(ROOT, 'Codigo.gs');
const code = fs.readFileSync(codePath, 'utf8');

function extractFn(text, name) {
  const re = new RegExp('(?:^|\\n)function ' + name + '\\([\\s\\S]*?\\n\\}');
  const m = text.match(re);
  if (!m) throw new Error('função não encontrada: ' + name);
  return m[0];
}
const fnNames = [
  'emailDonoImplantacao', 'emailsAdministradores', 'ehProprietario', 'valorPermissaoSim',
  'papelDoValorPermissao', 'papelDoValorParaPlanilha', 'normalizarPapelParaSalvar',
  'invalidarCachePermissoes', 'obterAbaPermissoes', 'lerLinhasPermissoes', 'lerPermissoesConsultas',
  'papelDoEmail', 'podeConsultarBanco', 'podeGerenciarPermissoes', 'podeGerenciarConsultas',
  'comTravaPermissoes', 'normalizarEmailPermissao', 'listarPermissoes', 'salvarPermissao',
  'excluirPermissao', 'doGet', 'doPost'
];
const consts = (code.match(/^var (?:CACHE_PERMISSOES|PAPEL_\w+) = [^\n]+;$/gm) || []).join('\n');
assert.ok(consts.includes('perm_consultas_v2'), 'CACHE_PERMISSOES v2');
const src = consts + '\n' + fnNames.map(n => extractFn(code, n)).join('\n') + '\n';

// ---------- mocks estilo Apps Script ----------
class Sheet {
  constructor(name, values) { this.name = name; this.values = values || []; this.frozen = 0; }
  getName() { return this.name; }
  getLastRow() { return this.values.length; }
  setFrozenRows(n) { this.frozen = n; }
  appendRow(row) { this.values.push(row.slice()); }
  deleteRow(r) { this.values.splice(r - 1, 1); }
  getRange(row, col, numRows, numCols) {
    const self = this;
    numRows = numRows || 1; numCols = numCols || 1;
    return {
      getValues() {
        const out = [];
        for (let r = 0; r < numRows; r++) {
          const line = self.values[row - 1 + r] || [];
          const arr = [];
          for (let c = 0; c < numCols; c++) arr.push(line[col - 1 + c] !== undefined ? line[col - 1 + c] : '');
          out.push(arr);
        }
        return out;
      },
      setValues(vals) {
        for (let r = 0; r < numRows; r++) {
          const tr = row - 1 + r;
          while (self.values.length <= tr) self.values.push([]);
          const line = self.values[tr];
          for (let c = 0; c < numCols; c++) line[col - 1 + c] = vals[r][c];
          while (line.length < col - 1 + numCols) line.push('');
        }
      }
    };
  }
}

const HEADER = ['E-mail', 'Consultas do banco', 'Observação'];
const DONO = 'dono@deso-se.com.br';
const ADMIN = 'admin@deso-se.com.br';
let sheet = new Sheet('Permissoes', [
  HEADER,
  [DONO, 'SIM', 'Proprietário da implantação'],
  ['legado@deso-se.com.br', 'SIM', 'legado sim'],
  ['bloqueado@deso-se.com.br', 'NÃO', 'legado nao'],
  ['leitor@deso-se.com.br', 'LEITOR', 'leitor'],
  ['editor@deso-se.com.br', 'EDITOR', 'editor'],
  ['semacesso@deso-se.com.br', 'SEM ACESSO', 'sem acesso'],
  ['falsoowner@deso-se.com.br', 'PROPRIETARIO', 'marcado na planilha']
]);
let criouAba = null;

const cacheMap = {};
const lockLog = [];
let currentEmail = DONO;
let tokenAtual = { ok: true, email: DONO };
const postLog = [];
let postResults = {};

const ctx = {
  console: console,
  SpreadsheetApp: {
    openById: function () {
      return {
        getSheetByName: function (name) { return sheet && sheet.name === name ? sheet : null; },
        insertSheet: function (name) {
          sheet = new Sheet(name, []);
          criouAba = sheet;
          return sheet;
        }
      };
    }
  },
  CacheService: {
    getScriptCache: function () {
      return {
        get: k => (k in cacheMap ? cacheMap[k] : null),
        put: (k, v) => { cacheMap[k] = v; },
        remove: k => { delete cacheMap[k]; }
      };
    }
  },
  LockService: {
    getScriptLock: function () {
      return {
        waitLock: () => lockLog.push('wait'),
        releaseLock: () => lockLog.push('release')
      };
    }
  },
  Session: { getEffectiveUser: () => ({ getEmail: () => currentEmail }) },
  config: () => ({ PLANILHA_ID: 'ID', ABA_PERMISSOES: 'Permissoes', DOMINIO_PERMITIDO: 'deso-se.com.br', ADMIN_EMAILS: [ADMIN] }),
  validarToken: () => tokenAtual,
  saidaJson: x => x,
  relCatalogo: () => ({ encontrado: true, catalogo: true }),
  relExecutar: () => ({ encontrado: true, executado: true }),
  relSalvarConsulta: e => { postLog.push(['salvar_consulta', e.parameter.data]); return { encontrado: true, salvo: true }; },
  relExcluirConsulta: e => { postLog.push(['excluir_consulta', e.parameter.data]); return { encontrado: true, excluido: true }; },
  relTestarConsulta: e => { postLog.push(['testar_consulta', e.parameter.data]); return { encontrado: true, testado: true }; },
  relSqlValidarAcao: e => { postLog.push(['sql_validar', e.parameter.data]); return { encontrado: true, validado: true }; },
  relSqlExecutar: e => { postLog.push(['sql_executar', e.parameter.data]); return { encontrado: true, sql: true }; }
};
vm.createContext(ctx);
vm.runInContext(src, ctx);

function plain(x) { return JSON.parse(JSON.stringify(x)); }
function resetSheet() {
  sheet = new Sheet('Permissoes', [
    HEADER,
    [DONO, 'SIM', 'Proprietário da implantação'],
    ['legado@deso-se.com.br', 'SIM', 'legado sim'],
    ['bloqueado@deso-se.com.br', 'NÃO', 'legado nao'],
    ['leitor@deso-se.com.br', 'LEITOR', 'leitor'],
    ['editor@deso-se.com.br', 'EDITOR', 'editor'],
    ['semacesso@deso-se.com.br', 'SEM ACESSO', 'sem acesso'],
    ['falsoowner@deso-se.com.br', 'PROPRIETARIO', 'marcado na planilha']
  ]);
  for (const k of Object.keys(cacheMap)) delete cacheMap[k];
}

// ---------- papéis / valores ----------
assert.strictEqual(ctx.papelDoValorPermissao('SIM'), 'editor');
assert.strictEqual(ctx.papelDoValorPermissao('TRUE'), 'editor');
assert.strictEqual(ctx.papelDoValorPermissao('1'), 'editor');
assert.strictEqual(ctx.papelDoValorPermissao('X'), 'editor');
assert.strictEqual(ctx.papelDoValorPermissao('EDITOR'), 'editor');
assert.strictEqual(ctx.papelDoValorPermissao('LEITOR'), 'leitor');
assert.strictEqual(ctx.papelDoValorPermissao('LEITURA'), 'leitor');
assert.strictEqual(ctx.papelDoValorPermissao('SEM ACESSO'), 'nenhum');
assert.strictEqual(ctx.papelDoValorPermissao('NÃO'), 'nenhum');
assert.strictEqual(ctx.papelDoValorPermissao('NAO'), 'nenhum');
assert.strictEqual(ctx.papelDoValorPermissao(''), 'nenhum');
assert.strictEqual(ctx.papelDoValorPermissao(null), 'nenhum');
assert.strictEqual(ctx.papelDoValorPermissao(true), 'editor');
assert.strictEqual(ctx.papelDoValorPermissao(false), 'nenhum');
assert.strictEqual(ctx.papelDoValorPermissao('PROPRIETARIO'), 'proprietario');

assert.strictEqual(ctx.papelDoValorParaPlanilha('proprietario'), 'PROPRIETARIO');
assert.strictEqual(ctx.papelDoValorParaPlanilha('editor'), 'EDITOR');
assert.strictEqual(ctx.papelDoValorParaPlanilha('leitor'), 'LEITOR');
assert.strictEqual(ctx.papelDoValorParaPlanilha('nenhum'), 'SEM ACESSO');

assert.strictEqual(ctx.normalizarPapelParaSalvar('editor'), 'editor');
assert.strictEqual(ctx.normalizarPapelParaSalvar('LEITOR'), 'leitor');
assert.strictEqual(ctx.normalizarPapelParaSalvar('Sem Acesso'), 'nenhum');
assert.strictEqual(ctx.normalizarPapelParaSalvar(true), 'editor');
assert.strictEqual(ctx.normalizarPapelParaSalvar(false), 'nenhum');
assert.throws(() => ctx.normalizarPapelParaSalvar('proprietario'), /Proprietário/);
assert.throws(() => ctx.normalizarPapelParaSalvar('PROPRIETÁRIO'), /Proprietário/);
assert.throws(() => ctx.normalizarPapelParaSalvar('xyz'), /Tipo de acesso inválido/);

// ---------- leitura/cache ----------
resetSheet();
assert.strictEqual(ctx.papelDoEmail(DONO, ctx.config()), 'proprietario');
assert.strictEqual(ctx.papelDoEmail(ADMIN, ctx.config()), 'proprietario');
assert.strictEqual(ctx.papelDoEmail('falsoowner@deso-se.com.br', ctx.config()), 'nenhum');
assert.strictEqual(ctx.papelDoEmail('legado@deso-se.com.br', ctx.config()), 'editor');
assert.strictEqual(ctx.papelDoEmail('leitor@deso-se.com.br', ctx.config()), 'leitor');
assert.strictEqual(ctx.papelDoEmail('semacesso@deso-se.com.br', ctx.config()), 'nenhum');
assert.strictEqual(ctx.papelDoEmail('bloqueado@deso-se.com.br', ctx.config()), 'nenhum');
assert.strictEqual(ctx.papelDoEmail('ninguem@deso-se.com.br', ctx.config()), 'nenhum');
assert.strictEqual(ctx.papelDoEmail('', ctx.config()), 'nenhum');
assert.ok(cacheMap.perm_consultas_v2, 'cache v2 populado');

assert.strictEqual(ctx.podeConsultarBanco('leitor@deso-se.com.br', ctx.config()), true);
assert.strictEqual(ctx.podeConsultarBanco('legado@deso-se.com.br', ctx.config()), true);
assert.strictEqual(ctx.podeConsultarBanco('semacesso@deso-se.com.br', ctx.config()), false);
assert.strictEqual(ctx.podeConsultarBanco(DONO, ctx.config()), true);

assert.strictEqual(ctx.podeGerenciarPermissoes('leitor@deso-se.com.br', ctx.config()), false);
assert.strictEqual(ctx.podeGerenciarPermissoes('legado@deso-se.com.br', ctx.config()), true);
assert.strictEqual(ctx.podeGerenciarPermissoes('falsoowner@deso-se.com.br', ctx.config()), false);
assert.strictEqual(ctx.podeGerenciarPermissoes('semacesso@deso-se.com.br', ctx.config()), false);
assert.strictEqual(ctx.podeGerenciarPermissoes(DONO, ctx.config()), true);

assert.strictEqual(ctx.podeGerenciarConsultas('leitor@deso-se.com.br', ctx.config()), false);
assert.strictEqual(ctx.podeGerenciarConsultas('legado@deso-se.com.br', ctx.config()), true);
assert.strictEqual(ctx.podeGerenciarConsultas(DONO, ctx.config()), true);
assert.strictEqual(ctx.podeGerenciarConsultas('semacesso@deso-se.com.br', ctx.config()), false);

// ---------- listarPermissoes ----------
const lista = ctx.listarPermissoes(ctx.config());
assert.strictEqual(lista.dono, DONO);
assert.strictEqual(lista.permissoes[0].papel, 'proprietario');
assert.strictEqual(lista.permissoes[0].proprietario, true);
assert.strictEqual(lista.permissoes[0].permitido, true);
const byEmail = Object.fromEntries(lista.permissoes.map(p => [p.email, p]));
assert.strictEqual(byEmail[DONO].papel, 'proprietario');
assert.strictEqual(byEmail[DONO].permitido, true);
assert.strictEqual(byEmail['leitor@deso-se.com.br'].papel, 'leitor');
assert.strictEqual(byEmail['leitor@deso-se.com.br'].permitido, true);
assert.strictEqual(byEmail['leitor@deso-se.com.br'].proprietario, false);
assert.strictEqual(byEmail['legado@deso-se.com.br'].papel, 'editor');
assert.strictEqual(byEmail['bloqueado@deso-se.com.br'].papel, 'nenhum');
assert.strictEqual(byEmail['bloqueado@deso-se.com.br'].permitido, false);
assert.strictEqual(byEmail[ADMIN].papel, 'proprietario', 'admin virtual como proprietário');
assert.strictEqual(byEmail['falsoowner@deso-se.com.br'].papel, 'nenhum');
assert.strictEqual(byEmail['falsoowner@deso-se.com.br'].proprietario, false);
assert.strictEqual(byEmail['falsoowner@deso-se.com.br'].permitido, false);

// ---------- salvarPermissao ----------
resetSheet();
assert.throws(() => ctx.salvarPermissao(ctx.config(), DONO, 'leitor', ''), /proprietário\/administrador.*não pode ser alterado/);
assert.throws(() => ctx.salvarPermissao(ctx.config(), ADMIN, 'editor', ''), /não pode ser alterado/);
let rf = ctx.salvarPermissao(ctx.config(), 'falsoowner@deso-se.com.br', 'leitor', 'ajustado');
assert.strictEqual(rf.papel, 'leitor');
assert.ok(sheet.values.some(l => l[0] === 'falsoowner@deso-se.com.br' && l[1] === 'LEITOR'));

let r = ctx.salvarPermissao(ctx.config(), 'novo@deso-se.com.br', 'leitor', 'primeiro acesso');
assert.strictEqual(r.papel, 'leitor');
assert.strictEqual(r.permitido, true);
assert.strictEqual(r.observacao, 'primeiro acesso');
assert.ok(sheet.values.some(l => l[0] === 'novo@deso-se.com.br' && l[1] === 'LEITOR' && l[2] === 'primeiro acesso'));
assert.strictEqual(cacheMap.perm_consultas_v2, undefined, 'cache invalidado ao salvar');

r = ctx.salvarPermissao(ctx.config(), 'novo@deso-se.com.br', 'editor', undefined);
assert.strictEqual(r.papel, 'editor');
assert.strictEqual(r.permitido, true);
assert.strictEqual(r.observacao, 'primeiro acesso', 'observação mantida quando undefined');
assert.ok(sheet.values.some(l => l[0] === 'novo@deso-se.com.br' && l[1] === 'EDITOR' && l[2] === 'primeiro acesso'));

r = ctx.salvarPermissao(ctx.config(), 'leitor@deso-se.com.br', 'nenhum', 'sem acesso');
assert.strictEqual(r.papel, 'nenhum');
assert.strictEqual(r.permitido, false);
assert.ok(sheet.values.some(l => l[0] === 'leitor@deso-se.com.br' && l[1] === 'SEM ACESSO'));
assert.strictEqual(ctx.papelDoEmail('leitor@deso-se.com.br', ctx.config()), 'nenhum');

r = ctx.salvarPermissao(ctx.config(), 'legado@deso-se.com.br', true, '');
assert.strictEqual(r.papel, 'editor', 'booleano legado true -> editor');
assert.ok(sheet.values.some(l => l[0] === 'legado@deso-se.com.br' && l[1] === 'EDITOR'));

assert.throws(() => ctx.salvarPermissao(ctx.config(), 'novo@deso-se.com.br', 'proprietario', ''), /Proprietário/);
assert.throws(() => ctx.salvarPermissao(ctx.config(), 'novo@deso-se.com.br', 'invalido', ''), /Tipo de acesso inválido/);
assert.throws(() => ctx.salvarPermissao(ctx.config(), 'invalido', 'leitor', ''), /Informe um e-mail válido/);
assert.throws(() => ctx.salvarPermissao(ctx.config(), 'a@gmail.com', 'leitor', ''), /Use um e-mail @deso-se\.com\.br/);

// ---------- excluirPermissao ----------
assert.throws(() => ctx.excluirPermissao(ctx.config(), DONO), /não pode ser removido/);
assert.throws(() => ctx.excluirPermissao(ctx.config(), ADMIN), /não pode ser removido/);
const antes = sheet.values.length;
r = ctx.excluirPermissao(ctx.config(), 'semacesso@deso-se.com.br');
assert.strictEqual(r.removido, true);
assert.strictEqual(sheet.values.length, antes - 1);
assert.ok(!sheet.values.some(l => l[0] === 'semacesso@deso-se.com.br'));
assert.throws(() => ctx.excluirPermissao(ctx.config(), 'semacesso@deso-se.com.br'), /não encontrado/);

// ---------- criação da aba ----------
sheet = null; criouAba = null;
const criada = ctx.obterAbaPermissoes(ctx.config());
assert.deepStrictEqual(criada.values[0], ['E-mail', 'Tipo de acesso', 'Observação']);
assert.deepStrictEqual(criada.values[1], [DONO, 'PROPRIETARIO', 'Proprietário da implantação']);
assert.deepStrictEqual(criada.values[2], [ADMIN, 'PROPRIETARIO', 'Administrador configurado']);
assert.strictEqual(criada.frozen, 1);

// ==========================================================
// doGet / doPost
// ==========================================================
resetSheet();
function getReq(acao, email) {
  tokenAtual = { ok: true, email: email };
  return ctx.doGet({ parameter: { acao: acao, token: 't' } });
}
function postReq(payload, email) {
  tokenAtual = { ok: true, email: email };
  return ctx.doPost({ parameter: { token: 't', data: JSON.stringify(payload) } });
}

// doGet permissoes
let g = getReq('permissoes', DONO);
assert.deepStrictEqual(plain(g), { encontrado: true, email: DONO, papel: 'proprietario', consultas_banco: true, pode_gerenciar_permissoes: true, pode_gerenciar_consultas: true });
g = getReq('permissoes', 'editor@deso-se.com.br');
assert.strictEqual(g.papel, 'editor');
assert.strictEqual(g.consultas_banco, true);
assert.strictEqual(g.pode_gerenciar_permissoes, true);
assert.strictEqual(g.pode_gerenciar_consultas, true);
g = getReq('permissoes', 'leitor@deso-se.com.br');
assert.strictEqual(g.papel, 'leitor');
assert.strictEqual(g.consultas_banco, true);
assert.strictEqual(g.pode_gerenciar_permissoes, false);
assert.strictEqual(g.pode_gerenciar_consultas, false);
g = getReq('permissoes', 'semacesso@deso-se.com.br');
assert.strictEqual(g.papel, 'nenhum');
assert.strictEqual(g.consultas_banco, false);
assert.strictEqual(g.pode_gerenciar_permissoes, false);
assert.strictEqual(g.pode_gerenciar_consultas, false);

// doGet permissoes_listar
g = getReq('permissoes_listar', 'leitor@deso-se.com.br');
assert.strictEqual(g.encontrado, false);
assert.ok(/não tem permissão para gerenciar acessos/i.test(g.erro));
g = getReq('permissoes_listar', 'semacesso@deso-se.com.br');
assert.strictEqual(g.encontrado, false);
g = getReq('permissoes_listar', 'editor@deso-se.com.br');
assert.strictEqual(g.encontrado, true);
assert.strictEqual(g.dono, DONO);
assert.ok(Array.isArray(g.permissoes) && g.permissoes.length >= 3);
g = getReq('permissoes_listar', 'falsoowner@deso-se.com.br');
assert.strictEqual(g.encontrado, false);
assert.ok(/não tem permissão para gerenciar acessos/i.test(g.erro));
g = getReq('permissoes_listar', DONO);
assert.strictEqual(g.encontrado, true);

// doGet relatorios: leitor acessa, sem acesso não
g = getReq('relatorios', 'leitor@deso-se.com.br');
assert.strictEqual(g.encontrado, true);
g = getReq('relatorios', 'semacesso@deso-se.com.br');
assert.strictEqual(g.encontrado, false);
assert.ok(/não tem acesso às consultas do banco/i.test(g.erro));
g = getReq('executar_relatorio', 'leitor@deso-se.com.br');
assert.strictEqual(g.executado, true);

// doPost: gates
postLog.length = 0;
let p = postReq({ acao: 'salvar_consulta', nome: 'x' }, 'leitor@deso-se.com.br');
assert.strictEqual(p.encontrado, false);
assert.ok(/perfil de Leitor/i.test(p.erro));
assert.strictEqual(postLog.length, 0, 'leitor não chega no salvamento');
p = postReq({ acao: 'excluir_consulta', id: '1' }, 'leitor@deso-se.com.br');
assert.strictEqual(p.encontrado, false);
assert.strictEqual(postLog.length, 0);
p = postReq({ acao: 'testar_consulta', sql: 'select 1' }, 'leitor@deso-se.com.br');
assert.strictEqual(p.encontrado, true);
assert.strictEqual(postLog[0][0], 'testar_consulta');
p = postReq({ acao: 'sql_validar', sql: 'select 1' }, 'leitor@deso-se.com.br');
assert.strictEqual(p.encontrado, true);
p = postReq({ acao: 'sql_executar', sql: 'select 1' }, 'leitor@deso-se.com.br');
assert.strictEqual(p.encontrado, true);
assert.strictEqual(postLog.length, 3);
p = postReq({ acao: 'salvar_consulta', nome: 'x' }, 'semacesso@deso-se.com.br');
assert.strictEqual(p.encontrado, false);
assert.ok(/não tem acesso às consultas do banco/i.test(p.erro));

// leitor não pode gerenciar permissões
p = postReq({ acao: 'permissoes_salvar', email: 'alvo@deso-se.com.br', papel: 'editor' }, 'leitor@deso-se.com.br');
assert.strictEqual(p.encontrado, false);
assert.ok(/não tem permissão para gerenciar acessos/i.test(p.erro));
assert.ok(!sheet.values.some(l => l[0] === 'alvo@deso-se.com.br'));
p = postReq({ acao: 'permissoes_excluir', email: 'legado@deso-se.com.br' }, 'leitor@deso-se.com.br');
assert.strictEqual(p.encontrado, false);
assert.ok(sheet.values.some(l => l[0] === 'legado@deso-se.com.br'));

// editor gerencia: salvar leitor, salvar editor, excluir, legado permitir booleano
p = postReq({ acao: 'permissoes_salvar', email: 'alvo@deso-se.com.br', papel: 'leitor', observacao: 'acesso leitura' }, 'editor@deso-se.com.br');
assert.strictEqual(p.encontrado, true);
assert.strictEqual(p.permissao.papel, 'leitor');
assert.strictEqual(p.permissao.permitido, true);
assert.ok(sheet.values.some(l => l[0] === 'alvo@deso-se.com.br' && l[1] === 'LEITOR' && l[2] === 'acesso leitura'));
p = postReq({ acao: 'permissoes_salvar', email: 'alvo@deso-se.com.br', papel: 'editor' }, 'editor@deso-se.com.br');
assert.strictEqual(p.encontrado, true);
assert.strictEqual(p.permissao.papel, 'editor');
p = postReq({ acao: 'permissoes_salvar', email: 'outro@deso-se.com.br', permitir: true }, 'editor@deso-se.com.br');
assert.strictEqual(p.encontrado, true);
assert.strictEqual(p.permissao.papel, 'editor', 'permitir legado true => editor');
p = postReq({ acao: 'permissoes_salvar', email: 'outro2@deso-se.com.br', permitir: false }, 'editor@deso-se.com.br');
assert.strictEqual(p.encontrado, true);
assert.strictEqual(p.permissao.papel, 'nenhum', 'permitir legado false => sem acesso');
p = postReq({ acao: 'permissoes_salvar', email: DONO, papel: 'leitor' }, 'editor@deso-se.com.br');
assert.strictEqual(p.encontrado, false);
assert.ok(/não pode ser alterado/i.test(p.erro));
p = postReq({ acao: 'permissoes_salvar', email: ADMIN, papel: 'leitor' }, 'editor@deso-se.com.br');
assert.strictEqual(p.encontrado, false);
p = postReq({ acao: 'permissoes_salvar', email: 'alvo@deso-se.com.br', papel: 'proprietario' }, 'editor@deso-se.com.br');
assert.strictEqual(p.encontrado, false);
assert.ok(/Proprietário/i.test(p.erro));
p = postReq({ acao: 'permissoes_excluir', email: DONO }, 'editor@deso-se.com.br');
assert.strictEqual(p.encontrado, false);
assert.ok(/não pode ser removido/i.test(p.erro));
p = postReq({ acao: 'permissoes_excluir', email: 'alvo@deso-se.com.br' }, 'editor@deso-se.com.br');
assert.strictEqual(p.encontrado, true);
assert.strictEqual(p.removido, 'alvo@deso-se.com.br');
assert.ok(!sheet.values.some(l => l[0] === 'alvo@deso-se.com.br'));
p = postReq({ acao: 'salvar_consulta', nome: 'x' }, 'editor@deso-se.com.br');
assert.strictEqual(p.encontrado, true);

// proprietário (dono) também gerencia e não pode ser alterado/removido por ninguém
p = postReq({ acao: 'permissoes_salvar', email: 'novo2@deso-se.com.br', papel: 'leitor' }, DONO);
assert.strictEqual(p.encontrado, true);
assert.strictEqual(p.permissao.papel, 'leitor');
p = postReq({ acao: 'permissoes_excluir', email: 'novo2@deso-se.com.br' }, DONO);
assert.strictEqual(p.encontrado, true);
p = postReq({ acao: 'salvar_consulta', nome: 'x' }, DONO);
assert.strictEqual(p.encontrado, true);
p = postReq({ acao: 'permissoes_salvar', email: DONO, papel: 'leitor' }, DONO);
assert.strictEqual(p.encontrado, false);

// admin configurado (ADMIN_EMAILS) é proprietário e protegido
p = postReq({ acao: 'permissoes_salvar', email: ADMIN, papel: 'editor' }, DONO);
assert.strictEqual(p.encontrado, false);
assert.ok(/não pode ser alterado/i.test(p.erro));
p = postReq({ acao: 'permissoes_excluir', email: ADMIN }, DONO);
assert.strictEqual(p.encontrado, false);

// sem acesso não faz nada
p = postReq({ acao: 'permissoes_salvar', email: 'x@deso-se.com.br', papel: 'leitor' }, 'semacesso@deso-se.com.br');
assert.strictEqual(p.encontrado, false);
assert.ok(/não tem permissão para gerenciar acessos/i.test(p.erro));

// planilha legada sem cache v2 (mapa v1 antigo não atrapalha)
resetSheet();
cacheMap.perm_consultas_v1 = JSON.stringify({ 'semacesso@deso-se.com.br': true });
assert.strictEqual(ctx.papelDoEmail('semacesso@deso-se.com.br', ctx.config()), 'nenhum');
assert.strictEqual(ctx.papelDoEmail('leitor@deso-se.com.br', ctx.config()), 'leitor');
assert.strictEqual(ctx.papelDoEmail('legado@deso-se.com.br', ctx.config()), 'editor');

console.log('BACKEND PERFIS: ALL PASSED');
