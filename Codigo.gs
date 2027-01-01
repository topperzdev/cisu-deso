// Código.gs — atualizado em 25/11/2026
// Alterações em relação à versão enviada:
//   1) acaoAuditoria: novo modo "plantao" (08:00 às 08:00) usado pela
//      Análise de auditoria por plantão em Relatórios prontos.
//   2) O modo normal (data_ini/data_fim) continua igual e é usado pela
//      Consulta Análise Auditoria do banco.
// O restante do arquivo está igual ao original.

// ===== CONFIGURAÇÃO =====
// O token do Chatwoot NÃO fica mais no código: defina a propriedade
// CHATWOOT_API_TOKEN em Configurações do projeto > Propriedades do script.
function tokenChatwoot() {
  try {
    var props = PropertiesService.getScriptProperties();
    return String(props.getProperty("CHATWOOT_API_TOKEN") || "").trim();
  } catch (e) {
    return "";
  }
}

// Diagnóstico: rode esta função no editor depois de salvar o token
// nas Propriedades do Script. Ela confirma se o Chatwoot aceita o token.
function testarTokenChatwoot() {
  var cfg = config();
  if (!cfg.API_TOKEN) {
    return "CHATWOOT_API_TOKEN não configurado. Vá em Configurações do projeto > Propriedades do script.";
  }

  var url = cfg.CHATWOOT_URL + "/api/v1/accounts/" + cfg.ACCOUNT_ID + "/conversations?page=1";
  var resposta = UrlFetchApp.fetch(url, {
    method: "get",
    headers: { "api_access_token": cfg.API_TOKEN },
    muteHttpExceptions: true
  });

  var codigo = resposta.getResponseCode();
  if (codigo === 200) return "Token OK (HTTP 200). O Chatwoot aceitou o token.";
  return "Token recusado ou erro no Chatwoot (HTTP " + codigo + "). Confira o token e a URL.";
}

function config() {
  return {
    CHATWOOT_URL: "https://suporte-cco.deso-se.com.br",
    ACCOUNT_ID: "1",
    API_TOKEN: tokenChatwoot(),
    FUSO_HORAS: -3,   // Sergipe (UTC-3)
    MAX_PAGINAS: 40,  // 40 páginas x 25 = até 1000 conversas por busca
    PLANILHA_ID: "1W9gfWCw0M8adsffiajQbZpVXVi43L4E42sziNkr2FDQ",
    ABA_PONTOS: "PontosEntrega",
    ABA_REGISTROS: "Página1",
    ABA_PERMISSOES: "Permissoes",
    GOOGLE_CLIENT_ID: "241593672873-ov3s5rb7nv56ij0kvpvmiu3teb5c46ko.apps.googleusercontent.com",
    DOMINIO_PERMITIDO: "deso-se.com.br",
    // Proprietários/administradores: sempre têm acesso às consultas e
    // à aba de permissões, mesmo sem linha na aba "Permissoes".
    ADMIN_EMAILS: ["joaocarvalho@deso-se.com.br"]
  };
}

// ==========================================================
// LOGIN GOOGLE
// ==========================================================
function validarToken(token, cfg) {
  token = String(token || "").trim();
  if (!token) return { ok: false, erro: "faça login com sua conta @" + cfg.DOMINIO_PERMITIDO };

  var cache = CacheService.getScriptCache();
  var chave = "tk_" + Utilities.base64EncodeWebSafe(
    Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, token)
  ).substring(0, 40);
  var emCache = cache.get(chave);
  if (emCache) return { ok: true, email: emCache };

  var r = UrlFetchApp.fetch("https://oauth2.googleapis.com/tokeninfo?id_token=" + encodeURIComponent(token), { muteHttpExceptions: true });
  if (r.getResponseCode() !== 200) return { ok: false, erro: "sessão inválida ou expirada" };

  var t = JSON.parse(r.getContentText());
  var email = String(t.email || "").toLowerCase();
  var agora = Math.floor(Date.now() / 1000);

  if (t.aud !== cfg.GOOGLE_CLIENT_ID) return { ok: false, erro: "token de outro aplicativo" };
  if (Number(t.exp) <= agora) return { ok: false, erro: "sessão expirada" };
  if (String(t.email_verified) !== "true") return { ok: false, erro: "e-mail não verificado" };
  if (t.hd !== cfg.DOMINIO_PERMITIDO || email.indexOf("@" + cfg.DOMINIO_PERMITIDO, email.length - cfg.DOMINIO_PERMITIDO.length - 1) === -1) {
    return { ok: false, erro: "acesso restrito a @" + cfg.DOMINIO_PERMITIDO };
  }

  cache.put(chave, email, Math.max(1, Math.min(300, Number(t.exp) - agora)));
  return { ok: true, email: email };
}

// ==========================================================
// PERMISSÕES — TIPOS DE ACESSO
// ----------------------------------------------------------
// A aba "Permissoes" da planilha de controle define o tipo de
// acesso de cada e-mail @deso-se.com.br:
//
//   PROPRIETARIO = dono da implantação + ADMIN_EMAILS; sempre
//                  acesso total; não pode ser alterado/removido.
//   EDITOR       = acessa relatórios/consultas e gerencia a lista
//                  de permissões (adiciona/remove/altera pessoas,
//                  exceto o Proprietário).
//   LEITOR       = acessa e exporta relatórios/consultas, mas não
//                  gerencia permissões nem salva/exclui consultas.
//   SEM ACESSO   = não acessa relatórios/consultas.
//
// Colunas:
//   A = e-mail (ex.: nome@deso-se.com.br)
//   B = tipo de acesso (PROPRIETARIO / EDITOR / LEITOR / SEM ACESSO)
//       Valores legados também são aceitos: SIM/TRUE/1/X = EDITOR,
//       NÃO/FALSE/0/vazio = SEM ACESSO.
//   C = observação (opcional)
//
// O dono da implantação e os e-mails de ADMIN_EMAILS sempre são
// PROPRIETARIO, para não ficar trancado do lado de fora.
// A lista fica em cache por 60 segundos; ao salvar pela tela,
// o cache é limpo na hora.
// ==========================================================
var CACHE_PERMISSOES = "perm_consultas_v2";
var PAPEL_PROPRIETARIO = "proprietario";
var PAPEL_EDITOR = "editor";
var PAPEL_LEITOR = "leitor";
var PAPEL_NENHUM = "nenhum";

function emailDonoImplantacao() {
  try {
    return String(Session.getEffectiveUser().getEmail() || "").trim().toLowerCase();
  } catch (e) {
    return "";
  }
}

// Proprietários = conta que executa a implantação + ADMIN_EMAILS do config().
function emailsAdministradores(cfg) {
  var lista = [];
  var dono = emailDonoImplantacao();
  if (dono) lista.push(dono);

  var extras = (cfg && cfg.ADMIN_EMAILS) || [];
  extras.forEach(function (email) {
    email = String(email || "").trim().toLowerCase();
    if (email && lista.indexOf(email) === -1) lista.push(email);
  });

  return lista;
}

function ehProprietario(email, cfg) {
  email = String(email || "").trim().toLowerCase();
  if (!email) return false;
  return emailsAdministradores(cfg).indexOf(email) !== -1;
}

function valorPermissaoSim(valor) {
  var flag = String(valor === undefined || valor === null ? "" : valor).trim().toUpperCase();
  return ["SIM", "S", "TRUE", "1", "X", "YES"].indexOf(flag) !== -1;
}

// Converte o conteúdo da coluna B (ou valores legados) em um papel interno.
function papelDoValorPermissao(valor) {
  var bruto = String(valor === undefined || valor === null ? "" : valor).trim().toUpperCase();
  if (!bruto) return PAPEL_NENHUM;
  if (["PROPRIETARIO", "PROPRIETÁRIO", "OWNER"].indexOf(bruto) !== -1) return PAPEL_PROPRIETARIO;
  if (["EDITOR", "EDIT", "EDITAR", "ADMIN", "ADMINISTRADOR"].indexOf(bruto) !== -1) return PAPEL_EDITOR;
  if (["LEITOR", "LEITURA", "READ", "READER", "CONSULTA"].indexOf(bruto) !== -1) return PAPEL_LEITOR;
  if (["SEM ACESSO", "SEM_ACESSO", "SEMACESSO", "NENHUM", "NENHUM ACESSO", "BLOQUEADO", "NÃO", "NAO", "N", "FALSE", "0"].indexOf(bruto) !== -1) return PAPEL_NENHUM;
  if (valor === true) return PAPEL_EDITOR;
  return valorPermissaoSim(valor) ? PAPEL_EDITOR : PAPEL_NENHUM;
}

// Valor gravado na coluna B da planilha.
function papelDoValorParaPlanilha(papel) {
  if (papel === PAPEL_PROPRIETARIO) return "PROPRIETARIO";
  if (papel === PAPEL_EDITOR) return "EDITOR";
  if (papel === PAPEL_LEITOR) return "LEITOR";
  return "SEM ACESSO";
}

// Valida o papel recebido da tela/API para gravação.
function normalizarPapelParaSalvar(valor) {
  if (typeof valor === "boolean") return valor ? PAPEL_EDITOR : PAPEL_NENHUM;
  var bruto = String(valor === undefined || valor === null ? "" : valor).trim().toLowerCase();
  if (bruto === "proprietario" || bruto === "proprietário" || bruto === "owner") {
    throw new Error("O acesso de Proprietário é definido automaticamente pela conta da implantação e não pode ser atribuído.");
  }
  if (bruto === "editor" || bruto === "edit" || bruto === "editar") return PAPEL_EDITOR;
  if (bruto === "leitor" || bruto === "leitura" || bruto === "read" || bruto === "reader") return PAPEL_LEITOR;
  if (bruto === "nenhum" || bruto === "sem acesso" || bruto === "sem_acesso" || bruto === "semacesso" || bruto === "bloqueado" || bruto === "nao" || bruto === "não" || bruto === "n") return PAPEL_NENHUM;
  throw new Error("Tipo de acesso inválido. Use Leitor ou Editor.");
}

function invalidarCachePermissoes() {
  try { CacheService.getScriptCache().remove(CACHE_PERMISSOES); } catch (e) { /* cache é só otimização */ }
}

// Abre (ou cria) a aba Permissoes. Ao criar, grava o cabeçalho e
// já semeia os proprietários/administradores como PROPRIETARIO.
// Em abas antigas, atualiza apenas o título da coluna B para "Tipo de acesso"
// (os valores legados SIM/NÃO continuam sendo lidos normalmente).
function obterAbaPermissoes(cfg) {
  var planilha = SpreadsheetApp.openById(cfg.PLANILHA_ID);
  var aba = planilha.getSheetByName(cfg.ABA_PERMISSOES);
  if (aba) {
    try {
      var cabecalho = aba.getRange(1, 1, 1, 3).getValues()[0];
      if (String(cabecalho[1] || "").trim().toLowerCase() !== "tipo de acesso") {
        aba.getRange(1, 1, 1, 3).setValues([["E-mail", "Tipo de acesso", "Observação"]]);
      }
    } catch (eCab) { /* cabeçalho é só organização */ }
    return aba;
  }

  aba = planilha.insertSheet(cfg.ABA_PERMISSOES);
  aba.getRange(1, 1, 1, 3).setValues([["E-mail", "Tipo de acesso", "Observação"]]);
  aba.setFrozenRows(1);

  var donos = emailsAdministradores(cfg);
  donos.forEach(function (email, indice) {
    var obs = indice === 0 ? "Proprietário da implantação" : "Administrador configurado";
    aba.getRange(2 + indice, 1, 1, 3).setValues([[email, "PROPRIETARIO", obs]]);
  });

  return aba;
}

// Lê a aba inteira (sem cache) — usada pela tela de administração.
function lerLinhasPermissoes(cfg) {
  var aba = obterAbaPermissoes(cfg);
  var ultima = aba.getLastRow();
  var linhas = [];

  if (ultima >= 2) {
    var valores = aba.getRange(2, 1, ultima - 1, 3).getValues();

    valores.forEach(function (linha, indice) {
      var email = String(linha[0] || "").trim().toLowerCase();
      if (!email || email.indexOf("@") === -1) return;

      var papelLinha = papelDoValorPermissao(linha[1]);
      linhas.push({
        linha: indice + 2,
        email: email,
        papel: papelLinha,
        permitido: papelLinha !== PAPEL_NENHUM,
        observacao: String(linha[2] || "").trim()
      });
    });
  }

  return { aba: aba, linhas: linhas };
}

function lerPermissoesConsultas(cfg) {
  var cache = CacheService.getScriptCache();
  var emCache = cache.get(CACHE_PERMISSOES);

  if (emCache) {
    try { return JSON.parse(emCache); } catch (e) { /* recalcula */ }
  }

  var mapa = {};

  try {
    var dados = lerLinhasPermissoes(cfg);
    dados.linhas.forEach(function (linha) { mapa[linha.email] = linha.papel; });
  } catch (err) {
    // Sem acesso à aba: mantém o mapa vazio (somente o dono continua entrando).
  }

  try { cache.put(CACHE_PERMISSOES, JSON.stringify(mapa), 60); } catch (e) { /* cache é só otimização */ }
  return mapa;
}

function papelDoEmail(email, cfg) {
  email = String(email || "").trim().toLowerCase();
  if (!email) return PAPEL_NENHUM;

  if (ehProprietario(email, cfg)) return PAPEL_PROPRIETARIO;

  var mapa = lerPermissoesConsultas(cfg);
  var papel = mapa[email];
  return (papel === PAPEL_EDITOR || papel === PAPEL_LEITOR) ? papel : PAPEL_NENHUM;
}

function podeConsultarBanco(email, cfg) {
  return papelDoEmail(email, cfg) !== PAPEL_NENHUM;
}

function podeGerenciarPermissoes(email, cfg) {
  var papel = papelDoEmail(email, cfg);
  return papel === PAPEL_PROPRIETARIO || papel === PAPEL_EDITOR;
}

function podeGerenciarConsultas(email, cfg) {
  return podeGerenciarPermissoes(email, cfg);
}

// Serializa as gravações para dois administradores não sobrescreverem um ao outro.
function comTravaPermissoes(fn) {
  var lock = null;
  try {
    lock = LockService.getScriptLock();
    lock.waitLock(10000);
  } catch (e) {
    lock = null;
  }

  try {
    return fn();
  } finally {
    if (lock) {
      try { lock.releaseLock(); } catch (e2) { /* ignora */ }
    }
  }
}

