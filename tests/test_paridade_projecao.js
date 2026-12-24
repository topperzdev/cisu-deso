'use strict';

// Paridade de projeção: compara as funções reais de Relatorios.gs (carregadas
// em vm, junto com ConsultaPadraoSupabase.gs) com o porte do worker em
// worker/lib/projection.js. As colunas, o registro completo, a projeção de 27
// colunas, o fuso (FUSO_HORAS = -3) e a duração devem ser idênticos.

const fs = require('fs');
const path = require('path');
const vm = require('vm');
const assert = require('assert');

const ROOT = path.resolve(__dirname, '..');
const relFonte = fs.readFileSync(path.join(ROOT, 'Relatorios.gs'), 'utf8');
const consultaFonte = fs.readFileSync(path.join(ROOT, 'ConsultaPadraoSupabase.gs'), 'utf8');
const worker = require('../worker/lib/projection');

function carregarAppsScript() {
  const sandbox = {
    console: console,
    config: function () {
      return {
        FUSO_HORAS: -3,
        CHATWOOT_URL: 'https://chatwoot.exemplo.test',
        ACCOUNT_ID: 1,
        API_TOKEN: 'token-teste',
        PLANILHA_ID: 'planilha-teste',
        ABA_REGISTROS: 'Pagina1'
      };
    }
  };
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(relFonte, sandbox);
  vm.runInContext(consultaFonte, sandbox);
  return sandbox;
}

const gas = carregarAppsScript();
const plain = x => JSON.parse(JSON.stringify(x));

let ok = 0;
function check(name, fn) {
  try { fn(); ok++; } catch (e) {
    console.error('FALHOU: ' + name);
    throw e;
  }
}

function compararRegistroEProjecao(nome, conv, cabecalhoGas, cabecalhoWorker) {
  const regGas = gas.relRegistro(conv, cabecalhoGas);
  const regWorker = worker.relRegistro(conv, cabecalhoWorker);
  assert.deepStrictEqual(plain(regGas), plain(regWorker), nome + ': relRegistro divergente');

  const projGas = gas.relProjetar([regGas], gas.PADRAO_COLUNAS_CHATWOOT)[0];
  const projWorker = worker.relProjetar([regWorker], worker.PADRAO_COLUNAS_CHATWOOT)[0];
  assert.strictEqual(Object.keys(projGas).length, 27, nome + ': projeção GAS deve ter 27 colunas');
  assert.strictEqual(Object.keys(projWorker).length, 27, nome + ': projeção worker deve ter 27 colunas');
  assert.deepStrictEqual(plain(projGas), plain(projWorker), nome + ': projeção de 27 colunas divergente');

  const campos = plain(gas.PADRAO_COLUNAS_CHATWOOT.map(function (c) { return c.campo; }));
  assert.deepStrictEqual(Object.keys(projGas), campos, nome + ': ordem das colunas projetadas');
  return { regGas: regGas, projGas: projGas, projWorker: projWorker };
}

check('colunas: REL_COLS_PADRAO (28) e PADRAO_COLUNAS_CHATWOOT (27) idênticas entre GAS e worker', function () {
  assert.strictEqual(gas.REL_COLS_PADRAO.length, 28);
  assert.strictEqual(worker.REL_COLS_PADRAO.length, 28);
  assert.deepStrictEqual(plain(gas.REL_COLS_PADRAO), plain(worker.REL_COLS_PADRAO));

  assert.strictEqual(gas.PADRAO_COLUNAS_CHATWOOT.length, 27);
  assert.strictEqual(worker.PADRAO_COLUNAS_CHATWOOT.length, 27);
  assert.deepStrictEqual(plain(gas.PADRAO_COLUNAS_CHATWOOT), plain(worker.PADRAO_COLUNAS_CHATWOOT));

  const semPe = gas.REL_COLS_PADRAO.filter(function (c) { return c.campo !== 'pe_afetado'; });
  assert.deepStrictEqual(plain(gas.PADRAO_COLUNAS_CHATWOOT), plain(semPe));
  assert.deepStrictEqual(plain(worker.PADRAO_COLUNAS_CHATWOOT), plain(semPe));
});

