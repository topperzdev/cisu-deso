const path = require('path');
const ROOT = path.resolve(__dirname, '..');
const fs = require('fs');
const vm = require('vm');
const assert = require('assert');

const codigo = fs.readFileSync(path.join(ROOT, 'Codigo.gs'), 'utf8');
const sql = fs.readFileSync(path.join(ROOT, 'consulta_padrao.sql'), 'utf8');
const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');

function harness() {
  const state = {
    store: {},
    apiCalls: [],
    mails: [],
    triggerCreated: [],
    triggersDeleted: [],
    warnings: [],
    logs: [],
    triggerHandlers: ['executarBackupDiarioComRegistro', 'backupDiarioPlanilha', 'doGet']
  };
  const props = {
    getProperty: k => Object.prototype.hasOwnProperty.call(state.store, k) ? String(state.store[k]) : null,
    setProperty: (k, v) => { state.store[k] = String(v); },
    deleteProperty: k => { delete state.store[k]; }
  };
  const sandbox = {
    console: { warn: m => state.warnings.push(String(m)), log: m => state.logs.push(String(m)), error: m => state.warnings.push(String(m)) },
    PropertiesService: { getScriptProperties: () => props },
    MailApp: { sendEmail: m => state.mails.push(m) },
    ScriptApp: {
      getProjectTriggers: () => state.triggerHandlers.map(h => ({ getHandlerFunction: () => h })),
      deleteTrigger: t => state.triggersDeleted.push(t.getHandlerFunction()),
      newTrigger: handler => ({
        timeBased: () => ({
          everyDays: () => ({
            atHour: hour => ({ create: () => state.triggerCreated.push({ handler, hour }) })
          })
        })
      })
    }
  };
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(codigo, sandbox);
  sandbox.config = () => ({ PLANILHA_ID: 'planilha-1', ADMIN_EMAILS: [] });
  sandbox.emailsAdministradores = () => ['dono@deso-se.com.br', 'admin@deso-se.com.br'];
  return { sandbox, state, props };
}

let ok = 0;
function check(name, fn) { fn(); ok++; }

check('execucaoRegistrar_ envia a RPC com os campos esperados e calcula a duração', () => {
  const h = harness();
  h.sandbox.padraoApi_ = (rota, metodo, corpo) => { h.state.apiCalls.push({ rota, metodo, corpo }); return { ok: true }; };
  const inicio = Date.now() - 1500;
  const out = h.sandbox.execucaoRegistrar_('carga_consulta_padrao', 'ok', inicio, 'Carga publicada', { carga: 'c1' });
  assert.deepStrictEqual(JSON.parse(JSON.stringify(out)), { ok: true });
  assert.strictEqual(h.state.apiCalls.length, 1);
  const call = h.state.apiCalls[0];
  assert.strictEqual(call.rota, 'rpc/cisu_registrar_execucao');
  assert.strictEqual(call.metodo, 'post');
  assert.strictEqual(call.corpo.p_tipo, 'carga_consulta_padrao');
  assert.strictEqual(call.corpo.p_status, 'ok');
  assert.strictEqual(call.corpo.p_mensagem, 'Carga publicada');
  assert.ok(call.corpo.p_duracao_ms >= 1400 && call.corpo.p_duracao_ms < 10000);
  assert.strictEqual(call.corpo.p_detalhe.carga, 'c1');
  assert.ok(!isNaN(Date.parse(call.corpo.p_inicio)) && !isNaN(Date.parse(call.corpo.p_fim)));
});

check('execucaoRegistrar_ nunca derruba a rotina quando a RPC falha', () => {
  const h = harness();
  h.sandbox.padraoApi_ = () => { throw new Error('Supabase fora do ar'); };
  const out = h.sandbox.execucaoRegistrar_('backup', 'erro', Date.now(), 'falhou', {});
  assert.strictEqual(out, null);
  assert.ok(h.state.warnings.some(w => w.indexOf('Registro de execução indisponível') !== -1));
});