function normalizarEmailPermissao(email, cfg) {
  var alvo = String(email || "").trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(alvo)) {
    throw new Error("Informe um e-mail válido.");
  }

  var dominio = "@" + String(cfg.DOMINIO_PERMITIDO || "").trim().toLowerCase();
  if (dominio !== "@" && alvo.slice(-dominio.length) !== dominio) {
    throw new Error("Use um e-mail @" + cfg.DOMINIO_PERMITIDO + ".");
  }

  return alvo;
}

// Lista usada pela tela: proprietários primeiro, depois os demais em ordem alfabética.
function listarPermissoes(cfg) {
  var donos = emailsAdministradores(cfg);
  var donoPrincipal = donos[0] || "";
  var dados = lerLinhasPermissoes(cfg);

  var lista = dados.linhas.map(function (linha) {
    var proprietario = ehProprietario(linha.email, cfg);
    var papelItem = proprietario ? PAPEL_PROPRIETARIO : linha.papel;
    // Só quem é dono da implantação/ADMIN_EMAILS pode ser PROPRIETARIO;
    // um valor "PROPRIETARIO" digitado à mão na planilha não concede acesso.
    if (!proprietario && papelItem === PAPEL_PROPRIETARIO) papelItem = PAPEL_NENHUM;
    return {
      email: linha.email,
      papel: papelItem,
      permitido: papelItem !== PAPEL_NENHUM,
      observacao: linha.observacao,
      proprietario: proprietario
    };
  });

  donos.forEach(function (email) {
    var achou = false;
    lista.forEach(function (item) { if (item.email === email) achou = true; });

    if (!achou) {
      lista.push({
        email: email,
        papel: PAPEL_PROPRIETARIO,
        permitido: true,
        observacao: email === emailDonoImplantacao() ? "Proprietário da implantação" : "Administrador configurado",
        proprietario: true
      });
    }
  });

  lista.sort(function (a, b) {
    if (a.proprietario !== b.proprietario) return a.proprietario ? -1 : 1;
    return a.email < b.email ? -1 : a.email > b.email ? 1 : 0;
  });

  return { dono: donoPrincipal, permissoes: lista };
}

// Cria ou atualiza o tipo de acesso de um e-mail. Se observacao vier
// undefined/null, mantém a observação atual. O proprietário nunca pode
// ser alterado. Aceita papel ('editor'/'leitor'/'nenhum') ou booleano
// legado (true = editor, false = nenhum).
function salvarPermissao(cfg, email, papel, observacao) {
  var alvo = normalizarEmailPermissao(email, cfg);

  if (ehProprietario(alvo, cfg)) {
    throw new Error("Este e-mail é proprietário/administrador e sempre tem acesso; não pode ser alterado.");
  }

  var papelFinal = normalizarPapelParaSalvar(papel);
  var temObservacao = observacao !== undefined && observacao !== null;
  var obs = temObservacao ? String(observacao).trim().substring(0, 200) : "";
  var valorPlanilha = papelDoValorParaPlanilha(papelFinal);

  return comTravaPermissoes(function () {
    var dados = lerLinhasPermissoes(cfg);
    var existente = null;

    dados.linhas.forEach(function (linha) { if (linha.email === alvo) existente = linha; });

    var obsFinal = obs;

    if (existente) {
      if (!temObservacao) obsFinal = existente.observacao;
      dados.aba.getRange(existente.linha, 2, 1, 2).setValues([[valorPlanilha, obsFinal]]);
    } else {
      dados.aba.appendRow([alvo, valorPlanilha, obsFinal]);
    }

    invalidarCachePermissoes();

    return { email: alvo, papel: papelFinal, permitido: papelFinal !== PAPEL_NENHUM, observacao: obsFinal };
  });
}

function excluirPermissao(cfg, email) {
  var alvo = normalizarEmailPermissao(email, cfg);

  if (ehProprietario(alvo, cfg)) {
    throw new Error("Este e-mail é proprietário/administrador e não pode ser removido.");
  }

  return comTravaPermissoes(function () {
    var dados = lerLinhasPermissoes(cfg);
    var existente = null;

    dados.linhas.forEach(function (linha) { if (linha.email === alvo) existente = linha; });

    if (!existente) throw new Error("E-mail não encontrado na lista de permissões.");

    dados.aba.deleteRow(existente.linha);
    invalidarCachePermissoes();

    return { email: alvo, removido: true };
  });
}

function doGet(e) {
  try {
    var cfg = config();
    var auth = validarToken(e && e.parameter && e.parameter.token, cfg);
    if (!auth.ok) return saidaJson({ encontrado: false, erro: "Não autorizado: " + auth.erro });

    // ===== CONSULTAS DO BANCO (Relatorios.gs) =====
    var acaoRel = String((e.parameter && e.parameter.acao) || "").trim();

    // Permissões do usuário logado (usado pela tela para mostrar/ocultar as consultas).
    if (acaoRel === "permissoes") {
      var papelUsuario = papelDoEmail(auth.email, cfg);
      var gerencia = papelUsuario === PAPEL_PROPRIETARIO || papelUsuario === PAPEL_EDITOR;
      return saidaJson({
        encontrado: true,
        email: auth.email,
        papel: papelUsuario,
        consultas_banco: papelUsuario !== PAPEL_NENHUM,
        pode_gerenciar_permissoes: gerencia,
        pode_gerenciar_consultas: gerencia
      });
    }

    // Tela de administração de permissões: somente Editor e Proprietário.
    if (acaoRel === "permissoes_listar") {
      if (!podeGerenciarPermissoes(auth.email, cfg)) {
        return saidaJson({ encontrado: false, erro: "Você não tem permissão para gerenciar acessos. Somente Editores e o Proprietário podem alterar permissões." });
      }

      try {
        var listaPerm = listarPermissoes(cfg);
        return saidaJson({
          encontrado: true,
          email: auth.email,
          dono: listaPerm.dono,
          permissoes: listaPerm.permissoes
        });
      } catch (errPerm) {
        return saidaJson({ encontrado: false, erro: "Não foi possível ler a aba Permissoes: " + errPerm.message });
      }
    }

    // Painel de saúde das automações: visível apenas para Editor/Proprietário.
    if (acaoRel === "saude") {
      if (!podeGerenciarPermissoes(auth.email, cfg)) {
        return saidaJson({ encontrado: false, erro: "Você não tem permissão para ver a saúde das automações." });
      }
      return saidaJson(execucaoSaude_());
    }

    // As consultas do banco e o construtor são restritos à lista da aba "Permissoes".
    if (acaoRel === "relatorios" || acaoRel === "campos_relatorio" || acaoRel === "executar_relatorio") {
      if (!podeConsultarBanco(auth.email, cfg)) {
        return saidaJson({ encontrado: false, erro: "Seu usuário não tem acesso às consultas do banco. Solicite liberação ao administrador." });
      }
    }

    if (acaoRel === "relatorios" || acaoRel === "campos_relatorio") return saidaJson(relCatalogo());
    if (acaoRel === "executar_relatorio") return saidaJson(relExecutar(e));

    // ===== PLANILHA DE CONTROLE / DASHBOARD (Dashboard.gs) =====
    if (acaoRel === "registros") return saidaJson(acaoRegistros(e));
    if (acaoRel === "responsabilidades") return saidaJson(acaoResponsabilidades(e, cfg));
    if (acaoRel === "registro_extra") return saidaJson(acaoRegistroExtra(e, cfg));
    if (acaoRel === "proximo_cisu") return saidaJson(acaoProximoCisu());
    if (acaoRel === "paradas_longas") return saidaJson(acaoParadasLongas(e));
    if (acaoRel === "paineis") return saidaJson(acaoPaineis(e));

    var LIMITE_DIAS = 366;
    var base = cfg.CHATWOOT_URL + "/api/v1/accounts/" + cfg.ACCOUNT_ID + "/conversations";
    if (!cfg.API_TOKEN) return saidaJson({ encontrado: false, erro: "Configure a propriedade CHATWOOT_API_TOKEN nas Propriedades do script." });
    var headers = { "api_access_token": cfg.API_TOKEN };

    // ===== MODO PONTOS =====
    if (e.parameter.acao === "pontos_entrega") {
      return acaoPontosEntrega(cfg);
    }

    // ===== MODO DIÁRIO =====
    if (e.parameter.acao === "diario") {
      return relatorioDiario(e, cfg, base, headers);
    }


    // ===== MODO ANÁLISE AUDITORIA (regras espelhadas do LibreOffice Base) =====
    if (e.parameter.acao === "auditoria") {
      return acaoAuditoria(e, cfg, base, headers);
    }

    // ===== MODO PERÍODO =====
    if (e.parameter.data_ini && e.parameter.data_fim) {
      return periodoRelatorio_(e, cfg, base, headers, LIMITE_DIAS);
    }

    // ===== MODO ÚNICO: CONSULTA DO CHAMADO =====
    var chamado = e.parameter.chamado;
    if (!chamado) return saidaJson({ encontrado: false, erro: "Chamado não informado" });

    var resp = UrlFetchApp.fetch(base + "/" + encodeURIComponent(chamado), {
      method: "get",
      headers: headers,
      muteHttpExceptions: true
    });

    var codigo = resp.getResponseCode();
    if (codigo !== 200) {
      return saidaJson({ encontrado: false, erro: "Chatwoot respondeu " + codigo + ": " + resp.getContentText().substring(0, 200) });
    }

    var conv = JSON.parse(resp.getContentText());
    var assignee = conv.meta && conv.meta.assignee ? conv.meta.assignee.name : "";

    // ===== NOVO: BUSCA A MENSAGEM INICIAL =====
    var msgResp = UrlFetchApp.fetch(base + "/" + encodeURIComponent(chamado) + "/messages", {
      method: "get",
      headers: headers,
      muteHttpExceptions: true
    });

    var mensagemInicial = "";

    if (msgResp.getResponseCode() === 200) {
      var msgJson = JSON.parse(msgResp.getContentText());
      var mensagens = Array.isArray(msgJson.payload) ? msgJson.payload : (Array.isArray(msgJson) ? msgJson : []);

      mensagens.sort(function (a, b) {
        return Number(a.created_at || 0) - Number(b.created_at || 0);
      });

      // Prioriza mensagens recebidas do contato.
      var recebidas = mensagens.filter(function (m) {
        return Number(m.message_type) === 0 || (m.sender && m.sender.type === "contact");
      });

      var primeira = recebidas.length ? recebidas[0] : (mensagens.length ? mensagens[0] : null);

      if (primeira) {
        mensagemInicial = String(primeira.content || "");
      }
    }

    var dadosIniciais = extrairDadosMensagemInicial(mensagemInicial);
    var responsabilidade = calcularResponsabilidade(conv.custom_attributes || {});

    return saidaJson({
      encontrado: true,
      dados: {
        chatwoot_id: conv.id,
        nome_emissor: assignee,
        // A responsabilidade segue a mesma prioridade e os mesmos critérios do SQL.
        responsabilidade: responsabilidade,
        solicitante: responsabilidade || dadosIniciais.solicitante,
        mensagem_inicial_encontrada: !!mensagemInicial,
        custom_attributes: conv.custom_attributes || {}
      }
    });

  } catch (err) {
    return saidaJson({ encontrado: false, erro: err.toString() });
  }
}