check('fuso: relConfig_() do contexto simulado devolve FUSO_HORAS -3 e relEpochFmt confere', function () {
  assert.strictEqual(gas.relConfig_().FUSO_HORAS, -3);
  assert.strictEqual(worker.FUSO_HORAS, -3);

  // 2025-12-23T02:00:00Z em UTC-3 ainda é 22/12/2025 23:00:00.
  const epoch = Date.UTC(2025, 11, 23, 2, 0, 0) / 1000;
  assert.strictEqual(gas.relEpochFmt(epoch), '22/12/2025 23:00:00');
  assert.strictEqual(worker.relEpochFmt(epoch), '22/12/2025 23:00:00');
  [epoch, 1766480000, 0, null, undefined, '', '1766480000'].forEach(function (v) {
    assert.strictEqual(gas.relEpochFmt(v), worker.relEpochFmt(v), 'relEpochFmt(' + String(v) + ')');
  });

  // Duração atravessando a meia-noite (independe do fuso, mas confere o helper).
  assert.strictEqual(gas.relDurSeg('2026-12-23', '23:00', '2026-12-24', '01:30'), 9000);
  assert.strictEqual(worker.relDurSeg('2026-12-23', '23:00', '2026-12-24', '01:30'), 9000);
  assert.strictEqual(gas.relFmtDur(9000), '02:30:00');
  assert.strictEqual(worker.relFmtDur(9000), '02:30:00');
});

check('helpers relevantes: extração de cabeçalho e normalizações conferem', function () {
  const mensagens = [
    { id: 9, content: '> Unidade: ETA BOQUIM\n\nTexto auxiliar' },
    { id: 4, content: '> Titulo: Queda de energia\n> Unidade: ETA BOQUIM\n\nSem energia na estação' },
    { id: 7, content: '> Titulo: Outro titulo\n\nOutro resumo' }
  ];
  assert.deepStrictEqual(plain(gas.relExtrairMensagem(mensagens)), plain(worker.relExtrairMensagem(mensagens)));

  ['ETA BOQUIM', 'Unidade Desconhecida', '', null].forEach(function (u) {
    assert.deepStrictEqual(plain(gas.relMapearUnidade(u)), plain(worker.relMapearUnidade(u)));
  });
  [['Vazamento', 'Cliente'], ['Furto de cabos e equipamentos', 'Operador'], ['', '']].forEach(function (par) {
    assert.strictEqual(gas.relResponsabilidade(par[0], par[1]), worker.relResponsabilidade(par[0], par[1]));
  });
  ['resolved', 'open', 'pending', 'snoozed', '3', 'aberto', ''].forEach(function (s) {
    assert.strictEqual(gas.relStatusChamado(s), worker.relStatusChamado(s));
  });
  ['Sim', 'Não', 'nao', '10,5', '', null].forEach(function (v) {
    assert.strictEqual(gas.relProgramada(v), worker.relProgramada(v));
    assert.strictEqual(gas.relNumero(v), worker.relNumero(v));
    assert.strictEqual(gas.relSim(v), worker.relSim(v));
  });
});

