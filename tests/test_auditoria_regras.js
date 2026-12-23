const path = require('path');
const ROOT = path.resolve(__dirname, '..');
const fs = require('fs');
const vm = require('vm');
const assert = require('assert');

const codigoPath = path.join(ROOT, 'Codigo.gs');
const relPath = path.join(ROOT, 'Relatorios.gs');
const codigo = fs.readFileSync(codigoPath, 'utf8');
const relatorios = fs.readFileSync(relPath, 'utf8');

// ---------- extrai o bloco de auditoria do Codigo.gs ----------
const ini = codigo.indexOf('function auditoriaTemAtributosNecessarios');
const fim = codigo.indexOf('function relatorioDiario(');
assert.ok(ini > 0 && fim > ini, 'bloco de auditoria localizado');
const bloco = codigo.slice(ini, fim) + '\n;globalThis.__api = {\n' +
  '  auditoriaTemAtributosNecessarios, auditoriaExtrairConversaDetalhe, auditoriaValor, auditoriaEhCancelado,\n' +
  '  auditoriaRegrasBanco, auditoriaChaveTexto, auditoriaProtocoloNumerico, auditoriaProtocoloNaoInformado,\n' +
  '  auditoriaProtocoloValido, auditoriaCisuFormatoValido, auditoriaDataParte, auditoriaDataValida,\n' +
  '  auditoriaHoraNormalizada, auditoriaDataHoraComparavel, auditoriaMapaDuplicados, auditoriaFalhasDuplicidade,\n' +
  '  auditoriaDataHoraBanco\n};\n';

const ctx = { console };
vm.createContext(ctx);
vm.runInContext(bloco, ctx);
const api = ctx.__api;

// ---------- helpers ----------
let passed = 0;
function check(name, fn) {
  try { fn(); passed++; } catch (e) { console.error('FALHOU: ' + name); throw e; }
}
function base(extra) {
  const b = {
    cancelado: 'Não',
    tipo_servico: 'Outro serviço',
    tipo_ocorrencia: 'Vazamento',
    unidade_operacional: 'Unidade Centro',
    concessionaria_de_energia: '',
    protocolo_energia: '',
    cisu_abertura: '641-2026',
    cisu_fechamento: '642-2026',
    data_ocorrencia: '2026-12-20',
    hora_ocorrencia: '08:00',
    data_conclusao: '2026-12-20',
    hora_conclusao: '10:00'
  };
  return Object.assign(b, extra || {});
}
function regras(extra, status) {
  return Array.from(api.auditoriaRegrasBanco(base(extra), status === undefined ? 'resolved' : status));
}
function dup(d, id, m) {
  return Array.from(api.auditoriaFalhasDuplicidade(d, id, m));
}
function contem(lista, trecho) {
  return lista.some(f => String(f).indexOf(trecho) !== -1);
}
function semRegra(lista, prefixo) {
  return !lista.some(f => String(f).indexOf(prefixo) !== -1);
}

// ---------- normalização / protocolo / datas / horas ----------
check('chaveTexto', () => {
  assert.strictEqual(api.auditoriaChaveTexto('  Não Informado/a. '), 'nao informado a');
  assert.strictEqual(api.auditoriaChaveTexto('NÃO SE APLICA'), 'nao se aplica');
  assert.strictEqual(api.auditoriaChaveTexto('n.a.'), 'n a');
  assert.strictEqual(api.auditoriaChaveTexto('N/I'), 'n i');
  assert.strictEqual(api.auditoriaChaveTexto(null), '');
});

check('protocoloNumerico', () => {
  ['123', '123.456-78', ' 123-456 ', '1', '000', '.5'].forEach(v => assert.strictEqual(api.auditoriaProtocoloNumerico(v), true, v));
  ['...', '---', '', '   ', 'ABC123', '123/456', '12 34', null].forEach(v => assert.strictEqual(api.auditoriaProtocoloNumerico(v), false, String(v)));
});