// ==========================================================
// EXTRAI A EMPRESA DA MENSAGEM INICIAL (define o Solicitante)
// ==========================================================
function extrairDadosMensagemInicial(conteudo) {
  var texto = String(conteudo || "")
    .replace(/<br\s*\/?\s*>/gi, " ")
    .replace(/<\/(p|div|li|tr|blockquote)>/gi, " ")
    .replace(/<[^>]*>/g, " ")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">");

  var rotulos = [
    { chave: "empresa", regex: /empresa\s*:/ig }
  ];

  var encontrados = [];

  rotulos.forEach(function(item) {
    var m;
    while ((m = item.regex.exec(texto)) !== null) {
      encontrados.push({
        chave: item.chave,
        inicio: m.index,
        fim: item.regex.lastIndex
      });
    }
  });

  encontrados.sort(function(a, b) {
    return a.inicio - b.inicio;
  });

  var campos = {};

  encontrados.forEach(function(item, i) {
    var fim = i + 1 < encontrados.length
      ? encontrados[i + 1].inicio
      : texto.length;

    campos[item.chave] = texto.substring(item.fim, fim)
      .replace(/[\r\n]+/g, " ")
      .replace(/[“”"']/g, "")
      .trim();
  });

  var empresa = String(campos.empresa || "").trim().toLowerCase();

  var solicitante = "";

  if (empresa.indexOf("iguá") !== -1 || empresa.indexOf("igua") !== -1) {
    solicitante = "IGUÁ";
  } else if (empresa.indexOf("deso") !== -1) {
    solicitante = "DESO";
  }

  return { solicitante: solicitante };
}

// ==========================================================
// PONTOS DE ENTREGA
// ==========================================================
function acaoPontosEntrega(cfg) {
  var sheet = SpreadsheetApp.openById(cfg.PLANILHA_ID).getSheetByName(cfg.ABA_PONTOS);

  if (!sheet) {
    return saidaJson({ encontrado: false, erro: "Aba '" + cfg.ABA_PONTOS + "' não encontrada na planilha" });
  }

  var valores = sheet.getDataRange().getValues();
  var unidades = [];

  for (var i = 1; i < valores.length; i++) {
    var nome = String(valores[i][0] || "").trim();
    if (!nome) continue;

    var mun = String(valores[i][1] || "").trim();

    var ids = valores[i].slice(2)
      .map(function (s) { return String(s).trim(); })
      .filter(function (s) { return s !== ""; });

    unidades.push({ u: nome, m: mun, ids: ids });
  }

  return saidaJson({ encontrado: unidades.length > 0, total: unidades.length, unidades: unidades });
}

// ==========================================================
// CISU CANCELADO
// ==========================================================
function idsCancelados(e) {
  var mapa = {};

  String(e.parameter.cancelados || "").split(/[,;\s]+/).forEach(function (x) {
    x = x.replace("#", "").trim();
    if (x) mapa[x] = false;
  });

  return mapa;
}

// Chamados que já foram registrados como CANCELAMENTO na planilha de controle
// (coluna B = nº do chamado, coluna D = tipo de registro). Assim o relatório
// já sabe que foi cancelado, sem o operador digitar o número.
function idsCanceladosPlanilha(cfg) {
  var mapa = {};

  try {
    var sheet = SpreadsheetApp.openById(cfg.PLANILHA_ID).getSheetByName(cfg.ABA_REGISTROS);
    if (!sheet || sheet.getLastRow() < 2) return mapa;

    var valores = sheet.getRange(2, 2, sheet.getLastRow() - 1, 3).getValues(); // colunas B, C e D

    valores.forEach(function (linha) {
      var id = String(linha[0] || "").replace("#", "").trim();
      var estagio = String(linha[2] || "").trim().toUpperCase();
      if (id && estagio === "CANCELADO") mapa[id] = true;
    });
  } catch (err) {
    // se falhar a leitura da planilha, o relatório segue só com os cancelados informados à mão
  }

  return mapa;
}

function cisuComoCancelado(raw) {
  var s = String(raw || "").trim();
  if (!s) return s;

  var i = s.toUpperCase().lastIndexOf("F");
  if (i !== -1) return s.substring(0, i) + "C" + s.substring(i + 1);

  return s + "C";
}

// ==========================================================
// RELATÓRIO DIÁRIO
// ==========================================================

// ==========================================================
// ANÁLISE AUDITORIA
// Regras e colunas reproduzidas da consulta "Consulta Análise Auditoria"
// do banco LibreOffice Base. O banco é a fonte oficial da regra.
// Além dos itens oficiais (3, 4, 7, 8, 10/17 e 24), aplica as verificações
// complementares aprovadas (Regras 1 a 8) e a duplicidade entre chamados.
//
// Modos:
//   - normal: data_ini + data_fim (usado pela Consulta Análise Auditoria)
//   - plantão: plantao=1 + data (08:00 da data até 08:00 do dia seguinte)
// ==========================================================
function acaoAuditoria(e, cfg, base, headers) {
  if (typeof relIniciarPrazo === "function") relIniciarPrazo();
  var parametros = (e && e.parameter) || {};
  var modoPlantao = String(parametros.plantao || "") === "1";
  var inicio;
  var fim;
  var dias;
  var plantaoIniMs = null;
  var plantaoFimMs = null;
  var plantaoData = "";

  if (modoPlantao) {
    var diaPlantao = parseData(parametros.data || parametros.data_ini);
    if (!diaPlantao) {
      return saidaJson({ encontrado: false, erro: "Data do plantão inválida. Informe a data no formato AAAA-MM-DD." });
    }

    plantaoData = formataData(diaPlantao);

    // Plantão de 24h: 08:00 no fuso de Sergipe (UTC-3) até 08:00 do dia seguinte.
    // O created_at do Chatwoot é epoch em UTC; por isso somamos o offset do fuso.
    plantaoIniMs = Date.UTC(
      diaPlantao.getUTCFullYear(),
      diaPlantao.getUTCMonth(),
      diaPlantao.getUTCDate(),
      8 - cfg.FUSO_HORAS,
      0, 0, 0
    );
    plantaoFimMs = plantaoIniMs + 24 * 3600000;

    // A busca por data no Chatwoot é feita com margem de um dia para cada lado.
    // Depois o resultado é cortado no horário exato do plantão.
    inicio = new Date(Date.UTC(diaPlantao.getUTCFullYear(), diaPlantao.getUTCMonth(), diaPlantao.getUTCDate(), 12, 0, 0));
    fim = new Date(Date.UTC(diaPlantao.getUTCFullYear(), diaPlantao.getUTCMonth(), diaPlantao.getUTCDate() + 1, 12, 0, 0));
    dias = 2;
  } else {
    inicio = parseData(parametros.data_ini);
    fim = parseData(parametros.data_fim);

    if (!inicio || !fim || inicio > fim) {
      return saidaJson({ encontrado: false, erro: "Período inválido. Informe data inicial e final." });
    }

    dias = Math.round((fim.getTime() - inicio.getTime()) / 86400000) + 1;
    if (dias > 366) {
      return saidaJson({ encontrado: false, erro: "Período muito grande (máx. 366 dias)." });
    }
  }

  // A consulta SQL filtra conversations.created_at do primeiro dia às 00:00
  // até o último dia às 23:59:59. A busca é dividida em blocos para respeitar
  // a paginação do endpoint /filter sem perder conversas de períodos maiores.
  var porId = {};
  var truncado = false;
  var varridosApi = 0;

  for (var desloc = 0; desloc < dias; desloc += 7) {
    if (typeof relPrazoEstourado === "function" && relPrazoEstourado(60000)) { truncado = true; break; }
    var iniBloco = new Date(inicio.getTime() + desloc * 86400000);
    var fimBloco = new Date(inicio.getTime() + Math.min(desloc + 6, dias - 1) * 86400000);
    var antes = formataData(new Date(iniBloco.getTime() - 86400000));
    var depois = formataData(new Date(fimBloco.getTime() + 86400000));

    var filtros = [
      { attribute_key: "created_at", filter_operator: "is_greater_than", values: [antes], query_operator: "AND" },
      { attribute_key: "created_at", filter_operator: "is_less_than", values: [depois], query_operator: null }
    ];

    var lote = buscaPaginas(base, headers, filtros, "", cfg.MAX_PAGINAS, null);
    if (lote.erro) return saidaJson({ encontrado: false, erro: lote.erro });
    varridosApi += lote.itens.length;
    truncado = truncado || lote.truncado;

    lote.itens.forEach(function (conv) {
      if (conv && conv.id != null) porId[String(conv.id)] = conv;
    });
  }

  var conversas = Object.keys(porId).map(function (id) { return porId[id]; });
  conversas.sort(function (a, b) { return Number(b.id) - Number(a.id); });

  // No modo plantão, corta exatamente a janela de 08:00 a 08:00.
  // A busca acima usa margem de dias, então é aqui que o horário é respeitado.
  if (modoPlantao) {
    conversas = conversas.filter(function (conv) {
      var segundos = Number(conv && conv.created_at);
      if (!isFinite(segundos) || segundos <= 0) return false;
      var ms = segundos * 1000;
      return ms >= plantaoIniMs && ms < plantaoFimMs;
    });
  }

  // IMPORTANTE: /filter pode devolver o resumo da conversa sem os atributos
  // personalizados completos. O SQL lê public.conversations.custom_attributes.
  // Quando os campos usados pela auditoria não vêm no resumo, consultamos o
  // endpoint individual da conversa antes de aplicar qualquer regra.
  var detalhesConsultados = 0;
  var candidatosDetalhe = [];
  conversas.forEach(function (conv) {
    if (!auditoriaTemAtributosNecessarios(conv.custom_attributes)) {
      candidatosDetalhe.push(conv);
    }
  });

  // fetchAll em lotes reduz o tempo total e evita uma chamada sequencial por ID.
  var urlDetalheBase = base + "/";
  for (var inicioLote = 0; inicioLote < candidatosDetalhe.length; inicioLote += 40) {
    if (typeof relPrazoEstourado === "function" && relPrazoEstourado(45000)) { truncado = true; break; }
    var bloco = candidatosDetalhe.slice(inicioLote, inicioLote + 40);
    var requisicoes = bloco.map(function (conv) {
      return {
        url: urlDetalheBase + encodeURIComponent(String(conv.id)),
        method: "get",
        headers: headers,
        muteHttpExceptions: true
      };
    });

    try {
      var respostas = UrlFetchApp.fetchAll(requisicoes);
      respostas.forEach(function (resp, i) {
        detalhesConsultados++;
        if (resp.getResponseCode() !== 200) return;
        try {
          var bruto = JSON.parse(resp.getContentText());
          var completo = auditoriaExtrairConversaDetalhe(bruto);
          if (!completo) return;
          var resumo = bloco[i];
          if (completo.custom_attributes && typeof completo.custom_attributes === "object") {
            resumo.custom_attributes = completo.custom_attributes;
          }
          if (completo.status != null) resumo.status = completo.status;
          if (completo.created_at != null) resumo.created_at = completo.created_at;
        } catch (ignorado) {
          // Um detalhe inválido não interrompe a auditoria dos demais chamados.
        }
      });
    } catch (erroLote) {
      return saidaJson({
        encontrado: false,
        erro: "Não foi possível recuperar os atributos completos das conversas para a auditoria: " + erroLote
      });
    }
  }

  var colunas = [
    "Protocolo/Chamado",
    "Unidade Operacional",
    "Aberto Por",
    "Tipo Ocorrência",
    "Tipo Serviço",
    "Inconformidades_Encontradas",
    "Qtd_Erros",
    "Concessionária Energia",
    "Protocolo Energia",
    "Início Lançado",
    "Conclusão Lançada",
    "CISU Abertura",
    "CISU Fechamento"
  ];

  var linhas = [];
  var conversasComAtributos = 0;
  var conversasSemAtributos = 0;
  var duplicadosAuditoria = auditoriaMapaDuplicados(conversas);
  conversas.forEach(function (conv) {
    var d = conv.custom_attributes || {};
    if (auditoriaTemAtributosNecessarios(d)) conversasComAtributos++;
    else conversasSemAtributos++;

    var falhas = auditoriaRegrasBanco(d, conv.status)
      .concat(auditoriaFalhasDuplicidade(d, conv.id, duplicadosAuditoria));
    if (!falhas.length) return;

    linhas.push({
      "Protocolo/Chamado": "#" + conv.id,
      "Unidade Operacional": auditoriaValor(d.unidade_operacional, ""),
      "Aberto Por": auditoriaValor(d.tipo_contato, ""),
      "Tipo Ocorrência": auditoriaValor(d.tipo_ocorrencia, ""),
      "Tipo Serviço": auditoriaValor(d.tipo_servico, ""),
      "Inconformidades_Encontradas": falhas.join(" | "),
      "Qtd_Erros": falhas.length,
      "Concessionária Energia": auditoriaValor(d.concessionaria_de_energia, ""),
      "Protocolo Energia": auditoriaValor(d.protocolo_energia, ""),
      "Início Lançado": auditoriaDataHoraBanco(d.data_ocorrencia, d.hora_ocorrencia),
      "Conclusão Lançada": auditoriaDataHoraBanco(d.data_conclusao, d.hora_conclusao),
      "CISU Abertura": auditoriaValor(d.cisu_abertura, ""),
      "CISU Fechamento": auditoriaValor(d.cisu_fechamento, "")
    });
  });

  var fusoPlantao = "Etc/GMT" + (cfg.FUSO_HORAS <= 0 ? "+" + Math.abs(cfg.FUSO_HORAS) : "-" + Math.abs(cfg.FUSO_HORAS));

  return saidaJson({
    encontrado: true,
    total: linhas.length,
    varridos: conversas.length,
    truncado: truncado,
    data_ini: modoPlantao ? plantaoData : parametros.data_ini,
    data_fim: modoPlantao ? formataData(new Date(plantaoFimMs)) : parametros.data_fim,
    plantao: modoPlantao,
    plantao_data: plantaoData,
    plantao_inicio: modoPlantao ? Utilities.formatDate(new Date(plantaoIniMs), fusoPlantao, "dd/MM/yyyy HH:mm") : "",
    plantao_fim: modoPlantao ? Utilities.formatDate(new Date(plantaoFimMs), fusoPlantao, "dd/MM/yyyy HH:mm") : "",
    colunas: colunas,
    linhas: linhas,
    diagnostico: {
      conversas_recebidas_api: varridosApi,
      detalhes_individuais_consultados: detalhesConsultados,
      conversas_com_atributos_auditoria: conversasComAtributos,
      conversas_sem_atributos_auditoria: conversasSemAtributos
    }
  });
}

// Considera suficientes os atributos que a consulta SQL efetivamente lê.
// Se nenhum deles estiver presente, o resumo do /filter não é confiável para
// auditoria e o registro deve ser completado pelo endpoint individual.
function auditoriaTemAtributosNecessarios(d) {
  if (!d || typeof d !== "object") return false;
  var chaves = [
    "cancelado", "ocorrencia_programada", "tipo_contato", "tipo_ocorrencia",
    "tipo_servico", "unidade_operacional", "concessionaria_de_energia",
    "protocolo_energia", "cisu_abertura", "cisu_fechamento",
    "data_ocorrencia", "hora_ocorrencia", "data_retorno", "hora_retorno",
    "data_conclusao", "hora_conclusao"
  ];
  for (var i = 0; i < chaves.length; i++) {
    if (Object.prototype.hasOwnProperty.call(d, chaves[i])) return true;
  }
  return false;
}

// O Chatwoot pode encapsular a conversa em payload ou retorná-la diretamente.
function auditoriaExtrairConversaDetalhe(obj) {
  if (!obj || typeof obj !== "object") return null;
  if (obj.payload && typeof obj.payload === "object" && !Array.isArray(obj.payload)) {
    if (obj.payload.id != null || obj.payload.custom_attributes) return obj.payload;
  }
  if (obj.id != null || obj.custom_attributes) return obj;
  return null;
}

function auditoriaValor(valor, padrao) {
  return valor == null ? padrao : String(valor);
}

function auditoriaEhCancelado(valor) {
  return ["sim", "s", "true", "1"].indexOf(String(valor == null ? "" : valor).trim().toLowerCase()) !== -1;
}

function auditoriaRegrasBanco(d, status) {
  var falhas = [];
  var cancelado = auditoriaValor(d.cancelado, "Não");
  var tipoServico = auditoriaValor(d.tipo_servico, "");
  var tipoOcorrencia = auditoriaValor(d.tipo_ocorrencia, "");
  var unidade = auditoriaValor(d.unidade_operacional, "");
  var concessionaria = auditoriaValor(d.concessionaria_de_energia, "");
  var protocolo = auditoriaValor(d.protocolo_energia, "").trim();
  // Regra 1: espaços no início/fim dos campos CISU são ignorados.
  var cisuAbertura = auditoriaValor(d.cisu_abertura, "").trim();
  var cisuFechamento = auditoriaValor(d.cisu_fechamento, "").trim();
  var dtInicio = auditoriaValor(d.data_ocorrencia, "");
  var hrInicio = auditoriaValor(d.hora_ocorrencia, "");
  var dtFim = auditoriaValor(d.data_conclusao, "");
  var hrFim = auditoriaValor(d.hora_conclusao, "");
  var servicoLower = tipoServico.trim().toLowerCase();
  var ocorrenciaLower = tipoOcorrencia.trim().toLowerCase();
  var canceladoFlag = auditoriaEhCancelado(cancelado);
  // A coluna status no retorno da API costuma ser "resolved"; no banco, status_raw = 1.
  var resolvido = status === "resolved" || Number(status) === 1;

  // [Item 3] O SQL usa um único CASE: somente a primeira condição verdadeira é listada.
  // Regra 6: protocolo aceita números/pontos/traços (com ao menos um número) ou "Não Informado/a" e sinônimos.
  if (servicoLower.indexOf("energia") !== -1 &&
      (!concessionaria.trim() || concessionaria.trim().toLowerCase().indexOf("selecione") !== -1)) {
    falhas.push("Item 3: Concessionária de energia não selecionada");
  } else if ((servicoLower.indexOf("energia") !== -1 || servicoLower.indexOf("desabastecimento") !== -1) &&
      !protocolo) {
    falhas.push("Item 3: Protocolo da Concessionária ausente/não informado");
  } else if (protocolo && !auditoriaProtocoloValido(protocolo)) {
    falhas.push("Item 3: Protocolo da Concessionária inválido (use números, pontos/traços com ao menos um número, ou 'Não Informado/a')");
  }

  // [Item 4] CISU de abertura sem fechamento em chamado resolvido não cancelado.
  if (resolvido && cisuAbertura !== "" && cisuFechamento === "" && !canceladoFlag) {
    falhas.push("Item 4: CISU de Abertura preenchida mas CISU de Fechamento ausente");
  }

  // [Item 7] Valida a CISU Abertura já sem os espaços das pontas (Regra 1).
  if (cisuAbertura !== "" && !auditoriaCisuFormatoValido(cisuAbertura)) {
    falhas.push("Item 7: Formato da CISU Abertura fora do padrão (esperado ex: 641-2026)");
  }

  // [Regra 1] CISU de Fechamento com a mesma máscara da Abertura.
  if (cisuFechamento !== "" && !auditoriaCisuFormatoValido(cisuFechamento)) {
    falhas.push("Regra 1: Formato da CISU Fechamento fora do padrão (esperado ex.: 641-2026)");
  }

  // [Regra 2] CISU de Fechamento preenchida sem CISU de Abertura (chamado não cancelado).
  if (!canceladoFlag && cisuFechamento !== "" && cisuAbertura === "") {
    falhas.push("Regra 2: CISU de Fechamento preenchida sem CISU de Abertura");
  }

  // [Regra 3] Conclusão anterior à ocorrência (somente quando os dois pares data+hora são válidos).
  var inicioComparavel = auditoriaDataHoraComparavel(dtInicio, hrInicio);
  var fimComparavel = auditoriaDataHoraComparavel(dtFim, hrFim);
  if (inicioComparavel && fimComparavel && fimComparavel < inicioComparavel) {
    falhas.push("Regra 3: Data/Hora de Conclusão anterior à Data/Hora de Ocorrência");
  }

  // [Regra 4] Datas/horas preenchidas fora do formato ou inexistentes.
  if (dtInicio.trim() && !auditoriaDataValida(dtInicio)) {
    falhas.push("Regra 4: Data de Ocorrência em formato inválido (esperado AAAA-MM-DD)");
  }
  if (hrInicio.trim() && !auditoriaHoraNormalizada(hrInicio)) {
    falhas.push("Regra 4: Hora de Ocorrência em formato inválido (esperado HH:MM)");
  }
  if (dtFim.trim() && !auditoriaDataValida(dtFim)) {
    falhas.push("Regra 4: Data de Conclusão em formato inválido (esperado AAAA-MM-DD)");
  }
  if (hrFim.trim() && !auditoriaHoraNormalizada(hrFim)) {
    falhas.push("Regra 4: Hora de Conclusão em formato inválido (esperado HH:MM)");
  }

  // [Regra 5] Campos que permaneceram no texto padrão "Selecione".
  var camposSelecione = [];
  if (servicoLower.indexOf("selecione") !== -1) camposSelecione.push("Tipo de Serviço");
  if (ocorrenciaLower.indexOf("selecione") !== -1) camposSelecione.push("Tipo de Ocorrência");
  if (unidade.trim().toLowerCase().indexOf("selecione") !== -1) camposSelecione.push("Unidade Operacional");
  if (camposSelecione.length) {
    falhas.push("Regra 5: Texto padrão 'Selecione' em: " + camposSelecione.join(", "));
  }

  // [Item 8] O SQL considera vazio apenas string vazia ou NULL, sem trim.
  if (resolvido && !canceladoFlag && (dtFim === "" || hrFim === "")) {
    falhas.push("Item 8: Chamado resolvido sem preencher Data/Hora de Conclusão");
  }

  // [Item 10/17] Datas com sufixo ISO (T...) são comparadas sem o sufixo e horários são
  // normalizados (Regra 7): "8:00" e "08:00" são o mesmo horário.
  if (canceladoFlag &&
      (auditoriaDataParte(dtInicio) !== auditoriaDataParte(dtFim) ||
       auditoriaHoraNormalizada(hrInicio) !== auditoriaHoraNormalizada(hrFim))) {
    falhas.push("Item 10/17: Chamado cancelado com Data/Hora Fim diferente de Data/Hora Início");
  }

  // [Item 24] Comparação literal equivalente ao LOWER/ILIKE do SQL.
  if (servicoLower.indexOf("rodízio") !== -1 &&
      (ocorrenciaLower === "parada" || ocorrenciaLower === "redução de vazão")) {
    falhas.push("Item 24: Ocorrência de Rodízio cadastrada incorretamente como Parada/Redução");
  }

  return falhas;
}

// Normaliza texto para comparação: sem acentos, minúsculas, pontuação vira espaço.
function auditoriaChaveTexto(valor) {
  var s = auditoriaValor(valor, "");
  if (s.normalize) s = s.normalize("NFD").replace(/[\u0300-\u036f]/g, "");
  return s.toLowerCase().replace(/[^a-z0-9]+/g, " ").replace(/^\s+|\s+$/g, "");
}

// [Regra 6] Protocolo numérico: somente números, pontos e traços, com ao menos um número.
function auditoriaProtocoloNumerico(valor) {
  var p = auditoriaValor(valor, "").trim();
  return /^[0-9.-]+$/.test(p) && /[0-9]/.test(p);
}

// [Regra 6] "Não Informado/a" e variações linguísticas/sinônimos aceitos no protocolo.
function auditoriaProtocoloNaoInformado(valor) {
  var chave = auditoriaChaveTexto(valor);
  if (!chave) return false;
  var aceitos = {
    "nao informado": 1, "nao informada": 1, "nao informados": 1, "nao informadas": 1,
    "nao informado a": 1, "nao informado as": 1, "nao informada o": 1, "nao informada os": 1,
    "nao informados a": 1, "nao informados as": 1, "nao informadas o": 1, "nao informadas os": 1,
    "nao se aplica": 1, "nao se aplicam": 1, "nao aplicavel": 1, "nao aplicaveis": 1,
    "sem informacao": 1, "sem informacoes": 1, "sem protocolo": 1, "sem dados": 1,
    "sem registro": 1, "sem numero": 1, "sem cadastro": 1,
    "nao possui": 1, "nao ha": 1, "nao tem": 1, "nao consta": 1,
    "nao disponivel": 1, "nao disponiveis": 1, "nao identificado": 1, "nao identificada": 1,
    "nao cadastrado": 1, "nao cadastrada": 1,
    "nenhum": 1, "nenhuma": 1,
    "n a": 1, "na": 1, "n i": 1, "ni": 1, "s i": 1
  };
  return aceitos[chave] === 1;
}

// [Regra 6] Protocolo aceito: numérico válido ou "Não Informado/a" (e sinônimos).
function auditoriaProtocoloValido(valor) {
  return auditoriaProtocoloNumerico(valor) || auditoriaProtocoloNaoInformado(valor);
}

// Máscara da CISU (Abertura e, pela Regra 1, também Fechamento): ex. 641-2026, 12A-2026, 123/456-2026.
function auditoriaCisuFormatoValido(valor) {
  return /^\d+[A-Za-z]?(\/\d+)?-\d{4}$/.test(valor);
}

// Parte de data (AAAA-MM-DD), descartando sufixo ISO (T...) e espaços das pontas.
function auditoriaDataParte(valor) {
  return auditoriaValor(valor, "").trim().replace(/T.*$/, "").trim();
}

// [Regra 4] Confere formato AAAA-MM-DD e existência da data no calendário.
function auditoriaDataValida(valor) {
  var m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(auditoriaDataParte(valor));
  if (!m) return false;
  var ano = Number(m[1]);
  var mes = Number(m[2]);
  var dia = Number(m[3]);
  if (mes < 1 || mes > 12 || dia < 1) return false;
  var bissexto = (ano % 4 === 0 && ano % 100 !== 0) || (ano % 400 === 0);
  var diasNoMes = [31, bissexto ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][mes - 1];
  return dia <= diasNoMes;
}

// [Regras 4 e 7] Hora válida no formato "HH:MM" (aceita H:MM, HH:MM e segundos opcionais).
// Retorna "" quando vazia ou inválida.
function auditoriaHoraNormalizada(valor) {
  var s = auditoriaValor(valor, "").trim();
  if (!s) return "";
  var m = /^(\d{1,2}):(\d{2})(?::(\d{2}))?$/.exec(s);
  if (!m) return "";
  var hora = Number(m[1]);
  var minuto = Number(m[2]);
  var segundo = m[3] === undefined ? 0 : Number(m[3]);
  if (hora > 23 || minuto > 59 || segundo > 59) return "";
  return (hora < 10 ? "0" + hora : String(hora)) + ":" + (minuto < 10 ? "0" + minuto : String(minuto));
}

// [Regra 3] Data/hora comparável "AAAA-MM-DD HH:MM"; "" se faltar ou for inválida.
function auditoriaDataHoraComparavel(data, hora) {
  if (!auditoriaDataValida(data)) return "";
  var horaNormalizada = auditoriaHoraNormalizada(hora);
  if (!horaNormalizada) return "";
  return auditoriaDataParte(data) + " " + horaNormalizada;
}

// [Regra 8] Agrupa protocolos numéricos válidos e CISUs de Abertura por valor, com os ids dos chamados.
function auditoriaMapaDuplicados(conversas) {
  var mapa = { protocolos: {}, cisus: {} };
  (conversas || []).forEach(function (conv) {
    if (!conv || conv.id == null) return;
    var d = conv.custom_attributes || {};
    var id = String(conv.id);
    var protocolo = auditoriaValor(d.protocolo_energia, "").trim();
    if (auditoriaProtocoloNumerico(protocolo)) {
      var chaveProtocolo = "p:" + protocolo;
      if (!Object.prototype.hasOwnProperty.call(mapa.protocolos, chaveProtocolo)) mapa.protocolos[chaveProtocolo] = [];
      if (mapa.protocolos[chaveProtocolo].indexOf(id) === -1) mapa.protocolos[chaveProtocolo].push(id);
    }
    var cisu = auditoriaValor(d.cisu_abertura, "").trim();
    if (cisu) {
      var chaveCisu = "c:" + cisu.toUpperCase();
      if (!Object.prototype.hasOwnProperty.call(mapa.cisus, chaveCisu)) mapa.cisus[chaveCisu] = [];
      if (mapa.cisus[chaveCisu].indexOf(id) === -1) mapa.cisus[chaveCisu].push(id);
    }
  });
  return mapa;
}

// [Regra 8] Falhas de duplicidade de protocolo/CISU em relação aos demais chamados do período/plantão.
function auditoriaFalhasDuplicidade(d, id, mapa) {
  var falhas = [];
  if (!d || !mapa) return falhas;
  var conversaId = id == null ? "" : String(id);

  var protocolo = auditoriaValor(d.protocolo_energia, "").trim();
  if (auditoriaProtocoloNumerico(protocolo)) {
    var idsProtocolo = mapa.protocolos["p:" + protocolo] || [];
    var outrosProtocolo = idsProtocolo.filter(function (x) { return x !== conversaId; });
    if (outrosProtocolo.length) {
      falhas.push("Regra 8: Protocolo de Energia repetido com o chamado #" + outrosProtocolo[0] +
        (outrosProtocolo.length > 1 ? " (e mais " + (outrosProtocolo.length - 1) + ")" : ""));
    }
  }

  var cisu = auditoriaValor(d.cisu_abertura, "").trim();
  if (cisu) {
    var idsCisu = mapa.cisus["c:" + cisu.toUpperCase()] || [];
    var outrosCisu = idsCisu.filter(function (x) { return x !== conversaId; });
    if (outrosCisu.length) {
      falhas.push("Regra 8: CISU de Abertura repetido com o chamado #" + outrosCisu[0] +
        (outrosCisu.length > 1 ? " (e mais " + (outrosCisu.length - 1) + ")" : ""));
    }
  }

  return falhas;
}

function auditoriaDataHoraBanco(data, hora) {
  var dataBruta = data == null ? "" : String(data).replace(/T.*$/, "");
  var horaBruta = hora == null ? "" : String(hora);
  if (dataBruta.trim() && horaBruta.trim()) {
    var m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dataBruta);
    if (m) return m[3] + "/" + m[2] + "/" + m[1] + " " + horaBruta.trim().substring(0, 5);
  }
  return (dataBruta + " " + horaBruta).trim();
}

