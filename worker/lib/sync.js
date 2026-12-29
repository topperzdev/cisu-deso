'use strict';

// Núcleo da Fase 3: sincronização incremental, reconciliação completa e
// processamento dos eventos do webhook. A carga publicada no Supabase é
// atualizada no lugar; a varredura completa do Chatwoot vira apenas
// reconciliação periódica.

const { relRegistro, relProjetar, relExtrairMensagem, PADRAO_COLUNAS_CHATWOOT } = require('./projection');
const { extrairConversaDetalhe, inteiroPositivo } = require('./chatwoot');

// O Chatwoot pode paginar mensagens de 20 em 20 ou de 100 em 100. Só
// consideramos a última página quando chegam menos de 20 itens (além de
// conferir se o cursor de ID avançou), para não interromper a busca cedo.
const MIN_MENSAGENS_PAGINA = 20;

function erroAusente(err) {
  if (!err) return false;
  return Number(err.httpStatus) === 404 || Number(err.status) === 404;
}

function revisaoDe(conv) {
  if (!conv || !conv.updated_at) return '';
  return String(conv.updated_at) + '/' + String(conv.last_activity_at || '');
}

function canonico(valor) {
  if (Array.isArray(valor)) return valor.map(canonico);
  if (valor && typeof valor === 'object') {
    const saida = {};
    Object.keys(valor).sort().forEach(function (chave) { saida[chave] = canonico(valor[chave]); });
    return saida;
  }
  return valor;
}

function objetoCanonico(valor) {
  if (valor && typeof valor === 'object' && !Array.isArray(valor)) return canonico(valor);
  return {};
}

// A listagem de contatos do Chatwoot não traz updated_at. Para detectar
// edições de cadastro (biografia/description, empresa, atributos
// personalizados etc.) comparamos os campos visíveis do contato.
function contatoAssinatura(contato) {
  const c = contato && typeof contato === 'object' ? contato : {};
  return JSON.stringify({
    name: String(c.name === null || c.name === undefined ? '' : c.name),
    email: String(c.email === null || c.email === undefined ? '' : c.email),
    phone_number: String(c.phone_number === null || c.phone_number === undefined ? '' : c.phone_number),
    identifier: String(c.identifier === null || c.identifier === undefined ? '' : c.identifier),
    blocked: !!c.blocked,
    additional_attributes: objetoCanonico(c.additional_attributes),
    custom_attributes: objetoCanonico(c.custom_attributes)
  });
}

function epochSegundos(valor) {
  if (valor === null || valor === undefined || valor === '') return 0;
  if (typeof valor === 'number') {
    if (!Number.isFinite(valor) || valor <= 0) return 0;
    return Math.floor(valor > 1e12 ? valor / 1000 : valor);
  }
  const s = String(valor).trim();
  if (/^\d+(\.\d+)?$/.test(s)) {
    const n = Number(s);
    if (!Number.isFinite(n) || n <= 0) return 0;
    return Math.floor(n > 1e12 ? n / 1000 : n);
  }
  const ms = Date.parse(s);
  return Number.isFinite(ms) && ms > 0 ? Math.floor(ms / 1000) : 0;
}

function temMarcadorCabecalho(msg) {
  return /(^|\n)\s*>\s*(Titulo|Unidade)\s*:/i.test(String((msg && msg.content) || ''));
}

function mensagensValidas(lista) {
  return (lista || []).filter(function (m) {
    return m && typeof m === 'object' && m.id !== null && m.id !== undefined && String(m.id) !== '';
  });
}

function menorIdNumerico(lista) {
  let menor = Infinity;
  (lista || []).forEach(function (m) {
    const n = inteiroPositivo(m && m.id);
    if (n && n < menor) menor = n;
  });
  return Number.isFinite(menor) ? menor : 0;
}

function maiorIdNumerico(lista) {
  let maior = 0;
  (lista || []).forEach(function (m) {
    const n = inteiroPositivo(m && m.id);
    if (n > maior) maior = n;
  });
  return maior;
}

// TTL do cache em memória do contato básico (sem notas), para não repetir
// obterContato a cada mensagem/conversa da mesma execução próxima.
const CONTATO_CACHE_TTL_MS = 600000;

// TTL do cache em memória das equipes por carga: o incremental roda a cada
// ~5 min, então GET /teams só é refeito de hora em hora (configurável por
// config.teamsCacheTtlMs).
const EQUIPES_CACHE_TTL_MS = 3600000;

// Extrai o ID do contato de uma conversa (detalhe e/ou resumo mesclados).
// O Chatwoot expõe o contato em contact_id, meta.sender.id ou meta.contact.id.
function contatoIdDe(conv) {
  if (!conv || typeof conv !== 'object') return 0;
  const direto = inteiroPositivo(conv.contact_id);
  if (direto) return direto;
  const meta = conv.meta && typeof conv.meta === 'object' ? conv.meta : null;
  if (!meta) return 0;
  const remetente = meta.sender && typeof meta.sender === 'object' ? inteiroPositivo(meta.sender.id) : 0;
  if (remetente) return remetente;
  const contato = meta.contact && typeof meta.contact === 'object' ? inteiroPositivo(meta.contact.id) : 0;
  return contato || 0;
}