check('cenário 1: conversa resolvida completa com cabeçalho (#5348-like)', function () {
  const mensagens = [
    { id: 2, content: '> Titulo: Queda de energia\n> Unidade: ETA BOQUIM\n\nSem energia na estação' }
  ];
  const infoGas = gas.relExtrairMensagem(mensagens);
  const infoWorker = worker.relExtrairMensagem(mensagens);
  assert.deepStrictEqual(plain(infoGas), plain(infoWorker));

  const conv = {
    id: 5348,
    status: 'resolved',
    created_at: 1766480000,
    inbox_id: 12,
    labels: ['cisu', 'energia'],
    additional_attributes: { titulo: 'Título legado ignorado quando há cabeçalho' },
    custom_attributes: {
      unidade_operacional: 'ETA BOQUIM',
      data_ocorrencia: '2026-12-23',
      hora_ocorrencia: '08:00',
      data_conclusao: '2026-12-23',
      hora_conclusao: '10:30',
      cancelado: 'Não',
      ocorrencia_programada: 'Não',
      tipo_contato: 'Cliente',
      tipo_ocorrencia: 'Falta de água',
      tipo_servico: 'Vazamento na rede distribuidora',
      percentual_reducao: '10,5',
      cisu_abertura: 'CISU-1',
      cisu_fechamento: 'CISU-2',
      informacoes_adicionais: 'Obs teste'
    }
  };
  const r = compararRegistroEProjecao('#5348-like', conv, infoGas, infoWorker);
  assert.strictEqual(r.regGas.protocolo, '#5348');
  assert.strictEqual(r.regGas.status, 'Resolvido');
  assert.strictEqual(r.regGas.duracao, '02:30:00');
  assert.strictEqual(r.regGas.duracao_seg, 9000);
  assert.strictEqual(r.regGas.gerencia, 'GRSU');
  assert.strictEqual(r.regGas.coordenacao, 'CNLA');
  assert.strictEqual(r.regGas.titulo, 'Queda de energia');
  assert.strictEqual(r.regGas.resumo, 'Sem energia na estação');
  assert.strictEqual(r.regGas.responsabilidade, 'Iguá');
  assert.strictEqual(r.regGas.criado_em, '23/12/2025 05:53:20');
  assert.strictEqual(r.projGas.criado_em, r.projWorker.criado_em);
  assert.strictEqual(r.projGas.titulo, 'Queda de energia');
  assert.strictEqual(Object.prototype.hasOwnProperty.call(r.projGas, 'pe_afetado'), false);
  assert.strictEqual(Object.prototype.hasOwnProperty.call(r.projGas, 'id'), false);
});

check('cenário 2: conversa aberta sem data_conclusao', function () {
  const mensagens = [
    { id: 10, content: '> Titulo: Vazamento na via\n\nCliente relatou vazamento' }
  ];
  const infoGas = gas.relExtrairMensagem(mensagens);
  const infoWorker = worker.relExtrairMensagem(mensagens);
  assert.deepStrictEqual(plain(infoGas), plain(infoWorker));

  const conv = {
    id: 6010,
    status: 'open',
    created_at: 1766510000,
    inbox_id: 3,
    labels: ['cisu'],
    custom_attributes: {
      unidade_operacional: 'UD Centro',
      data_ocorrencia: '2026-12-23',
      hora_ocorrencia: '09:15',
      cancelado: 'Não',
      ocorrencia_programada: 'Não',
      tipo_contato: 'Operador',
      tipo_ocorrencia: 'Vazamento',
      tipo_servico: 'Vazamento na rede distribuidora',
      percentual_reducao: '0',
      cisu_abertura: 'CISU-10'
    }
  };
  const r = compararRegistroEProjecao('aberta sem data_conclusao', conv, infoGas, infoWorker);
  assert.strictEqual(r.regGas.data_inicio, '2026-12-23');
  assert.strictEqual(r.regGas.data_conclusao, '');
  assert.strictEqual(r.regGas.hora_conclusao, '');
  assert.strictEqual(r.regGas.duracao_seg, 0);
  assert.strictEqual(r.regGas.duracao, '');
  assert.strictEqual(r.projGas.data_conclusao, '');
  assert.strictEqual(r.projGas.titulo, 'Vazamento na via');
  assert.strictEqual(r.projGas.resumo, 'Cliente relatou vazamento');
});