function relatorioDiario(e, cfg, base, headers) {
  if (typeof relIniciarPrazo === "function") relIniciarPrazo();
  var d = parseData(e.parameter.data);
  if (!d) return saidaJson({ encontrado: false, erro: "Data inválida (use AAAA-MM-DD)" });

  // Horários do plantão (padrão 08:00 às 08:00). Podem ser alterados na tela.
  var hIni = 8, minIni = 0, hFim = 8, minFim = 0;
  var mHi = /^(\d{1,2}):(\d{2})$/.exec(String(e.parameter.hora_inicio || "").trim());
  if (mHi) { hIni = +mHi[1]; minIni = +mHi[2]; }
  var mHf = /^(\d{1,2}):(\d{2})$/.exec(String(e.parameter.hora_fim || "").trim());
  if (mHf) { hFim = +mHf[1]; minFim = +mHf[2]; }
  if (!(hIni >= 0 && hIni <= 23)) hIni = 8;
  if (!(minIni >= 0 && minIni <= 59)) minIni = 0;
  if (!(hFim >= 0 && hFim <= 23)) hFim = 8;
  if (!(minFim >= 0 && minFim <= 59)) minFim = 0;

  var viraDia = (hFim * 60 + minFim) <= (hIni * 60 + minIni);
  var iniPlantao = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), hIni, minIni, 0);
  var fimPlantao = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), hFim, minFim, 0);
  if (fimPlantao <= iniPlantao) fimPlantao += 24 * 3600000;
  var iniEpoch = (iniPlantao - cfg.FUSO_HORAS * 3600000) / 1000;

  // "Agora" no mesmo padrão dos outros horários do script (hora local de Sergipe tratada como UTC).
  var agoraLocal = Date.now() + cfg.FUSO_HORAS * 3600000;

  // Base publicada no Supabase: traz todos os chamados da última carga,
  // inclusive os antigos que ficariam fora do teto de páginas das buscas
  // diretas no Chatwoot. Sem base publicada, seguem as duas buscas de sempre.
  var daBase = (typeof cisuConversasDiario_ === "function") ? cisuConversasDiario_() : null;

  var porId = {};
  var truncado = false;

  if (daBase) {
    // 1) Da base: tudo que NÃO está resolvido entra sempre; resolvidos só
    // quando a última atividade alcança o início do plantão (comparação em ms).
    daBase.conversas.forEach(function (c) {
      if (!c || c.id == null) return;
      if (c.status !== "resolved") {
        porId[c.id] = c;
      } else if (Number(c.last_activity_at) * 1000 >= iniEpoch * 1000) {
        porId[c.id] = c;
      }
    });

    // 2) Delta do Chatwoot: o que mudou desde a publicação da carga. O filtro
    // de data do Chatwoot compara só o dia (sem hora) e é estrito, então
    // recuar um dia ainda excluía o dia anterior inteiro. Como a coleta da
    // carga leva horas, recuamos alguns dias para cobrir o período da coleta
    // e as mudanças do dia anterior à publicação.
    var FOLGA_DELTA_DIAS = 4;
    var dataDelta = formataData(new Date(daBase.cargaEpoch + cfg.FUSO_HORAS * 3600000 - FOLGA_DELTA_DIAS * 86400000));
    var delta = buscaPaginas(base, headers, [
      { attribute_key: "last_activity_at", filter_operator: "is_greater_than",
        values: [dataDelta], timezone: "America/Maceio", query_operator: null }
    ], "last_activity_at_desc", Math.min(cfg.MAX_PAGINAS, 40), null);

    if (delta.erro) {
      // A base já cobre o período; o delta é complemento. Marca como parcial.
      console.warn("Relatório diário: delta do Chatwoot falhou (" + delta.erro + ").");
      truncado = true;
    } else {
      // O Chatwoot sobrescreve a base: vale a versão mais recente do chamado.
      delta.itens.forEach(function (c) { if (c && c.id != null) porId[c.id] = c; });
      truncado = !!delta.truncado;
    }
  } else {
    // 1) Tudo que NÃO está resolvido.
    var naoResolvidos = buscaPaginas(base, headers, [
      { attribute_key: "status", filter_operator: "not_equal_to", values: ["resolved"], query_operator: null }
    ], "", cfg.MAX_PAGINAS, null);

    if (naoResolvidos.erro) return saidaJson({ encontrado: false, erro: naoResolvidos.erro });

    // 2) Resolvidos com atividade desde o início do plantão.
    var resolvidos = buscaPaginas(base, headers, [
      { attribute_key: "status", filter_operator: "equal_to", values: ["resolved"], query_operator: null }
    ], "last_activity_at_desc", cfg.MAX_PAGINAS, function (c) {
      return c.last_activity_at < iniEpoch;
    });

    if (resolvidos.erro) return saidaJson({ encontrado: false, erro: resolvidos.erro });

    // Junta as duas buscas sem repetir chamado. A busca de resolvidos é feita depois,
    // então se o chamado mudou de status entre uma busca e outra, vale a versão mais recente.
    naoResolvidos.itens.forEach(function (c) { porId[c.id] = c; });
    resolvidos.itens.forEach(function (c) { porId[c.id] = c; });

    truncado = naoResolvidos.truncado || resolvidos.truncado;
  }

  var todos = Object.keys(porId).map(function (k) { return porId[k]; });

  var SIM = ["sim", "s", "true", "1"];
  var DUVIDAS = ["dúvida/informação", "duvida/informacao", "duvida / informacao", "dúvida / informação"];
  var EXCLUIR_SERVICOS = ["lavagem de filtro", "lavagem de decantador", "recuperacao de nivel", "captacao seca"];

  var canc = idsCancelados(e);
  var cancPlanilha = idsCanceladosPlanilha(cfg); // CISUs cancelados registrados na ficha (aba de controle)
  var blocos = { 1: [], 2: [], 3: [] };

  todos.forEach(function (conv) {
    var ca = conv.custom_attributes || {};

    if (SIM.indexOf(String(ca.cancelado == null ? "" : ca.cancelado).trim().toLowerCase()) !== -1) return;
    if (DUVIDAS.indexOf(String(ca.tipo_ocorrencia || "").trim().toLowerCase()) !== -1) return;

    var textoServico = semAcento([ca.tipo_ocorrencia, ca.tipo_servico, ca.informaes_adicionais, ca.informacoes_adicionais].join(" "));
    var excluir = EXCLUIR_SERVICOS.some(function (t) { return textoServico.indexOf(t) !== -1; });
    if (excluir) return;

    var statusResolvido = conv.status === "resolved";
    var programada = SIM.indexOf(String(ca.ocorrencia_programada || "").trim().toLowerCase()) !== -1;

    var inicio = montaTs(ca.data_ocorrencia, ca.hora_ocorrencia);
    if (inicio === null && conv.created_at) inicio = conv.created_at * 1000 + cfg.FUSO_HORAS * 3600000;
    if (inicio === null) return;

    // Conclusão informada pelo operador nos campos do chamado.
    // Se a hora vier vazia, tenta pegar do próprio data_conclusao (ex.: 2026-11-18T05:30).
    var horaConclusao = ca.hora_conclusao || String(ca.data_conclusao || "").substring(11, 16);
    var fimCampos = montaTs(ca.data_conclusao, horaConclusao);

    // FINALIZADO = resolvido no Chatwoot OU conclusão já preenchida (e que já aconteceu).
    // Assim, um chamado resolvido que foi reaberto por uma mensagem do cliente (ex.: "ok")
    // não volta a aparecer como "em andamento" se o operador já tinha informado a conclusão.
    var finalizado = statusResolvido || (fimCampos !== null && fimCampos <= agoraLocal);

    // Exceção: conversa ainda ABERTA no Chatwoot, com CISU de Abertura emitido e sem
    // CISU de Fechamento, não está finalizada de fato — mesmo que exista data de
    // conclusão preenchida (ex.: qualidade do manancial, que depende da natureza e
    // pode passar semanas em acompanhamento). Continua em "em andamento" até fechar.
    if (finalizado && !statusResolvido && ca.cisu_abertura && !ca.cisu_fechamento) finalizado = false;

    // Momento real em que o chamado foi resolvido no Chatwoot (último movimento da conversa).
    var fimResolucao = null;
    if (statusResolvido) {
      var upd = conv.updated_at || conv.last_activity_at;
      if (upd) fimResolucao = upd * 1000 + cfg.FUSO_HORAS * 3600000;
    }

    // Fim do chamado: vale o horário informado pelo operador, mas um chamado já resolvido
    // não pode ter terminado DEPOIS do momento em que foi resolvido. Se o horário digitado
    // for posterior (erro de digitação, ex.: 22:35 num chamado resolvido às 05:24),
    // usa o momento real da resolução.
    var fim = fimCampos;
    if (fimResolucao !== null && (fim === null || fim > fimResolucao)) {
      fim = fimResolucao;
    }

    var bloco = 0;

    if (programada && !statusResolvido && inicio >= fimPlantao) {
      bloco = 3;
    } else if (finalizado && fim !== null && fim >= iniPlantao && fim <= fimPlantao) {
      bloco = 2;
    } else if ((!finalizado || (fim !== null && fim > fimPlantao)) && inicio < fimPlantao) {
      bloco = 1;
    }

    if (bloco === 0) return;

    var id = String(conv.id);
    var manual = canc.hasOwnProperty(id);
    if (manual) canc[id] = true;
    var cancelado = manual || cancPlanilha[id] === true;

    blocos[bloco].push({
      id: conv.id,
      linha: formataLinha(conv.id, ca, bloco, inicio, fim, cancelado, entidadeMotivadora(conv), programada)
    });
  });

  function juntar(arr) {
    arr.sort(function (a, b) { return a.id - b.id; });
    return arr.map(function (x) { return x.linha; }).join("\n\n");
  }

  var faixaHoras = ((hIni < 10 ? "0" : "") + hIni + ":" + (minIni < 10 ? "0" : "") + minIni) +
    " ÀS " + ((hFim < 10 ? "0" : "") + hFim + ":" + (minFim < 10 ? "0" : "") + minFim) +
    (viraDia ? " (DIA SEGUINTE)" : "");

  var texto =
    "RESUMO DAS OCORRÊNCIAS DO DIA " + Utilities.formatDate(d, "UTC", "dd/MM/yyyy") + "\n" +
    "PLANTÃO DAS " + faixaHoras + "\n\n" +
    "OCORRÊNCIAS EM ANDAMENTO\n\n" +
    (juntar(blocos[1]) || "Nenhuma ocorrência em andamento.") + "\n\n\n" +
    "OCORRÊNCIAS FINALIZADAS\n\n" +
    (juntar(blocos[2]) || "Nenhuma ocorrência finalizada no plantão.") + "\n\n\n" +
    "PARADAS PROGRAMADAS\n\n" +
    (juntar(blocos[3]) || "Nenhuma parada programada cadastrada.");

  if (e.parameter.formato === "texto") {
    return ContentService.createTextOutput(texto).setMimeType(ContentService.MimeType.TEXT);
  }

  return saidaJson({
    encontrado: true,
    truncado: truncado,
    contagem: { andamento: blocos[1].length, finalizadas: blocos[2].length, programadas: blocos[3].length },
    cancelados_ausentes: Object.keys(canc).filter(function (k) { return !canc[k]; }),
    texto: texto
  });
}

