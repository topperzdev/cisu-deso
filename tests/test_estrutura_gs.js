'use strict';

// Teste estático: todos os arquivos .gs do projeto Apps Script compartilham o
// mesmo escopo global. Se dois arquivos declararem uma função top-level com o
// mesmo nome, a ordem de carga decide qual vence silenciosamente. Este teste
// garante que não há funções top-level duplicadas entre os .gs da raiz.

const fs = require('fs');
const path = require('path');
const assert = require('assert');

const ROOT = path.resolve(__dirname, '..');

// Remove comentários e conteúdo de strings preservando quebras de linha e a
// estrutura de chaves, para não confundir chaves dentro de textos com blocos.
function mascararFonte(src) {
  const out = src.split('');
  const n = src.length;
  function apagar(a, b) {
    for (let k = a; k < b; k++) {
      if (out[k] !== '\n' && out[k] !== '\r') out[k] = ' ';
    }
  }
  let i = 0;
  while (i < n) {
    const c = src[i];
    const d = src[i + 1];
    if (c === '/' && d === '/') {
      let j = i;
      while (j < n && src[j] !== '\n') j++;
      apagar(i, j);
      i = j;
      continue;
    }
    if (c === '/' && d === '*') {
      let j = i + 2;
      while (j < n && !(src[j] === '*' && src[j + 1] === '/')) j++;
      const fim = Math.min(n, j + 2);
      apagar(i, fim);
      i = fim;
      continue;
    }
    if (c === "'" || c === '"' || c === '`') {
      const q = c;
      let j = i + 1;
      while (j < n) {
        if (src[j] === '\\') {
          j += 2;
          continue;
        }
        if (src[j] === q) {
          j++;
          break;
        }
        j++;
      }
      apagar(i + 1, Math.min(n, j - 1));
      i = j;
      continue;
    }
    i++;
  }
  return out.join('');
}

function coletarFuncoesTopLevel(src) {
  const linhas = mascararFonte(src).split('\n');
  const funcoes = [];
  let profundidade = 0;
  for (let i = 0; i < linhas.length; i++) {
    const linha = linhas[i];
    if (profundidade === 0) {
      const m = linha.match(/^[ \t]*(?:async\s+)?function\s*\*?\s*([A-Za-z_$][\w$]*)\s*\(/);
      if (m) funcoes.push({ nome: m[1], linha: i + 1 });
    }
    for (let k = 0; k < linha.length; k++) {
      if (linha[k] === '{') profundidade++;
      else if (linha[k] === '}') profundidade = Math.max(0, profundidade - 1);
    }
  }
  return funcoes;
}

function acharDuplicadas(arquivos) {
  const ocorrencias = {};
  Object.keys(arquivos).sort().forEach(function (nome) {
    coletarFuncoesTopLevel(arquivos[nome]).forEach(function (f) {
      if (!ocorrencias[f.nome]) ocorrencias[f.nome] = [];
      ocorrencias[f.nome].push(nome + ':' + f.linha);
    });
  });
  return Object.keys(ocorrencias).sort()
    .filter(function (nome) { return ocorrencias[nome].length > 1; })
    .map(function (nome) { return nome + ' (' + ocorrencias[nome].join(', ') + ')'; });
}

let ok = 0;
function check(name, fn) {
  try { fn(); ok++; } catch (e) {
    console.error('FALHOU: ' + name);
    throw e;
  }
}

check('detector identifica duplicidade entre arquivos e ignora função aninhada', function () {
  const sintetico = {
    'A.gs': 'function repetida_() {\n  return 1;\n}\nfunction externa_() {\n  function repetida_() { return 2; }\n  return repetida_();\n}\n',
    'B.gs': '// function comentada_() {}\n/* function comentada_() {} */\nfunction repetida_() {\n  return 3;\n}\n'
  };
  const dups = acharDuplicadas(sintetico);
  assert.deepStrictEqual(dups, ['repetida_ (A.gs:1, B.gs:3)']);
  assert.deepStrictEqual(coletarFuncoesTopLevel(sintetico['A.gs']).map(function (f) { return f.nome; }), ['repetida_', 'externa_']);
});

check('arquivos .gs reais não têm funções top-level duplicadas', function () {
  const nomes = fs.readdirSync(ROOT)
    .filter(function (nome) { return /\.gs$/i.test(nome) && fs.statSync(path.join(ROOT, nome)).isFile(); })
    .sort();
  assert.ok(nomes.length >= 5, 'esperava os arquivos .gs do projeto, encontrou: ' + nomes.join(', '));
  const arquivos = {};
  nomes.forEach(function (nome) {
    arquivos[nome] = fs.readFileSync(path.join(ROOT, nome), 'utf8');
  });

  // Garante que o detector está enxergando as funções reais do projeto.
  const relatorios = coletarFuncoesTopLevel(arquivos['Relatorios.gs']).map(function (f) { return f.nome; });
  assert.ok(relatorios.indexOf('relRegistro') !== -1, 'relRegistro deveria ser top-level em Relatorios.gs');
  assert.ok(relatorios.indexOf('relPadraoChatwoot_') !== -1, 'relPadraoChatwoot_ deveria ser top-level em Relatorios.gs');
  const consulta = coletarFuncoesTopLevel(arquivos['ConsultaPadraoSupabase.gs']).map(function (f) { return f.nome; });
  assert.ok(consulta.indexOf('padraoConferenciaChatwoot_') !== -1, 'padraoConferenciaChatwoot_ deveria ser top-level em ConsultaPadraoSupabase.gs');
  assert.ok(consulta.indexOf('relPadraoChatwoot_') === -1, 'ConsultaPadraoSupabase.gs não deve redeclarar relPadraoChatwoot_');

  const dups = acharDuplicadas(arquivos);
  assert.deepStrictEqual(dups, [], 'funções top-level duplicadas entre arquivos .gs: ' + dups.join('; '));
});

console.log('ESTRUTURA GS: ' + ok + ' verificações ALL PASSED');