check('protocoloNaoInformado', () => {
  const aceitos = [
    'Não Informado/a', 'não informado', 'NÃO INFORMADO', 'Não informada', 'nao informados', 'não informadas',
    'Não informado(a)', 'Não informado /a', 'não informado (as)', 'Não informado/a.', ' Não Informado/a ',
    'Não se aplica', 'não se aplicam', 'Não aplicável', 'não aplicáveis',
    'Sem informação', 'sem informações', 'Sem protocolo', 'sem dados', 'sem registro', 'sem número', 'sem cadastro',
    'Não possui', 'Não há', 'Não tem', 'Não consta', 'Não disponível', 'não disponíveis',
    'Não identificado', 'não identificada', 'Não cadastrado', 'não cadastrada',
    'Nenhum', 'nenhuma', 'N/A', 'n.a.', 'NA', 'N.I.', 'N/I', 'NI', 'S/I'
  ];
  aceitos.forEach(v => assert.strictEqual(api.auditoriaProtocoloNaoInformado(v), true, v));
  const rejeitados = ['', '   ', 'pendente', 'aguardando', 'informado', 'sem', 'não', 'não informado xyz', '123', '...', 'abc', null];
  rejeitados.forEach(v => assert.strictEqual(api.auditoriaProtocoloNaoInformado(v), false, String(v)));
  assert.strictEqual(api.auditoriaProtocoloValido('123-456'), true);
  assert.strictEqual(api.auditoriaProtocoloValido('Não Informado/a'), true);
  assert.strictEqual(api.auditoriaProtocoloValido('...'), false);
  assert.strictEqual(api.auditoriaProtocoloValido(''), false);
});

check('cisuFormatoValido', () => {
  ['641-2026', '1-2026', '12A-2026', '12a-2026', '123/456-2026'].forEach(v => assert.strictEqual(api.auditoriaCisuFormatoValido(v), true, v));
  ['641/2026', '12A/2026', 'ABC-2026', '641-26', '641-2026X', '...', ''].forEach(v => assert.strictEqual(api.auditoriaCisuFormatoValido(v), false, v));
});

check('dataParte', () => {
  assert.strictEqual(api.auditoriaDataParte(' 2026-12-20T08:00:00 '), '2026-12-20');
  assert.strictEqual(api.auditoriaDataParte('2026-12-20'), '2026-12-20');
  assert.strictEqual(api.auditoriaDataParte(null), '');
});

check('dataValida', () => {
  ['2026-12-20', '2026-01-01', '2026-02-28', '2024-02-29', '2000-02-29', '2026-12-20T10:20:30', '2026-04-30'].forEach(v =>
    assert.strictEqual(api.auditoriaDataValida(v), true, v));
  ['2026-02-29', '1900-02-29', '2026-13-01', '2026-00-10', '2026-04-31', '2026-12-32', '2026-1-5', '31/12/2026', '2026-12-20 10:00', 'abc', '', null].forEach(v =>
    assert.strictEqual(api.auditoriaDataValida(v), false, String(v)));
});

check('horaNormalizada', () => {
  const casos = { '8:00': '08:00', '08:00': '08:00', ' 9:05 ': '09:05', '23:59': '23:59', '00:00': '00:00', '12:34:56': '12:34', '7:5': '', '24:00': '', '12:60': '', '12:34:60': '', '12:34:5': '', 'abc': '', '': '', '8h00': '' };
  Object.keys(casos).forEach(v => assert.strictEqual(api.auditoriaHoraNormalizada(v), casos[v], v));
});

// ---------- regressão: caso base sem falhas ----------
check('caso base sem falhas', () => {
  assert.deepStrictEqual(regras({}), []);
  assert.deepStrictEqual(regras({}, 'open'), []);
});

// ---------- Regra 1: formato CISU Fechamento + trim nos dois CISU ----------
check('Regra 1 formato CISU Fechamento', () => {
  const f = regras({ cisu_fechamento: '642/2026' });
  assert.ok(contem(f, 'Regra 1: Formato da CISU Fechamento'), JSON.stringify(f));
});
check('Regra 1 trim nos dois CISU (sem falso positivo)', () => {
  assert.deepStrictEqual(regras({ cisu_abertura: '  641-2026  ', cisu_fechamento: '\t642-2026 ' }), []);
  assert.deepStrictEqual(regras({ cisu_abertura: ' 641-2026 ', cisu_fechamento: ' 642/2026 ' }).filter(x => x.indexOf('Regra 1') === 0).length, 1);
});
check('Item 7 continua validando Abertura (já com trim)', () => {
  const f = regras({ cisu_abertura: '641/2026' });
  assert.ok(contem(f, 'Item 7: Formato da CISU Abertura'), JSON.stringify(f));
  assert.strictEqual(regras({ cisu_abertura: '  641/2026  ' }).filter(x => x.indexOf('Item 7') === 0).length, 1);
});