function semAcento(s) {
  return String(s || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
}

// Responsabilidade: mesma regra do SQL, mantendo a prioridade de tipo_servico.
function calcularResponsabilidade(ca) {
  ca = ca || {};

  var servico = semAcento(String(ca.tipo_servico || "").trim());
  var contato = semAcento(String(ca.tipo_contato || "").trim());

  // 1) Terceiros tem prioridade sobre tipo_contato.
  if (
    servico === "desabastecimento/instabilidade de energia eletrica (concessionaria)" ||
    servico === "furto de cabos e equipamentos"
  ) return "TERCEIROS";

  // 2) Manancial também tem prioridade sobre tipo_contato.
  if (
    servico === "captacao seca ou com baixo nivel (manancial)" ||
    servico === "qualidade do manancial"
  ) return "MANANCIAL";

  // 3) e 4) Classificação pelo tipo de contato.
  if (contato === "cliente") return "IGUÁ";
  if (contato === "operador") return "DESO";

  return "";
}

// Mantém o nome usado nos relatórios, mas agora considera as quatro responsabilidades.
function entidadeMotivadora(conv) {
  return calcularResponsabilidade(conv && conv.custom_attributes ? conv.custom_attributes : {}) || "NÃO IDENTIFICADO";
}

// ==========================================================
// RESPONSABILIDADES EM LOTE (dashboards)
// ----------------------------------------------------------
// A planilha de controle guarda a responsabilidade na coluna 16.
// Registros antigos (ou gravados sem o campo) ficam com a coluna
// vazia no Sheets, embora o chamado tenha a informação no Chatwoot.
// Esta rota recebe ids=1,2,3 (até 100 por chamada), consulta as
// conversas individuais e devolve { id: "DESO" | "IGUÁ" | ... }.
// Com detalhes=1 devolve também cisu[id] = { abertura, fechamento,
// fechado, cancelado, status, resolvido }, usado pelo Dashboard para
// saber se a CISU já foi fechada (ou cancelada) no Chatwoot, ou se o
// chamado já está "resolved" (resolvido). Responsabilidade e CISU
// encerrada ficam em cache por 6 horas; CISU ainda aberta fica em
// cache por 2 minutos, para perceber o fechamento logo.
// ==========================================================
function acaoResponsabilidades(e, cfg) {
  var parametros = (e && e.parameter) || {};
  var comDetalhes = String(parametros.detalhes || "") === "1";
  var bruto = String(parametros.ids || "");
  var vistos = {};
  var ids = [];

  bruto.split(/[,;\s]+/).forEach(function (x) {
    var id = String(x || "").replace(/\D+/g, "");
    if (!id || vistos[id]) return;
    vistos[id] = true;
    ids.push(id);
  });

  if (ids.length > 100) ids = ids.slice(0, 100);
  if (!ids.length) {
    return comDetalhes
      ? { encontrado: true, total: 0, mapa: {}, cisu: {} }
      : { encontrado: true, total: 0, mapa: {} };
  }

  var mapa = {};
  var cisu = {};
  var faltando = [];
  var cache = CacheService.getScriptCache();
  var emCacheResp = {};
  var emCacheCisu = {};

  try {
    emCacheResp = cache.getAll(ids.map(function (id) { return "resp_" + id; })) || {};
    if (comDetalhes) {
      emCacheCisu = cache.getAll(ids.map(function (id) { return "cisu_" + id; })) || {};
    }
  } catch (ignorado) {
    emCacheResp = {};
    emCacheCisu = {};
  }

  ids.forEach(function (id) {
    var precisa = false;
    var valorResp = emCacheResp["resp_" + id];
    if (valorResp == null) precisa = true;
    else if (valorResp !== "__VAZIO__") mapa[id] = valorResp;

    if (comDetalhes) {
      var valorCisu = emCacheCisu["cisu_" + id];
      if (valorCisu == null) {
        precisa = true;
      } else if (valorCisu !== "__VAZIO__") {
        try {
          var detalheCache = JSON.parse(valorCisu);
          if (detalheCache && typeof detalheCache === "object") cisu[id] = detalheCache;
        } catch (ignorado) {}
      }
    }

    if (precisa) faltando.push(id);
  });

  if (!faltando.length) {
    return comDetalhes
      ? { encontrado: true, total: ids.length, mapa: mapa, cisu: cisu }
      : { encontrado: true, total: ids.length, mapa: mapa };
  }

  var base = cfg.CHATWOOT_URL + "/api/v1/accounts/" + cfg.ACCOUNT_ID + "/conversations";
  var headers = { "api_access_token": cfg.API_TOKEN };
  var novosFixos = {};       // responsabilidade e CISU já encerrada (fechada/cancelada/resolvida): 6 horas
  var novosTemporarios = {}; // CISU ainda aberta: 2 minutos, para perceber o fechamento logo

  for (var inicioLote = 0; inicioLote < faltando.length; inicioLote += 40) {
    var lote = faltando.slice(inicioLote, inicioLote + 40);
    var requisicoes = lote.map(function (id) {
      return {
        url: base + "/" + encodeURIComponent(id),
        method: "get",
        headers: headers,
        muteHttpExceptions: true
      };
    });

    try {
      var respostas = UrlFetchApp.fetchAll(requisicoes);
      respostas.forEach(function (resposta, indice) {
        var id = lote[indice];
        if (!resposta || typeof resposta.getResponseCode !== "function") return;

        var codigo = resposta.getResponseCode();

        // 404 = conversa inexistente: guarda a sentinela para não repetir a consulta.
        // Outros erros ficam sem cache para poderem ser tentados novamente.
        if (codigo === 404) {
          if (emCacheResp["resp_" + id] == null) novosFixos["resp_" + id] = "__VAZIO__";
          if (comDetalhes && emCacheCisu["cisu_" + id] == null) novosFixos["cisu_" + id] = "__VAZIO__";
          return;
        }
        if (codigo !== 200) return;

        try {
          var conversa = auditoriaExtrairConversaDetalhe(JSON.parse(resposta.getContentText()));
          var atributos = (conversa && conversa.custom_attributes) || {};
          var responsabilidade = calcularResponsabilidade(atributos);
          if (responsabilidade) {
            mapa[id] = responsabilidade;
            novosFixos["resp_" + id] = responsabilidade;
          } else if (emCacheResp["resp_" + id] == null) {
            novosFixos["resp_" + id] = "__VAZIO__";
          }

          if (comDetalhes) {
            var fechamento = String(atributos.cisu_fechamento || "").trim();
            var statusConversa = String((conversa && conversa.status) || "").trim().toLowerCase();
            var detalheCisu = {
              abertura: String(atributos.cisu_abertura || "").trim(),
              fechamento: fechamento,
              fechado: !!fechamento,
              cancelado: auditoriaEhCancelado(auditoriaValor(atributos.cancelado, "Não")),
              status: statusConversa,
              resolvido: statusConversa === "resolved"
            };
            cisu[id] = detalheCisu;
            var serializado = JSON.stringify(detalheCisu);
            if (detalheCisu.fechado || detalheCisu.cancelado || detalheCisu.resolvido) novosFixos["cisu_" + id] = serializado;
            else novosTemporarios["cisu_" + id] = serializado;
          }
        } catch (ignorado) {
          // Uma conversa inválida não impede a classificação das demais.
        }
      });
    } catch (erroLote) {
      // Sem rede para este lote: devolve o que já foi classificado e tenta de novo na próxima carga.
    }
  }

  try {
    if (Object.keys(novosFixos).length) cache.putAll(novosFixos, 21600);
    if (Object.keys(novosTemporarios).length) cache.putAll(novosTemporarios, 120);
  } catch (ignorado) {
    // Cache é só otimização.
  }

  return comDetalhes
    ? { encontrado: true, total: ids.length, mapa: mapa, cisu: cisu }
    : { encontrado: true, total: ids.length, mapa: mapa };
}

function rotuloOcorrenciaDiario(ca) {
  var tipo = semAcento(ca.tipo_ocorrencia || "");
  var percentual = String(ca.percentual_reducao == null ? "" : ca.percentual_reducao).trim();
  var achado = /(\d+(?:[.,]\d+)?)/.exec(percentual);
  var taxa = achado ? parseFloat(achado[1].replace(",", ".")) : 0;
  var temTaxa = isFinite(taxa) && taxa > 0;

  if (tipo.indexOf("parada") !== -1) return "PARADA TOTAL";
  if (tipo.indexOf("reduc") !== -1 || temTaxa) {
    return "REDUÇÃO DE VAZÃO" + (temTaxa ? " (" + achado[1].replace(".", ",") + "%)" : "");
  }
  return "";
}

function formataLinha(id, ca, bloco, inicio, fim, cancelado, entidade, programada) {
  var unidade = String(ca.unidade_operacional || "").trim() || "Sem Unidade";
  var adicional = String(ca.informaes_adicionais || "").trim();
  var servico = adicional || String(ca.tipo_servico || "").trim();
  var ocorrencia = rotuloOcorrenciaDiario(ca);

  var linha = "CHAMADO " + id + " - " + entidade + " - " + unidade.toUpperCase() + " - " + servico.toUpperCase() +
    (ocorrencia ? " - " + ocorrencia : "") +
    " - " + (programada ? "PROGRAMADA" : "NÃO PROGRAMADA");

  var conc = String(ca.concessionaria_de_energia || "").trim();

  if (conc && conc.toLowerCase().indexOf("selecione") === -1) {
    linha += " - " + conc.toUpperCase();
  }

  var prot = String(ca.protocolo_energia || "").trim();
  if (prot) linha += " - PROTOCOLO: " + prot;

  linha += ", INÍCIO " + fmtTs(inicio);

  if (bloco === 2 && fim !== null) {
    linha += " E FINALIZADA " + fmtTs(fim);
    if (fim >= inicio) linha += " (DURAÇÃO " + fmtDuracao(fim - inicio) + ")";
  }

  var cisu = String(ca.cisu_abertura || "").replace(/com\s*cisu\s*|cisu\s*/gi, "").trim();

  if (cancelado) {
    cisu = cisuComoCancelado(cisu);
  } else {
    cisu = cisu.replace(/-?F-?/g, "-").trim();
  }

  if (cisu) linha += " - CISU " + cisu;
  if (cancelado) linha += " - CANCELADO";

  return linha;
}

// "2026-10-25" + "08:30" -> ms
function montaTs(data, hora) {
  var m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(data || ""));
  if (!m) return null;

  var h = 0, mi = 0, s = 0;
  var mh = /^(\d{1,2}):(\d{2})(?::(\d{2}))?$/.exec(String(hora || "").trim());

  if (mh) {
    h = +mh[1];
    mi = +mh[2];
    s = +(mh[3] || 0);
  }

  return Date.UTC(+m[1], +m[2] - 1, +m[3], h, mi, s);
}