function criarSincronizador(deps) {
  const config = deps.config || {};
  const chatwoot = deps.chatwoot;
  const store = deps.store;
  const logger = deps.logger || console;
  const now = typeof deps.now === 'function' ? deps.now : function () { return Date.now(); };
  if (!chatwoot) throw new Error('Sincronizador sem cliente Chatwoot.');
  if (!store) throw new Error('Sincronizador sem store Supabase.');

  const maxPaginas = Number(config.maxPaginas) > 0 ? Number(config.maxPaginas) : 5000;
  const maxMessagePages = Number(config.maxMessagePages) > 0 ? Number(config.maxMessagePages) : 500;
  const maxHeaderPages = Number(config.maxHeaderPages) > 0 ? Number(config.maxHeaderPages) : 50;
  const overlap = Number(config.incrementalOverlapSeconds) >= 0 ? Number(config.incrementalOverlapSeconds) : 120;
  const budgetPadrao = Number(config.syncBudgetMs) > 0 ? Number(config.syncBudgetMs) : 45000;
  const budgetReconcile = Number(config.reconcileBudgetMs) > 0 ? Number(config.reconcileBudgetMs) : 900000;
  const equipesTtlConfig = Number(config.teamsCacheTtlMs);
  const equipesCacheTtlMs = config.teamsCacheTtlMs !== undefined && config.teamsCacheTtlMs !== null &&
    Number.isFinite(equipesTtlConfig) && equipesTtlConfig >= 0
    ? equipesTtlConfig
    : EQUIPES_CACHE_TTL_MS;

  // Serializa sincronizações por conversa (webhook + incremental + reconciliação).
  const filasConversa = new Map();
  // Coalesce execuções concorrentes disparadas por timer e rota administrativa.
  let incrementalEmCurso = null;
  let reconciliacaoEmCurso = null;
  // Cache em memória do contato básico por carga+contato (expiração em epoch ms).
  // Só é preenchido após sucesso; falhas permitem nova tentativa na chamada seguinte.
  const contatosCache = new Map();
  // Deduplica buscas simultâneas do mesmo contato (promise em andamento).
  const contatosEmAndamento = new Map();
  // Cache em memória das equipes por carga (expiração em epoch ms). Só é
  // preenchido após sucesso; falhas permitem nova tentativa na chamada seguinte.
  const equipesCache = new Map();
  // Deduplica buscas simultâneas das equipes (promise em andamento).
  const equipesEmAndamento = new Map();

  function log(nivel, mensagem) {
    try {
      const fn = logger && typeof logger[nivel] === 'function' ? logger[nivel] : null;
      if (fn) fn.call(logger, mensagem);
    } catch (e) { /* log opcional */ }
  }

  function agoraIso() {
    return new Date(now()).toISOString();
  }

  async function registrarSeguro(tipo, status, inicioMs, mensagem, detalhe) {
    if (!store || typeof store.registrarExecucao !== 'function') return;
    try {
      await store.registrarExecucao(tipo, status, inicioMs, mensagem, detalhe || {});
    } catch (err) {
      log('warn', 'Worker CISU: falha ao registrar execução ' + tipo + ': ' + (err && err.message ? err.message : String(err)));
    }
  }

  async function tocarSeguro(iso) {
    if (!store || typeof store.tocarPublicacao !== 'function') return;
    try {
      await store.tocarPublicacao(iso);
    } catch (err) {
      log('warn', 'Worker CISU: falha ao atualizar atualizada_em: ' + (err && err.message ? err.message : String(err)));
    }
  }

  async function cargaPublicada(opcoes) {
    if (opcoes && opcoes.carga) return String(opcoes.carga);
    if (opcoes && opcoes.publicacao && opcoes.publicacao.carga) return String(opcoes.publicacao.carga);
    const pub = await store.obterPublicacao();
    if (!pub || !pub.carga) throw new Error('A carga inicial do Chatwoot ainda não foi publicada no Supabase.');
    return String(pub.carga);
  }

  async function sincronizarEquipes(carga) {
    if (typeof chatwoot.listarTimes !== 'function' || typeof store.salvarTimes !== 'function') return false;
    const chave = String(carga);
    const expiraEm = equipesCache.get(chave);
    if (expiraEm !== undefined && expiraEm > now()) return true;
    if (equipesEmAndamento.has(chave)) return equipesEmAndamento.get(chave);
    const promessa = (async function () {
      try {
        const times = await chatwoot.listarTimes();
        await store.salvarTimes(carga, times);
        equipesCache.set(chave, now() + equipesCacheTtlMs);
        return true;
      } catch (err) {
        // Equipes são um extra do snapshot: falha aqui nunca derruba nem conta
        // erro na execução do incremental/reconciliação. Falhas não entram no
        // cache, para que a próxima execução tente de novo.
        log('warn', 'Worker CISU: falha ao sincronizar equipes: ' + (err && err.message ? err.message : String(err)));
        return false;
      } finally {
        equipesEmAndamento.delete(chave);
      }
    })();
    equipesEmAndamento.set(chave, promessa);
    return promessa;
  }

  function chaveContato(carga, contatoId) {
    return String(carga) + ':' + String(contatoId);
  }

  async function sincronizarContatoBasico(carga, contatoId) {
    const id = inteiroPositivo(contatoId);
    if (!id) return false;
    if (typeof chatwoot.obterContato !== 'function' || typeof store.salvarContato !== 'function') return false;
    const chave = chaveContato(carga, id);
    const expiraEm = contatosCache.get(chave);
    if (expiraEm !== undefined && expiraEm > now()) return true;
    if (contatosEmAndamento.has(chave)) return contatosEmAndamento.get(chave);
    const promessa = (async function () {
      try {
        const contato = Object.assign({}, await chatwoot.obterContato(id));
        contato.id = id;
        await store.salvarContato(carga, contato);
        contatosCache.set(chave, now() + CONTATO_CACHE_TTL_MS);
        return true;
      } catch (err) {
        // Falha de contato é aviso: a conversa continua sendo sincronizada e
        // o contato não entra no cache, permitindo nova tentativa depois.
        log('warn', 'Worker CISU: falha ao atualizar o contato ' + id + ': ' +
          (err && err.message ? err.message : String(err)));
        return false;
      } finally {
        contatosEmAndamento.delete(chave);
      }
    })();
    contatosEmAndamento.set(chave, promessa);
    return promessa;
  }

  // Atualização básica do contato usada nos atalhos de "revisão igual":
  // reaproveita o cache/dedupe de sincronizarContatoBasico e nunca deixa uma
  // falha de contato abortar a conversa nem contar erro na execução.
  async function backfillContato(carga, conv, opt) {
    if (opt && opt.atualizarContato === false) return false;
    const contatoId = contatoIdDe(conv);
    if (!contatoId) return false;
    try {
      return await sincronizarContatoBasico(carga, contatoId);
    } catch (err) {
      log('warn', 'Worker CISU: falha ao atualizar o contato ' + contatoId + ': ' +
        (err && err.message ? err.message : String(err)));
      return false;
    }
  }

  async function buscarNovasMensagens(carga, conversaId, ultimoId, colecao, idsSalvos) {
    let total = 0;
    let after = ultimoId;
    for (let pagina = 0; pagina < maxMessagePages; pagina++) {
      const mensagens = await chatwoot.listarMensagens(conversaId, { after: after });
      if (!mensagens.length) break;
      const validas = mensagensValidas(mensagens);
      if (!validas.length) break;
      await store.salvarMensagens(carga, conversaId, mensagens);
      validas.forEach(function (m) {
        idsSalvos.add(String(m.id));
        if (temMarcadorCabecalho(m)) colecao.push(m);
      });
      total += validas.length;
      const maior = maiorIdNumerico(validas);
      if (mensagens.length < MIN_MENSAGENS_PAGINA || !maior || maior <= after) break;
      after = maior;
    }
    return { total: total, completo: false };
  }

  async function buscarHistoricoCompleto(carga, conversaId, colecao, idsSalvos) {
    let total = 0;
    let antes = null;
    let completo = false;
    for (let pagina = 0; pagina < maxMessagePages; pagina++) {
      const opcoes = antes ? { before: antes } : {};
      const mensagens = await chatwoot.listarMensagens(conversaId, opcoes);
      if (!mensagens.length) { completo = true; break; }
      const validas = mensagensValidas(mensagens);
      if (!validas.length) { completo = true; break; }
      await store.salvarMensagens(carga, conversaId, mensagens);
      validas.forEach(function (m) {
        idsSalvos.add(String(m.id));
        if (temMarcadorCabecalho(m)) colecao.push(m);
      });
      total += validas.length;
      const menor = menorIdNumerico(validas);
      if (mensagens.length < MIN_MENSAGENS_PAGINA) { completo = true; break; }
      if (!menor || (antes !== null && menor >= antes)) { completo = true; break; }
      antes = menor;
    }
    return { total: total, completo: completo };
  }

  async function varrerCabecalho(conversaId, candidatosIniciais) {
    const candidatos = (candidatosIniciais || []).slice();
    const vistos = new Set();
    candidatos.forEach(function (m) { if (m && m.id != null) vistos.add(String(m.id)); });
    let antes = null;
    for (let pagina = 0; pagina < maxHeaderPages; pagina++) {
      const opcoes = antes ? { before: antes } : {};
      const mensagens = await chatwoot.listarMensagens(conversaId, opcoes);
      if (!mensagens || !mensagens.length) break;
      const validas = mensagensValidas(mensagens);
      validas.forEach(function (m) {
        const chave = String(m.id);
        if (vistos.has(chave)) return;
        vistos.add(chave);
        if (temMarcadorCabecalho(m)) candidatos.push(m);
      });
      const menor = menorIdNumerico(validas);
      if (mensagens.length < MIN_MENSAGENS_PAGINA) break;
      if (!menor || (antes !== null && menor >= antes)) break;
      antes = menor;
    }
    return candidatos;
  }

  async function obterCabecalho(conversaId, linha, colecao, opcoes, colecaoCompleta) {
    if (!opcoes.recalcularCabecalho && linha && linha.cabecalho &&
        (linha.cabecalho.titulo || linha.cabecalho.resumo)) {
      return { titulo: linha.cabecalho.titulo || '', resumo: linha.cabecalho.resumo || '' };
    }
    let candidatos = (colecao || []).filter(temMarcadorCabecalho);
    let info = relExtrairMensagem(candidatos);
    // Quando o histórico completo já foi baixado, não há mensagens mais antigas
    // para procurar. Se ainda falta título ou resumo, varre as páginas antigas.
    if (!colecaoCompleta && !(info.titulo && info.resumo)) {
      candidatos = await varrerCabecalho(conversaId, candidatos);
      info = relExtrairMensagem(candidatos);
    }
    return { titulo: info.titulo || '', resumo: info.resumo || '' };
  }

  async function sincronizarConversaAgora(conversaId, opcoes) {
    const opt = opcoes || {};
    const carga = await cargaPublicada(opt);

    const anteriores = await Promise.all([
      store.obterLinha(carga, conversaId),
      store.obterConversaSalva(carga, conversaId)
    ]);
    const linha = anteriores[0];
    const salva = anteriores[1];
    const podePular = !opt.forcarMensagens && !opt.mensagemExtra && !opt.recalcularCabecalho;

    if (podePular && linha && salva && opt.resumo) {
      const revResumo = revisaoDe(opt.resumo);
      if (revResumo && revResumo === linha.revisao) {
        await backfillContato(carga, opt.resumo, opt);
        return { id: conversaId, atualizado: false, ignorado: true, novasMensagens: 0, revisao: revResumo, motivo: opt.motivo || '' };
      }
    }

    let detalhe = opt.detalhe || null;
    if (!detalhe) detalhe = await chatwoot.obterConversa(conversaId);
    const detalheConv = extrairConversaDetalhe(detalhe);
    if (!detalheConv) throw new Error('Detalhe inválido do chamado ' + conversaId + '.');
    const conv = Object.assign({}, opt.resumo || {}, detalheConv);
    conv.id = conversaId;
    const revisao = revisaoDe(conv) || '';

    if (podePular && linha && salva && revisao && revisao === linha.revisao) {
      await backfillContato(carga, conv, opt);
      return { id: conversaId, atualizado: false, ignorado: true, novasMensagens: 0, revisao: revisao, motivo: opt.motivo || '' };
    }

    await store.salvarConversa(carga, conv);

    const contatoId = contatoIdDe(conv);
    if (contatoId && opt.atualizarContato !== false) {
      await sincronizarContatoBasico(carga, contatoId);
    }

    const colecao = [];
    const idsSalvos = new Set();
    let novasMensagens = 0;
    let historicoCompleto = false;
    const ultimoId = typeof store.ultimaMensagemId === 'function'
      ? await store.ultimaMensagemId(carga, conversaId)
      : 0;

    if (ultimoId > 0) {
      const r = await buscarNovasMensagens(carga, conversaId, ultimoId, colecao, idsSalvos);
      novasMensagens += r.total;
    } else {
      const r = await buscarHistoricoCompleto(carga, conversaId, colecao, idsSalvos);
      novasMensagens += r.total;
      historicoCompleto = r.completo;
    }

    if (opt.mensagemExtra && typeof opt.mensagemExtra === 'object') {
      const extra = opt.mensagemExtra;
      const chave = extra.id !== null && extra.id !== undefined && String(extra.id) !== '' ? String(extra.id) : '';
      if (chave && !idsSalvos.has(chave)) {
        await store.salvarMensagens(carga, conversaId, [extra]);
        idsSalvos.add(chave);
        novasMensagens += 1;
        if (temMarcadorCabecalho(extra)) colecao.push(extra);
      }
    }

    const cabecalho = await obterCabecalho(conversaId, linha, colecao, opt, historicoCompleto);
    const temCabecalho = !!(cabecalho.titulo || cabecalho.resumo);
    const registro = relRegistro(conv, temCabecalho ? cabecalho : undefined);
    let dados = {};
    if (registro.data_inicio && registro.data_conclusao) {
      dados = relProjetar([registro], PADRAO_COLUNAS_CHATWOOT)[0];
    }

    const linhaNova = {
      carga: carga,
      chamado: conversaId,
      dados: dados,
      revisao: revisao,
      cabecalho: temCabecalho ? cabecalho : null,
      lido_em: agoraIso()
    };
    await store.salvarLinha(linhaNova);
    if (opt.tocar !== false) await tocarSeguro(linhaNova.lido_em);

    return {
      id: conversaId,
      atualizado: true,
      ignorado: false,
      novasMensagens: novasMensagens,
      revisao: revisao,
      motivo: opt.motivo || ''
    };
  }

  // Uma conversa nunca é sincronizada em paralelo com ela mesma: chamadas
  // concorrentes (webhook, incremental, reconciliação) entram numa fila por ID
  // e executam em sequência, evitando last-writer-wins com dados defasados.
  function sincronizarConversa(id, opcoes) {
    const conversaId = inteiroPositivo(id);
    if (!conversaId) return Promise.reject(new Error('ID do chamado inválido: ' + String(id)));
    const anterior = filasConversa.get(conversaId) || Promise.resolve();
    const atual = anterior.then(function () {
      return sincronizarConversaAgora(conversaId, opcoes);
    });
    // A cauda nunca rejeita: uma falha não interrompe a fila da conversa.
    const cauda = atual.then(function () {}, function () {});
    filasConversa.set(conversaId, cauda);
    cauda.then(function () {
      if (filasConversa.get(conversaId) === cauda) filasConversa.delete(conversaId);
    });
    return atual;
  }

  async function sincronizarContato(id, opcoes) {
    const opt = opcoes || {};
    const contatoId = inteiroPositivo(id);
    if (!contatoId) throw new Error('ID do contato inválido: ' + String(id));
    const carga = await cargaPublicada();
    const respostas = await Promise.all([
      chatwoot.obterContato(contatoId),
      chatwoot.listarNotasContato(contatoId)
    ]);
    const contato = Object.assign({}, respostas[0] || {});
    contato.id = contatoId;
    const notas = Array.isArray(respostas[1]) ? respostas[1] : [];
    await store.salvarContato(carga, contato);
    await store.salvarNotasContato(carga, contatoId, notas);
    contatosCache.set(chaveContato(carga, contatoId), now() + CONTATO_CACHE_TTL_MS);
    const iso = agoraIso();
    if (opt.tocar !== false) await tocarSeguro(iso);
    return { id: contatoId, atualizado: true, ignorado: false, notas: notas.length };
  }

  async function executarIncrementalAgora(opcoes) {
    const opt = opcoes || {};
    const inicio = now();
    const budgetMs = Number(opt.budgetMs) > 0 ? Number(opt.budgetMs) : budgetPadrao;

    let pub;
    let estado;
    try {
      pub = await store.obterPublicacao();
      if (!pub || !pub.carga) throw new Error('A carga inicial do Chatwoot ainda não foi publicada no Supabase.');
      estado = await store.lerEstado('incremental');
    } catch (err) {
      await registrarSeguro('sync_incremental', 'erro', inicio, err && err.message ? err.message : String(err), {});
      throw err;
    }
    const carga = String(pub.carga);
    await sincronizarEquipes(carga);
    // O cursor só vale para a mesma carga publicada. Se a carga mudou (ou o
    // estado é antigo e não tem carga), reinicia a partir da publicação para
    // não pular conversas novas por causa de um cursor de outra carga.
    const mesmaCarga = !!(estado && estado.carga !== undefined && estado.carga !== null &&
      String(estado.carga) === carga);
    const cursorSalvo = mesmaCarga ? Number(estado.cursor) : NaN;
    const cursor = Number.isFinite(cursorSalvo) && cursorSalvo > 0
      ? Math.floor(cursorSalvo)
      : epochSegundos(pub.atualizada_em || pub.concluida_em);
    const limite = cursor > 0 ? cursor - overlap : 0;

    let pagina = 1;
    let paginas = 0;
    let totalAvaliados = 0;
    let atualizados = 0;
    let ignorados = 0;
    let erros = 0;
    let alterou = false;
    let maiorVisto = 0;
    let menorFalha = Infinity;
    let falhaSemCursor = false;
    let parouCedo = false;
    let tempoEsgotado = false;
    let limitePaginas = false;
    let erroLista = null;
    let fimLista = false;
    const falhas = [];

    try {
      while (!parouCedo && !tempoEsgotado && !erroLista && !limitePaginas) {
        if (pagina > maxPaginas) { limitePaginas = true; break; }
        if (now() - inicio >= budgetMs) { tempoEsgotado = true; break; }

        let lista;
        try {
          lista = await chatwoot.listarConversas(pagina);
        } catch (err) {
          erroLista = err;
          erros++;
          const msg = 'listagem página ' + pagina + ': ' + (err && err.message ? err.message : String(err));
          falhas.push({ id: null, mensagem: msg });
          break;
        }
        paginas++;
        if (!lista.length) { fimLista = true; break; }

        const bloco = [];
        let achouAbaixo = false;
        for (const convResumo of lista) {
          const idConv = inteiroPositivo(convResumo && convResumo.id);
          if (!idConv) {
            erros++;
            falhaSemCursor = true;
            falhas.push({ id: null, mensagem: 'Conversa sem ID válido na página ' + pagina });
            continue;
          }
          const ultimaAtividade = epochSegundos(convResumo.last_activity_at);
          if (limite > 0 && ultimaAtividade > 0 && ultimaAtividade < limite) {
            achouAbaixo = true;
            break;
          }
          bloco.push({ conv: convResumo, id: idConv, ultimaAtividade: ultimaAtividade });
        }

        let linhas = new Map();
        if (bloco.length) {
          try {
            linhas = await store.listarLinhas(carga, bloco.map(function (x) { return x.id; }));
          } catch (err) {
            erroLista = err;
            erros++;
            const msg = 'linhas da página ' + pagina + ': ' + (err && err.message ? err.message : String(err));
            falhas.push({ id: null, mensagem: msg });
            break;
          }
        }

        for (const item of bloco) {
          if (now() - inicio >= budgetMs) { tempoEsgotado = true; break; }
          totalAvaliados++;
          const rev = revisaoDe(item.conv);
          const anterior = linhas instanceof Map ? linhas.get(String(item.id)) : null;
          if (anterior && rev && anterior.revisao === rev) {
            ignorados++;
            if (item.ultimaAtividade > maiorVisto) maiorVisto = item.ultimaAtividade;
            await backfillContato(carga, item.conv);
            continue;
          }
          try {
            const res = await sincronizarConversa(item.id, {
              carga: carga, resumo: item.conv, motivo: 'incremental', tocar: false
            });
            if (res && res.atualizado) { atualizados++; alterou = true; } else { ignorados++; }
            if (item.ultimaAtividade > maiorVisto) maiorVisto = item.ultimaAtividade;
          } catch (err) {
            erros++;
            const msg = err && err.message ? err.message : String(err);
            falhas.push({ id: item.id, mensagem: msg, ultima_atividade: item.ultimaAtividade || null });
            if (item.ultimaAtividade > 0) {
              if (item.ultimaAtividade < menorFalha) menorFalha = item.ultimaAtividade;
            } else {
              falhaSemCursor = true;
            }
            log('warn', 'Worker CISU: incremental falhou no chamado ' + item.id + ': ' + msg);
          }
        }

        if (achouAbaixo) { parouCedo = true; break; }
        pagina++;
      }
    } catch (err) {
      await registrarSeguro('sync_incremental', 'erro', inicio, err && err.message ? err.message : String(err), { carga: carga });
      throw err;
    }

    const varreduraCompleta = !tempoEsgotado && !erroLista && !limitePaginas;
    let novoCursor = cursor;
    if (varreduraCompleta && !falhaSemCursor) {
      let alvo = Math.max(cursor, maiorVisto || 0);
      if (Number.isFinite(menorFalha)) alvo = Math.min(alvo, menorFalha + overlap);
      novoCursor = Math.max(cursor, Math.floor(alvo));
    }

    let motivo = 'fim_lista';
    if (tempoEsgotado) motivo = 'orcamento';
    else if (erroLista) motivo = 'erro_listagem';
    else if (limitePaginas) motivo = 'limite_paginas';
    else if (parouCedo) motivo = 'limite_cursor';
    else if (fimLista) motivo = 'fim_lista';

    let status = 'ok';
    if (erroLista || limitePaginas) {
      status = (atualizados + ignorados) > 0 ? 'parcial' : 'erro';
    } else if (tempoEsgotado) {
      status = 'parcial';
    } else if (erros > 0) {
      status = (atualizados + ignorados) > 0 ? 'parcial' : 'erro';
    }

    const agora = agoraIso();
    const resultado = {
      ok: status !== 'erro',
      status: status,
      carga: carga,
      cursor_anterior: cursor,
      cursor: novoCursor,
      limite: limite,
      paginas: paginas,
      processados: totalAvaliados,
      atualizados: atualizados,
      ignorados: ignorados,
      erros: erros,
      completo: varreduraCompleta,
      motivo: motivo,
      falhas: falhas.slice(0, 20),
      duracao_ms: Math.max(0, now() - inicio)
    };

    try {
      await store.gravarEstado('incremental', {
        carga: carga,
        cursor: novoCursor,
        atualizado_em: agora,
        ultima_execucao: {
          em: agora,
          status: status,
          paginas: paginas,
          processados: totalAvaliados,
          atualizados: atualizados,
          ignorados: ignorados,
          erros: erros,
          completo: varreduraCompleta,
          motivo: motivo
        }
      });
    } catch (err) {
      await registrarSeguro('sync_incremental', 'erro', inicio, 'Falha ao gravar estado: ' + (err && err.message ? err.message : String(err)), { carga: carga });
      throw err;
    }

    if (alterou) await tocarSeguro(agora);

    const mensagem = 'Incremental: ' + totalAvaliados + ' conversa(s) avaliada(s), ' +
      atualizados + ' atualizada(s), ' + ignorados + ' ignorada(s), ' + erros + ' erro(s).' +
      (status === 'parcial' ? ' Execução parcial (' + motivo + '); o cursor não avançou.' : '');
    if (totalAvaliados > 0 || erros > 0) {
      await registrarSeguro('sync_incremental', status, inicio, mensagem, {
        carga: carga,
        paginas: paginas,
        processados: totalAvaliados,
        atualizados: atualizados,
        ignorados: ignorados,
        erros: erros,
        cursor_anterior: cursor,
        cursor: novoCursor,
        completo: varreduraCompleta,
        motivo: motivo,
        falhas: falhas.slice(0, 10)
      });
    }
    resultado.mensagem = mensagem;
    return resultado;
  }

  function executarIncremental(opcoes) {
    if (incrementalEmCurso) return incrementalEmCurso;
    const execucao = executarIncrementalAgora(opcoes);
    incrementalEmCurso = execucao;
    const limpar = function () {
      if (incrementalEmCurso === execucao) incrementalEmCurso = null;
    };
    execucao.then(limpar, limpar);
    return execucao;
  }

  async function executarReconciliacaoAgora(opcoes) {
    const opt = opcoes || {};
    const inicio = now();
    const budgetMs = Number(opt.budgetMs) > 0 ? Number(opt.budgetMs) : budgetReconcile;

    let pub;
    let estadoAnterior;
    try {
      pub = await store.obterPublicacao();
      if (!pub || !pub.carga) throw new Error('A carga inicial do Chatwoot ainda não foi publicada no Supabase.');
      estadoAnterior = await store.lerEstado('reconciliacao');
    } catch (err) {
      await registrarSeguro('reconciliacao_chatwoot', 'erro', inicio, err && err.message ? err.message : String(err), {});
      throw err;
    }
    const carga = String(pub.carga);
    await sincronizarEquipes(carga);

    // Contatos: a listagem incremental de conversas ordena por
    // last_activity_at e não enxerga edições de cadastro feitas no contato
    // (biografia, empresa, atributos personalizados). A reconciliação compara
    // a listagem de contatos do Chatwoot com o snapshot publicado e atualiza
    // somente os contatos novos ou alterados.
    const contatosAtivo = typeof chatwoot.listarContatos === 'function' && typeof store.listarContatos === 'function';
    let contatosSnapshot = null;
    let contatosPaginas = 0;
    let contatosTotal = 0;
    let contatosNovos = 0;
    let contatosAtualizados = 0;
    let contatosIgnorados = 0;
    let contatosRemovidos = 0;
    let contatosErros = 0;
    let contatosErroLista = null;
    let contatosLimitePaginas = false;
    let contatosCompleto = false;
    const contatosVistos = new Set();
    // Declarados antes da varredura de contatos porque o orçamento e o
    // indicador de alteração valem para a reconciliação inteira.
    let tempoEsgotado = false;
    let alterou = false;

    async function gravarContatoReconciliado(idContato, detalhe) {
      const contato = Object.assign({}, detalhe || {});
      contato.id = idContato;
      await store.salvarContato(carga, contato);
      contatosSnapshot.set(String(idContato), contato);
      contatosCache.set(chaveContato(carga, idContato), now() + CONTATO_CACHE_TTL_MS);
      if (typeof chatwoot.listarNotasContato === 'function' && typeof store.salvarNotasContato === 'function') {
        try {
          const notas = await chatwoot.listarNotasContato(idContato);
          await store.salvarNotasContato(carga, idContato, Array.isArray(notas) ? notas : []);
        } catch (err) {
          log('warn', 'Worker CISU: falha ao atualizar notas do contato ' + idContato + ': ' +
            (err && err.message ? err.message : String(err)));
        }
      }
      return contato;
    }

    if (contatosAtivo) {
      try {
        const mapa = await store.listarContatos(carga);
        const normalizado = new Map();
        if (mapa instanceof Map) {
          mapa.forEach(function (valor, chave) {
            normalizado.set(String(chave).trim(), valor && typeof valor === 'object' ? valor : {});
          });
        }
        contatosSnapshot = normalizado;
        let paginaContatos = 1;
        while (!tempoEsgotado && !contatosErroLista && !contatosLimitePaginas) {
          if (paginaContatos > maxPaginas) { contatosLimitePaginas = true; break; }
          if (now() - inicio >= budgetMs) { tempoEsgotado = true; break; }
          let listaContatos;
          try {
            listaContatos = await chatwoot.listarContatos(paginaContatos);
          } catch (err) {
            contatosErroLista = err;
            contatosErros++;
            log('warn', 'Worker CISU: falha ao listar contatos do Chatwoot na página ' + paginaContatos + ': ' +
              (err && err.message ? err.message : String(err)));
            break;
          }
          contatosPaginas++;
          if (!Array.isArray(listaContatos) || !listaContatos.length) break;
          for (const resumoContato of listaContatos) {
            if (now() - inicio >= budgetMs) { tempoEsgotado = true; break; }
            const idContato = inteiroPositivo(resumoContato && resumoContato.id);
            if (!idContato) {
              contatosErros++;
              log('warn', 'Worker CISU: contato sem ID válido na página ' + paginaContatos + '; ignorado.');
              continue;
            }
            contatosVistos.add(String(idContato));
            contatosTotal++;
            const anterior = contatosSnapshot.get(String(idContato));
            if (anterior && contatoAssinatura(anterior) === contatoAssinatura(resumoContato)) {
              contatosIgnorados++;
              continue;
            }
            try {
              const detalheContato = await chatwoot.obterContato(idContato);
              await gravarContatoReconciliado(idContato, detalheContato);
              if (anterior) contatosAtualizados++; else contatosNovos++;
              alterou = true;
            } catch (err) {
              contatosErros++;
              log('warn', 'Worker CISU: reconciliação falhou no contato ' + idContato + ': ' +
                (err && err.message ? err.message : String(err)));
            }
          }
          paginaContatos++;
        }
      } catch (err) {
        contatosSnapshot = null;
        contatosErroLista = err;
        contatosErros++;
        log('warn', 'Worker CISU: falha ao carregar contatos do snapshot; reconciliação de contatos ignorada: ' +
          (err && err.message ? err.message : String(err)));
      }
    }

    contatosCompleto = contatosAtivo && !!contatosSnapshot && !tempoEsgotado &&
      !contatosErroLista && !contatosLimitePaginas && contatosErros === 0;
    if (contatosCompleto && typeof store.removerContatos === 'function') {
      try {
        const ausentesContatos = [];
        contatosSnapshot.forEach(function (_dados, chave) {
          if (!contatosVistos.has(String(chave))) {
            const idAusente = inteiroPositivo(chave);
            if (idAusente) ausentesContatos.push(idAusente);
          }
        });
        const removerContatos = [];
        for (const idContatoAusente of ausentesContatos) {
          try {
            const existente = await chatwoot.obterContato(idContatoAusente);
            const anterior = contatosSnapshot.get(String(idContatoAusente));
            if (!existente) continue;
            // A listagem pode mudar de página durante a varredura: se o
            // contato ainda existe, atualiza o snapshot em vez de remover.
            if (contatoAssinatura(existente) !== contatoAssinatura(anterior || {})) {
              await gravarContatoReconciliado(idContatoAusente, existente);
              contatosAtualizados++;
              alterou = true;
            } else {
              log('warn', 'Worker CISU: contato ' + idContatoAusente + ' não apareceu na listagem, mas ainda existe no Chatwoot; não será removido.');
            }
          } catch (err) {
            if (erroAusente(err)) {
              removerContatos.push(idContatoAusente);
            } else {
              contatosErros++;
              log('warn', 'Worker CISU: falha ao revalidar contato ausente ' + idContatoAusente + ': ' +
                (err && err.message ? err.message : String(err)));
            }
          }
        }
        if (removerContatos.length && contatosErros === 0) {
          const r = await store.removerContatos(carga, removerContatos);
          const totalRemovidos = r && r.removidos !== undefined && r.removidos !== null ? Number(r.removidos) : NaN;
          contatosRemovidos = Number.isFinite(totalRemovidos) ? totalRemovidos : removerContatos.length;
          removerContatos.forEach(function (idRemovido) { contatosSnapshot.delete(String(idRemovido)); });
          alterou = true;
        }
      } catch (err) {
        contatosErros++;
        log('warn', 'Worker CISU: falha ao remover contatos ausentes: ' +
          (err && err.message ? err.message : String(err)));
      }
    }
    contatosCompleto = contatosAtivo && !!contatosSnapshot && !tempoEsgotado &&
      !contatosErroLista && !contatosLimitePaginas && contatosErros === 0;

    let pagina = 1;
    let paginas = 0;
    let totalAvaliados = 0;
    let atualizados = 0;
    let ignorados = 0;
    let erros = 0;
    let removidos = 0;
    let limitePaginas = false;
    let erroLista = null;
    const falhas = [];
    const idsVistos = new Set();
    // Contatos já presentes no snapshot da carga: carregados uma única vez,
    // sob demanda, para não disparar GET /contacts/{id} em todas as conversas
    // puladas por revisão igual a cada reconciliação.
    let contatosExistentes = null;
    let contatosExistentesCarregados = false;

    async function carregarContatosExistentes() {
      if (contatosExistentesCarregados) return;
      contatosExistentesCarregados = true;
      try {
        const ids = await store.listarContatoIds(carga);
        const conjunto = new Set();
        (Array.isArray(ids) ? ids : []).forEach(function (id) {
          if (id === null || id === undefined) return;
          const texto = String(id).trim();
          if (texto) conjunto.add(texto);
        });
        contatosExistentes = conjunto;
      } catch (err) {
        // Sem a listagem, não faz backfill de contatos nesta execução para não
        // voltar a disparar uma chamada ao Chatwoot por conversa pulada.
        contatosExistentes = null;
        log('warn', 'Worker CISU: falha ao listar contatos existentes do snapshot; backfill de contatos ignorado nesta reconciliação: ' +
          (err && err.message ? err.message : String(err)));
      }
    }

    try {
      while (!tempoEsgotado && !erroLista && !limitePaginas) {
        if (pagina > maxPaginas) { limitePaginas = true; break; }
        if (now() - inicio >= budgetMs) { tempoEsgotado = true; break; }

        let lista;
        try {
          lista = await chatwoot.listarConversas(pagina);
        } catch (err) {
          erroLista = err;
          erros++;
          falhas.push({ id: null, mensagem: 'listagem página ' + pagina + ': ' + (err && err.message ? err.message : String(err)) });
          break;
        }
        paginas++;
        if (!lista.length) break;

        const bloco = [];
        for (const convResumo of lista) {
          const idConv = inteiroPositivo(convResumo && convResumo.id);
          if (!idConv) {
            erros++;
            falhas.push({ id: null, mensagem: 'Conversa sem ID válido na página ' + pagina });
            continue;
          }
          idsVistos.add(String(idConv));
          bloco.push({ conv: convResumo, id: idConv });
        }

        let linhas = new Map();
        if (bloco.length) {
          try {
            linhas = await store.listarLinhas(carga, bloco.map(function (x) { return x.id; }));
          } catch (err) {
            erroLista = err;
            erros++;
            falhas.push({ id: null, mensagem: 'linhas da página ' + pagina + ': ' + (err && err.message ? err.message : String(err)) });
            break;
          }
        }

        for (const item of bloco) {
          if (now() - inicio >= budgetMs) { tempoEsgotado = true; break; }
          totalAvaliados++;
          const rev = revisaoDe(item.conv);
          const anterior = linhas instanceof Map ? linhas.get(String(item.id)) : null;
          if (anterior && rev && anterior.revisao === rev) {
            ignorados++;
            if (typeof store.listarContatoIds !== 'function') {
              await backfillContato(carga, item.conv);
            } else {
              const contatoId = contatoIdDe(item.conv);
              if (contatoId) {
                await carregarContatosExistentes();
                if (contatosExistentes && !contatosExistentes.has(String(contatoId))) {
                  const ok = await sincronizarContatoBasico(carga, contatoId);
                  if (ok) contatosExistentes.add(String(contatoId));
                }
              }
            }
            continue;
          }
          try {
            const res = await sincronizarConversa(item.id, {
              carga: carga, resumo: item.conv, motivo: 'reconciliacao', tocar: false
            });
            if (res && res.atualizado) { atualizados++; alterou = true; } else { ignorados++; }
          } catch (err) {
            erros++;
            const msg = err && err.message ? err.message : String(err);
            falhas.push({ id: item.id, mensagem: msg });
            log('warn', 'Worker CISU: reconciliação falhou no chamado ' + item.id + ': ' + msg);
          }
        }
        pagina++;
      }
    } catch (err) {
      await registrarSeguro('reconciliacao_chatwoot', 'erro', inicio, err && err.message ? err.message : String(err), { carga: carga });
      throw err;
    }

    const varreduraCompleta = !tempoEsgotado && !erroLista && !limitePaginas;
    if (varreduraCompleta && erros === 0 && typeof store.listarChamados === 'function' && typeof store.removerConversas === 'function') {
      try {
        const chamados = await store.listarChamados(carga);
        const ausentes = [];
        (chamados || []).forEach(function (ch) {
          const n = inteiroPositivo(ch);
          if (n && !idsVistos.has(String(n))) ausentes.push(n);
        });
        const remover = [];
        // A listagem é paginada e ordenada por last_activity_at_desc: uma
        // conversa ativa pode mudar de página durante a varredura e não
        // aparecer em idsVistos. Antes de apagar, revalida no Chatwoot.
        for (const idAusente of ausentes) {
          try {
            await chatwoot.obterConversa(idAusente);
            log('warn', 'Worker CISU: chamado ' + idAusente + ' não apareceu na listagem, mas ainda existe no Chatwoot; não será removido.');
          } catch (err) {
            if (erroAusente(err)) {
              remover.push(idAusente);
            } else {
              erros++;
              falhas.push({
                id: idAusente,
                mensagem: 'revalidação de conversa ausente: ' + (err && err.message ? err.message : String(err))
              });
              log('warn', 'Worker CISU: falha ao revalidar conversa ausente ' + idAusente + ': ' + (err && err.message ? err.message : String(err)));
            }
          }
        }
        // Guarda conservadora: qualquer erro na revalidação impede remover.
        if (remover.length && erros === 0) {
          const r = await store.removerConversas(carga, remover);
          const totalRemovidos = r && r.removidos !== undefined && r.removidos !== null ? Number(r.removidos) : NaN;
          removidos = Number.isFinite(totalRemovidos) ? totalRemovidos : remover.length;
          alterou = true;
        }
      } catch (err) {
        erros++;
        falhas.push({ id: null, mensagem: 'remoção de conversas ausentes: ' + (err && err.message ? err.message : String(err)) });
      }
    }

    let motivo = 'fim_lista';
    if (tempoEsgotado) motivo = 'orcamento';
    else if (erroLista) motivo = 'erro_listagem';
    else if (limitePaginas) motivo = 'limite_paginas';

    let status = 'ok';
    if (erroLista || limitePaginas) {
      status = (atualizados + ignorados) > 0 ? 'parcial' : 'erro';
    } else if (tempoEsgotado) {
      status = 'parcial';
    } else if (erros > 0) {
      status = (atualizados + ignorados) > 0 ? 'parcial' : 'erro';
    }

    const agora = agoraIso();
    const resultado = {
      ok: status !== 'erro',
      status: status,
      carga: carga,
      paginas: paginas,
      total: totalAvaliados,
      processados: totalAvaliados,
      atualizados: atualizados,
      ignorados: ignorados,
      erros: erros,
      removidos: removidos,
      completo: varreduraCompleta && erros === 0,
      contatos_paginas: contatosPaginas,
      contatos_total: contatosTotal,
      contatos_novos: contatosNovos,
      contatos_atualizados: contatosAtualizados,
      contatos_ignorados: contatosIgnorados,
      contatos_removidos: contatosRemovidos,
      contatos_erros: contatosErros,
      contatos_completo: contatosCompleto,
      motivo: motivo,
      falhas: falhas.slice(0, 20),
      duracao_ms: Math.max(0, now() - inicio)
    };

    try {
      await store.gravarEstado('reconciliacao', {
        ultima_em: agora,
        atualizado_em: agora,
        carga: carga,
        paginas: paginas,
        total: totalAvaliados,
        atualizados: atualizados,
        ignorados: ignorados,
        erros: erros,
        removidos: removidos,
        completo: resultado.completo,
        contatos_paginas: contatosPaginas,
        contatos_total: contatosTotal,
        contatos_novos: contatosNovos,
        contatos_atualizados: contatosAtualizados,
        contatos_ignorados: contatosIgnorados,
        contatos_removidos: contatosRemovidos,
        contatos_erros: contatosErros,
        contatos_completo: contatosCompleto,
        motivo: motivo,
        status: status
      });
    } catch (err) {
      await registrarSeguro('reconciliacao_chatwoot', 'erro', inicio, 'Falha ao gravar estado: ' + (err && err.message ? err.message : String(err)), { carga: carga });
      throw err;
    }

    if (alterou) await tocarSeguro(agora);

    let sufixo = '';
    if (status === 'parcial') {
      sufixo = ' Execução parcial (' + motivo + ')' +
        (varreduraCompleta ? '; remoções de conversas ausentes não aplicadas' : '') + '.';
    } else if (status === 'erro') {
      sufixo = ' Execução com erro (' + motivo + ')' +
        (varreduraCompleta ? '; remoções de conversas ausentes não aplicadas' : '') + '.';
    }
    let sufixoContatos = '';
    if (contatosAtivo) {
      sufixoContatos = ' Contatos: ' + contatosTotal + ' verificado(s), ' +
        contatosNovos + ' novo(s), ' + contatosAtualizados + ' atualizado(s), ' +
        contatosRemovidos + ' removido(s), ' + contatosErros + ' erro(s).' +
        (contatosCompleto ? '' : ' Varredura de contatos incompleta.');
    }
    const mensagem = 'Reconciliação: ' + totalAvaliados + ' conversa(s) verificada(s), ' +
      atualizados + ' atualizada(s), ' + removidos + ' removida(s), ' + erros + ' erro(s).' + sufixo + sufixoContatos;
    await registrarSeguro('reconciliacao_chatwoot', status, inicio, mensagem, {
      carga: carga,
      paginas: paginas,
      processados: totalAvaliados,
      atualizados: atualizados,
      ignorados: ignorados,
      erros: erros,
      removidos: removidos,
      completo: resultado.completo,
      contatos_paginas: contatosPaginas,
      contatos_total: contatosTotal,
      contatos_novos: contatosNovos,
      contatos_atualizados: contatosAtualizados,
      contatos_ignorados: contatosIgnorados,
      contatos_removidos: contatosRemovidos,
      contatos_erros: contatosErros,
      contatos_completo: contatosCompleto,
      motivo: motivo,
      falhas: falhas.slice(0, 10)
    });
    resultado.mensagem = mensagem;
    return resultado;
  }

  function executarReconciliacao(opcoes) {
    if (reconciliacaoEmCurso) return reconciliacaoEmCurso;
    const execucao = executarReconciliacaoAgora(opcoes);
    reconciliacaoEmCurso = execucao;
    const limpar = function () {
      if (reconciliacaoEmCurso === execucao) reconciliacaoEmCurso = null;
    };
    execucao.then(limpar, limpar);
    return execucao;
  }

  function conversaDoPayload(info, payload) {
    if (payload && payload.conversation && typeof payload.conversation === 'object' && !Array.isArray(payload.conversation)) {
      return payload.conversation;
    }
    if (info.tipo === 'conversa') {
      const envolto = payload && payload.payload && typeof payload.payload === 'object' ? payload.payload : null;
      if (envolto && envolto.conversation && typeof envolto.conversation === 'object') return envolto.conversation;
      if (envolto && (envolto.id != null || envolto.custom_attributes)) return envolto;
      if (payload && (payload.custom_attributes || payload.status || payload.updated_at || payload.last_activity_at)) return payload;
    }
    return null;
  }

  function mensagemDoPayload(payload) {
    if (!payload || typeof payload !== 'object') return null;
    const base = payload.message && typeof payload.message === 'object' && payload.id == null ? payload.message : payload;
    const copia = Object.assign({}, base);
    delete copia.event;
    delete copia.conversation;
    delete copia.account;
    if (copia.id === null || copia.id === undefined || String(copia.id) === '') return null;
    return copia;
  }

  function resumoResultado(resultado) {
    if (!resultado || typeof resultado !== 'object') return {};
    return {
      id: resultado.id || null,
      atualizado: !!resultado.atualizado,
      ignorado: !!resultado.ignorado,
      novas_mensagens: Number(resultado.novasMensagens) || 0,
      notas: resultado.notas === undefined ? undefined : Number(resultado.notas) || 0,
      revisao: resultado.revisao || ''
    };
  }

  async function atualizarEstadoWebhook(registro) {
    try {
      await store.gravarEstado('webhook', registro);
    } catch (err) {
      log('warn', 'Worker CISU: falha ao gravar estado do webhook: ' + (err && err.message ? err.message : String(err)));
    }
  }

  async function processarEvento(extraido, payload) {
    const info = extraido || {};
    if (!info.relevante) {
      return { ignorado: true, evento: info.evento || '', motivo: info.motivo || 'evento_ignorado' };
    }
    const inicio = now();
    const evento = info.evento || '';
    try {
      let resultado;
      if (info.tipo === 'contato') {
        resultado = await sincronizarContato(info.contatoId, { tocar: false });
      } else if (info.tipo === 'conversa' || info.tipo === 'mensagem') {
        const mensagemDeEvento = info.tipo === 'mensagem';
        const opcoes = {
          motivo: 'webhook',
          resumo: conversaDoPayload(info, payload),
          forcarMensagens: mensagemDeEvento && (evento === 'message_created' || evento === 'message_updated'),
          mensagemExtra: evento === 'message_updated' ? mensagemDoPayload(payload) : null,
          recalcularCabecalho: evento === 'message_updated',
          tocar: false
        };
        resultado = await sincronizarConversa(info.conversaId, opcoes);
      } else {
        throw new Error('Tipo de evento desconhecido: ' + String(info.tipo));
      }
      const agora = agoraIso();
      if (resultado && resultado.atualizado) await tocarSeguro(agora);
      await atualizarEstadoWebhook({
        ok: true,
        evento: evento,
        tipo: info.tipo,
        em: agora,
        conversa_id: info.conversaId || null,
        contato_id: info.contatoId || null,
        mensagem_id: info.mensagemId || null,
        resultado: resumoResultado(resultado)
      });
      return {
        evento: evento,
        tipo: info.tipo,
        conversaId: info.conversaId || null,
        contatoId: info.contatoId || null,
        mensagemId: info.mensagemId || null,
        resultado: resultado
      };
    } catch (err) {
      const msg = err && err.message ? err.message : String(err);
      const agora = agoraIso();
      await atualizarEstadoWebhook({
        ok: false,
        evento: evento,
        tipo: info.tipo,
        em: agora,
        conversa_id: info.conversaId || null,
        contato_id: info.contatoId || null,
        mensagem_id: info.mensagemId || null,
        erro: msg
      });
      await registrarSeguro('webhook_chatwoot', 'erro', inicio, msg, {
        evento: evento,
        tipo: info.tipo,
        conversa_id: info.conversaId || null,
        contato_id: info.contatoId || null,
        mensagem_id: info.mensagemId || null
      });
      log('warn', 'Worker CISU: webhook ' + evento + ' falhou: ' + msg);
      throw err;
    }
  }

  return {
    revisaoDe: revisaoDe,
    contatoIdDe: contatoIdDe,
    sincronizarConversa: sincronizarConversa,
    sincronizarContato: sincronizarContato,
    executarIncremental: executarIncremental,
    executarReconciliacao: executarReconciliacao,
    processarEvento: processarEvento
  };
}

module.exports = {
  criarSincronizador: criarSincronizador,
  revisaoDe: revisaoDe,
  contatoIdDe: contatoIdDe,
  epochSegundos: epochSegundos,
  temMarcadorCabecalho: temMarcadorCabecalho
};