// ---------- Regra 2: Fechamento sem Abertura ----------
check('Regra 2 Fechamento sem Abertura', () => {
  const f = regras({ cisu_abertura: '', cisu_fechamento: '642-2026' });
  assert.deepStrictEqual(f, ["Regra 2: CISU de Fechamento preenchida sem CISU de Abertura"]);
  assert.deepStrictEqual(regras({ cisu_abertura: '   ', cisu_fechamento: '642-2026' }), ["Regra 2: CISU de Fechamento preenchida sem CISU de Abertura"]);
  assert.deepStrictEqual(regras({ cisu_abertura: '', cisu_fechamento: '642-2026' }, 'open'), ["Regra 2: CISU de Fechamento preenchida sem CISU de Abertura"]);
});
check('Regra 2 não se aplica a cancelado', () => {
  const f = regras({ cancelado: 'Sim', cisu_abertura: '', cisu_fechamento: '642-2026' });
  assert.ok(semRegra(f, 'Regra 2'), JSON.stringify(f));
});
check('Regra 1 + Regra 2 juntas quando Fechamento inválido e Abertura vazia', () => {
  const f = regras({ cisu_abertura: '', cisu_fechamento: 'abc' });
  assert.ok(contem(f, 'Regra 1:'), JSON.stringify(f));
  assert.ok(contem(f, 'Regra 2:'), JSON.stringify(f));
});
check('Item 4 com trim', () => {
  const f = regras({ cisu_abertura: ' 641-2026 ', cisu_fechamento: '   ' });
  assert.deepStrictEqual(f, ["Item 4: CISU de Abertura preenchida mas CISU de Fechamento ausente"]);
});

// ---------- Regra 3: conclusão antes da ocorrência ----------
check('Regra 3 conclusão antes da ocorrência', () => {
  const f1 = regras({ data_ocorrencia: '2026-12-20', hora_ocorrencia: '14:00', data_conclusao: '2026-12-20', hora_conclusao: '09:00' });
  assert.deepStrictEqual(f1, ["Regra 3: Data/Hora de Conclusão anterior à Data/Hora de Ocorrência"]);
  const f2 = regras({ data_ocorrencia: '2026-12-20', hora_ocorrencia: '00:30', data_conclusao: '2026-12-19', hora_conclusao: '23:00' });
  assert.deepStrictEqual(f2, ["Regra 3: Data/Hora de Conclusão anterior à Data/Hora de Ocorrência"]);
  const f3 = regras({ data_ocorrencia: '2026-12-20', hora_ocorrencia: '10:00', data_conclusao: '2026-12-20', hora_conclusao: '9:00' });
  assert.deepStrictEqual(f3, ["Regra 3: Data/Hora de Conclusão anterior à Data/Hora de Ocorrência"]);
});
check('Regra 3 igual/anterior não dispara', () => {
  assert.deepStrictEqual(regras({ data_ocorrencia: '2026-12-20', hora_ocorrencia: '10:00', data_conclusao: '2026-12-20', hora_conclusao: '10:00' }), []);
  assert.deepStrictEqual(regras({ data_ocorrencia: '2026-12-20', hora_ocorrencia: '8:00', data_conclusao: '2026-12-20', hora_conclusao: '09:00' }), []);
  assert.deepStrictEqual(regras({ data_ocorrencia: '2026-12-20T08:00:00', hora_ocorrencia: '08:00', data_conclusao: '2026-12-20T09:00:00', hora_conclusao: '09:00' }), []);
});
check('Regra 3 não dispara com data/hora inválida (Regra 4 assume)', () => {
  const f = regras({ data_ocorrencia: '2026-12-20', hora_ocorrencia: '25:00', data_conclusao: '2026-12-20', hora_conclusao: '09:00' });
  assert.ok(semRegra(f, 'Regra 3'), JSON.stringify(f));
  assert.ok(contem(f, 'Regra 4: Hora de Ocorrência'), JSON.stringify(f));
  const g = regras({ data_conclusao: '20/12/2026' });
  assert.ok(semRegra(g, 'Regra 3'), JSON.stringify(g));
  assert.ok(contem(g, 'Regra 4: Data de Conclusão'), JSON.stringify(g));
});