function fmtTs(ms) {
  return Utilities.formatDate(new Date(ms), "UTC", "dd/MM/yyyy HH:mm");
}

// Duração em ms -> "1D 2H 30MIN"
function fmtDuracao(ms) {
  var min = Math.round(ms / 60000);
  var dias = Math.floor(min / 1440);
  var horas = Math.floor((min % 1440) / 60);
  var mins = min % 60;
  var partes = [];

  if (dias) partes.push(dias + "D");
  if (horas) partes.push(horas + "H");
  if (mins || !partes.length) partes.push(mins + "MIN");

  return partes.join(" ");
}

// Busca paginada no filtro do Chatwoot (25 por página)
function buscaPaginas(base, headers, filtros, sortBy, maxPaginas, deveParar) {
  var itens = [];

  for (var pagina = 1; pagina <= maxPaginas; pagina++) {
    var url = base + "/filter?page=" + pagina + (sortBy ? "&sort_by=" + sortBy : "");

    var r = UrlFetchApp.fetch(url, {
      method: "post",
      contentType: "application/json",
      headers: headers,
      payload: JSON.stringify({ payload: filtros }),
      muteHttpExceptions: true
    });

    if (r.getResponseCode() !== 200) {
      return { erro: "Chatwoot respondeu " + r.getResponseCode() + ": " + r.getContentText().substring(0, 200) };
    }

    var lote = JSON.parse(r.getContentText()).payload || [];

    for (var i = 0; i < lote.length; i++) {
      if (deveParar && deveParar(lote[i])) return { itens: itens, truncado: false };
      itens.push(lote[i]);
    }

    if (lote.length < 25) return { itens: itens, truncado: false };
  }

  return { itens: itens, truncado: true };
}

// "2026-10-01" -> Date
function parseData(s) {
  var m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(s));
  if (!m) return null;

  return new Date(Date.UTC(+m[1], +m[2] - 1, +m[3], 12, 0, 0));
}

function formataData(d) {
  return Utilities.formatDate(d, "UTC", "yyyy-MM-dd");
}

// ==========================================================
// RELATÓRIO MENSAL / PERÍODO (data_ini + data_fim)
// Lê as conversas da carga publicada mantida pelo worker no Supabase: a
// varredura direta no Chatwoot (até 1000 conversas por bloco, página a página)
// estourava o tempo do Apps Script no relatório de todos os chamados do mês.
// Sem a base disponível, cai na busca direta no Chatwoot de sempre.
// ==========================================================
function periodoRelatorio_(e, cfg, base, headers, limiteDias) {
  var ini = parseData(e.parameter.data_ini);
  var fim = parseData(e.parameter.data_fim);

  if (!ini || !fim || ini > fim) {
    return saidaJson({ encontrado: false, erro: "Período inválido" });
  }

  var dias = Math.round((fim - ini) / 86400000) + 1;
  var maxDias = limiteDias || 366;
  if (dias > maxDias) {
    return saidaJson({ encontrado: false, erro: "Período muito grande (máx. " + maxDias + " dias)" });
  }

  var todos = e.parameter.todos === "1";
  var canc = idsCancelados(e);
  var cancPlanilha = idsCanceladosPlanilha(cfg); // CISUs cancelados registrados na ficha (aba de controle)
  var lista = [];
  var itens = periodoConversasDaBase_(cfg, e.parameter.data_ini, e.parameter.data_fim);
  var truncado = false;
  var fonte = "base";

  if (!itens) {
    var antes = formataData(new Date(ini.getTime() - 86400000));
    var depois = formataData(new Date(fim.getTime() + 86400000));

    var filtro = [
      { attribute_key: "created_at", filter_operator: "is_greater_than", values: [antes], query_operator: "AND" },
      { attribute_key: "created_at", filter_operator: "is_less_than", values: [depois], query_operator: null }
    ];

    var res = buscaPaginas(base, headers, filtro, "", cfg.MAX_PAGINAS, null);
    if (res.erro) return saidaJson({ encontrado: false, erro: res.erro });
    itens = res.itens || [];
    truncado = res.truncado === true;
    fonte = "chatwoot";
  }

  itens.forEach(function (conv) {
    var ca = conv.custom_attributes || "";

    if (todos || ca.cisu_abertura || ca.cisu_fechamento) {
      var id = String(conv.id);
      var manual = canc.hasOwnProperty(id);
      var marcado = manual || cancPlanilha[id] === true;

      if (marcado) {
        if (manual) canc[id] = true;
        ca = JSON.parse(JSON.stringify(ca));

        if (ca.cisu_abertura) ca.cisu_abertura = cisuComoCancelado(ca.cisu_abertura);
        if (ca.cisu_fechamento) ca.cisu_fechamento = cisuComoCancelado(ca.cisu_fechamento);

        ca.situacao_cisu = "CANCELADO";
      }

      if (todos) {
        ca = JSON.parse(JSON.stringify(ca));
        var chamadoCancelado = ["sim", "s", "true", "1"].indexOf(String(ca.cancelado == null ? "" : ca.cancelado).trim().toLowerCase()) !== -1;
        ca.situacao_chamado = (chamadoCancelado || marcado) ? "CANCELADO" : "";
        ca.status_chamado = conv.status || "";
      }

      lista.push({
        chatwoot_id: conv.id,
        nome_emissor: conv.meta && conv.meta.assignee ? conv.meta.assignee.name : "",
        custom_attributes: ca
      });
    }
  });

  return saidaJson({
    encontrado: true,
    truncado: truncado,
    varridos: itens.length,
    total: lista.length,
    cancelados_encontrados: Object.keys(canc).filter(function (k) { return canc[k]; }),
    fonte: fonte,
    lista: lista
  });
}

// Conversas da carga publicada (Supabase) criadas no período, pelo calendário
// local de Sergipe (created_at é epoch em segundos). Devolve null quando a base
// não está configurada ou falhou, para o chamador usar a busca no Chatwoot.
function periodoConversasDaBase_(cfg, dataIni, dataFim) {
  if (typeof cisuConversasDiario_ !== "function") return null;

  var iniMs = periodoInicioDiaMs_(dataIni, cfg.FUSO_HORAS);
  var fimMs = periodoInicioDiaMs_(dataFim, cfg.FUSO_HORAS);
  if (iniMs === null || fimMs === null) return null;
  fimMs += 86400000; // inclui o dia final inteiro

  var daBase = null;
  try {
    daBase = cisuConversasDiario_();
  } catch (err) {
    console.warn("Relatório por período sem a base publicada: " + (err && err.message ? err.message : err));
    daBase = null;
  }
  if (!daBase || !daBase.conversas) return null;

  var conversas = [];
  daBase.conversas.forEach(function (conv) {
    if (!conv || conv.id == null) return;
    var criadoMs = Number(conv.created_at) * 1000;
    if (!isFinite(criadoMs) || criadoMs < iniMs || criadoMs >= fimMs) return;
    conversas.push(conv);
  });

  return conversas;
}

// "2026-12-01" (dia local em Sergipe) -> epoch ms do início desse dia em UTC.
function periodoInicioDiaMs_(dataIso, fusoHoras) {
  var m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(dataIso || ""));
  if (!m) return null;
  var fuso = Number(fusoHoras) || 0;
  return Date.UTC(+m[1], +m[2] - 1, +m[3], 0, 0, 0) - fuso * 3600000;
}

