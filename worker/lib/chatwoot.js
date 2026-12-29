'use strict';

// Cliente REST do Chatwoot usado pelo worker. As respostas são normalizadas
// para os mesmos formatos que o Apps Script já tratava (payload/data).

function inteiroPositivo(valor) {
  if (valor === null || valor === undefined || valor === '') return 0;
  const s = String(valor).trim();
  if (!/^\d+$/.test(s)) return 0;
  const n = Number(s);
  return Number.isSafeInteger(n) && n > 0 ? n : 0;
}

function exigirId(valor, rotulo) {
  const n = inteiroPositivo(valor);
  if (!n) throw new Error((rotulo || 'ID') + ' inválido: ' + String(valor));
  return n;
}

function extrairConversaDetalhe(obj) {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return null;
  if (obj.payload && typeof obj.payload === 'object' && !Array.isArray(obj.payload)) {
    if (obj.payload.id != null || obj.payload.custom_attributes) return obj.payload;
  }
  if (obj.data && typeof obj.data === 'object' && !Array.isArray(obj.data)) {
    const interno = extrairConversaDetalhe(obj.data);
    if (interno) return interno;
  }
  if (obj.id != null || obj.custom_attributes) return obj;
  return null;
}

function extrairContato(obj, profundidade) {
  const nivel = profundidade || 0;
  if (!obj || typeof obj !== 'object' || nivel > 4) return null;
  if (Array.isArray(obj)) {
    for (const item of obj) {
      const achou = extrairContato(item, nivel + 1);
      if (achou) return achou;
    }
    return null;
  }
  if (obj.payload && typeof obj.payload === 'object') {
    const achou = extrairContato(obj.payload, nivel + 1);
    if (achou) return achou;
  }
  if (obj.data && typeof obj.data === 'object') {
    const achou = extrairContato(obj.data, nivel + 1);
    if (achou) return achou;
  }
  if (obj.contact && typeof obj.contact === 'object' && obj.contact.id != null) return obj.contact;
  if (obj.id != null) return obj;
  return null;
}

function extrairLista(resposta) {
  if (!resposta) return null;
  if (Array.isArray(resposta)) return resposta;
  const d = resposta.data && typeof resposta.data === 'object' ? resposta.data : resposta;
  if (Array.isArray(d.payload)) return d.payload;
  if (d.data && typeof d.data === 'object' && Array.isArray(d.data.payload)) return d.data.payload;
  if (Array.isArray(resposta.payload)) return resposta.payload;
  if (Array.isArray(resposta.data)) return resposta.data;
  return null;
}

function criarChatwoot(config, http) {
  const base = String(config.chatwootUrl || '').replace(/\/+$/, '') + '/api/v1/accounts/' + encodeURIComponent(String(config.chatwootAccountId || ''));
  const headers = {
    'api_access_token': String(config.chatwootToken || ''),
    'Content-Type': 'application/json'
  };

  function url(caminho) {
    return base + caminho;
  }

  async function listarConversas(pagina) {
    const p = inteiroPositivo(pagina) || 1;
    const resposta = await http.requisitar(
      url('/conversations?status=all&sort_by=last_activity_at_desc&page=' + p),
      { method: 'GET', headers: headers }
    );
    const lista = extrairLista(resposta);
    if (!Array.isArray(lista)) throw new Error('O Chatwoot não devolveu a lista de chamados.');
    return lista;
  }

  async function listarContatos(pagina) {
    const p = inteiroPositivo(pagina) || 1;
    const resposta = await http.requisitar(url('/contacts?page=' + p), { method: 'GET', headers: headers });
    const lista = extrairLista(resposta);
    if (!Array.isArray(lista)) throw new Error('O Chatwoot não devolveu a lista de contatos.');
    return lista;
  }

  async function listarTimes() {
    const resposta = await http.requisitar(url('/teams'), { method: 'GET', headers: headers });
    const lista = extrairLista(resposta);
    if (!Array.isArray(lista)) throw new Error('O Chatwoot não devolveu a lista de equipes.');
    const times = [];
    lista.forEach(function (team) {
      if (!team || typeof team !== 'object' || Array.isArray(team)) return;
      const id = inteiroPositivo(team.id);
      if (!id) return;
      times.push(Object.assign({}, team, { id: id }));
    });
    return times;
  }

  async function obterConversa(id) {
    const alvo = exigirId(id, 'ID do chamado');
    const resposta = await http.requisitar(url('/conversations/' + alvo), { method: 'GET', headers: headers });
    const detalhe = extrairConversaDetalhe(resposta);
    if (!detalhe) throw new Error('O Chatwoot não devolveu o detalhe do chamado ' + alvo + '.');
    return detalhe;
  }

  async function listarMensagens(id, opcoes) {
    const alvo = exigirId(id, 'ID do chamado');
    const opt = opcoes || {};
    const params = [];
    const after = inteiroPositivo(opt.after);
    const before = inteiroPositivo(opt.before);
    if (after) params.push('after=' + after);
    else if (before) params.push('before=' + before);
    const resposta = await http.requisitar(
      url('/conversations/' + alvo + '/messages' + (params.length ? '?' + params.join('&') : '')),
      { method: 'GET', headers: headers }
    );
    const lista = extrairLista(resposta);
    if (!Array.isArray(lista)) throw new Error('Lista de mensagens inválida no chamado ' + alvo + '.');
    return lista;
  }

  async function obterContato(id) {
    const alvo = exigirId(id, 'ID do contato');
    const resposta = await http.requisitar(url('/contacts/' + alvo), { method: 'GET', headers: headers });
    const contato = extrairContato(resposta);
    if (!contato) throw new Error('O Chatwoot não devolveu o contato ' + alvo + '.');
    return contato;
  }

  async function listarNotasContato(id) {
    const alvo = exigirId(id, 'ID do contato');
    const resposta = await http.requisitar(url('/contacts/' + alvo + '/notes'), { method: 'GET', headers: headers });
    const lista = extrairLista(resposta);
    return Array.isArray(lista) ? lista : [];
  }

  return {
    listarConversas: listarConversas,
    listarContatos: listarContatos,
    listarTimes: listarTimes,
    obterConversa: obterConversa,
    listarMensagens: listarMensagens,
    obterContato: obterContato,
    listarNotasContato: listarNotasContato
  };
}

module.exports = {
  criarChatwoot: criarChatwoot,
  extrairConversaDetalhe: extrairConversaDetalhe,
  extrairContato: extrairContato,
  extrairLista: extrairLista,
  inteiroPositivo: inteiroPositivo
};
