'use strict';

// Utilitário de linha de comando do worker. Serve para cron externo,
// diagnóstico e execuções manuais sem subir o servidor HTTP.
//   node worker/cli.js incremental [--budget-ms=45000]
//   node worker/cli.js reconcile   [--budget-ms=240000]
//   node worker/cli.js sync 5348
//   node worker/cli.js status

const { montarDependencias } = require('./server');

function usar() {
  return [
    'Uso: node worker/cli.js <comando> [opções]',
    '',
    'Comandos:',
    '  incremental [--budget-ms=N]   Sincroniza conversas alteradas desde o cursor',
    '  reconcile   [--budget-ms=N]   Varredura completa e remoção de conversas ausentes',
    '  sync <id>                     Sincroniza um chamado específico',
    '  status                        Mostra publicação e estados do worker',
    '',
    'As credenciais vêm das variáveis de ambiente (veja worker/README.md).'
  ].join('\n');
}

function parsear(argv) {
  const cmd = argv[0] || 'help';
  const posicionais = [];
  const flags = {};
  for (let i = 1; i < argv.length; i++) {
    const arg = String(argv[i]);
    if (arg.indexOf('--') === 0) {
      const partes = arg.slice(2).split('=');
      const nome = partes[0];
      if (partes.length > 1) flags[nome] = partes.slice(1).join('=');
      else if (i + 1 < argv.length && String(argv[i + 1]).indexOf('--') !== 0) flags[nome] = argv[++i];
      else flags[nome] = true;
    } else {
      posicionais.push(arg);
    }
  }
  return { cmd: cmd, posicionais: posicionais, flags: flags };
}

function lerBudget(flags) {
  const bruto = flags['budget-ms'];
  if (bruto === undefined || bruto === true) return undefined;
  const n = Number(bruto);
  if (!Number.isFinite(n) || n <= 0) {
    throw new Error('--budget-ms inválido: ' + String(bruto));
  }
  return Math.floor(n);
}

async function executar(argv) {
  const args = parsear(argv);
  if (args.cmd === 'help' || args.cmd === '--help' || args.cmd === '-h' || args.flags.help) {
    console.log(usar());
    return 0;
  }

  const deps = montarDependencias(process.env);

  if (args.cmd === 'incremental') {
    const r = await deps.sync.executarIncremental({ budgetMs: lerBudget(args.flags) });
    console.log(JSON.stringify(r, null, 2));
    return r.status === 'erro' ? 1 : 0;
  }
  if (args.cmd === 'reconcile') {
    const r = await deps.sync.executarReconciliacao({ budgetMs: lerBudget(args.flags) });
    console.log(JSON.stringify(r, null, 2));
    return r.status === 'erro' ? 1 : 0;
  }
  if (args.cmd === 'sync') {
    const id = args.posicionais[0];
    if (!id) throw new Error('Informe o ID do chamado: node worker/cli.js sync 5348');
    const r = await deps.sync.sincronizarConversa(id, { motivo: 'cli' });
    console.log(JSON.stringify(r, null, 2));
    return 0;
  }
  if (args.cmd === 'status') {
    const respostas = await Promise.allSettled([
      deps.store.obterPublicacao(),
      deps.store.lerEstado('incremental'),
      deps.store.lerEstado('reconciliacao'),
      deps.store.lerEstado('webhook')
    ]);
    const nomes = ['publicacao', 'incremental', 'reconciliacao', 'webhook'];
    const saida = { ok: true, service: 'cisu-worker', agora: new Date().toISOString(), publicacao: null, estado: {}, erros: [] };
    respostas.forEach(function (r, i) {
      const nome = nomes[i];
      if (r.status === 'fulfilled') {
        if (nome === 'publicacao') saida.publicacao = r.value;
        else saida.estado[nome] = r.value;
      } else {
        saida.erros.push(nome + ': ' + (r.reason && r.reason.message ? r.reason.message : String(r.reason)));
      }
    });
    if (saida.erros.length) saida.ok = false;
    console.log(JSON.stringify(saida, null, 2));
    return saida.ok ? 0 : 1;
  }

  console.error('Comando desconhecido: ' + args.cmd);
  console.error(usar());
  return 1;
}

if (require.main === module) {
  executar(process.argv.slice(2)).then(function (codigo) {
    process.exitCode = codigo;
  }).catch(function (err) {
    console.error('Erro: ' + (err && err.message ? err.message : String(err)));
    process.exitCode = 1;
  });
}

module.exports = { executar: executar, parsear: parsear, usar: usar };