function saidaJson(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj))
    .setMimeType(ContentService.MimeType.JSON);
}

// ==========================================================
// GRAVAÇÃO: VALIDAÇÕES (espelham as regras do formulário)
// 1) Título do chamado não é mais gravado;
// 2) Registro da CISU precisa ser o mesmo do chamado no Chatwoot
//    (no CANCELAMENTO, é o do chamado com a letra final trocada por C);
// 3) Data do Registro = data de hoje;
// 4) Não aceita CISU criada mais de 48h após a finalização do chamado.
// ==========================================================
function normalizarCisu(s) {
  return String(s || "")
    .toUpperCase()
    .replace(/COM\s*CISU/g, "")
    .replace(/CISU/g, "")
    .replace(/\s+/g, "")
    .replace(/^[-:;,./]+|[-:;,./]+$/g, "");
}

function buscarCustomAttributesChatwoot(cfg, chamado) {
  var base = cfg.CHATWOOT_URL + "/api/v1/accounts/" + cfg.ACCOUNT_ID + "/conversations/" + encodeURIComponent(chamado);
  var r = UrlFetchApp.fetch(base, {
    method: "get",
    headers: { "api_access_token": cfg.API_TOKEN },
    muteHttpExceptions: true
  });
  if (r.getResponseCode() !== 200) return null;
  var conv = JSON.parse(r.getContentText());
  return (conv && conv.custom_attributes) || {};
}

// "2026-10-25" + "08:30" (hora local de Sergipe) -> epoch real em ms
function epocaMs(data, hora) {
  var md = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(data || ""));
  if (!md) return null;

  var mh = /^(\d{1,2}):(\d{2})/.exec(String(hora || "").trim());
  var utcMs = Date.UTC(+md[1], +md[2] - 1, +md[3], mh ? +mh[1] : 0, mh ? +mh[2] : 0, 0);

  return utcMs - config().FUSO_HORAS * 3600000;
}

function validarGravacaoCisu(data) {
  var cfg = config();

  // Data do Registro: preenchida e igual à data de hoje (UTC-3)
  var hoje = Utilities.formatDate(new Date(), "Etc/GMT+3", "yyyy-MM-dd");
  var dataEmissao = String(data.data_emissao || "").trim();
  if (!dataEmissao) {
    return { ok: false, erro: "Data do Registro ausente" };
  }
  if (dataEmissao !== hoje) {
    return { ok: false, erro: "Data do Registro deve ser a data de hoje (" + hoje + ")" };
  }

  // CISU de Recorrência: dispensa validação no Chatwoot
  var ehRecorrencia = String(data.is_recorrencia || "").trim().toLowerCase();
  if (ehRecorrencia === "true" || ehRecorrencia === "1") {
    return { ok: true };
  }

  // Nº do chamado no Chatwoot é obrigatório
  var chamado = String(data.chatwoot_id || "").replace("#", "").trim();
  if (!chamado) {
    return { ok: false, erro: "Nº do Chamado Chatwoot obrigatório" };
  }

  var attrs;
  try {
    attrs = buscarCustomAttributesChatwoot(cfg, chamado);
  } catch (err) {
    return { ok: false, erro: "Não foi possível consultar o chamado no Chatwoot: " + err.toString() };
  }
  if (!attrs) {
    return { ok: false, erro: "Chamado " + chamado + " não encontrado no Chatwoot" };
  }

  // Registro da CISU: precisa conferir com o do chamado (nada digitado manualmente)
  var estagio = String(data.estagio || "").trim().toUpperCase();
  var ehFinal = estagio === "FINAL";
  var ehCancelado = estagio === "CANCELADO";

  var registroBase = ehFinal
    ? attrs.cisu_fechamento
    : (ehCancelado ? (attrs.cisu_fechamento || attrs.cisu_abertura) : attrs.cisu_abertura);

  var registroEsperado = ehCancelado ? cisuComoCancelado(registroBase) : registroBase;
  var esperado = normalizarCisu(registroEsperado);
  var informado = normalizarCisu(data.registro_cco);

  // No cancelamento aceita também o número sem a troca da letra (ex.: abertura só com dígitos)
  var aceitos = [esperado];
  if (ehCancelado) aceitos.push(normalizarCisu(registroBase));

  var tipoTexto = ehFinal ? "FINAL" : (ehCancelado ? "CANCELAMENTO" : "INICIAL");

  // Registro da CISU é opcional para gravar na planilha.
  // Se for informado, continua sendo validado contra o valor do Chatwoot.
  if (informado) {
    if (!esperado) {
      // Numeração sequencial só é aceita na ABERTURA (INICIAL).
      var tipoNorm = String(tipoTexto || "").toLowerCase();
      if (tipoNorm.indexOf("final") >= 0 || tipoNorm.indexOf("cancel") >= 0) {
        return { ok: false, erro: "O chamado " + chamado + " não possui CISU registrada no Chatwoot (tipo: " + tipoTexto + ")" };
      }
      if (typeof proximoCisuPlanilha !== "function") {
        return { ok: false, erro: "Numeração automática indisponível: instale o arquivo Dashboard.gs no projeto." };
      }
      var proximo = proximoCisuPlanilha();
      var limparCisu = function (v) { return String(v || "").toUpperCase().replace(/[^0-9A-Z]/g, ""); };
      if (limparCisu(proximo) !== limparCisu(informado)) {
        return { ok: false, erro: "O Nº da CISU informado não é o próximo sequencial da planilha (esperado: " + proximo + ")" };
      }
    } else if (aceitos.indexOf(informado) === -1) {
      return { ok: false, erro: "Registro da CISU não confere com o chamado no Chatwoot (esperado: " + String(registroEsperado || "").trim() + ")" };
    }
  }

  // Limite de 48h após a finalização do chamado
  var fimMs = epocaMs(attrs.data_conclusao, attrs.hora_conclusao || String(attrs.data_conclusao || "").substring(11, 16));

  if (fimMs === null && ehFinal) {
    var partesFim = String(data.fim_dt || "").split("T");
    if (partesFim.length === 2) fimMs = epocaMs(partesFim[0], partesFim[1]);
  }

  if (fimMs !== null) {
    var LIMITE_MS = 48 * 60 * 60 * 1000;
    if (Date.now() - fimMs > LIMITE_MS) {
      var quando = Utilities.formatDate(new Date(fimMs), "Etc/GMT+3", "dd/MM/yyyy HH:mm");
      return { ok: false, erro: "Passou de 48 horas da finalização do chamado (" + quando + "): não é possível criar o registro da CISU" };
    }
  }

  return { ok: true };
}

// ==========================================================
// GRAVAÇÃO NA PLANILHA
// ==========================================================
// A gravação roda dentro de uma trava (LockService) para dois
// operadores não gravarem ao mesmo tempo. Antes de gravar,
// recusa uma CISU que já exista na coluna C, usando a mesma
// normalização da validação (ignora "CISU", espaços e pontuação).
function registroCcoDuplicado(sheet, registroCco) {
  var chave = normalizarCisu(registroCco);
  if (!chave) return "";

  var ultima = sheet.getLastRow();
  if (ultima < 2) return "";

  var valores = sheet.getRange(2, 3, ultima - 1, 1).getValues();

  for (var i = 0; i < valores.length; i++) {
    if (normalizarCisu(valores[i][0]) === chave) {
      return String(valores[i][0] || "").trim();
    }
  }

  return "";
}

function gravarRegistroComTrava(sheet, data, chatwootIdOutput) {
  garantirColunasExtrasRegistro(sheet);

  var duplicada = registroCcoDuplicado(sheet, data.registro_cco);
  if (duplicada) {
    return { ok: false, erro: "Já existe um registro com a CISU " + duplicada + " na planilha. Atualize a lista antes de gravar novamente." };
  }

  sheet.appendRow([
    new Date(),
    chatwootIdOutput,
    data.registro_cco || "",
    data.estagio || "",
    data.data_emissao || "",
    data.tipo_intermitencia || "",
    data.identificacao_ocorrencia || "",
    data.percentual_reducao || "",
    data.especificacao || "",
    data.sistema_upstream || "",
    data.cidade || "",
    data.inicio_dt || "",
    data.fim_dt || "",
    data.duracao || "",
    data.nome_emissor || "",
    data.responsabilidade_operacional || "",
    data.pe_afetado || "",
    data.tipo_ocorrencia || "",
    data.fim_previsto_dt || "",
    data.causa_detalhada || ""
  ]);

  return { ok: true };
}

// ==========================================================
// COLUNAS EXTRAS DA FICHA (PDF)
// A gravacao original parava na coluna P (responsabilidade).
// Pontos de entrega afetados, tipo de ocorrencia, previsao de
// finalizacao e causa detalhada so existiam no navegador; por
// isso o PDF gerado pela lista da planilha saia incompleto.
// As colunas Q..T guardam esses campos e a rota registro_extra
// devolve o conteudo para a ficha ser refeita por completo.
// ==========================================================
var REGISTRO_COLUNAS_EXTRAS = [
  "Pontos de Entrega Afetados",
  "Tipo de Ocorrência",
  "Previsão de Finalização",
  "Causa Detalhada"
];
var REGISTRO_PRIMEIRA_COLUNA_EXTRA = 17; // coluna Q

function garantirColunasExtrasRegistro(sheet) {
  if (!sheet) return;
  var faixa = sheet.getRange(1, REGISTRO_PRIMEIRA_COLUNA_EXTRA, 1, REGISTRO_COLUNAS_EXTRAS.length);
  var atuais = faixa.getValues()[0];
  var mudou = false;
  for (var i = 0; i < REGISTRO_COLUNAS_EXTRAS.length; i++) {
    if (!String(atuais[i] || "").trim()) {
      atuais[i] = REGISTRO_COLUNAS_EXTRAS[i];
      mudou = true;
    }
  }
  if (mudou) faixa.setValues([atuais]);
}

function registroDataISO(valor) {
  if (valor && typeof valor.getTime === "function") {
    try {
      return Utilities.formatDate(valor, fusoProjeto(), "yyyy-MM-dd");
    } catch (e) {
      return "";
    }
  }
  var m = /^(\d{4}-\d{2}-\d{2})/.exec(String(valor || "").trim());
  return m ? m[1] : "";
}

// Procura a linha do registro na aba de controle e devolve os campos
// que nao vinham na listagem (pontos, tipo, previsao e causa).
function acaoRegistroExtra(e, cfg) {
  var p = (e && e.parameter) || {};
  var sheet = SpreadsheetApp.openById(cfg.PLANILHA_ID).getSheetByName(cfg.ABA_REGISTROS);
  if (!sheet) return { encontrado: false, erro: "Aba '" + cfg.ABA_REGISTROS + "' nao encontrada." };

  var ultima = sheet.getLastRow();
  if (ultima < 2) return { encontrado: false, erro: "Nenhum registro na planilha." };

  var alvoChamado = String(p.chatwoot_id || "").replace(/\D+/g, "");
  var alvoRegistro = normalizarCisu(p.registro_cco);
  var alvoEstagio = String(p.estagio || "").trim().toUpperCase();
  var alvoData = registroDataISO(p.data_emissao);
  if (!alvoChamado && !alvoRegistro && !alvoEstagio && !alvoData) {
    return { encontrado: false, erro: "Informe ao menos um filtro (chamado, CISU, estágio ou data)." };
  }
  var achado = null;

  // B..T = 19 colunas: dados do registro (B..P) + extras (Q..T).
  var valores = sheet.getRange(2, 2, ultima - 1, 19).getValues();

  for (var i = 0; i < valores.length; i++) {
    var linha = valores[i];
    var chamado = String(linha[0] || "").replace(/\D+/g, "");
    var registro = normalizarCisu(linha[1]);
    var estagio = String(linha[2] || "").trim().toUpperCase();
    var data = registroDataISO(linha[3]);

    if (alvoRegistro && registro !== alvoRegistro) continue;
    if (alvoChamado && chamado !== alvoChamado) continue;
    if (alvoEstagio && estagio !== alvoEstagio) continue;
    if (alvoData && data && data !== alvoData) continue;

    achado = {
      registro_cco: String(linha[1] || "").trim(),
      pe_afetado: String(linha[15] || "").trim(),
      tipo_ocorrencia: String(linha[16] || "").trim(),
      fim_previsto_dt: String(linha[17] || "").trim(),
      causa_detalhada: String(linha[18] || "").trim()
    };
  }

  if (!achado) return { encontrado: false, erro: "Registro nao localizado na planilha." };
  return { encontrado: true, extra: achado };
}

function gravarRegistroSeguro(sheet, data, chatwootIdOutput) {
  var lock = null;

  try {
    lock = LockService.getScriptLock();
    lock.waitLock(15000);
  } catch (e) {
    return { ok: false, erro: "Sistema ocupado no momento. Tente novamente em instantes." };
  }

  try {
    return gravarRegistroComTrava(sheet, data, chatwootIdOutput);
  } finally {
    try { lock.releaseLock(); } catch (e2) { /* ignora */ }
  }
}