check('execucaoAlertarAdmins_ envia uma vez e respeita o intervalo de 6h', () => {
  const h = harness();
  const enviado = h.sandbox.execucaoAlertarAdmins_('backup', 'Falha no backup', 'Detalhe do erro');
  assert.strictEqual(enviado, true);
  assert.strictEqual(h.state.mails.length, 1);
  assert.strictEqual(h.state.mails[0].to, 'dono@deso-se.com.br,admin@deso-se.com.br');
  assert.ok(h.state.mails[0].subject.indexOf('Falha no backup') !== -1);
  assert.ok(h.state.mails[0].body.indexOf('Detalhe do erro') !== -1);
  assert.ok(h.state.store.CISU_ALERTA_BACKUP);

  const segundo = h.sandbox.execucaoAlertarAdmins_('backup', 'Falha no backup', 'Outro');
  assert.strictEqual(segundo, false);
  assert.strictEqual(h.state.mails.length, 1, 'não deve repetir dentro de 6h');

  h.state.store.CISU_ALERTA_BACKUP = String(Date.now() - 7 * 3600 * 1000);
  const terceiro = h.sandbox.execucaoAlertarAdmins_('backup', 'Falha no backup', 'Depois de 6h');
  assert.strictEqual(terceiro, true);
  assert.strictEqual(h.state.mails.length, 2);
});

check('executarBackupDiarioComRegistro: sucesso registra ok, limpa alerta e devolve o resultado', () => {
  const h = harness();
  h.state.store.CISU_ALERTA_BACKUP = String(Date.now());
  h.state.apiCalls.length = 0;
  h.sandbox.padraoApi_ = (rota, metodo, corpo) => { h.state.apiCalls.push({ rota, metodo, corpo }); return null; };
  h.sandbox.backupDiarioPlanilha = () => ({ ok: true, arquivo: 'CISU_backup_2026-12-23', id: 'arq1', criado: true, removidos: 2 });
  const out = h.sandbox.executarBackupDiarioComRegistro();
  assert.strictEqual(out.arquivo, 'CISU_backup_2026-12-23');
  assert.strictEqual(h.state.mails.length, 0);
  assert.ok(!h.state.store.CISU_ALERTA_BACKUP, 'alerta limpo no sucesso');
  assert.strictEqual(h.state.apiCalls.length, 1);
  assert.strictEqual(h.state.apiCalls[0].corpo.p_tipo, 'backup');
  assert.strictEqual(h.state.apiCalls[0].corpo.p_status, 'ok');
  assert.strictEqual(h.state.apiCalls[0].corpo.p_detalhe.criado, true);
  assert.strictEqual(h.state.apiCalls[0].corpo.p_detalhe.removidos, 2);
});

check('executarBackupDiarioComRegistro: erro registra, alerta admins e relança', () => {
  const h = harness();
  h.state.apiCalls.length = 0;
  h.sandbox.padraoApi_ = (rota, metodo, corpo) => { h.state.apiCalls.push({ rota, metodo, corpo }); return null; };
  h.sandbox.backupDiarioPlanilha = () => { throw new Error('Drive sem permissão'); };
  let erro = null;
  try { h.sandbox.executarBackupDiarioComRegistro(); } catch (e) { erro = e; }
  assert.ok(erro && erro.message.indexOf('Drive sem permissão') !== -1);
  assert.strictEqual(h.state.apiCalls.length, 1);
  assert.strictEqual(h.state.apiCalls[0].corpo.p_status, 'erro');
  assert.ok(h.state.apiCalls[0].corpo.p_mensagem.indexOf('Drive sem permissão') !== -1);
  assert.strictEqual(h.state.mails.length, 1);
  assert.ok(h.state.mails[0].subject.indexOf('backup') !== -1);
});

check('instalarBackupDiario remove os dois handlers antigos e agenda o wrapper às 2h', () => {
  const h = harness();
  const msg = h.sandbox.instalarBackupDiario();
  assert.ok(msg.indexOf('02:00') !== -1);
  assert.deepStrictEqual(h.state.triggersDeleted.slice().sort(), ['backupDiarioPlanilha', 'executarBackupDiarioComRegistro']);
  assert.deepStrictEqual(h.state.triggerCreated, [{ handler: 'executarBackupDiarioComRegistro', hour: 2 }]);
});