check('cenário 3: conversa cancelada com atributos extras (sem cabeçalho)', function () {
  const conv = {
    id: 7001,
    status: 'pending',
    created_at: 1766520000,
    inbox_id: 7,
    labels: [],
    additional_attributes: { titulo: 'Título legado' },
    custom_attributes: {
      unidade_operacional: 'UNIDADE NÃO MAPEADA',
      data_ocorrencia: '2026-12-20',
      hora_ocorrencia: '14:00',
      cancelado: 'Sim',
      ocorrencia_programada: 'Sim',
      tipo_contato: 'Operador',
      tipo_ocorrencia: 'Furto de cabos',
      tipo_servico: 'Furto de cabos e equipamentos',
      percentual_reducao: '12,5',
      concessionaria_energia: 'Energisa',
      protocolo_energia: 'PE-123',
      cisu_abertura: 'CISU-7001',
      cisu_fechamento: '',
      informacoes_adicionais: 'Atributos extras'
    }
  };
  const r = compararRegistroEProjecao('cancelada com atributos extras', conv, undefined, undefined);
  assert.strictEqual(r.regGas.status, 'Pendente');
  assert.strictEqual(r.regGas.cancelado, 'Sim');
  assert.strictEqual(r.regGas.programada, 'Sim');
  assert.strictEqual(r.regGas.duracao_seg, 0);
  assert.strictEqual(r.regGas.duracao, 'Cancelado');
  assert.strictEqual(r.regGas.gerencia, 'OUTRAS REGIONAIS');
  assert.strictEqual(r.regGas.coordenacao, '-');
  assert.strictEqual(r.regGas.tipo_contato, 'Operador');
  assert.strictEqual(r.regGas.tipo_servico, 'Furto de cabos e equipamentos');
  assert.strictEqual(r.regGas.responsabilidade, 'Terceiros');
  assert.strictEqual(r.regGas.concessionaria, 'Energisa');
  assert.strictEqual(r.regGas.protocolo_energia, 'PE-123');
  assert.strictEqual(r.regGas.percentual_reducao, '12.5');
  assert.strictEqual(r.regGas.percentual_num, 12.5);
  assert.strictEqual(r.regGas.titulo, 'Título legado');
  assert.strictEqual(r.regGas.resumo, '--- Sem descrição relatada ---');
  assert.strictEqual(r.projGas.duracao, 'Cancelado');
  assert.strictEqual(r.projGas.titulo, 'Título legado');
  assert.strictEqual(r.projGas.concessionaria, 'Energisa');
});

check('cenário 4: duração atravessando a meia-noite e percentual vazio', function () {
  const conv = {
    id: 7100,
    status: 'resolved',
    created_at: 1766530000,
    inbox_id: 2,
    labels: ['cisu'],
    custom_attributes: {
      unidade_operacional: 'ETA BOQUIM',
      data_ocorrencia: '2026-12-23',
      hora_ocorrencia: '23:00',
      data_conclusao: '2026-12-24',
      hora_conclusao: '01:30',
      cancelado: 'Não',
      tipo_contato: 'Cliente',
      tipo_ocorrencia: 'Falta de água',
      tipo_servico: 'Desabastecimento/Instabilidade de energia elétrica (concessionária)',
      percentual_reducao: ''
    }
  };
  const cab = { titulo: 'Parada noturna', resumo: 'Resumo noturno' };
  const r = compararRegistroEProjecao('duração meia-noite', conv, cab, cab);
  assert.strictEqual(r.regGas.duracao_seg, 9000);
  assert.strictEqual(r.regGas.duracao, '02:30:00');
  assert.strictEqual(r.regGas.percentual_reducao, '');
  assert.strictEqual(r.regGas.percentual_num, 0);
  assert.strictEqual(r.regGas.percentual_vazio, true);
  assert.strictEqual(r.regGas.responsabilidade, 'Terceiros');
  assert.strictEqual(r.projGas.duracao, '02:30:00');
});

console.log('PARIDADE PROJECAO: ' + ok + ' verificações ALL PASSED');