// ---------- Regra 4: datas/horas inválidas ----------
check('Regra 4 campos inválidos', () => {
  assert.deepStrictEqual(regras({ data_ocorrencia: '2026-13-01' }), ["Regra 4: Data de Ocorrência em formato inválido (esperado AAAA-MM-DD)"]);
  assert.deepStrictEqual(regras({ hora_ocorrencia: '25:00' }), ["Regra 4: Hora de Ocorrência em formato inválido (esperado HH:MM)"]);
  assert.deepStrictEqual(regras({ data_conclusao: '20/12/2026' }), ["Regra 4: Data de Conclusão em formato inválido (esperado AAAA-MM-DD)"]);
  assert.deepStrictEqual(regras({ hora_conclusao: '12:60' }), ["Regra 4: Hora de Conclusão em formato inválido (esperado HH:MM)"]);
  assert.deepStrictEqual(regras({ data_ocorrencia: '2026-02-29' }), ["Regra 4: Data de Ocorrência em formato inválido (esperado AAAA-MM-DD)"]);
  const todas = regras({ data_ocorrencia: 'x', hora_ocorrencia: 'x', data_conclusao: 'x', hora_conclusao: 'x' });
  assert.strictEqual(todas.filter(x => x.indexOf('Regra 4') === 0).length, 4, JSON.stringify(todas));
});
check('Regra 4 aceita formats válidos e não valida campos vazios', () => {
  assert.deepStrictEqual(regras({ data_ocorrencia: '2024-02-29', data_conclusao: '2024-02-29' }), []);
  assert.deepStrictEqual(regras({ data_ocorrencia: '2026-12-20T08:00:00', hora_ocorrencia: '08:00', data_conclusao: '2026-12-20T10:00:00', hora_conclusao: '10:00:00' }), []);
  assert.deepStrictEqual(regras({ data_conclusao: '', hora_conclusao: '' }), ["Item 8: Chamado resolvido sem preencher Data/Hora de Conclusão"]);
  assert.deepStrictEqual(regras({ data_conclusao: '', hora_conclusao: '' }, 'open'), []);
});

// ---------- Regra 5: "Selecione" ----------
check('Regra 5 Selecione em cada campo', () => {
  assert.deepStrictEqual(regras({ tipo_servico: 'Selecione...' }), ["Regra 5: Texto padrão 'Selecione' em: Tipo de Serviço"]);
  assert.deepStrictEqual(regras({ tipo_ocorrencia: 'SELECIONE' }), ["Regra 5: Texto padrão 'Selecione' em: Tipo de Ocorrência"]);
  assert.deepStrictEqual(regras({ unidade_operacional: 'Selecione a unidade' }), ["Regra 5: Texto padrão 'Selecione' em: Unidade Operacional"]);
  assert.deepStrictEqual(regras({ tipo_servico: 'Selecione', tipo_ocorrencia: 'selecione', unidade_operacional: 'Selecione...' }),
    ["Regra 5: Texto padrão 'Selecione' em: Tipo de Serviço, Tipo de Ocorrência, Unidade Operacional"]);
  assert.ok(semRegra(regras({ unidade_operacional: 'Unidade Selecionada' }), 'Regra 5'));
});

// ---------- Regra 6: protocolo válido ou "Não Informado/a" ----------
check('Regra 6 protocolo aceito', () => {
  ['123.456-78', '123', 'Não Informado/a', 'não informado', 'N/A', 'n.a.', 'Ni', 'SEM PROTOCOLO', 'Não se aplica', 'Nenhum'].forEach(p => {
    assert.deepStrictEqual(regras({ tipo_servico: 'Energia elétrica', concessionaria_de_energia: 'Equatorial', protocolo_energia: p }), [], p);
  });
});
check('Regra 6 protocolo inválido / ausente', () => {
  ['...', '---', 'ABC123', 'não informado xyz', '123/456'].forEach(p => {
    const f = regras({ tipo_servico: 'Energia elétrica', concessionaria_de_energia: 'Equatorial', protocolo_energia: p });
    assert.ok(contem(f, 'Item 3: Protocolo da Concessionária inválido'), p + ' -> ' + JSON.stringify(f));
  });
  const vazio = regras({ tipo_servico: 'Desabastecimento', concessionaria_de_energia: 'Equatorial', protocolo_energia: '  ' });
  assert.deepStrictEqual(vazio, ["Item 3: Protocolo da Concessionária ausente/não informado"]);
  const semConc = regras({ tipo_servico: 'Energia', concessionaria_de_energia: 'Selecione', protocolo_energia: 'Não Informado/a' });
  assert.deepStrictEqual(semConc, ["Item 3: Concessionária de energia não selecionada"]);
  const outroServico = regras({ tipo_servico: 'Outro', protocolo_energia: 'ABC' });
  assert.deepStrictEqual(outroServico, ["Item 3: Protocolo da Concessionária inválido (use números, pontos/traços com ao menos um número, ou 'Não Informado/a')"]);
});