function doPost(e) {
  try {
    var cfg = config();
    var authPost = validarToken(e && e.parameter && e.parameter.token, cfg);
    if (!authPost.ok) return ContentService.createTextOutput("Error: não autorizado (" + authPost.erro + ")");

    // ===== CONSULTAS SALVAS DO CONSTRUTOR (Relatorios.gs) =====
    var acaoPost = String((e.parameter && e.parameter.acao) || "").trim();
    if (!acaoPost) {
      try { acaoPost = String((JSON.parse((e.parameter && e.parameter.data) || "{}") || {}).acao || "").trim(); } catch (errAcao) { acaoPost = ""; }
    }

    // Consultas do banco/construtor: todos com acesso (Leitor/Editor/Proprietário)
    // podem consultar/executar; salvar/excluir consultas é restrito a Editor e Proprietário.
    if (acaoPost === "salvar_consulta" || acaoPost === "excluir_consulta" || acaoPost === "testar_consulta" || acaoPost === "sql_validar" || acaoPost === "sql_executar") {
      if (!podeConsultarBanco(authPost.email, cfg)) {
        return saidaJson({ encontrado: false, erro: "Seu usuário não tem acesso às consultas do banco. Solicite liberação ao administrador." });
      }
      if ((acaoPost === "salvar_consulta" || acaoPost === "excluir_consulta") && !podeGerenciarConsultas(authPost.email, cfg)) {
        return saidaJson({ encontrado: false, erro: "Seu perfil de Leitor permite apenas consultar e exportar relatórios. Criar ou excluir consultas é restrito a Editores e ao Proprietário." });
      }
    }

    // Administração de permissões pela própria tela: somente Editor e Proprietário.
    if (acaoPost === "permissoes_salvar" || acaoPost === "permissoes_excluir") {
      if (!podeGerenciarPermissoes(authPost.email, cfg)) {
        return saidaJson({ encontrado: false, erro: "Você não tem permissão para gerenciar acessos. Somente Editores e o Proprietário podem alterar permissões." });
      }

      var dadosPerm = {};
      try { dadosPerm = JSON.parse((e.parameter && e.parameter.data) || "{}") || {}; } catch (errDadosPerm) { dadosPerm = {}; }

      try {
        if (acaoPost === "permissoes_salvar") {
          var papelPedido = (dadosPerm.papel !== undefined && dadosPerm.papel !== null && String(dadosPerm.papel).trim() !== "")
            ? dadosPerm.papel
            : papelDoValorPermissao(dadosPerm.permitir);
          var salvo = salvarPermissao(cfg, dadosPerm.email, papelPedido, dadosPerm.observacao);
          return saidaJson({ encontrado: true, permissao: salvo });
        }

        var removido = excluirPermissao(cfg, dadosPerm.email);
        return saidaJson({ encontrado: true, removido: removido.email });
      } catch (errPermPost) {
        return saidaJson({ encontrado: false, erro: errPermPost.message });
      }
    }

    if (acaoPost === "salvar_consulta") return saidaJson(relSalvarConsulta(e));
    if (acaoPost === "excluir_consulta") return saidaJson(relExcluirConsulta(e));
    if (acaoPost === "testar_consulta") return saidaJson(relTestarConsulta(e));
    if (acaoPost === "sql_validar") return saidaJson(relSqlValidarAcao(e));
    if (acaoPost === "sql_executar") return saidaJson(relSqlExecutar(e));

    var sheet = SpreadsheetApp.openById(cfg.PLANILHA_ID).getSheetByName(cfg.ABA_REGISTROS);
    if (!sheet) {
      return ContentService.createTextOutput("Error: aba '" + cfg.ABA_REGISTROS + "' não encontrada na planilha");
    }
    var data = {};

    if (e.parameter && e.parameter.data) {
      data = JSON.parse(e.parameter.data);
    } else if (e.postData && e.postData.contents) {
      data = JSON.parse(e.postData.contents);
    } else {
      data = e.parameter;
    }

    // ===== REGISTROS AUTOMÁTICOS + LIMITE DE 48H =====
    var res = validarGravacaoCisu(data);
    if (!res.ok) {
      return ContentService.createTextOutput("Error: " + res.erro);
    }

    var chatwootIdOutput = data.chatwoot_id || "";
    if ((data.is_recorrencia === "true" || data.is_recorrencia === true) && !chatwootIdOutput) {
      chatwootIdOutput = "RECORRÊNCIA (E-MAIL)";
    }

    var gravacao = gravarRegistroSeguro(sheet, data, chatwootIdOutput);
    if (!gravacao.ok) {
      return ContentService.createTextOutput("Error: " + gravacao.erro);
    }

    return ContentService.createTextOutput("OK");

  } catch (err) {
    return ContentService.createTextOutput("Error: " + err.toString());
  }
}

// ==========================================================
// OBSERVABILIDADE DAS AUTOMAÇÕES (tabela cisu_execucoes)
// ==========================================================
var CISU_ALERTA_INTERVALO_MS = 6 * 60 * 60 * 1000;

// Registra uma execução no Supabase sem nunca derrubar a rotina principal.
function execucaoRegistrar_(tipo, status, inicioMs, mensagem, detalhe) {
  try {
    if (typeof padraoApi_ !== "function") return null;
    var fim = Date.now();
    var inicio = Number(inicioMs) || fim;
    return padraoApi_("rpc/cisu_registrar_execucao", "post", {
      p_tipo: String(tipo || "desconhecido").slice(0, 60),
      p_status: String(status || "info").slice(0, 20),
      p_inicio: new Date(inicio).toISOString(),
      p_fim: new Date(fim).toISOString(),
      p_duracao_ms: Math.max(0, Math.round(fim - inicio)),
      p_mensagem: mensagem == null ? "" : String(mensagem).slice(0, 1000),
      p_detalhe: (detalhe && typeof detalhe === "object") ? detalhe : {}
    });
  } catch (err) {
    try { console.warn("Registro de execução indisponível: " + (err && err.message ? err.message : err)); } catch (e) { /* opcional */ }
    return null;
  }
}

// Envia alerta por e-mail aos administradores, no máximo uma vez a cada 6 horas por tipo.
function execucaoAlertarAdmins_(tipo, assunto, mensagem) {
  try {
    var cfg = config();
    var chave = "CISU_ALERTA_" + String(tipo || "geral").toUpperCase().replace(/[^A-Z0-9_]/g, "_");
    var props = PropertiesService.getScriptProperties();
    var ultimo = Number(props.getProperty(chave) || 0);
    if (ultimo && Date.now() - ultimo < CISU_ALERTA_INTERVALO_MS) return false;
    var emails = emailsAdministradores(cfg);
    if (!emails.length) return false;
    MailApp.sendEmail({
      to: emails.join(","),
      subject: "[SGO] " + String(assunto || "Falha em execução automática"),
      body: String(mensagem || "") + "\n\nSGO/CISU - alerta automático."
    });
    props.setProperty(chave, String(Date.now()));
    return true;
  } catch (err) {
    try { console.warn("Não foi possível enviar alerta: " + (err && err.message ? err.message : err)); } catch (e) { /* opcional */ }
    return false;
  }
}

function execucaoLimparAlerta_(tipo) {
  try {
    var chave = "CISU_ALERTA_" + String(tipo || "geral").toUpperCase().replace(/[^A-Z0-9_]/g, "_");
    PropertiesService.getScriptProperties().deleteProperty(chave);
  } catch (e) { /* opcional */ }
}

// Reúne o estado atual para a tela de saúde (uso restrito a Editor/Proprietário).
function execucaoSaude_() {
  var props = PropertiesService.getScriptProperties();
  var saida = { encontrado: true, agora: new Date().toISOString(), publicacao: null, execucoes: [], estado: {}, worker: {}, erros: [] };

  try {
    if (typeof padraoApi_ === "function") {
      var pub = null;
      try {
        pub = padraoApi_("cisu_padrao_publicacao?id=eq.1&select=carga,concluida_em,atualizada_em");
      } catch (errPub) {
        var statusPub = errPub && errPub.httpStatus ? Number(errPub.httpStatus) : 0;
        if (statusPub !== 400) throw errPub;
        pub = padraoApi_("cisu_padrao_publicacao?id=eq.1&select=carga,concluida_em");
      }
      saida.publicacao = (pub && pub.length) ? pub[0] : null;
      if (saida.publicacao && !saida.publicacao.atualizada_em) {
        saida.publicacao.atualizada_em = saida.publicacao.concluida_em || null;
      }
      var execs = padraoApi_("cisu_execucoes?select=id,tipo,status,inicio,fim,duracao_ms,mensagem,criado_em&order=criado_em.desc&limit=30");
      saida.execucoes = Array.isArray(execs) ? execs : [];
      try {
        var estadosWorker = padraoApi_("cisu_worker_estado?select=chave,valor,atualizado_em&order=chave.asc");
        saida.worker = {};
        (estadosWorker || []).forEach(function (linha) {
          if (!linha || !linha.chave) return;
          saida.worker[linha.chave] = { valor: linha.valor || {}, atualizado_em: linha.atualizado_em || null };
        });
      } catch (errWorker) {
        // Antes de rodar o SQL da Fase 3 a tabela ainda não existe; não é erro da tela.
        var statusWorker = errWorker && errWorker.httpStatus ? Number(errWorker.httpStatus) : 0;
        if (statusWorker !== 400 && statusWorker !== 404) {
          saida.erros.push("Não foi possível ler o estado do worker: " + (errWorker && errWorker.message ? errWorker.message : errWorker));
        }
      }
    } else {
      saida.erros.push("Integração com o Supabase não está disponível neste projeto.");
    }
  } catch (err) {
    saida.erros.push("Não foi possível ler o Supabase: " + (err && err.message ? err.message : err));
  }

  try {
    var progresso = props.getProperty("CISU_PADRAO_PROGRESSO");
    if (progresso) {
      var carga = JSON.parse(progresso);
      saida.estado.carga = {
        id: carga.id || null,
        fase: carga.fase || null,
        pagina: carga.pagina || null,
        indice: carga.indice || 0,
        itens_na_fila: Array.isArray(carga.fila) ? carga.fila.length : 0,
        atualizado_em: carga.atualizado_em || null,
        falha: carga.falha || null
      };
    }
    saida.estado.ultimo_erro = props.getProperty("CISU_PADRAO_ULTIMO_ERRO") || null;
    saida.estado.limpeza_pendente = props.getProperty("CISU_PADRAO_LIMPEZA") || null;
    saida.estado.ocupado_ate = props.getProperty("CISU_PADRAO_OCUPADO") || null;
  } catch (errEstado) {
    saida.erros.push("Não foi possível ler o estado do script: " + (errEstado && errEstado.message ? errEstado.message : errEstado));
  }
  return saida;
}

// ==========================================================
// BACKUP AUTOMÁTICO DA PLANILHA
// ==========================================================
// Cria uma cópia diária da planilha em uma pasta do Drive e
// mantém apenas os últimos 30 dias. O gatilho é instalado uma
// única vez executando instalarBackupDiario() no editor.
var PASTA_BACKUP = "Backups CISU";
var BACKUP_PREFIXO = "CISU_backup_";
var BACKUP_RETENCAO_DIAS = 30;

function pastaBackupPlanilha() {
  var pastas = DriveApp.getFoldersByName(PASTA_BACKUP);
  if (pastas.hasNext()) return pastas.next();
  return DriveApp.createFolder(PASTA_BACKUP);
}

function fusoProjeto() {
  try {
    return Session.getScriptTimeZone() || "America/Sao_Paulo";
  } catch (e) {
    return "America/Sao_Paulo";
  }
}

// Remove somente cópias antigas feitas por este script.
function limparBackupsAntigos(pasta, agora) {
  agora = (agora && typeof agora.getTime === "function") ? agora : new Date();
  var limite = new Date(agora.getTime() - BACKUP_RETENCAO_DIAS * 24 * 60 * 60 * 1000);
  var arquivos = pasta.getFiles();
  var removidos = 0;

  while (arquivos.hasNext()) {
    var arquivo = arquivos.next();
    var nome = String(arquivo.getName() || "");
    if (nome.indexOf(BACKUP_PREFIXO) !== 0) continue;

    if (arquivo.getDateCreated() < limite) {
      arquivo.setTrashed(true);
      removidos++;
    }
  }

  return removidos;
}

function backupDiarioPlanilha(agora) {
  agora = (agora && typeof agora.getTime === "function") ? agora : new Date();

  var cfg = config();
  var pasta = pastaBackupPlanilha();
  var nome = BACKUP_PREFIXO + Utilities.formatDate(agora, fusoProjeto(), "yyyy-MM-dd");

  // Se o backup do dia já existe, não cria outro (permite rodar
  // manualmente sem encher a pasta de cópias).
  var existentes = pasta.getFilesByName(nome);
  if (existentes.hasNext()) {
    var jaExiste = existentes.next();
    var removidosHoje = limparBackupsAntigos(pasta, agora);
    var resultadoExistente = { ok: true, arquivo: jaExiste.getName(), id: jaExiste.getId(), criado: false, removidos: removidosHoje };
    try { console.log("Backup do dia já existia: " + resultadoExistente.arquivo); } catch (e) { /* log é opcional */ }
    return resultadoExistente;
  }

  var copia = DriveApp.getFileById(cfg.PLANILHA_ID).makeCopy(nome, pasta);
  var removidos = limparBackupsAntigos(pasta, agora);

  var resultado = { ok: true, arquivo: copia.getName(), id: copia.getId(), criado: true, removidos: removidos };
  try { console.log("Backup criado: " + resultado.arquivo + " (pasta " + PASTA_BACKUP + ")."); } catch (e) { /* log é opcional */ }
  return resultado;
}

// Gatilho diário: executa o backup, registra o resultado no Supabase e alerta os
// administradores em caso de erro. O erro continua subindo para aparecer em
// Execuções do Apps Script; o alerta evita depender de alguém olhar o painel.
function executarBackupDiarioComRegistro() {
  var inicio = Date.now();
  try {
    var resultado = backupDiarioPlanilha(new Date());
    execucaoRegistrar_("backup", "ok", inicio, "Backup diário concluído: " + resultado.arquivo, {
      arquivo: resultado.arquivo,
      id: resultado.id,
      criado: resultado.criado,
      removidos: resultado.removidos
    });
    execucaoLimparAlerta_("backup");
    return resultado;
  } catch (err) {
    var msg = err && err.message ? err.message : String(err);
    try { console.error("Falha no backup diário: " + msg); } catch (e) { /* opcional */ }
    execucaoRegistrar_("backup", "erro", inicio, msg, {});
    execucaoAlertarAdmins_("backup", "Falha no backup diário da planilha",
      "O backup diário da planilha falhou em " + new Date().toISOString() + ".\nErro: " + msg);
    throw err;
  }
}

// Rode esta função UMA VEZ no editor para instalar o gatilho diário.
function instalarBackupDiario() {
  var gatilhos = ScriptApp.getProjectTriggers();
  var removidos = 0;

  gatilhos.forEach(function (gatilho) {
    var handler = gatilho.getHandlerFunction();
    if (handler === "executarBackupDiarioComRegistro" || handler === "backupDiarioPlanilha") {
      ScriptApp.deleteTrigger(gatilho);
      removidos++;
    }
  });

  ScriptApp.newTrigger("executarBackupDiarioComRegistro")
    .timeBased()
    .everyDays(1)
    .atHour(2)
    .create();

  var mensagem = "Backup diário instalado às 02:00 (gatilhos antigos removidos: " + removidos + ").";
  try { console.log(mensagem); } catch (e) { /* log é opcional */ }
  return mensagem;
}