check('execucaoSaude_ reúne publicação, execuções e estado local', () => {
  const h = harness();
  h.state.store.CISU_PADRAO_PROGRESSO = JSON.stringify({ id: 'c1', fase: 'conversas', pagina: 4, indice: 2, fila: ['1', '2', '3'], atualizado_em: '2026-12-23T12:00:00Z', falha: { chave: 'conversa:2:inicio', tentativas: 1, mensagem: 'HTTP 500' } });
  h.state.store.CISU_PADRAO_ULTIMO_ERRO = '2026-12-23T12:00:00Z erro';
  h.state.store.CISU_PADRAO_LIMPEZA = 'c0';
  h.sandbox.padraoApi_ = rota => {
    if (rota.indexOf('cisu_padrao_publicacao') === 0) return [{ carga: 'pub', concluida_em: '2026-12-23T06:00:00Z', atualizada_em: '2026-12-23T09:30:00Z' }];
    if (rota.indexOf('cisu_execucoes') === 0) return [{ id: 1, tipo: 'backup', status: 'ok', criado_em: '2026-12-23T05:00:00Z', duracao_ms: 2000 }];
    if (rota.indexOf('cisu_worker_estado') === 0) return [{ chave: 'incremental', valor: { cursor: 123, ultima_execucao: { status: 'ok' } }, atualizado_em: '2026-12-23T09:31:00Z' }];
    throw new Error('rota inesperada ' + rota);
  };
  const out = h.sandbox.execucaoSaude_();
  assert.strictEqual(out.encontrado, true);
  assert.strictEqual(out.publicacao.carga, 'pub');
  assert.strictEqual(out.publicacao.atualizada_em, '2026-12-23T09:30:00Z');
  assert.strictEqual(out.worker.incremental.valor.cursor, 123);
  assert.strictEqual(out.execucoes.length, 1);
  assert.strictEqual(out.estado.carga.fase, 'conversas');
  assert.strictEqual(out.estado.carga.itens_na_fila, 3);
  assert.strictEqual(out.estado.carga.falha.tentativas, 1);
  assert.strictEqual(out.estado.ultimo_erro, '2026-12-23T12:00:00Z erro');
  assert.strictEqual(out.estado.limpeza_pendente, 'c0');
  assert.strictEqual(out.erros.length, 0);
});

check('execucaoSaude_ transforma falha de leitura em erros sem lançar', () => {
  const h = harness();
  h.sandbox.padraoApi_ = () => { throw new Error('Supabase indisponível'); };
  const out = h.sandbox.execucaoSaude_();
  assert.strictEqual(out.encontrado, true);
  assert.ok(out.erros.length === 1 && out.erros[0].indexOf('Supabase indisponível') !== -1);
  assert.strictEqual(out.publicacao, null);
});

check('doGet: rota acao=saude exige Editor/Proprietário e retorna o estado', () => {
  const h = harness();
  h.sandbox.config = () => ({});
  h.sandbox.validarToken = () => ({ ok: true, email: 'pessoa@deso-se.com.br' });
  h.sandbox.saidaJson = o => o;
  h.sandbox.podeGerenciarPermissoes = () => false;
  const bloqueado = h.sandbox.doGet({ parameter: { acao: 'saude' } });
  assert.strictEqual(bloqueado.encontrado, false);
  assert.ok(bloqueado.erro.indexOf('permissão') !== -1 || bloqueado.erro.indexOf('Somente') !== -1);

  h.sandbox.podeGerenciarPermissoes = () => true;
  h.sandbox.padraoApi_ = rota => (rota.indexOf('cisu_padrao_publicacao') === 0 ? [{ carga: 'pub', concluida_em: '2026-12-23T06:00:00Z' }] : []);
  const liberado = h.sandbox.doGet({ parameter: { acao: 'saude' } });
  assert.strictEqual(liberado.encontrado, true);
  assert.strictEqual(liberado.publicacao.carga, 'pub');
});

check('SQL: tabela cisu_execucoes, RPC de registro e grants estão definidos', () => {
  assert.ok(sql.indexOf('create table if not exists public.cisu_execucoes') !== -1);
  assert.ok(sql.indexOf('create or replace function public.cisu_registrar_execucao(') !== -1);
  assert.ok(sql.indexOf('insert into public.cisu_execucoes') !== -1);
  const grants = sql.slice(sql.indexOf('revoke all on function public.cisu_publicar_padrao'));
  assert.ok(grants.indexOf('public.cisu_registrar_execucao') !== -1);
  assert.ok((grants.match(/cisu_registrar_execucao/g) || []).length >= 2);
});

check('index.html tem o card e a função da Saúde das automações', () => {
  assert.ok(html.indexOf('id="saudeAutomacoes"') !== -1);
  assert.ok(html.indexOf('function carregarSaudeAutomacoes') !== -1);
  assert.ok(html.indexOf("repGet('saude')") !== -1);
  assert.ok(html.indexOf('Saúde das automações') !== -1);
});

console.log('FASE 1 OBSERVABILIDADE: ' + ok + ' grupos ALL PASSED');