// ---------- Regra 7: Item 10/17 normalizando horários ----------
check('Regra 7 8:00 x 08:00 no Item 10/17', () => {
  assert.ok(semRegra(regras({ cancelado: 'Sim', hora_ocorrencia: '8:00', hora_conclusao: '08:00' }), 'Item 10/17'));
  assert.ok(semRegra(regras({ cancelado: 'Sim', hora_ocorrencia: '8:00:00', hora_conclusao: '08:00' }), 'Item 10/17'));
  assert.ok(semRegra(regras({ cancelado: 'Sim', data_ocorrencia: '2026-12-20T10:00:00', hora_ocorrencia: '10:00', data_conclusao: '2026-12-20', hora_conclusao: '10:00' }), 'Item 10/17'));
  assert.ok(contem(regras({ cancelado: 'Sim', hora_ocorrencia: '08:00', hora_conclusao: '09:00' }), 'Item 10/17:'));
  assert.ok(contem(regras({ cancelado: 'Sim', data_ocorrencia: '2026-12-20', data_conclusao: '2026-12-21' }), 'Item 10/17:'));
});
check('Item 10/17 com horário inválido (coberto também pela Regra 4)', () => {
  const f = regras({ cancelado: 'Sim', hora_ocorrencia: '25:00', hora_conclusao: '08:00' });
  assert.ok(contem(f, 'Regra 4: Hora de Ocorrência'), JSON.stringify(f));
  assert.ok(contem(f, 'Item 10/17:'), JSON.stringify(f));
});
check('Regra 7 não cria falha extra quando horários diferem porém iguais normalizados', () => {
  assert.deepStrictEqual(regras({ cancelado: 'Sim', hora_ocorrencia: '8:00', hora_conclusao: '08:00' }), []);
});

// ---------- Item 24 e itens oficiais preservados ----------
check('Itens oficiais preservados', () => {
  assert.deepStrictEqual(regras({ tipo_servico: 'Rodízio', tipo_ocorrencia: 'Parada' }),
    ["Item 24: Ocorrência de Rodízio cadastrada incorretamente como Parada/Redução"]);
  assert.deepStrictEqual(regras({ cisu_fechamento: '' }, 'resolved'),
    ["Item 4: CISU de Abertura preenchida mas CISU de Fechamento ausente"]);
  assert.deepStrictEqual(regras({ data_ocorrencia: '', hora_ocorrencia: '', data_conclusao: '', hora_conclusao: '' }, 'resolved'),
    ["Item 8: Chamado resolvido sem preencher Data/Hora de Conclusão"]);
});

// ---------- Regra 8: duplicidades ----------
const conversas = [
  { id: 1, custom_attributes: { protocolo_energia: '123-456', cisu_abertura: '641-2026' } },
  { id: 2, custom_attributes: { protocolo_energia: '123-456', cisu_abertura: '641-2026' } },
  { id: 3, custom_attributes: { protocolo_energia: '  123-456 ', cisu_abertura: '641-2026' } },
  { id: 4, custom_attributes: { protocolo_energia: '999', cisu_abertura: '642-2026' } },
  { id: 5, custom_attributes: { protocolo_energia: 'Não Informado/a', cisu_abertura: '' } },
  { id: 6, custom_attributes: { protocolo_energia: 'não informado', cisu_abertura: '' } },
  { id: 7, custom_attributes: { protocolo_energia: '...', cisu_abertura: '642' } },
  { id: 8, custom_attributes: { protocolo_energia: '777.888', cisu_abertura: '  642-2026  ' } },
  { id: 9, custom_attributes: { protocolo_energia: '123-456', cisu_abertura: 'abc' } },
  { id: 'sem-atributos' },
  { custom_attributes: { protocolo_energia: '123-456', cisu_abertura: '' } }
];
const mapa = api.auditoriaMapaDuplicados(conversas);

check('mapa de duplicados', () => {
  assert.deepStrictEqual(JSON.parse(JSON.stringify(mapa.protocolos)), {
    'p:123-456': ['1', '2', '3', '9'], 'p:999': ['4'], 'p:777.888': ['8']
  });
  assert.deepStrictEqual(JSON.parse(JSON.stringify(mapa.cisus)), {
    'c:641-2026': ['1', '2', '3'], 'c:642-2026': ['4', '8'], 'c:642': ['7'], 'c:ABC': ['9']
  });
});

check('Regra 8 duplicidade sinaliza todos os participantes', () => {
  const d1 = dup(conversas[0].custom_attributes, 1, mapa);
  assert.deepStrictEqual(d1, [
    'Regra 8: Protocolo de Energia repetido com o chamado #2 (e mais 2)',
    'Regra 8: CISU de Abertura repetido com o chamado #2 (e mais 1)'
  ]);
  const d2 = dup(conversas[1].custom_attributes, 2, mapa);
  assert.deepStrictEqual(d2, [
    'Regra 8: Protocolo de Energia repetido com o chamado #1 (e mais 2)',
    'Regra 8: CISU de Abertura repetido com o chamado #1 (e mais 1)'
  ]);
  assert.deepStrictEqual(dup(conversas[3].custom_attributes, 4, mapa),
    ['Regra 8: CISU de Abertura repetido com o chamado #8']);
  assert.deepStrictEqual(dup(conversas[7].custom_attributes, 8, mapa),
    ['Regra 8: CISU de Abertura repetido com o chamado #4']);
  assert.deepStrictEqual(dup(conversas[4].custom_attributes, 5, mapa), []);
  assert.deepStrictEqual(dup(conversas[6].custom_attributes, 7, mapa), []);
  assert.deepStrictEqual(dup(conversas[8].custom_attributes, '9', mapa),
    ['Regra 8: Protocolo de Energia repetido com o chamado #1 (e mais 2)']);
});

check('Regra 8 CISU sem diferenciar maiúsculas e sem pegar valores isolados', () => {
  const m2 = api.auditoriaMapaDuplicados([
    { id: 10, custom_attributes: { cisu_abertura: 'abc-2026' } },
    { id: 11, custom_attributes: { cisu_abertura: ' ABC-2026 ' } },
    { id: 12, custom_attributes: { cisu_abertura: 'abc' } },
    { id: 13, custom_attributes: { protocolo_energia: '987' } },
    { id: 14, custom_attributes: { protocolo_energia: '987' } }
  ]);
  assert.deepStrictEqual(dup({ cisu_abertura: 'abc-2026' }, 10, m2),
    ['Regra 8: CISU de Abertura repetido com o chamado #11']);
  assert.deepStrictEqual(dup({ cisu_abertura: 'abc' }, 12, m2), []);
  assert.deepStrictEqual(dup({ protocolo_energia: '987' }, 13, m2),
    ['Regra 8: Protocolo de Energia repetido com o chamado #14']);
});

check('mapa de duplicados tolera lista vazia/nula', () => {
  assert.deepStrictEqual(JSON.parse(JSON.stringify(api.auditoriaMapaDuplicados(null))), { protocolos: {}, cisus: {} });
  assert.deepStrictEqual(dup(null, 1, mapa), []);
});

// ---------- integração: Supabase (Relatorios.gs) ----------
const iniRel = relatorios.indexOf('function relRelatorioAuditoriaSupabase_(');
const fimRel = relatorios.indexOf('function relRelatorioDossieSupabase_(');
assert.ok(iniRel > 0 && fimRel > iniRel, 'função Supabase localizada');
const blocoRel = relatorios.slice(iniRel, fimRel) + '\n;globalThis.__relAud = relRelatorioAuditoriaSupabase_;\n';

const convsSupabase = [
  { id: 101, created_at: Date.UTC(2026, 11, 20, 15, 0, 0) / 1000, status: 'resolved', custom_attributes: base({ protocolo_energia: '123-456', cisu_abertura: '101-2026', cisu_fechamento: '1011-2026' }) },
  { id: 102, created_at: Date.UTC(2026, 11, 20, 16, 0, 0) / 1000, status: 'resolved', custom_attributes: base({ protocolo_energia: '123-456', cisu_abertura: '102-2026', cisu_fechamento: '102/2026' }) },
  { id: 103, created_at: Date.UTC(2026, 11, 19, 15, 0, 0) / 1000, status: 'resolved', custom_attributes: base({ protocolo_energia: '123-456', cisu_abertura: '103-2026', cisu_fechamento: '1031-2026' }) },
  { id: 104, created_at: Date.UTC(2026, 11, 20, 17, 0, 0) / 1000, status: 'resolved', custom_attributes: base({ protocolo_energia: '', cisu_abertura: '', cisu_fechamento: '104-2026' }) }
];
const ctxRel = {
  console,
  isFinite,
  cisuObjetosPublicados_: function (tipo) { return tipo === 'conversa' ? convsSupabase.map(c => ({ dados: c })) : []; },
  Utilities: {
    formatDate: function (d, tz, fmt) {
      const dt = new Date(d.getTime() - 3 * 3600 * 1000);
      return dt.toISOString().slice(0, 10);
    }
  },
  relOk: function (obj) { return obj; },
  relDataBR: function (s) { return s; }
};
vm.createContext(ctxRel);
vm.runInContext(bloco, ctxRel);
vm.runInContext(blocoRel, ctxRel);

check('Supabase: duplicidade + Regra 1/2/8 integradas', () => {
  const out = ctxRel.__relAud({ ini: '2026-12-20', fim: '2026-12-20' });
  assert.strictEqual(out.meta.varridos, 3);
  const linhas = out.blocos[0].linhas;
  assert.strictEqual(linhas.length, 3, JSON.stringify(linhas, null, 2));
  const porId = {};
  linhas.forEach(l => { porId[l['Protocolo/Chamado']] = l; });
  // 101: protocolo repetido com 102 (103 está fora do período e não conta)
  assert.strictEqual(porId['#101']['Qtd_Erros'], 1, JSON.stringify(porId['#101']));
  assert.ok(porId['#101']['Inconformidades_Encontradas'].indexOf('Regra 8: Protocolo de Energia repetido com o chamado #102') !== -1);
  assert.ok(porId['#101']['Inconformidades_Encontradas'].indexOf('(e mais') === -1, 'fora do período não entra');
  // 102: protocolo repetido + Regra 1 (fechamento ABC/2026) + nada de dup CISU
  assert.ok(porId['#102']['Inconformidades_Encontradas'].indexOf('Regra 8: Protocolo de Energia repetido com o chamado #101') !== -1, porId['#102']['Inconformidades_Encontradas']);
  assert.ok(porId['#102']['Inconformidades_Encontradas'].indexOf('Regra 1: Formato da CISU Fechamento') !== -1, porId['#102']['Inconformidades_Encontradas']);
  assert.strictEqual(porId['#102']['Qtd_Erros'], 2, porId['#102']['Inconformidades_Encontradas']);
  // 104: Regra 2
  assert.ok(porId['#104']['Inconformidades_Encontradas'].indexOf('Regra 2: CISU de Fechamento preenchida sem CISU de Abertura') !== -1, porId['#104']['Inconformidades_Encontradas']);
  assert.strictEqual(porId['#104']['Qtd_Erros'], 1);
});

check('Código: acaoAuditoria usa o mapa de duplicados', () => {
  assert.ok(codigo.indexOf('var duplicadosAuditoria = auditoriaMapaDuplicados(conversas);') !== -1);
  assert.ok(codigo.indexOf('.concat(auditoriaFalhasDuplicidade(d, conv.id, duplicadosAuditoria));') !== -1);
  const chamadas = (codigo.match(/auditoriaRegrasBanco\(/g) || []).length;
  assert.strictEqual(chamadas, 2, '1 declaração + 1 chamada em acaoAuditoria');
  assert.ok(relatorios.indexOf('.concat(auditoriaFalhasDuplicidade(d, conv.id, duplicados))') !== -1);
  assert.strictEqual((relatorios.match(/auditoriaRegrasBanco\(/g) || []).length, 1, '1 chamada em Relatorios.gs');
});

console.log('AUDITORIA REGRAS (' + passed + ' grupos): ALL PASSED');
