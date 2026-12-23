/**********************************************************************
 * RELATORIOS.GS — Consultas ao Chatwoot (visual e modo SQL traduzido)
 * --------------------------------------------------------------------
 * Este arquivo deve ser adicionado ao MESMO projeto do Código.gs.
 * Ele reproduz, pela API REST do Chatwoot, as consultas que existem no
 * banco do LibreOffice Base, além de permitir consultas personalizadas
 * montadas pela tela (modo visual) ou escritas em um subconjunto de SQL
 * que é traduzido para os mesmos filtros da API (não há banco SQL real).
 *
 * Rotas necessárias no doGet/doPost (ver PATCH_Codigo.md):
 *   GET  acao=relatorios          -> relCatalogo()
 *   GET  acao=campos_relatorio    -> relCatalogo()
 *   GET  acao=executar_relatorio  -> relExecutar(e)
 *   POST acao=testar_consulta     -> relTestarConsulta(e)
 *   POST acao=salvar_consulta     -> relSalvarConsulta(e)
 *   POST acao=excluir_consulta    -> relExcluirConsulta(e)
 *   POST acao=sql_validar         -> relSqlValidarAcao(e)
 *   POST acao=sql_executar        -> relSqlExecutar(e)
 **********************************************************************/

var REL_VERSAO = '1.3.4';
var REL_ABA_CONSULTAS = 'Consultas';
var REL_LIMITE_LINHAS = 5000;
var REL_MAX_PAGINAS = 400;
var REL_LOTE_PAGINAS = 20;
var REL_LOTE_MENSAGENS = 50;
var REL_MAX_MENSAGENS = 3000;
var REL_GUARDA_MS = 240000;
var REL_CACHE_MSG = 21600;
var REL_PERIODO_MAX_DIAS = 366;
var REL_MARGEM_DIAS = 60;
var REL_PRAZO_MS = 260000;        // orçamento total de uma execução
var REL_RESERVA_MS = 30000;       // tempo reservado para montar a resposta
var REL_MAX_LINHAS_BLOCO = 2000;  // teto de linhas por bloco de detalhe

/* ---------------- PRAZO GLOBAL DE EXECUÇÃO ----------------
 * O Apps Script encerra a execução por volta de 6 minutos. Quando isso
 * acontece a resposta nunca chega e o navegador mostra "Failed to fetch".
 * Por isso cada execução tem um único orçamento de tempo (REL_PRAZO_MS):
 * as fases pesadas param sozinhas quando o orçamento acaba e devolvem o
 * que já foi lido, marcando truncado/mensagens_parciais. */
var REL_INICIO_EXEC = 0;

function relIniciarPrazo() {
  REL_INICIO_EXEC = Date.now();
  return REL_INICIO_EXEC;
}

function relDecorridoMs() {
  return REL_INICIO_EXEC ? (Date.now() - REL_INICIO_EXEC) : 0;
}

function relPrazoRestanteMs() {
  return REL_INICIO_EXEC ? Math.max(0, REL_PRAZO_MS - relDecorridoMs()) : REL_PRAZO_MS;
}

function relPrazoEstourado(reservaMs) {
  if (!REL_INICIO_EXEC) return false;
  var reserva = (reservaMs === undefined || reservaMs === null) ? REL_RESERVA_MS : reservaMs;
  return relPrazoRestanteMs() <= reserva;
}

/* =====================================================================
 * 1. NORMALIZAÇÃO, DATAS E FORMATAÇÃO
 * ===================================================================== */

function relTexto(valor) {
  if (valor === null || valor === undefined) return '';
  return String(valor).replace(/\u00a0/g, ' ').trim();
}

function relNorm(valor) {
  var s = relTexto(valor);
  if (s.normalize) s = s.normalize('NFD');
  s = s.replace(/[\u0300-\u036f]/g, '');
  s = s.replace(/[\u2013\u2014]/g, '-');
  return s.toLowerCase().replace(/\s+/g, ' ').trim();
}

/* Remove também os espaços: útil para comparar "Dúvida / Informação". */
function relChave(valor) {
  return relNorm(valor).replace(/\s+/g, '');
}

function relPad2(n) {
  return (n < 10 ? '0' : '') + n;
}

function relDataISO(valor) {
  var s = relTexto(valor);
  var m = s.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (m) return m[1] + '-' + m[2] + '-' + m[3];
  var m2 = s.match(/^(\d{2})\/(\d{2})\/(\d{4})/);
  if (m2) return m2[3] + '-' + m2[2] + '-' + m2[1];
  return '';
}

function relHora(valor) {
  var s = relTexto(valor);
  var m = s.match(/(\d{1,2}):(\d{2})(?::(\d{2}))?/);
  if (!m) return '';
  return relPad2(Number(m[1])) + ':' + m[2] + (m[3] ? ':' + m[3] : '');
}

function relTs(iso, hora) {
  var d = relDataISO(iso);
  if (!d) return 0;
  var p = d.split('-');
  var h = (relHora(hora) || '00:00:00').split(':');
  return Date.UTC(Number(p[0]), Number(p[1]) - 1, Number(p[2]), Number(h[0] || 0), Number(h[1] || 0), Number(h[2] || 0));
}

function relDurSeg(isoIni, horaIni, isoFim, horaFim) {
  var a = relTs(isoIni, horaIni);
  var b = relTs(isoFim, horaFim);
  if (!a || !b || b < a) return 0;
  return Math.round((b - a) / 1000);
}

function relFmtDur(segundos) {
  var s = Number(segundos) || 0;
  if (s <= 0) return '';
  var h = Math.floor(s / 3600);
  var m = Math.floor((s % 3600) / 60);
  var seg = s % 60;
  return relPad2(h) + ':' + relPad2(m) + ':' + relPad2(seg);
}

/* Duração no padrão do modelo AGRESE: H:MM:SS (sem zero à esquerda nas horas). */
function relFmtDurModelo(segundos) {
  var s = Number(segundos) || 0;
  if (s <= 0) return '';
  var h = Math.floor(s / 3600);
  var m = Math.floor((s % 3600) / 60);
  var seg = s % 60;
  return h + ':' + relPad2(m) + ':' + relPad2(seg);
}

/* Total em horas:minutos no padrão do modelo AGRESE (ex.: 0:00, 89:45, 1464:01). */
function relFmtHMModelo(segundos) {
  var totalMin = Math.round((Number(segundos) || 0) / 60);
  return Math.floor(totalMin / 60) + ':' + relPad2(totalMin % 60);
}

/* Formata horas decimais como HH:MM (usado no DMP). */
function relFmtHM(horas) {
  var totalMin = Math.round((Number(horas) || 0) * 60);
  var h = Math.floor(totalMin / 60);
  var m = totalMin % 60;
  return relPad2(h) + ':' + relPad2(m);
}

function relAddDias(iso, dias) {
  var d = relDataISO(iso);
  if (!d) return '';
  var p = d.split('-');
  var dt = new Date(Date.UTC(Number(p[0]), Number(p[1]) - 1, Number(p[2]) + Number(dias || 0)));
  return dt.toISOString().slice(0, 10);
}

function relDiffDias(isoIni, isoFim) {
  var a = relTs(isoIni, '00:00');
  var b = relTs(isoFim, '00:00');
  if (!a || !b) return 0;
  return Math.round((b - a) / 86400000);
}

function relEpochFmt(segundos) {
  var sec = Number(segundos);
  if (!sec) return '';
  var fuso = Number(relConfig_().FUSO_HORAS || 0);
  var d = new Date((sec + fuso * 3600) * 1000);
  return relPad2(d.getUTCDate()) + '/' + relPad2(d.getUTCMonth() + 1) + '/' + d.getUTCFullYear() +
    ' ' + relPad2(d.getUTCHours()) + ':' + relPad2(d.getUTCMinutes()) + ':' + relPad2(d.getUTCSeconds());
}

function relSim(valor) {
  var n = relNorm(valor);
  return n === 'sim' || n === 's' || n === 'true' || n === '1';
}

function relNumero(valor) {
  if (valor === null || valor === undefined || valor === '') return 0;
  if (typeof valor === 'number') return isFinite(valor) ? valor : 0;
  var s = String(valor).replace(/,/g, '.').replace(/[^0-9.\-]/g, '');
  if (!s || s === '-' || s === '.') return 0;
  var n = Number(s);
  return isFinite(n) ? n : 0;
}

function relAgora() {
  try {
    return Utilities.formatDate(new Date(), Session.getScriptTimeZone(), 'yyyy-MM-dd HH:mm:ss');
  } catch (e) {
    return new Date().toISOString().replace('T', ' ').slice(0, 19);
  }
}

/* =====================================================================
 * 2. MAPEAMENTO DE GERÊNCIA E COORDENAÇÃO (extraído do banco)
 * ===================================================================== */

/* Lista atual de ETAs e UDs para o filtro múltiplo do construtor.
 * Fonte: exportação "Unidades de Tratamento" recebida em 10/12/2026;
 * registros com data de desativação preenchida e nomes duplicados
 * foram removidos. O mapa regional legado abaixo permanece separado. */
var REL_UNIDADES_FILTRO = [
  {
    "tipo": "ETA",
    "nome": "ETA - Lagarto"
  },
  {
    "tipo": "ETA",
    "nome": "ETA Abaís"
  },
  {
    "tipo": "ETA",
    "nome": "ETA Alto Santo Antônio"
  },
  {
    "tipo": "ETA",
    "nome": "ETA Arauá"
  },
  {
    "tipo": "ETA",
    "nome": "ETA Areia Branca"
  },
  {
    "tipo": "ETA",
    "nome": "ETA Ass. Cajueiro"
  },
  {
    "tipo": "ETA",
    "nome": "ETA Bonsucesso"
  },
  {
    "tipo": "ETA",
    "nome": "ETA Boquim"
  },
  {
    "tipo": "ETA",
    "nome": "ETA Borda da Mata"
  },
  {
    "tipo": "ETA",
    "nome": "ETA Brejo Grande"
  },
  {
    "tipo": "ETA",
    "nome": "ETA Brejão dos Negros"
  },
  {
    "tipo": "ETA",
    "nome": "ETA Cabrita"
  },
  {
    "tipo": "ETA",
    "nome": "ETA Cajaíba"
  },
  {
    "tipo": "ETA",
    "nome": "ETA Cajueiro"
  },
  {
    "tipo": "ETA",
    "nome": "ETA Canindé do São Francisco"
  },
  {
    "tipo": "ETA",
    "nome": "ETA Caueira"
  },
  {
    "tipo": "ETA",
    "nome": "ETA Crasto"
  },
  {
    "tipo": "ETA",
    "nome": "ETA Cristinápolis"
  },
  {
    "tipo": "ETA",
    "nome": "ETA Curralinho"
  },
  {
    "tipo": "ETA",
    "nome": "ETA Curralinho Nova"
  },
  {
    "tipo": "ETA",
    "nome": "ETA Delmiro Gouveia"
  },
  {
    "tipo": "ETA",
    "nome": "ETA Dores"
  },
  {
    "tipo": "ETA",
    "nome": "ETA Escurial"
  },
  {
    "tipo": "ETA",
    "nome": "ETA Gararu"
  },
  {
    "tipo": "ETA",
    "nome": "ETA Genipatuba"
  },
  {
    "tipo": "ETA",
    "nome": "ETA Gilberto Freire"
  },
  {
    "tipo": "ETA",
    "nome": "ETA Ilha das Flores"
  },
  {
    "tipo": "ETA",
    "nome": "ETA Imbé"
  },
  {
    "tipo": "ETA",
    "nome": "ETA Itaporanga"
  },
  {
    "tipo": "ETA",
    "nome": "ETA Jabiberi"
  },
  {
    "tipo": "ETA",
    "nome": "ETA Jacaré Curituba"
  },
  {
    "tipo": "ETA",
    "nome": "ETA Japoatã"
  },
  {
    "tipo": "ETA",
    "nome": "ETA Jatobá"
  },
  {
    "tipo": "ETA",
    "nome": "ETA João Ednaldo"
  },
  {
    "tipo": "ETA",
    "nome": "ETA Juarez de Carvalho"
  },
  {
    "tipo": "ETA",
    "nome": "ETA Lagoa Primeira"
  },
  {
    "tipo": "ETA",
    "nome": "ETA Lagoa Redonda"
  },
  {
    "tipo": "ETA",
    "nome": "ETA Malhador - Antiga"
  },
  {
    "tipo": "ETA",
    "nome": "ETA Malhador - Nova"
  },
  {
    "tipo": "ETA",
    "nome": "ETA Neópolis"
  },
  {
    "tipo": "ETA",
    "nome": "ETA Niterói (Mocambo)"
  },
  {
    "tipo": "ETA",
    "nome": "ETA OVIEDO TEIXIERA"
  },
  {
    "tipo": "ETA",
    "nome": "ETA Pedrinhas"
  },
  {
    "tipo": "ETA",
    "nome": "ETA Piauitinga 1"
  },
  {
    "tipo": "ETA",
    "nome": "ETA Pindoba"
  },
  {
    "tipo": "ETA",
    "nome": "ETA Pirambu"
  },
  {
    "tipo": "ETA",
    "nome": "ETA Poxim"
  },
  {
    "tipo": "ETA",
    "nome": "ETA Propriá"
  },
  {
    "tipo": "ETA",
    "nome": "ETA Riachuelo"
  },
  {
    "tipo": "ETA",
    "nome": "ETA Ribeira"
  },
  {
    "tipo": "ETA",
    "nome": "ETA Saco"
  },
  {
    "tipo": "ETA",
    "nome": "ETA Santa Cruz"
  },
  {
    "tipo": "ETA",
    "nome": "ETA Santo Amaro"
  },
  {
    "tipo": "ETA",
    "nome": "ETA Sapé"
  },
  {
    "tipo": "ETA",
    "nome": "ETA Saramen"
  },
  {
    "tipo": "ETA",
    "nome": "ETA Saúde"
  },
  {
    "tipo": "ETA",
    "nome": "ETA Semiárido 1"
  },
  {
    "tipo": "ETA",
    "nome": "ETA Semiárido 2"
  },
  {
    "tipo": "ETA",
    "nome": "ETA Serrão"
  },
  {
    "tipo": "ETA",
    "nome": "ETA Siriri"
  },
  {
    "tipo": "ETA",
    "nome": "ETA Umbaúba"
  },
  {
    "tipo": "ETA",
    "nome": "ETA Visgueiro"
  },
  {
    "tipo": "ETA",
    "nome": "ETA Água Branca"
  },
  {
    "tipo": "ETA",
    "nome": "Piauitinga 2"
  },
  {
    "tipo": "UD",
    "nome": "UD Adique"
  },
  {
    "tipo": "UD",
    "nome": "UD Aguilhadas"
  },
  {
    "tipo": "UD",
    "nome": "UD Alagamar"
  },
  {
    "tipo": "UD",
    "nome": "UD Alecrim"
  },
  {
    "tipo": "UD",
    "nome": "UD Amargosa"
  },
  {
    "tipo": "UD",
    "nome": "UD Ass. D. Helder"
  },
  {
    "tipo": "UD",
    "nome": "UD Ass. Luíza Mahin"
  },
  {
    "tipo": "UD",
    "nome": "UD Ass.P. Josino e D. Ribeiro"
  },
  {
    "tipo": "UD",
    "nome": "UD Badajós"
  },
  {
    "tipo": "UD",
    "nome": "UD Balneário"
  },
  {
    "tipo": "UD",
    "nome": "UD Borda da Mata"
  },
  {
    "tipo": "UD",
    "nome": "UD Brasília Poço 1"
  },
  {
    "tipo": "UD",
    "nome": "UD Brasília Poço 2A"
  },
  {
    "tipo": "UD",
    "nome": "UD Brasília Poço 3"
  },
  {
    "tipo": "UD",
    "nome": "UD Brioso"
  },
  {
    "tipo": "UD",
    "nome": "UD caldas"
  },
  {
    "tipo": "UD",
    "nome": "UD Camará"
  },
  {
    "tipo": "UD",
    "nome": "UD Campo Grande Poço 1"
  },
  {
    "tipo": "UD",
    "nome": "UD Campo Grande Poço 2"
  },
  {
    "tipo": "UD",
    "nome": "UD Candeias"
  },
  {
    "tipo": "UD",
    "nome": "UD Casa Caiada"
  },
  {
    "tipo": "UD",
    "nome": "UD Cipó"
  },
  {
    "tipo": "UD",
    "nome": "UD Convento"
  },
  {
    "tipo": "UD",
    "nome": "UD Curralinho"
  },
  {
    "tipo": "UD",
    "nome": "UD Cágados"
  },
  {
    "tipo": "UD",
    "nome": "UD Espinheiro"
  },
  {
    "tipo": "UD",
    "nome": "UD Estancinha"
  },
  {
    "tipo": "UD",
    "nome": "UD Estiva do Raposo"
  },
  {
    "tipo": "UD",
    "nome": "UD Fonte dos Padres"
  },
  {
    "tipo": "UD",
    "nome": "UD Forges"
  },
  {
    "tipo": "UD",
    "nome": "UD General Maynard"
  },
  {
    "tipo": "UD",
    "nome": "UD Ginásio"
  },
  {
    "tipo": "UD",
    "nome": "UD Ibura II"
  },
  {
    "tipo": "UD",
    "nome": "UD Ilha do Ouro"
  },
  {
    "tipo": "UD",
    "nome": "UD Indiaroba"
  },
  {
    "tipo": "UD",
    "nome": "UD Jenipapo"
  },
  {
    "tipo": "UD",
    "nome": "UD Jureminha"
  },
  {
    "tipo": "UD",
    "nome": "UD LAD Poço 1 (Povoado Ladeirinhas)"
  },
  {
    "tipo": "UD",
    "nome": "UD LAD Poço 2 (Povoado Ladeirinhas)"
  },
  {
    "tipo": "UD",
    "nome": "UD Lagoa dos Tamborins"
  },
  {
    "tipo": "UD",
    "nome": "UD LAR10"
  },
  {
    "tipo": "UD",
    "nome": "UD Laranjeiras"
  },
  {
    "tipo": "UD",
    "nome": "UD Mangue Grande"
  },
  {
    "tipo": "UD",
    "nome": "UD Mariquita"
  },
  {
    "tipo": "UD",
    "nome": "UD Mariquita - P2"
  },
  {
    "tipo": "UD",
    "nome": "UD Maruim"
  },
  {
    "tipo": "UD",
    "nome": "UD Mata do Cipo"
  },
  {
    "tipo": "UD",
    "nome": "UD MB4"
  },
  {
    "tipo": "UD",
    "nome": "UD Moita Bonita"
  },
  {
    "tipo": "UD",
    "nome": "UD Mulungu"
  },
  {
    "tipo": "UD",
    "nome": "UD Mundo Novo"
  },
  {
    "tipo": "UD",
    "nome": "UD Muribeca"
  },
  {
    "tipo": "UD",
    "nome": "UD Oiteiros"
  },
  {
    "tipo": "UD",
    "nome": "UD Pacatuba"
  },
  {
    "tipo": "UD",
    "nome": "UD Pastor"
  },
  {
    "tipo": "UD",
    "nome": "UD Pastora"
  },
  {
    "tipo": "UD",
    "nome": "UD Pedrinhas"
  },
  {
    "tipo": "UD",
    "nome": "UD Ponta dos Mangues"
  },
  {
    "tipo": "UD",
    "nome": "UD Pontal"
  },
  {
    "tipo": "UD",
    "nome": "UD Poço 02 (17 de Março)"
  },
  {
    "tipo": "UD",
    "nome": "UD Poço dos Bois"
  },
  {
    "tipo": "UD",
    "nome": "UD Poço Verde"
  },
  {
    "tipo": "UD",
    "nome": "UD Poços"
  },
  {
    "tipo": "UD",
    "nome": "UD Prata (Japaratuba)"
  },
  {
    "tipo": "UD",
    "nome": "UD Quirino"
  },
  {
    "tipo": "UD",
    "nome": "UD Rainha dos Anjos"
  },
  {
    "tipo": "UD",
    "nome": "UD RIB 12"
  },
  {
    "tipo": "UD",
    "nome": "UD RIB 14"
  },
  {
    "tipo": "UD",
    "nome": "UD Ribeirópolis"
  },
  {
    "tipo": "UD",
    "nome": "UD Rio Real"
  },
  {
    "tipo": "UD",
    "nome": "UD Salgado"
  },
  {
    "tipo": "UD",
    "nome": "UD SAN Poço 1/ Poço 4/ Poço 5/ Poço 6"
  },
  {
    "tipo": "UD",
    "nome": "UD Santa Luzia do Itanhy"
  },
  {
    "tipo": "UD",
    "nome": "UD SER 18"
  },
  {
    "tipo": "UD",
    "nome": "UD SER 9"
  },
  {
    "tipo": "UD",
    "nome": "UD Sibalde"
  },
  {
    "tipo": "UD",
    "nome": "UD São Francisco"
  },
  {
    "tipo": "UD",
    "nome": "UD Tabuleiro"
  },
  {
    "tipo": "UD",
    "nome": "UD Tatu"
  },
  {
    "tipo": "UD",
    "nome": "UD Terra Caída"
  },
  {
    "tipo": "UD",
    "nome": "UD Tubarão"
  },
  {
    "tipo": "UD",
    "nome": "UD Urubu Grande"
  },
  {
    "tipo": "UD",
    "nome": "UD Vassouras"
  },
  {
    "tipo": "UD",
    "nome": "UD Água Vermelha"
  }
];

var REL_UNIDADES_GERENCIA = {
  'GRSU': ['ETA BOQUIM', 'ETA DIONÍSIO M.', 'ETA PEDRINHAS', 'ETA PIAUIT. I', 'ETA PIAUIT. II', 'UD BRASÍLIA', 'UD ESTANCINHA', 'UD JENIPAPO', 'UD MARIQUITA- P1', 'UD MARIQUITA- P2', 'UD MARIQUITA - P1', 'UD MARIQUITA - P2', 'UD QUIRINO', 'UD PASTOR', 'UD SALGADO', 'UD URUBU GRANDE', 'UD MANGUE GRANDE', 'ETA ÁGUA BRANCA', 'ETA ARAUÁ', 'ETA CRASTO', 'ETA CRISTINÁPOLIS', 'UD CASA CAIADA', 'UD CONVENTO', 'UD POÇOS', 'UD PONTAL', 'UD SANTA LUZIA', 'UD TABULEIRO', 'UD TERRA CAÍDA', 'ETA UMBAÚBA', 'UD INDIAROBA', 'ETA JABIBERI', 'ETA TOBIAS BARRETO', 'UD AMARGOSA', 'UD JUREMINHA', 'UD POÇO VERDE', 'UD RAINHA ANJOS', 'UD RIO REAL', 'UD ZUMBI'],
  'GRCO': ['ETA AREIA BRANCA', 'ETA CAJAÍBA', 'ETA MALHADOR', 'ETA RIBEIRA', 'UD ADIQUE', 'UD ALECRIM', 'UD CANDEIAS', 'UD MB4', 'UD MOITA BONITA', 'UD PEDRINHAS - A. BRANCA', 'UD RIBEIRÓPOLIS P12', 'UD RIBEIRÓPOLIS P14', 'UD RIBEIRÓPOLIS', 'UD S. MACHADO - P18', 'UD S. MACHADO - P9', 'UD MULUNGU', 'UD RIB18', 'UD RIB19', 'ETA N. S. DORES', 'ETA SIRIRI', 'UD BORDA MATA - DORES', 'UD STA ROSA LIMA', 'UD C. GRANDE P1', 'UD C. GRANDE P2', 'UD DIVINA PASTORA', 'UD MATA DO CIPÓ', 'UD GINÁSIO/LAGOA CARÃO', 'UD LAGOA TAMBORINS', 'UD FONTE PADRES', 'ETA RIACHUELO', 'UD BALNEÁRIO - ROSÁRIO', 'UD GENERAL MAYNARD', 'UD LAR10', 'UD LARANJEIRAS', 'UD MARUIM', 'UD PASTORA', 'UD ROSÁRIO', 'UD CIPÓ'],
  'GRPM': ['ETA CABRITA', 'ETA IBURA 1', 'ETA IBURA 2', 'ETA JATOBÁ', 'ETA JOÃO EDNALDO R0', 'ETA O. TEIXEIRA/SIRI', 'ETA POXIM', 'UD OITEIROS', 'UD POÇO 02- 17DE MARÇO', 'UD POÇO 05- 17DE MARÇO', 'ETA ABAÍS', 'ETA CAUEIRA', 'ETA ITAPORANGA', 'ETA SACO', 'ETA SAPÉ', 'UD DOM HELDER', 'UD LUIZA MAHIN', 'UD PE JOSIMO/DARCY RIBEIRO', 'ETA LAGOA REDONDA', 'ETA PIRAMBU', 'ETA STO AMARO BROTAS', 'UD AGUILHADAS', 'UD ALAGAMAR', 'UD BADAJÓS', 'UD FORGES', 'UD MUNDO NOVO', 'UD JAPARATUBA (PRATA)', 'UD SIBALDI', 'UD TUBARÃO', 'UD CAMARÁ'],
  'GRNO': ['ETA ALTO SERTÃO (EE1)', 'UD ILHA DO OURO', 'ETA ASS. CAJUEIRO', 'ETA BONSUCESSO', 'ETA BRANDÃO/ESCURIAL', 'ETA CAJUEIRO', 'ETA CANINDÉ SF', 'ETA CURRALINHO 1 (VELHA)', 'ETA CURRALINHO 2 (NOVA)', 'ETA GARARU', 'ETA GENIPATUBA/CABACEIRO', 'ETA JACARÉ-CURITUBA', 'ETA LAGOA PRIMEIRA', 'ETA NITERÓI/MUCAMBO', 'ETA SEMIÁRIDO (EE1A)', 'ETA BORDA MATA - CANHOBA', 'ETA SERTANEJA (A200)', 'ETA PROPRIÁ', 'ETA SANTA CRUZ', 'ETA MALHADA DOS BOIS', 'UD CÁGADOS', 'UD CURRALINHO', 'UD MURIBECA', 'UD POÇO DOS BOIS', 'UD SÃO FRANCISCO', 'UD TATU', 'UD SANTANA SF', 'UD POXIM', 'UD P. MANGUES', 'UD PACATUBA', 'UD EST. DO RAPOUSO', 'UD ESPINHEIRO', 'UD ÁGUA VERMELHA', 'ETA SERRÃO/JENIPAPO', 'ETA SAÚDE', 'ETA SARAMEM', 'ETA PINDOBA', 'ETA NEÓPOLIS', 'ETA JAPOATÃ', 'UD LADEIRINHAS - P1', 'UD LADEIRINHAS - P2', 'ETA ILHA DAS FLORES', 'ETA BREJO GRANDE', 'ETA BREJÃO DOS NEGROS', 'ETA ALTO STO ANTÔNIO']
};

var REL_UNIDADES_COORDENACAO = {
  'CNLA': ['ETA BOQUIM', 'ETA DIONÍSIO M.', 'ETA PEDRINHAS', 'ETA PIAUIT. I', 'ETA PIAUIT. II', 'UD BRASÍLIA', 'UD ESTANCINHA', 'UD JENIPAPO', 'UD MARIQUITA- P1', 'UD MARIQUITA- P2', 'UD MARIQUITA - P1', 'UD MARIQUITA - P2', 'UD QUIRINO', 'UD PASTOR', 'UD SALGADO', 'UD URUBU GRANDE', 'UD MANGUE GRANDE'],
  'CNUM': ['ETA ÁGUA BRANCA', 'ETA ARAUÁ', 'ETA CRASTO', 'ETA CRISTINÁPOLIS', 'UD CASA CAIADA', 'UD CONVENTO', 'UD POÇOS', 'UD PONTAL', 'UD SANTA LUZIA', 'UD TABULEIRO', 'UD TERRA CAÍDA', 'ETA UMBAÚBA', 'UD INDIAROBA', 'ETA JABIBERI'],
  'CNTB': ['ETA TOBIAS BARRETO', 'UD AMARGOSA', 'UD JUREMINHA', 'UD POÇO VERDE', 'UD RAINHA ANJOS', 'UD RIO REAL', 'UD ZUMBI'],
  'CNAB': ['ETA AREIA BRANCA', 'ETA CAJAÍBA', 'ETA MALHADOR', 'ETA RIBEIRA', 'UD ADIQUE', 'UD ALECRIM', 'UD CANDEIAS', 'UD MB4', 'UD MOITA BONITA', 'UD PEDRINHAS - A. BRANCA', 'UD RIBEIRÓPOLIS P12', 'UD RIBEIRÓPOLIS P14', 'UD RIBEIRÓPOLIS', 'UD S. MACHADO - P18', 'UD S. MACHADO - P9', 'UD MULUNGU', 'UD RIB18', 'UD RIB19'],
  'CNDO': ['ETA N. S. DORES', 'ETA SIRIRI', 'UD BORDA MATA - DORES', 'UD STA ROSA LIMA', 'UD C. GRANDE P1', 'UD C. GRANDE P2', 'UD DIVINA PASTORA', 'UD MATA DO CIPÓ', 'UD GINÁSIO/LAGOA CARÃO', 'UD LAGOA TAMBORINS', 'UD FONTE PADRES', 'ETA RIACHUELO'],
  'CNMA': ['UD BALNEÁRIO - ROSÁRIO', 'UD GENERAL MAYNARD', 'UD LAR10', 'UD LARANJEIRAS', 'UD MARUIM', 'UD PASTORA', 'UD ROSÁRIO', 'UD CIPÓ'],
  'CNAJ': ['ETA CABRITA', 'ETA IBURA 1', 'ETA IBURA 2', 'ETA JATOBÁ', 'ETA JOÃO EDNALDO R0', 'ETA O. TEIXEIRA/SIRI', 'ETA POXIM', 'UD OITEIROS', 'UD POÇO 02- 17DE MARÇO', 'UD POÇO 05- 17DE MARÇO'],
  'CNIT': ['ETA ABAÍS', 'ETA CAUEIRA', 'ETA ITAPORANGA', 'ETA SACO', 'ETA SAPÉ', 'UD DOM HELDER', 'UD LUIZA MAHIN', 'UD PE JOSIMO/DARCY RIBEIRO', 'ETA LAGOA REDONDA'],
  'CNPI': ['ETA PIRAMBU', 'ETA STO AMARO BROTAS', 'UD AGUILHADAS', 'UD ALAGAMAR', 'UD BADAJÓS', 'UD FORGES', 'UD MUNDO NOVO', 'UD JAPARATUBA (PRATA)', 'UD SIBALDI', 'UD TUBARÃO', 'UD CAMARÁ'],
  'CNGL': ['ETA ALTO SERTÃO (EE1)', 'UD ILHA DO OURO', 'ETA ASS. CAJUEIRO', 'ETA BONSUCESSO', 'ETA BRANDÃO/ESCURIAL', 'ETA CAJUEIRO', 'ETA CANINDÉ SF', 'ETA CURRALINHO 1 (VELHA)', 'ETA CURRALINHO 2 (NOVA)', 'ETA GARARU', 'ETA GENIPATUBA/CABACEIRO', 'ETA JACARÉ-CURITUBA', 'ETA LAGOA PRIMEIRA', 'ETA NITERÓI/MUCAMBO', 'ETA SEMIÁRIDO (EE1A)'],
  'CNPR': ['ETA BORDA MATA - CANHOBA', 'ETA SERTANEJA (A200)', 'ETA PROPRIÁ', 'ETA SANTA CRUZ', 'ETA MALHADA DOS BOIS', 'UD CÁGADOS', 'UD CURRALINHO', 'UD MURIBECA', 'UD POÇO DOS BOIS', 'UD SÃO FRANCISCO', 'UD TATU'],
  'CNNE': ['UD SANTANA SF', 'UD POXIM', 'UD P. MANGUES', 'UD PACATUBA', 'UD EST. DO RAPOUSO', 'UD ESPINHEIRO', 'UD ÁGUA VERMELHA', 'ETA SERRÃO/JENIPAPO', 'ETA SAÚDE', 'ETA SARAMEM', 'ETA PINDOBA', 'ETA NEÓPOLIS', 'ETA JAPOATÃ', 'UD LADEIRINHAS - P1', 'UD LADEIRINHAS - P2', 'ETA ILHA DAS FLORES', 'ETA BREJO GRANDE', 'ETA BREJÃO DOS NEGROS', 'ETA ALTO STO ANTÔNIO']
};

function relIndexarMapa(mapa) {
  var idx = {};
  for (var chave in mapa) {
    if (!Object.prototype.hasOwnProperty.call(mapa, chave)) continue;
    var lista = mapa[chave] || [];
    for (var i = 0; i < lista.length; i++) {
      idx[relNorm(lista[i])] = chave;
    }
  }
  return idx;
}

var REL_IDX_GERENCIA = relIndexarMapa(REL_UNIDADES_GERENCIA);
var REL_IDX_COORDENACAO = relIndexarMapa(REL_UNIDADES_COORDENACAO);

function relMapearUnidade(unidade) {
  var chave = relNorm(unidade);
  if (!chave) return { gerencia: 'OUTRAS REGIONAIS', coordenacao: '-' };
  return {
    gerencia: REL_IDX_GERENCIA[chave] || 'OUTRAS REGIONAIS',
    coordenacao: REL_IDX_COORDENACAO[chave] || '-'
  };
}

function relResponsabilidade(tipoServico, tipoContato) {
  var s = relNorm(tipoServico);
  if (s === 'desabastecimento/instabilidade de energia eletrica (concessionaria)' || s === 'furto de cabos e equipamentos') return 'Terceiros';
  if (s === 'captacao seca ou com baixo nivel (manancial)' || s === 'qualidade do manancial') return 'Manancial';
  var c = relNorm(tipoContato);
  if (c === 'cliente' || c === 'igua') return 'Iguá';
  if (c === 'operador' || c === 'deso') return 'Deso';
  return '';
}

function relDuvida(valor) {
  return relChave(valor).indexOf('duvida/informacao') >= 0;
}

function relContemAlgum(texto, lista) {
  var n = relNorm(texto);
  for (var i = 0; i < lista.length; i++) {
    if (n.indexOf(lista[i]) >= 0) return true;
  }
  return false;
}

/* =====================================================================
 * 3. ACESSO À API DO CHATWOOT
 * ===================================================================== */

var REL_CONFIG_EXEC = null;

function relConfig_() {
  if (!REL_CONFIG_EXEC) REL_CONFIG_EXEC = config();
  return REL_CONFIG_EXEC;
}

function relUrlApi(caminho) {
  var c = relConfig_();
  return String(c.CHATWOOT_URL).replace(/\/+$/, '') + '/api/v1/accounts/' + c.ACCOUNT_ID + caminho;
}

function relHeadersApi() {
  var c = relConfig_();
  return {
    'api_access_token': String(c.API_TOKEN),
    'Content-Type': 'application/json'
  };
}

function relReqParams(caminho, metodo, corpo) {
  var params = {
    method: metodo || 'get',
    headers: relHeadersApi(),
    muteHttpExceptions: true
  };
  if (corpo) params.payload = JSON.stringify(corpo);
  return { url: relUrlApi(caminho), params: params };
}

function relReq(caminho, metodo, corpo) {
  var req = relReqParams(caminho, metodo, corpo);
  var resp = UrlFetchApp.fetch(req.url, req.params);
  var code = resp.getResponseCode();
  var texto = resp.getContentText();
  if (code < 200 || code >= 300) {
    throw new Error('Chatwoot respondeu HTTP ' + code + (texto ? ': ' + texto.slice(0, 180) : ''));
  }
  return texto ? JSON.parse(texto) : {};
}

function relDados(resp) {
  if (resp && resp.data) return resp.data;
  return resp || {};
}

function relLista(resp) {
  var d = resp;
  if (d && typeof d.getContentText === 'function') {
    try { d = JSON.parse(d.getContentText()) || {}; } catch (e) { d = {}; }
  }
  d = relDados(d);
  if (d && d.payload) return d.payload;
  if (d && d.data && d.data.payload) return d.data.payload;
  if (resp && resp.payload) return resp.payload;
  return [];
}

function relFetchAll(requisicoes) {
  if (!requisicoes.length) return [];
  var objetos = requisicoes.map(function (r) {
    return {
      url: r.url,
      method: r.params.method,
      headers: r.params.headers,
      payload: r.params.payload,
      muteHttpExceptions: true
    };
  });
  try {
    return UrlFetchApp.fetchAll(objetos);
  } catch (e) {
    var saidaFallback = [];
    for (var fi = 0; fi < objetos.length; fi++) {
      if (relPrazoEstourado(REL_RESERVA_MS + 20000)) { saidaFallback.push(null); continue; }
      try { saidaFallback.push(UrlFetchApp.fetch(objetos[fi].url, objetos[fi])); }
      catch (e2) { saidaFallback.push(null); }
    }
    return saidaFallback;
  }
}

/* Busca páginas do /filter ou /conversations em lotes paralelos.
 * A API devolve 25 conversas por página, ordenadas pela última atividade
 * (mais recente primeiro). Paramos quando a página termina antes do
 * limite inferior informado. */
function relBuscarConjunto(opcoes) {
  opcoes = opcoes || {};
  if (typeof cisuObjetosPublicados_ === 'function') {
    var snapshot = cisuObjetosPublicados_('conversa');
    var registrosSnapshot = snapshot.map(function (linha) { return linha.dados; }).filter(function (c) { return c && c.id != null; });
    return { itens: registrosSnapshot, paginas: Math.ceil(registrosSnapshot.length / 25), truncado: false };
  }
  var inicioExec = Date.now();
  var dataFim = relDataISO(opcoes.dataFim || '');
  var limiteMs = Number(opcoes.limiteMs || 0);
  var maxPaginas = Math.max(1, Number(opcoes.maxPaginas || REL_MAX_PAGINAS));
  var filtro = null;
  if (relPrazoRestanteMs() <= 15000) return { itens: [], paginas: 0, truncado: true };
  var guardaMs = Math.max(15000, Math.min(Number(opcoes.guardaMs || REL_GUARDA_MS), relPrazoRestanteMs() - REL_RESERVA_MS - 15000));

  if (dataFim) {
    filtro = {
      payload: [{
        attribute_key: 'created_at',
        filter_operator: 'is_less_than',
        values: [relAddDias(dataFim, 1)],
        query_operator: null
      }],
      timezone: 'America/Sao_Paulo'
    };
  }

  var porId = {};
  var ordem = [];
  var paginas = 0;
  var truncado = false;
  var pagina = 1;

  while (pagina <= maxPaginas) {
    var lote = [];
    for (var i = 0; i < REL_LOTE_PAGINAS && (pagina + i) <= maxPaginas; i++) lote.push(pagina + i);

    var requisicoes = lote.map(function (n) {
      var caminho = filtro
        ? '/conversations/filter?page=' + n
        : '/conversations?status=all&page=' + n;
      return relReqParams(caminho, filtro ? 'post' : 'get', filtro);
    });

    var respostas = relFetchAll(requisicoes);
    var parar = false;
    var tamanhoPagina = 0;

    if (pagina === 1) {
      var primeiraResp = respostas && respostas[0];
      var okPrimeira = primeiraResp && primeiraResp.getResponseCode && primeiraResp.getResponseCode() === 200;
      if (!okPrimeira) {
        var statusTxt = 'sem resposta';
        var detalhe = '';
        try {
          statusTxt = String(primeiraResp.getResponseCode());
          detalhe = String(primeiraResp.getContentText() || '').slice(0, 180);
        } catch (e0) {}
        throw new Error('Falha ao consultar o Chatwoot (HTTP ' + statusTxt + '). Verifique a conexão/VPN e o token da API.' + (detalhe ? ' Detalhe: ' + detalhe : ''));
      }
    }

    for (var j = 0; j < respostas.length; j++) {
      var resp = respostas[j];
      paginas++;
      var lista = [];
      if (resp && resp.getResponseCode && resp.getResponseCode() === 200) {
        try { lista = relLista(JSON.parse(resp.getContentText())); } catch (e) { lista = []; }
      } else {
        truncado = true;
      }

      if (!lista.length) {
        var codigoErro = (resp && resp.getResponseCode) ? resp.getResponseCode() : 0;
        if (codigoErro === 401 || codigoErro === 403) { parar = true; break; }
        if (codigoErro && codigoErro !== 200) { continue; }
        parar = true; break;
      }

      for (var k = 0; k < lista.length; k++) {
        var c = lista[k];
        if (!c || c.id === undefined || c.id === null) continue;
        if (!porId[c.id]) {
          porId[c.id] = c;
          ordem.push(c.id);
        }
      }

      if (!tamanhoPagina) tamanhoPagina = lista.length;

      var ultima = lista[lista.length - 1];
      if (lista.length < (tamanhoPagina || 25)) parar = true;
      if (limiteMs && ultima && Number(ultima.last_activity_at) * 1000 < limiteMs) parar = true;
      if (Date.now() - inicioExec > guardaMs) { truncado = true; parar = true; }
      if (parar) break;
    }

    if (parar) break;
    pagina += REL_LOTE_PAGINAS;
    if (Date.now() - inicioExec > guardaMs) { truncado = true; break; }
  }
  if (pagina > maxPaginas) truncado = true;

  var itens = [];
  for (var x = 0; x < ordem.length; x++) itens.push(porId[ordem[x]]);
  return { itens: itens, paginas: paginas, truncado: truncado };
}

/* Conversas da carga publicada, usadas pelo relatório diário do plantão.
 * A base publicada guarda todos os chamados da última carga, inclusive os
 * antigos que ficariam fora do teto de páginas das buscas diretas no Chatwoot.
 * Devolve null quando a base não está disponível (sem configuração, sem
 * publicação ou falha de leitura): o relatório então usa as buscas diretas.
 * cargaEpoch é o instante da publicação, em ms; o relatório pede ao Chatwoot
 * apenas o que mudou depois dele (delta). */
function cisuConversasDiario_() {
  if (typeof cisuObjetosPublicados_ !== 'function') return null;
  if (typeof padraoConfigurado_ === 'function' && !padraoConfigurado_()) return null;
  try {
    var publicacao = cisuCargaPublicada_();
    var cargaEpoch = Date.parse(publicacao && publicacao.concluida_em);
    if (!isFinite(cargaEpoch)) return null;
    var conversas = [];
    cisuObjetosPublicados_('conversa').forEach(function (linha) {
      var conversa = linha && linha.dados;
      if (conversa && conversa.id != null) conversas.push(conversa);
    });
    return { cargaEpoch: cargaEpoch, conversas: conversas };
  } catch (err) {
    console.warn('Relatório diário sem a base publicada: ' + (err && err.message ? err.message : err));
    return null;
  }
}

/* =====================================================================
 * 4. PRIMEIRA MENSAGEM (TÍTULO / RESUMO / USUÁRIO / EMPRESA / UNIDADE)
 * ===================================================================== */

function relExtrairContent(content) {
  var txt = String(content || '');
  var titulo = txt.match(/Titulo\s*:\s*_?([^\r\n_]+)_?/i);
  var usuario = txt.match(/Usuario\s*:\s*_?([^\r\n_]+)_?/i);
  var empresa = txt.match(/Empresa\s*:\s*_?([^\r\n_]+)_?/i);
  var unidade = txt.match(/Unidade\s*:\s*_?([^\r\n_]+)_?/i);

  var corpo = txt.replace(/^\s*(?:>[^\r\n]*(?:\r?\n|$))+/g, '').trim();
  var resumo = corpo ? corpo.split(/\r?\n/)[0].trim() : '';

  if (!resumo) {
    var m = txt.match(/Unidade\s*:[^\r\n]*\r?\n\s*\r?\n?([^\r\n]+)/i);
    if (m) resumo = m[1].trim();
  }

  return {
    titulo: relTexto(titulo ? titulo[1] : ''),
    usuario: relTexto(usuario ? usuario[1] : ''),
    empresa: relTexto(empresa ? empresa[1] : ''),
    unidade: relTexto(unidade ? unidade[1] : ''),
    resumo: relTexto(resumo)
  };
}

function relExtrairMensagem(mensagens) {
  var lista = (mensagens || []).slice().sort(function (a, b) {
    return Number(a.id) - Number(b.id);
  });

  var comTitulo = null;
  var comUnidade = null;
  for (var i = 0; i < lista.length; i++) {
    var txt = String(lista[i].content || '');
    if (!comTitulo && /(^|\n)\s*>\s*Titulo\s*:/i.test(txt)) comTitulo = lista[i];
    if (!comUnidade && /(^|\n)\s*>\s*Unidade\s*:/i.test(txt)) comUnidade = lista[i];
    if (comTitulo && comUnidade) break;
  }

  var alvo = comTitulo || comUnidade;
  var info = alvo
    ? relExtrairContent(alvo.content)
    : { titulo: '', usuario: '', empresa: '', unidade: '', resumo: '' };

  if (!info.resumo && comUnidade && comUnidade !== alvo) {
    var aux = relExtrairContent(comUnidade.content);
    info.resumo = aux.resumo;
    if (!info.usuario) info.usuario = aux.usuario;
    if (!info.empresa) info.empresa = aux.empresa;
    if (!info.unidade) info.unidade = aux.unidade;
  }
  return info;
}

/* Busca as mensagens de várias conversas em lotes paralelos.
 * A API devolve a página mais recente (até 20). Se a conversa tiver mais
 * mensagens, voltamos com ?before=<id> para localizar o cabeçalho real.
 * O resultado fica em cache por 6 horas. */
function relBuscarMensagensLote(ids) {
  if (typeof cisuMensagensPublicadas_ === 'function') {
    var mensagensSupabase = cisuMensagensPublicadas_(ids);
    var mapaSupabase = {};
    (ids || []).forEach(function (id) {
      mapaSupabase[String(id)] = relExtrairMensagem(mensagensSupabase[String(id)] || []);
    });
    return { mapa: mapaSupabase, falhas: 0 };
  }
  var cache = CacheService.getScriptCache();
  var mapa = {};
  var faltam = [];
  var chaves = (ids || []).map(function (id) { return 'relmsg_' + id; });

  for (var i = 0; i < chaves.length; i += 100) {
    var parte = chaves.slice(i, i + 100);
    var achados = {};
    try { achados = cache.getAll(parte) || {}; } catch (e) { achados = {}; }
    for (var k in achados) {
      if (!Object.prototype.hasOwnProperty.call(achados, k)) continue;
      try { mapa[k.replace('relmsg_', '')] = JSON.parse(achados[k]); } catch (e2) {}
    }
  }

  (ids || []).forEach(function (id) {
    if (!mapa[String(id)]) faltam.push(String(id));
  });
  if (!faltam.length) return { mapa: mapa, falhas: 0 };

  var estado = {};
  faltam.forEach(function (id) {
    estado[id] = { msgs: [], before: null, paginas: 0, terminou: false, falhou: false };
  });

  var inicioExec = Date.now();
  var rodada = 0;
  var ativos = faltam.slice();
  var falhas = 0;

  if (relPrazoEstourado(REL_RESERVA_MS + 30000)) {
    for (var fx = 0; fx < faltam.length; fx++) {
      mapa[faltam[fx]] = { titulo: '', usuario: '', empresa: '', unidade: '', resumo: '' };
    }
    return { mapa: mapa, falhas: faltam.length };
  }

  while (ativos.length && rodada < 12 && !relPrazoEstourado(REL_RESERVA_MS + 10000)) {
    var proximos = [];
    for (var p = 0; p < ativos.length; p += REL_LOTE_MENSAGENS) {
      var lote = ativos.slice(p, p + REL_LOTE_MENSAGENS);
      var requisicoes = lote.map(function (id) {
        var est = estado[id];
        var caminho = '/conversations/' + id + '/messages' + (est.before ? '?before=' + est.before : '');
        return relReqParams(caminho);
      });

      var respostas = relFetchAll(requisicoes);
      for (var r = 0; r < lote.length; r++) {
        var idAtual = lote[r];
        var estAtual = estado[idAtual];
        var resp = respostas[r];
        if (!resp || resp.getResponseCode() !== 200) { estAtual.terminou = true; estAtual.falhou = true; continue; }

        var arr = [];
        try { arr = relLista(JSON.parse(resp.getContentText())); } catch (e3) { arr = []; }
        if (!arr.length) { estAtual.terminou = true; continue; }

        estAtual.msgs = estAtual.msgs.concat(arr);
        estAtual.paginas++;
        var menor = arr[0].id;
        if (estAtual.paginas >= 4 && arr.length >= 20) estAtual.truncou = true;
        if (arr.length < 20 || estAtual.paginas >= 4 || !menor) estAtual.terminou = true;
        else estAtual.before = menor;
        if (!estAtual.terminou) proximos.push(idAtual);
      }

      if (Date.now() - inicioExec > REL_GUARDA_MS || relPrazoEstourado(REL_RESERVA_MS + 10000)) break;
    }
    ativos = proximos;
    rodada++;
    if (Date.now() - inicioExec > REL_GUARDA_MS || relPrazoEstourado(REL_RESERVA_MS + 10000)) break;
  }

  var paraCache = {};
  for (var id2 in estado) {
    if (!Object.prototype.hasOwnProperty.call(estado, id2)) continue;
    var info = relExtrairMensagem(estado[id2].msgs);
    mapa[id2] = info;
    if (estado[id2].falhou || estado[id2].truncou || !estado[id2].terminou) { falhas++; continue; }
    var valor = JSON.stringify(info);
    if (valor.length < 9000) paraCache['relmsg_' + id2] = valor;
  }
  try {
    if (Object.keys(paraCache).length) cache.putAll(paraCache, REL_CACHE_MSG);
  } catch (e4) {}
  return { mapa: mapa, falhas: falhas };
}

/* =====================================================================
 * 5. REGISTRO PADRONIZADO (EQUIVALE AO "dados_base" DO SQL)
 * ===================================================================== */

function relStatusChamado(valor) {
  var s = relNorm(valor);
  if (s === 'open' || s === 'aberto' || s === '0') return 'Aberto';
  if (s === 'resolved' || s === 'resolvido' || s === '1') return 'Resolvido';
  if (s === 'pending' || s === 'pendente' || s === '2') return 'Pendente';
  if (s === 'snoozed' || s === '3') return 'Snoozed';
  return relTexto(valor);
}

function relProgramada(valor) {
  var s = relTexto(valor);
  if (relNorm(s) === 'nao') return 'Não';
  return s;
}

function relRegistro(c, infoMensagem) {
  var a = (c && c.custom_attributes) || {};
  var aa = (c && c.additional_attributes) || {};
  var info = infoMensagem || {};

  var unidade = relTexto(a.unidade_operacional);
  var map = relMapearUnidade(unidade);
  var dataInicio = relDataISO(a.data_ocorrencia);
  var dataConclusao = relDataISO(a.data_conclusao);
  var horaInicio = relHora(a.hora_ocorrencia);
  var horaConclusao = relHora(a.hora_conclusao);
  var duracaoSeg = relDurSeg(dataInicio, horaInicio, dataConclusao, horaConclusao);
  var pctBruto = a.percentual_reducao;
  var pctVazio = (pctBruto === null || pctBruto === undefined || relTexto(pctBruto) === '');
  var canceladoSim = relSim(a.cancelado);

  return {
    id: c.id,
    protocolo: '#' + c.id,
    status: relStatusChamado(c.status),
    status_api: relTexto(c.status),
    cancelado: relTexto(a.cancelado) || 'Não',
    programada: relProgramada(a.ocorrencia_programada),
    tipo_contato: relTexto(a.tipo_contato),
    tipo_ocorrencia: relTexto(a.tipo_ocorrencia),
    percentual_reducao: pctVazio ? '' : relTexto(pctBruto).replace(',', '.'),
    percentual_num: pctVazio ? 0 : relNumero(pctBruto),
    percentual_vazio: pctVazio,
    titulo: relTexto(info.titulo) || relTexto(aa.titulo) || '--- Sem Titulo Informado ---',
    resumo: relTexto(info.resumo) || '--- Sem descrição relatada ---',
    gerencia: map.gerencia,
    coordenacao: map.coordenacao,
    unidade: unidade,
    tipo_servico: relTexto(a.tipo_servico),
    data_inicio: dataInicio,
    data_ocorrencia: dataInicio,
    hora_inicio: horaInicio,
    data_retorno: relDataISO(a.data_retorno),
    hora_retorno: relHora(a.hora_retorno),
    data_conclusao: dataConclusao,
    hora_conclusao: horaConclusao,
    duracao_seg: duracaoSeg,
    duracao: (canceladoSim && duracaoSeg === 0) ? 'Cancelado' : relFmtDur(duracaoSeg),
    responsabilidade: relResponsabilidade(a.tipo_servico, a.tipo_contato),
    concessionaria: relTexto(a.concessionaria_energia || a.concessionaria_de_energia),
    protocolo_energia: relTexto(a.protocolo_energia),
    cisu_abertura: relTexto(a.cisu_abertura),
    cisu_fechamento: relTexto(a.cisu_fechamento),
    criado_em: relEpochFmt(c.created_at),
    criado_ts: Number(c.created_at) || 0,
    informacoes_adicionais: relTexto(a.informacoes_adicionais || a.informaes_adicionais),
    usuario: relTexto(info.usuario),
    empresa: relTexto(info.empresa),
    unidade_msg: relTexto(info.unidade),
    labels: (c.labels || []).join(', '),
    inbox_id: c.inbox_id
  };
}

function relRegistros(itens, opcoes) {
  opcoes = opcoes || {};
  var regs = [];
  for (var i = 0; i < (itens || []).length; i++) {
    var r = relRegistro(itens[i], null);
    if (!opcoes.filtro || opcoes.filtro(r)) regs.push(r);
  }

  var parcial = false;
  if (opcoes.mensagens && regs.length) {
    var limite = Math.min(regs.length, REL_MAX_MENSAGENS);
    if (regs.length > limite) parcial = true;
    if (relPrazoEstourado(REL_RESERVA_MS + 20000)) { parcial = true; limite = 0; }
    var ids = limite ? regs.slice(0, limite).map(function (r) { return r.id; }) : [];
    var loteMsg = ids.length ? relBuscarMensagensLote(ids) : { mapa: {}, falhas: 0 };
    var mapa = loteMsg.mapa;
    if (loteMsg.falhas) parcial = true;
    for (var j = 0; j < limite; j++) {
      var info = mapa[String(regs[j].id)];
      if (!info) continue;
      if (info.titulo) regs[j].titulo = info.titulo;
      if (info.resumo) regs[j].resumo = info.resumo;
      regs[j].usuario = info.usuario || '';
      regs[j].empresa = info.empresa || '';
      regs[j].unidade_msg = info.unidade || '';
    }
  }
  return { regs: regs, mensagensParciais: parcial };
}

/* =====================================================================
 * 6. COLUNAS E CATÁLOGO
 * ===================================================================== */

var REL_COLS_PADRAO = [
  { campo: 'protocolo', rotulo: 'Protocolo/Chamado', tipo: 'texto', grupo: 'Chamado' },
  { campo: 'status', rotulo: 'Status Chamado', tipo: 'texto', grupo: 'Chamado' },
  { campo: 'cancelado', rotulo: 'Cancelado', tipo: 'texto', grupo: 'Chamado' },
  { campo: 'programada', rotulo: 'Ocorrência Programada', tipo: 'texto', grupo: 'Chamado' },
  { campo: 'tipo_contato', rotulo: 'Aberto por', tipo: 'texto', grupo: 'Chamado' },
  { campo: 'tipo_ocorrencia', rotulo: 'Tipo de Ocorrência', tipo: 'texto', grupo: 'Chamado' },
  { campo: 'percentual_reducao', rotulo: 'Percentual de redução', tipo: 'texto', grupo: 'Chamado' },
  { campo: 'titulo', rotulo: 'Titulo', tipo: 'texto', grupo: 'Chamado' },
  { campo: 'resumo', rotulo: 'Resumo da Ocorrência', tipo: 'texto', grupo: 'Chamado' },
  { campo: 'gerencia', rotulo: 'Gerência', tipo: 'texto', grupo: 'Local' },
  { campo: 'coordenacao', rotulo: 'Coordenação', tipo: 'texto', grupo: 'Local' },
  { campo: 'unidade', rotulo: 'Unidade Operacional', tipo: 'texto', grupo: 'Local' },
  { campo: 'tipo_servico', rotulo: 'Tipo Serviço', tipo: 'texto', grupo: 'Chamado' },
  { campo: 'data_inicio', rotulo: 'Data de Início', tipo: 'data', grupo: 'Datas' },
  { campo: 'hora_inicio', rotulo: 'Hora de início', tipo: 'hora', grupo: 'Datas' },
  { campo: 'data_retorno', rotulo: 'Data prevista de retorno', tipo: 'data', grupo: 'Datas' },
  { campo: 'hora_retorno', rotulo: 'Hora prevista de retorno', tipo: 'hora', grupo: 'Datas' },
  { campo: 'data_conclusao', rotulo: 'Data de finalização', tipo: 'data', grupo: 'Datas' },
  { campo: 'hora_conclusao', rotulo: 'Hora de finalização', tipo: 'hora', grupo: 'Datas' },
  { campo: 'duracao', rotulo: 'Duração', tipo: 'duracao', grupo: 'Datas' },
  { campo: 'responsabilidade', rotulo: 'Responsabilidade', tipo: 'texto', grupo: 'Chamado' },
  { campo: 'concessionaria', rotulo: 'Concessionária de Energia', tipo: 'texto', grupo: 'Energia' },
  { campo: 'protocolo_energia', rotulo: 'Protocolo de serviço de Energia', tipo: 'texto', grupo: 'Energia' },
  { campo: 'cisu_abertura', rotulo: 'CISU de Abertura', tipo: 'texto', grupo: 'CISU' },
  { campo: 'cisu_fechamento', rotulo: 'CISU de Fechamento', tipo: 'texto', grupo: 'CISU' },
  { campo: 'pe_afetado', rotulo: 'Pontos de Entrega Afetados', tipo: 'texto', grupo: 'CISU' },
  { campo: 'criado_em', rotulo: 'Criado em', tipo: 'texto', grupo: 'Registro' },
  { campo: 'informacoes_adicionais', rotulo: 'Informações Adicionais', tipo: 'texto', grupo: 'Registro' }
];

var REL_COLS_AGRESE = [
  { campo: 'protocolo', rotulo: 'Protocolo/Chamado', tipo: 'texto' },
  { campo: 'programada', rotulo: 'Ocorrência Programada', tipo: 'texto' },
  { campo: 'tipo_ocorrencia', rotulo: 'Tipo de Ocorrência', tipo: 'texto' },
  { campo: 'percentual_reducao', rotulo: 'Percentual de redução', tipo: 'texto' },
  { campo: 'titulo', rotulo: 'Titulo', tipo: 'texto' },
  { campo: 'resumo', rotulo: 'Resumo da Ocorrência', tipo: 'texto' },
  { campo: 'gerencia', rotulo: 'Gerência', tipo: 'texto' },
  { campo: 'coordenacao', rotulo: 'Coordenação', tipo: 'texto' },
  { campo: 'unidade', rotulo: 'Unidade Operacional', tipo: 'texto' },
  { campo: 'tipo_servico', rotulo: 'Tipo Serviço', tipo: 'texto' },
  { campo: 'data_inicio', rotulo: 'Data de Início', tipo: 'data' },
  { campo: 'hora_inicio', rotulo: 'Hora de início', tipo: 'hora' },
  { campo: 'data_retorno', rotulo: 'Data prevista de retorno', tipo: 'data' },
  { campo: 'hora_retorno', rotulo: 'Hora prevista de retorno', tipo: 'hora' },
  { campo: 'data_conclusao', rotulo: 'Data de finalização', tipo: 'data' },
  { campo: 'hora_conclusao', rotulo: 'Hora de finalização', tipo: 'hora' },
  { campo: 'duracao', rotulo: 'Duração', tipo: 'duracao' },
  { campo: 'responsabilidade', rotulo: 'Responsabilidade', tipo: 'texto' },
  { campo: 'concessionaria', rotulo: 'Concessionária de Energia', tipo: 'texto' },
  { campo: 'protocolo_energia', rotulo: 'Protocolo de serviço de Energia', tipo: 'texto' },
  { campo: 'cisu_abertura', rotulo: 'CISU de Abertura', tipo: 'texto' },
  { campo: 'cisu_fechamento', rotulo: 'CISU de Fechamento', tipo: 'texto' },
  { campo: 'criado_em', rotulo: 'Criado em', tipo: 'texto' },
  { campo: 'informacoes_adicionais', rotulo: 'Informações Adicionais', tipo: 'texto' }
];

var REL_CAMPOS_BUILDER = REL_COLS_PADRAO.concat([
  { campo: 'data_ocorrencia', rotulo: 'Data da Ocorrência', tipo: 'data', grupo: 'Datas' },
  { campo: 'duracao_seg', rotulo: 'Duração (segundos)', tipo: 'numero', grupo: 'Datas' },
  { campo: 'percentual_num', rotulo: 'Percentual de redução (número)', tipo: 'numero', grupo: 'Chamado' }
]);

var REL_OPERADORES = [
  { id: 'contem', rotulo: 'contém', tipos: ['texto'] },
  { id: 'nao_contem', rotulo: 'não contém', tipos: ['texto'] },
  { id: 'igual', rotulo: 'igual a', tipos: ['texto', 'numero', 'data'] },
  { id: 'diferente', rotulo: 'diferente de', tipos: ['texto', 'numero', 'data'] },
  { id: 'comeca', rotulo: 'começa com', tipos: ['texto'] },
  { id: 'termina', rotulo: 'termina com', tipos: ['texto'] },
  { id: 'vazio', rotulo: 'está vazio', tipos: ['texto', 'numero', 'data', 'hora'] },
  { id: 'nao_vazio', rotulo: 'não está vazio', tipos: ['texto', 'numero', 'data', 'hora'] },
  { id: 'maior', rotulo: 'maior que', tipos: ['numero', 'data', 'hora'] },
  { id: 'menor', rotulo: 'menor que', tipos: ['numero', 'data', 'hora'] },
  { id: 'maior_igual', rotulo: 'maior ou igual a', tipos: ['numero', 'data', 'hora'] },
  { id: 'menor_igual', rotulo: 'menor ou igual a', tipos: ['numero', 'data', 'hora'] },
  { id: 'entre', rotulo: 'entre', tipos: ['numero', 'data', 'hora'] },
  { id: 'em', rotulo: 'está em (separe por vírgula)', tipos: ['texto'] }
];

var REL_FUNCOES = [
  { id: 'count', rotulo: 'Quantidade' },
  { id: 'distintos', rotulo: 'Valores distintos' },
  { id: 'sum', rotulo: 'Soma' },
  { id: 'avg', rotulo: 'Média' },
  { id: 'sum_horas', rotulo: 'Soma de duração (horas)' },
  { id: 'media_horas', rotulo: 'Média de duração (horas)' },
  { id: 'min', rotulo: 'Mínimo' },
  { id: 'max', rotulo: 'Máximo' }
];

function relCatalogoMapa() {
  return {
    auditoria: {
      id: 'auditoria',
      nome: 'Consulta Análise Auditoria',
      grupo: 'Auditoria',
      descricao: 'Inconformidades por chamado: itens 3, 4, 7, 8, 10/17 e 24 da consulta do banco + verificações complementares (CISU Fechamento, datas/horas, "Selecione", protocolo "Não Informado/a" e duplicidades). Usa a data de criação do chamado.',
      requerPeriodo: true,
      campoData: 'data_criacao'
    },
    padrao: {
      id: 'padrao',
      nome: 'Consulta Padrão Banco de Dados para Análise',
      grupo: 'Base de dados',
      descricao: 'Chamados cuja data de início e cuja data de conclusão estejam ambas dentro do período selecionado, com as ' + REL_COLS_PADRAO.length + ' colunas da consulta padrão do banco.',
      requerPeriodo: true,
      campoData: 'data_conclusao'
    },
    dmp: {
      id: 'dmp',
      nome: 'Consulta DMP',
      grupo: 'Indicadores',
      descricao: 'Duração média ponderada dos chamados da DESO. QD002 = chamados acima de 4h; QD003 = soma das horas acima de 6h; DMP = QD003/QD002.',
      requerPeriodo: true,
      campoData: 'data_conclusao'
    },
    dmp_igua: {
      id: 'dmp_igua',
      nome: 'Consulta DMP- Iguá',
      grupo: 'Indicadores',
      descricao: 'Mesmo cálculo do DMP, considerando os chamados abertos por Cliente/Iguá.',
      requerPeriodo: true,
      campoData: 'data_conclusao'
    },
    desabastecimento: {
      id: 'desabastecimento',
      nome: 'Desabastecimento de energia',
      grupo: 'Operação',
      descricao: 'Chamados de desabastecimento/instabilidade de energia elétrica por concessionária, sem dúvidas e sem cancelados.',
      requerPeriodo: true,
      campoData: 'data_inicio'
    },
    manancial: {
      id: 'manancial',
      nome: 'Manancial',
      grupo: 'Operação',
      descricao: 'Chamados com responsabilidade Manancial, com resumo por gerência e detalhamento.',
      requerPeriodo: true,
      campoData: 'data_inicio'
    },
    agrese_resumo: {
      id: 'agrese_resumo',
      nome: 'Relatório AGRESE com Resumo',
      grupo: 'AGRESE',
      descricao: 'Paradas ou reduções de vazão (a partir de 10% ou sem percentual informado), com duração mínima de 3h (programadas) ou 12h (não programadas), com painel de quantidades e horas por responsabilidade e programação.',
      requerPeriodo: true,
      campoData: 'data_conclusao',
      criterioPeriodo: true
    },
    dossie: {
      id: 'dossie',
      nome: 'Consulta Conversas',
      grupo: 'Chamado',
      descricao: 'Ficha completa de um chamado com o histórico de mensagens e o tempo de resposta entre elas.',
      requerPeriodo: false,
      campoData: ''
    },
    contatos: {
      id: 'contatos',
      nome: 'Consulta Cadastro Usuários',
      grupo: 'Cadastro',
      descricao: 'Contatos cadastrados no Chatwoot com e-mail, empresa, tipo de contato e notas.',
      requerPeriodo: false,
      campoData: ''
    },
    dmp_evolucao: {
      id: 'dmp_evolucao',
      nome: 'DMP Evolução',
      grupo: 'Indicadores',
      descricao: 'Evolução mensal do DMP (QD003/QD002) por regional, lida da última carga publicada no Supabase.',
      requerPeriodo: true,
      campoData: 'data_conclusao'
    }
  };
}

function relOk(obj) {
  var saida = obj || {};
  saida.encontrado = true;
  return saida;
}

function relErro(err) {
  return {
    encontrado: false,
    erro: (err && err.message) ? err.message : String(err)
  };
}

/* =====================================================================
 * 7. FILTROS, PROJEÇÃO E AGRUPAMENTO DO CONSTRUTOR
 * ===================================================================== */

function relValorNumerico(valor) {
  if (typeof valor === 'number') return valor;
  var s = relTexto(valor);
  if (!s) return NaN;
  if (/^-?\d+(?:[.,]\d+)?$/.test(s)) return relNumero(s);
  return NaN;
}

function relTestarFiltro(alvo, operador, valor, valor2) {
  var op = operador || 'contem';
  var aTexto = relTexto(alvo);
  var aNorm = relNorm(alvo);
  var vNorm = relNorm(valor);

  if (op === 'vazio') return aTexto === '';
  if (op === 'nao_vazio') return aTexto !== '';
  if (op === 'contem') return aNorm.indexOf(vNorm) >= 0;
  if (op === 'nao_contem') return aNorm.indexOf(vNorm) < 0;
  if (op === 'comeca') return aNorm.indexOf(vNorm) === 0;
  if (op === 'termina') return aNorm.slice(-vNorm.length) === vNorm;
  if (op === 'em') {
    // Se o valor tiver "|", é ele o separador (permite nomes com vírgula, como "Melhoria do sistema - Eletromecânica, Elétrica e Automação").
    var textoLista = String(valor || '');
    var partes = Array.isArray(valor) ? valor :
      (textoLista.indexOf('|') >= 0 ? textoLista.split('|') : textoLista.split(/[;,]/));
    for (var i = 0; i < partes.length; i++) {
      var parteNorm = relNorm(partes[i]);
      if ((parteNorm !== '' || Array.isArray(valor)) && parteNorm === aNorm) return true;
    }
    return false;
  }

  var aNum = relValorNumerico(alvo);
  var vNum = relValorNumerico(valor);
  var v2Num = relValorNumerico(valor2);
  var numerico = !isNaN(aNum) && !isNaN(vNum) && (relTexto(alvo) !== '' && relTexto(valor) !== '');

  if (op === 'igual') {
    if (numerico) return aNum === vNum;
    return aNorm === vNorm;
  }
  if (op === 'diferente') {
    if (numerico) return aNum !== vNum;
    return aNorm !== vNorm;
  }
  if (op === 'maior') return numerico ? aNum > vNum : aTexto > relTexto(valor);
  if (op === 'menor') return numerico ? aNum < vNum : aTexto < relTexto(valor);
  if (op === 'maior_igual') return numerico ? aNum >= vNum : aTexto >= relTexto(valor);
  if (op === 'menor_igual') return numerico ? aNum <= vNum : aTexto <= relTexto(valor);
  if (op === 'entre') {
    if (numerico && !isNaN(v2Num)) return aNum >= vNum && aNum <= v2Num;
    return aTexto >= relTexto(valor) && aTexto <= relTexto(valor2);
  }
  return true;
}

function relAplicarFiltros(regs, filtros) {
  if (!filtros || !filtros.length) return regs;
  return (regs || []).filter(function (r) {
    for (var i = 0; i < filtros.length; i++) {
      var f = filtros[i] || {};
      if (!f.campo) continue;
      if (!relTestarFiltro(r[f.campo], f.op, f.valor, f.valor2)) return false;
    }
    return true;
  });
}

/* Árvore de filtros do modo SQL: aceita AND, OR, NOT e condições. */
function relAvaliarArvore(reg, no) {
  if (!no) return true;

  if (no.op === 'AND' || no.op === 'OR') {
    var itens = no.itens || [];
    if (!itens.length) return true;
    var i;
    if (no.op === 'AND') {
      for (i = 0; i < itens.length; i++) if (!relAvaliarArvore(reg, itens[i])) return false;
      return true;
    }
    for (i = 0; i < itens.length; i++) if (relAvaliarArvore(reg, itens[i])) return true;
    return false;
  }

  if (no.op === 'NOT') {
    var filhos = no.itens || [];
    return !relAvaliarArvore(reg, filhos[0] || null);
  }

  if (!no.campo) return true;
  return relTestarFiltro(reg[no.campo], no.op, no.valor, no.valor2);
}

function relAplicarFiltrosArvore(regs, arvore) {
  if (!arvore) return regs;
  return (regs || []).filter(function (r) { return relAvaliarArvore(r, arvore); });
}

function relCamposArvore(arvore, destino) {
  destino = destino || [];
  if (!arvore) return destino;
  if (arvore.op === 'AND' || arvore.op === 'OR' || arvore.op === 'NOT') {
    (arvore.itens || []).forEach(function (item) { relCamposArvore(item, destino); });
    return destino;
  }
  if (arvore.campo) destino.push(arvore.campo);
  return destino;
}

function relProjetar(regs, colunas) {
  var cols = colunas || [];
  return (regs || []).map(function (r) {
    var o = {};
    for (var i = 0; i < cols.length; i++) o[cols[i].campo] = r[cols[i].campo];
    return o;
  });
}

function relMetrica(regs, metrica) {
  var funcao = metrica.funcao || 'count';
  var campo = metrica.campo || '';
  var valores = regs.map(function (r) { return r[campo]; });

  if (funcao === 'count') return regs.length;
  if (funcao === 'count_campo') {
    return valores.filter(function (v) { return relTexto(v) !== ''; }).length;
  }
  if (funcao === 'distintos') {
    var vistos = Object.create(null);
    var n = 0;
    valores.forEach(function (v) {
      var k = relNorm(v);
      if (k && !vistos[k]) { vistos[k] = true; n++; }
    });
    return n;
  }
  if (funcao === 'sum_horas' || funcao === 'media_horas') {
    var totalSeg = 0;
    regs.forEach(function (r) {
      if (campo === 'duracao' || campo === 'duracao_seg') totalSeg += Number(r.duracao_seg) || 0;
      else totalSeg += (relNumero(r[campo]) || 0) * 3600;
    });
    var horas = totalSeg / 3600;
    if (funcao === 'sum_horas') return Math.round(horas * 100) / 100;
    return regs.length ? Math.round((horas / regs.length) * 100) / 100 : 0;
  }

  if (funcao === 'min' || funcao === 'max') {
    var preenchidos = regs.filter(function (r) { return relTexto(r[campo]) !== ''; });
    if (!preenchidos.length) return null;
    var chave = campo === 'duracao' ? 'duracao_seg' : campo;
    var extremo = relOrdenar(preenchidos, chave, funcao === 'min' ? 'asc' : 'desc')[0];
    return extremo[campo];
  }
  if (funcao === 'sum') {
    var soma = 0;
    valores.forEach(function (v) { soma += relNumero(v); });
    return Math.round(soma * 100) / 100;
  }
  if (funcao === 'avg') {
    var validos = [];
    valores.forEach(function (v) {
      if (relTexto(v) === '') return;
      var n = relValorNumerico(v);
      if (!isNaN(n)) validos.push(n);
    });
    if (!validos.length) return 0;
    var totalAvg = 0;
    validos.forEach(function (n) { totalAvg += n; });
    return Math.round((totalAvg / validos.length) * 100) / 100;
  }
  return regs.length;
}

function relColunaMetrica(m, i) {
  var info = (m.funcao === 'min' || m.funcao === 'max') && relSqlCampoInfo(m.campo);
  return { campo: 'm' + i, rotulo: m.rotulo || relRotuloFuncao(m), tipo: info ? info.tipo : 'numero' };
}

function relAgrupar(regs, def) {
  var campo = def.agrupar;
  var metricas = def.metricas || [];
  if (!campo && (!metricas.length || (def.tipo !== 'sql' && (def.colunas || []).length))) return null;

  /* Agregação global (sem GROUP BY): uma única linha com as métricas. */
  if (!campo) {
    var colunasGlobal = metricas.map(relColunaMetrica);
    var linhaGlobal = {};
    metricas.forEach(function (m, i) { linhaGlobal['m' + i] = relMetrica(regs || [], m); });
    return { colunas: colunasGlobal, linhas: [linhaGlobal], global: true };
  }

  var mapa = Object.create(null);
  var ordem = [];
  (regs || []).forEach(function (r) {
    var chave = relTexto(r[campo]) || '(vazio)';
    if (!mapa[chave]) { mapa[chave] = []; ordem.push(chave); }
    mapa[chave].push(r);
  });

  var colunas = [{ campo: 'grupo', rotulo: relRotuloCampo(campo), tipo: 'texto' }].concat(metricas.map(relColunaMetrica));

  var linhas = ordem.map(function (chave) {
    var linha = { grupo: chave };
    metricas.forEach(function (m, i) { linha['m' + i] = relMetrica(mapa[chave], m); });
    return linha;
  });

  /* Sem métricas, o GROUP BY funciona como lista de valores distintos. */
  if (!metricas.length) {
    var dirSemMetrica = (def.direcao || 'asc').toLowerCase() === 'desc' ? -1 : 1;
    linhas.sort(function (a, b) { return relNorm(a.grupo) < relNorm(b.grupo) ? -dirSemMetrica : dirSemMetrica; });
    return { colunas: colunas, linhas: linhas };
  }

  var total = { grupo: 'TOTAL' };
  metricas.forEach(function (m, i) { total['m' + i] = relMetrica(regs, m); });
  var ordemCampo = def.ordem || 'grupo';
  var direcao = (def.direcao || 'asc').toLowerCase() === 'desc' ? -1 : 1;
  if (ordemCampo !== 'grupo' && /^m\d+$/.test(ordemCampo)) {
    linhas = relOrdenar(linhas, ordemCampo, def.direcao);
  } else {
    linhas.sort(function (a, b) { return relNorm(a.grupo) < relNorm(b.grupo) ? -direcao : direcao; });
  }
  /* TOTAL sempre no fim. */
  linhas.push(total);

  return { colunas: colunas, linhas: linhas };
}

function relRotuloCampo(campo) {
  for (var i = 0; i < REL_CAMPOS_BUILDER.length; i++) {
    if (REL_CAMPOS_BUILDER[i].campo === campo) return REL_CAMPOS_BUILDER[i].rotulo;
  }
  return campo;
}

function relRotuloFuncao(metrica) {
  for (var i = 0; i < REL_FUNCOES.length; i++) {
    if (REL_FUNCOES[i].id === metrica.funcao) return REL_FUNCOES[i].rotulo + (metrica.campo ? ' (' + relRotuloCampo(metrica.campo) + ')' : '');
  }
  return metrica.funcao || 'Valor';
}

/* =====================================================================
 * 7.1 MODO SQL — SUBCONJUNTO TRADUZIDO PARA A API DO CHATWOOT
 * ---------------------------------------------------------------------
 * Não existe banco SQL nesta aplicação. O texto SQL é lido e convertido
 * para os mesmos filtros/agrupamentos usados pelo construtor visual.
 * Aceita: SELECT, FROM chamados, WHERE (AND/OR/NOT, =, <>, <, <=, >, >=,
 * LIKE, IN, BETWEEN, IS NULL), GROUP BY (um campo), agregações
 * COUNT/SUM/AVG/MIN/MAX, ORDER BY e LIMIT. Sem JOIN, subconsulta ou HAVING.
 * ===================================================================== */

var REL_SQL_PALAVRAS = [
  'SELECT', 'FROM', 'WHERE', 'GROUP', 'BY', 'ORDER', 'ASC', 'DESC', 'LIMIT',
  'AND', 'OR', 'NOT', 'LIKE', 'IN', 'BETWEEN', 'IS', 'NULL', 'AS',
  'COUNT', 'SUM', 'AVG', 'MIN', 'MAX', 'DISTINCT', 'TRUE', 'FALSE'
];

function relSqlCampoInfo(nome) {
  var alvo = relTexto(nome).toLowerCase();
  for (var i = 0; i < REL_CAMPOS_BUILDER.length; i++) {
    if (REL_CAMPOS_BUILDER[i].campo === alvo) return REL_CAMPOS_BUILDER[i];
  }
  return null;
}

function relSqlTokenizar(sql) {
  var s = String(sql || '');
  var tokens = [];
  var i = 0;

  function falha(msg) { throw new Error('SQL inválido: ' + msg); }

  while (i < s.length) {
    var c = s.charAt(i);

    if (/\s/.test(c)) { i++; continue; }

    if (c === '-' && s.charAt(i + 1) === '-') {
      while (i < s.length && s.charAt(i) !== '\n') i++;
      continue;
    }

    if (c === "'" || c === '"') {
      var aspa = c;
      var texto = '';
      i++;
      var fechou = false;
      while (i < s.length) {
        var ch = s.charAt(i);
        if (ch === aspa) {
          if (s.charAt(i + 1) === aspa) { texto += aspa; i += 2; continue; }
          i++;
          fechou = true;
          break;
        }
        texto += ch;
        i++;
      }
      if (!fechou) falha('texto sem aspas de fechamento.');
      tokens.push({ tipo: 'texto', valor: texto });
      continue;
    }

    if (/[0-9]/.test(c)) {
      var num = '';
      while (i < s.length && /[0-9.]/.test(s.charAt(i))) { num += s.charAt(i); i++; }
      tokens.push({ tipo: 'numero', valor: num });
      continue;
    }

    if (/[A-Za-z_\u00C0-\u017F]/.test(c)) {
      var id = '';
      while (i < s.length && /[A-Za-z0-9_\u00C0-\u017F]/.test(s.charAt(i))) { id += s.charAt(i); i++; }
      tokens.push({ tipo: 'id', valor: id });
      continue;
    }

    if ('<>=!'.indexOf(c) !== -1) {
      var op = c;
      i++;
      if (s.charAt(i) === '=') { op += '='; i++; }
      else if (c === '<' && s.charAt(i) === '>') { op += '>'; i++; }
      tokens.push({ tipo: 'op', valor: op });
      continue;
    }

    if ('(),*;'.indexOf(c) !== -1) {
      tokens.push({ tipo: 'simbolo', valor: c });
      i++;
      continue;
    }

    falha('caractere inesperado "' + c + '".');
  }

  return tokens;
}

function relSqlParse(sql) {
  var original = relTexto(sql);
  if (!original) throw new Error('Digite a consulta SQL.');

  var tokens = relSqlTokenizar(original);
  var pos = 0;

  function atual() { return tokens[pos] || null; }
  function textoAtual() { var t = atual(); return t ? String(t.valor) : ''; }
  function consumir() { var t = atual(); pos++; return t; }
  function ehFim() { return pos >= tokens.length; }
  function ehSimbolo(simbolo) {
    var t = atual();
    return !!t && t.tipo === 'simbolo' && t.valor === simbolo;
  }
  function ehPalavra(palavra) {
    var t = atual();
    return !!t && t.tipo === 'id' && textoAtual().toUpperCase() === palavra;
  }
  function exigirPalavra(palavra) {
    if (!ehPalavra(palavra)) {
      throw new Error('SQL inválido: esperava ' + palavra + (atual() ? ' antes de "' + textoAtual() + '"' : ' no fim da consulta') + '.');
    }
    return consumir();
  }
  function exigirSimbolo(simbolo) {
    if (!ehSimbolo(simbolo)) throw new Error('SQL inválido: esperava "' + simbolo + '".');
    return consumir();
  }
  function valorLiteral() {
    var t = atual();
    if (!t) throw new Error('SQL inválido: valor não informado.');
    if (t.tipo === 'texto' || t.tipo === 'numero') { consumir(); return t.valor; }
    if (t.tipo === 'id') {
      var palavra = textoAtual().toUpperCase();
      if (palavra === 'TRUE' || palavra === 'FALSE') { consumir(); return palavra; }
    }
    throw new Error('SQL inválido: esperava um valor entre aspas ou um número, mas veio "' + textoAtual() + '".');
  }

  /* ---------- SELECT ---------- */
  exigirPalavra('SELECT');

  var selecao = [];
  var temEstrela = false;

  function lerAgregacao(nomeFuncao) {
    var funcao = String(nomeFuncao || '').toLowerCase();
    exigirSimbolo('(');
    var distinto = false;
    var campo = '';

    if (ehPalavra('DISTINCT')) { consumir(); distinto = true; }

    if (ehSimbolo('*')) {
      consumir();
      if (funcao !== 'count') throw new Error('SQL inválido: apenas COUNT pode usar * dentro dos parênteses.');
    } else {
      var t = atual();
      if (!t || t.tipo !== 'id') throw new Error('SQL inválido: informe o campo dentro de ' + nomeFuncao + '( ).');
      var info = relSqlCampoInfo(t.valor);
      if (!info) throw new Error('Campo desconhecido: "' + t.valor + '". Consulte a lista de campos disponíveis.');
      campo = info.campo;
      consumir();
    }

    exigirSimbolo(')');

    if (funcao === 'count' && !campo) {
      if (distinto) throw new Error('SQL inválido: COUNT(DISTINCT *) não é permitido.');
      return { tipo: 'metrica', funcao: 'count', campo: '', rotulo: 'Quantidade' };
    }
    if (funcao === 'count') {
      return {
        tipo: 'metrica',
        funcao: distinto ? 'distintos' : 'count_campo',
        campo: campo,
        rotulo: (distinto ? 'Valores distintos' : 'Preenchidos') + ' (' + relRotuloCampo(campo) + ')'
      };
    }
    if (distinto) throw new Error('SQL inválido: DISTINCT só é permitido em COUNT.');

    return {
      tipo: 'metrica',
      funcao: funcao,
      campo: campo,
      rotulo: relRotuloFuncao({ funcao: funcao, campo: campo })
    };
  }

  function lerAlias(item) {
    if (ehPalavra('AS')) {
      consumir();
      var t = atual();
      if (!t || t.tipo !== 'id') throw new Error('SQL inválido: informe o apelido depois de AS.');
      item.alias = t.valor;
      item.rotulo = t.valor;
      consumir();
      return;
    }
    var proximo = atual();
    if (proximo && proximo.tipo === 'id' && REL_SQL_PALAVRAS.indexOf(textoAtual().toUpperCase()) === -1) {
      item.alias = textoAtual();
      item.rotulo = textoAtual();
      consumir();
    }
  }

  function lerItemSelecao() {
    if (ehSimbolo('*')) {
      consumir();
      temEstrela = true;
      return;
    }

    var t = atual();
    if (!t) throw new Error('SQL inválido: lista de campos vazia.');

    if (t.tipo === 'id') {
      var palavra = textoAtual().toUpperCase();

      if (['COUNT', 'SUM', 'AVG', 'MIN', 'MAX'].indexOf(palavra) >= 0) {
        consumir();
        var metrica = lerAgregacao(palavra);
        lerAlias(metrica);
        selecao.push(metrica);
        return;
      }

      var info = relSqlCampoInfo(t.valor);
      if (!info) throw new Error('Campo desconhecido: "' + t.valor + '". Consulte a lista de campos disponíveis.');
      consumir();
      var item = { tipo: 'campo', campo: info.campo, rotulo: info.rotulo };
      lerAlias(item);
      selecao.push(item);
      return;
    }

    throw new Error('SQL inválido: esperava um campo ou agregação depois de SELECT.');
  }

  lerItemSelecao();
  while (ehSimbolo(',')) { consumir(); lerItemSelecao(); }
  if (!selecao.length && !temEstrela) throw new Error('SQL inválido: selecione ao menos um campo.');
  if (temEstrela && selecao.length) throw new Error('SQL inválido: não misture * com outros campos.');

  if (temEstrela) {
    selecao = REL_COLS_PADRAO.map(function (c) {
      return { tipo: 'campo', campo: c.campo, rotulo: c.rotulo };
    });
  }

  /* ---------- FROM ---------- */
  exigirPalavra('FROM');
  var fromTok = atual();
  if (!fromTok || fromTok.tipo !== 'id' || textoAtual().toLowerCase() !== 'chamados') {
    throw new Error('SQL inválido: use FROM chamados.');
  }
  consumir();

  /* ---------- WHERE ---------- */
  function lerCondicao() {
    var t = atual();
    if (!t || t.tipo !== 'id') throw new Error('SQL inválido: esperava um campo na condição.');
    var info = relSqlCampoInfo(t.valor);
    if (!info) throw new Error('Campo desconhecido: "' + t.valor + '".');
    consumir();

    if (ehPalavra('IS')) {
      consumir();
      var negadoIs = false;
      if (ehPalavra('NOT')) { consumir(); negadoIs = true; }
      exigirPalavra('NULL');
      return { campo: info.campo, op: negadoIs ? 'nao_vazio' : 'vazio' };
    }

    var negado = false;
    if (ehPalavra('NOT')) { consumir(); negado = true; }

    if (ehPalavra('LIKE')) {
      consumir();
      var padrao = relTexto(valorLiteral());
      var comeco = padrao.charAt(0) === '%';
      var fim = padrao.charAt(padrao.length - 1) === '%';
      var miolo = padrao.replace(/^%+/, '').replace(/%+$/, '');
      var condLike;
      if (comeco && fim) condLike = { campo: info.campo, op: 'contem', valor: miolo };
      else if (fim) condLike = { campo: info.campo, op: 'comeca', valor: miolo };
      else if (comeco) condLike = { campo: info.campo, op: 'termina', valor: miolo };
      else condLike = { campo: info.campo, op: 'igual', valor: padrao };
      return negado ? { op: 'NOT', itens: [condLike] } : condLike;
    }

    if (ehPalavra('IN')) {
      consumir();
      exigirSimbolo('(');
      var valores = [];
      if (!ehSimbolo(')')) {
        valores.push(valorLiteral());
        while (ehSimbolo(',')) { consumir(); valores.push(valorLiteral()); }
      }
      exigirSimbolo(')');
      if (!valores.length) throw new Error('SQL inválido: IN ( ) está vazio.');
      var condIn = { campo: info.campo, op: 'em', valor: valores };
      return negado ? { op: 'NOT', itens: [condIn] } : condIn;
    }

    if (ehPalavra('BETWEEN')) {
      consumir();
      var v1 = valorLiteral();
      exigirPalavra('AND');
      var v2 = valorLiteral();
      var condEntre = { campo: info.campo, op: 'entre', valor: v1, valor2: v2 };
      return negado ? { op: 'NOT', itens: [condEntre] } : condEntre;
    }

    if (negado) throw new Error('SQL inválido: NOT só é aceito antes de LIKE, IN ou BETWEEN.');

    var opTok = atual();
    if (!opTok || opTok.tipo !== 'op') {
      throw new Error('SQL inválido: esperava um operador (=, <>, <, <=, >, >=) depois de "' + info.campo + '".');
    }
    var mapa = {
      '=': 'igual', '<>': 'diferente', '!=': 'diferente',
      '<': 'menor', '<=': 'menor_igual', '>': 'maior', '>=': 'maior_igual'
    };
    var op = mapa[opTok.valor];
    if (!op) throw new Error('SQL inválido: operador "' + opTok.valor + '" não suportado.');
    consumir();
    return { campo: info.campo, op: op, valor: valorLiteral() };
  }

  function lerNao() {
    if (ehPalavra('NOT')) {
      consumir();
      return { op: 'NOT', itens: [lerNao()] };
    }
    if (ehSimbolo('(')) {
      consumir();
      var no = lerOu();
      exigirSimbolo(')');
      return no;
    }
    return lerCondicao();
  }

  function lerE() {
    var itens = [lerNao()];
    while (ehPalavra('AND')) { consumir(); itens.push(lerNao()); }
    return itens.length === 1 ? itens[0] : { op: 'AND', itens: itens };
  }

  function lerOu() {
    var itens = [lerE()];
    while (ehPalavra('OR')) { consumir(); itens.push(lerE()); }
    return itens.length === 1 ? itens[0] : { op: 'OR', itens: itens };
  }

  var arvore = null;
  if (ehPalavra('WHERE')) { consumir(); arvore = lerOu(); }

  /* ---------- GROUP BY ---------- */
  var agrupar = '';
  if (ehPalavra('GROUP')) {
    consumir();
    exigirPalavra('BY');
    var gTok = atual();
    if (!gTok || gTok.tipo !== 'id') throw new Error('SQL inválido: informe o campo do GROUP BY.');
    var gInfo = relSqlCampoInfo(gTok.valor);
    if (!gInfo) throw new Error('Campo desconhecido no GROUP BY: "' + gTok.valor + '".');
    agrupar = gInfo.campo;
    consumir();
    if (ehSimbolo(',')) throw new Error('SQL inválido: agrupe por apenas um campo.');
  }

  /* ---------- ORDER BY ---------- */
  function indiceMetrica(item) {
    var n = 0;
    for (var k = 0; k < selecao.length; k++) {
      if (selecao[k] === item) return n;
      if (selecao[k].tipo === 'metrica') n++;
    }
    return -1;
  }

  var ordem = '';
  var direcao = 'asc';
  if (ehPalavra('ORDER')) {
    consumir();
    exigirPalavra('BY');
    var oTok = atual();
    if (!oTok) throw new Error('SQL inválido: informe o campo do ORDER BY.');

    if (oTok.tipo === 'numero') {
      var idx = Number(oTok.valor) - 1;
      if (!(idx >= 0 && idx < selecao.length)) throw new Error('SQL inválido: posição do ORDER BY fora da lista.');
      var itemOrd = selecao[idx];
      ordem = itemOrd.tipo === 'metrica' ? ('m' + indiceMetrica(itemOrd)) : (agrupar ? 'grupo' : itemOrd.campo);
      consumir();
    } else if (oTok.tipo === 'id') {
      var palavraOrd = textoAtual().toUpperCase();

      if (['COUNT', 'SUM', 'AVG', 'MIN', 'MAX'].indexOf(palavraOrd) >= 0) {
        consumir();
        var metOrd = lerAgregacao(palavraOrd);
        var achou = -1;
        for (var mi = 0; mi < selecao.length; mi++) {
          if (selecao[mi].tipo === 'metrica' && selecao[mi].funcao === metOrd.funcao && selecao[mi].campo === metOrd.campo) { achou = mi; break; }
        }
        if (achou === -1) throw new Error('SQL inválido: a agregação do ORDER BY não está no SELECT.');
        ordem = 'm' + indiceMetrica(selecao[achou]);
      } else {
        var aliasAchado = -1;
        for (var si = 0; si < selecao.length; si++) {
          if (selecao[si].alias && relNorm(selecao[si].alias) === relNorm(oTok.valor)) { aliasAchado = si; break; }
        }
        var oInfo = relSqlCampoInfo(oTok.valor);
        if (aliasAchado >= 0) {
          ordem = selecao[aliasAchado].tipo === 'metrica' ? ('m' + indiceMetrica(selecao[aliasAchado])) : (agrupar ? 'grupo' : selecao[aliasAchado].campo);
        } else if (agrupar && oInfo && oInfo.campo === agrupar) {
          ordem = 'grupo';
        } else if (oInfo) {
          ordem = oInfo.campo;
        } else {
          throw new Error('SQL inválido: ORDER BY com campo desconhecido "' + oTok.valor + '".');
        }
        consumir();
      }
    } else {
      throw new Error('SQL inválido: ORDER BY inválido.');
    }

    if (ehPalavra('ASC')) { consumir(); direcao = 'asc'; }
    else if (ehPalavra('DESC')) { consumir(); direcao = 'desc'; }
  }

  if (agrupar && ordem && ordem !== 'grupo' && !/^m\d+$/.test(ordem)) {
    throw new Error('SQL inválido: com GROUP BY, ordene pelo grupo ou por uma métrica do SELECT.');
  }

  /* ---------- LIMIT ---------- */
  var limite = 500;
  if (ehPalavra('LIMIT')) {
    consumir();
    var lTok = atual();
    if (!lTok || lTok.tipo !== 'numero') throw new Error('SQL inválido: LIMIT deve ser um número.');
    limite = Math.floor(Number(lTok.valor));
    if (!(limite >= 1)) throw new Error('SQL inválido: LIMIT deve ser maior que zero.');
    if (limite > REL_LIMITE_LINHAS) throw new Error('SQL inválido: o LIMIT máximo é ' + REL_LIMITE_LINHAS + '.');
    consumir();
  }

  if (ehSimbolo(';')) consumir();
  if (!ehFim()) throw new Error('SQL inválido: sobrou "' + textoAtual() + '" no fim da consulta.');

  /* ---------- VALIDAÇÃO DE COERÊNCIA ---------- */
  var metricas = [];
  var camposSelecionados = [];
  selecao.forEach(function (item) {
    if (item.tipo === 'metrica') metricas.push(item);
    else camposSelecionados.push(item);
  });

  if (agrupar) {
    if (temEstrela) throw new Error('SQL inválido: com GROUP BY, liste o campo do grupo e as agregações (não use *).');
    camposSelecionados.forEach(function (item) {
      if (item.campo !== agrupar) {
        throw new Error('SQL inválido: com GROUP BY por "' + agrupar + '", o campo "' + item.campo + '" precisa estar no GROUP BY ou dentro de uma agregação.');
      }
    });
  } else if (metricas.length && camposSelecionados.length) {
    throw new Error('SQL inválido: misture campos e agregações apenas com GROUP BY.');
  }

  return {
    tipo: 'sql',
    sql: original,
    selecao: selecao,
    colunas: camposSelecionados.map(function (item) { return item.campo; }),
    filtros_arvore: arvore,
    agrupar: agrupar,
    metricas: metricas,
    ordem: ordem,
    direcao: direcao,
    limite: limite,
    campo_data: 'data_conclusao'
  };
}

function relColunasSql(selecao) {
  return (selecao || []).filter(function (item) {
    return item && item.tipo === 'campo' && item.campo;
  }).map(function (item) {
    var info = relSqlCampoInfo(item.campo);
    return {
      campo: item.campo,
      rotulo: item.rotulo || (info ? info.rotulo : item.campo),
      tipo: info ? info.tipo : 'texto'
    };
  });
}

function relSqlResumo(def) {
  var partes = [];
  if (def.agrupar) partes.push('Agrupado por ' + relRotuloCampo(def.agrupar));
  else if (def.metricas && def.metricas.length) partes.push('Total geral');
  else partes.push((def.colunas || []).length + ' coluna(s)');

  if (def.metricas && def.metricas.length) partes.push(def.metricas.length + ' métrica(s)');
  if (def.filtros_arvore) partes.push('com filtros');
  if (def.ordem) {
    var rotuloOrdem = def.ordem === 'grupo' ? relRotuloCampo(def.agrupar) : def.ordem;
    partes.push('ordenado por ' + rotuloOrdem + ' (' + (def.direcao || 'asc') + ')');
  }
  partes.push('limite ' + def.limite);
  return partes.join(' • ');
}

function relSqlValidar(sql) {
  try {
    var def = relSqlParse(sql);
    return relOk({ valido: true, definicao: def, resumo: relSqlResumo(def) });
  } catch (err) {
    return relErro(err);
  }
}

function relSqlValidarAcao(e) {
  try {
    var dados = relParseDados(e);
    return relSqlValidar(dados.sql);
  } catch (err) {
    return relErro(err);
  }
}

function relSqlExecutar(e) {
  try {
    relIniciarPrazo();
    var dados = relParseDados(e);
    var def = relSqlParse(dados.sql);
    def.nome = relTexto(dados.nome) || 'Consulta SQL';
    def.campo_data = relTexto(dados.campo_data) || def.campo_data || 'data_conclusao';
    def.data_inicio = relTexto(dados.data_inicio || dados.inicio);
    def.data_fim = relTexto(dados.data_fim || dados.fim);
    return relExecutarLivre(def);
  } catch (err) {
    return relErro(err);
  }
}

/* =====================================================================
 * 8. CATÁLOGO PÚBLICO E COLETA BASE
 * ===================================================================== */

/* Tipos de serviço conhecidos + os já registrados na planilha de controle. */
function relTiposServico_() {
  var vistos = {};
  var lista = [];
  var base = [
    'Manutenção Corretiva - Eletromecânica',
    'Manutenção Corretiva - Elétrica/Automação',
    'Manutenção Corretiva - Redes e Adutoras',
    'Manutenção Corretiva - Civil e Infraestrutura da ETA ou UD',
    'Manutenção Preventiva - Eletromecânica',
    'Manutenção Preventiva - Elétrica/Automação',
    'Manutenção Preventiva - Redes e Adutoras',
    'Manutenção Preventiva - Civil e Infraestrutura da ETA ou UD',
    'Desabastecimento/Instabilidade de Energia Elétrica (Concessionária)',
    'Qualidade do Manancial',
    'Reservatório com Cap. Máxima ou Risco de Extravasamento',
    'Instalação / Manutenção / Substituição de Macromedidor',
    'Furto de Cabos e Equipamentos',
    'Captação seca ou com baixo nível (Manancial)',
    'Ampliação / Interligação / Remanejamento de Rede',
    'Recuperação de Nível do Reservatório - Operacional',
    'Testes de Operação',
    'Falta de Insumo para Tratamento',
    'Lavagem de Filtro',
    'Lavagem de Decantador (Jateamento)',
    'Eficiência Energética',
    'Operacional (Iguá)',
    'Instalação / Substituição / Manutenção de TAP',
    'Abastecimento de Carro Pipa',
    'Limpeza na Captação',
    'Melhoria do sistema - Eletromecânica, Elétrica e Automação',
    'Melhoria do sistema - Redes e Adutoras',
    'Melhoria do sistema - Civil e Infraestrutura',
    'Rodízio Operacional da Deso',
    'Limpeza de Reservatório',
    'Manutenção de Equipamento / Vazamento - Produto Químico'
  ];
  function adicionar(valor) {
    var texto = relTexto(valor);
    var chave = relNorm(texto);
    if (!chave || vistos[chave]) return;
    vistos[chave] = true;
    lista.push(texto);
  }
  base.forEach(adicionar);
  try {
    var conf = relConfig_();
    var planilha = SpreadsheetApp.openById(conf.PLANILHA_ID);
    var aba = planilha.getSheetByName(conf.ABA_REGISTROS || 'Página1');
    if (aba && aba.getLastRow() > 1) {
      var valores = aba.getRange(2, 9, aba.getLastRow() - 1, 1).getValues();
      valores.forEach(function (linha) { adicionar(linha[0]); });
    }
  } catch (e) { /* catálogo segue com a base */ }
  lista.sort(function (a, b) { return a.localeCompare(b, 'pt-BR'); });
  return lista;
}

function relCatalogo() {
  var mapa = relCatalogoMapa();
  var ids = ['auditoria', 'contatos', 'dossie', 'dmp', 'dmp_igua', 'padrao', 'desabastecimento', 'manancial', 'agrese_resumo'];
  var relatorios = ids.map(function (id) {
    var r = mapa[id];
    return {
      id: r.id,
      nome: r.nome,
      grupo: r.grupo,
      descricao: r.descricao,
      requer_periodo: r.requerPeriodo,
      campo_data: r.campoData,
      criterio_periodo: r.criterioPeriodo === true,
      exportacao_preparada: id === 'padrao' && padraoConfigurado_()
    };
  });

  var salvas = [];
  try { salvas = relListarConsultas(); } catch (e) { salvas = []; }

  return relOk({
    versao: REL_VERSAO,
    relatorios: relatorios,
    campos: REL_CAMPOS_BUILDER,
    operadores: REL_OPERADORES,
    funcoes: REL_FUNCOES,
    tipos_servico: relTiposServico_(),
    unidades: REL_UNIDADES_FILTRO,
    limite_linhas: REL_LIMITE_LINHAS,
    consultas_salvas: salvas
  });
}

function relPeriodo(def) {
  var ini = relDataISO(def.data_inicio);
  var fim = relDataISO(def.data_fim);
  if (!ini || !fim) throw new Error('Informe a data inicial e a data final.');
  if (ini > fim) throw new Error('A data inicial não pode ser maior que a data final.');
  if (!parseData(ini) || !parseData(fim)) throw new Error('Informe datas válidas para o período.');
  if (relDiffDias(ini, fim) + 1 > REL_PERIODO_MAX_DIAS) {
    throw new Error('O período máximo é de ' + REL_PERIODO_MAX_DIAS + ' dias.');
  }
  return { ini: ini, fim: fim };
}

function relColetar(periodo, filtro, comMensagens, margemDias) {
  var margem = Number(margemDias || REL_MARGEM_DIAS);
  var limiteMs = relTs(periodo.ini, '00:00') - margem * 86400000;
  var conjunto = relBuscarConjunto({
    dataFim: periodo.fim,
    limiteMs: limiteMs
  });
  var resultado = relRegistros(conjunto.itens, {
    filtro: filtro,
    mensagens: comMensagens === true
  });
  return {
    regs: resultado.regs,
    mensagensParciais: resultado.mensagensParciais,
    varridos: conjunto.itens.length,
    paginas: conjunto.paginas,
    truncado: conjunto.truncado
  };
}

function relMeta(coleta, periodo, observacao) {
  var meta = {
    periodo: relDataBR(periodo.ini) + ' a ' + relDataBR(periodo.fim),
    varridos: coleta.varridos,
    paginas: coleta.paginas,
    truncado: coleta.truncado === true,
    mensagens_parciais: coleta.mensagensParciais === true,
    total: coleta.regs.length
  };
  if (observacao) meta.observacao = observacao;
  return meta;
}

function relDataBR(iso) {
  var d = relDataISO(iso);
  if (!d) return '';
  var p = d.split('-');
  return p[2] + '/' + p[1] + '/' + p[0];
}

function relBloco(titulo, colunas, regs) {
  var todos = regs || [];
  var visiveis = todos.length > REL_MAX_LINHAS_BLOCO ? todos.slice(0, REL_MAX_LINHAS_BLOCO) : todos;
  if (colunas.some(function (c) { return c.campo === 'pe_afetado'; })) relPreencherPontos(visiveis);
  var linhas = relProjetar(visiveis, colunas);
  return { titulo: titulo, colunas: colunas, linhas: linhas, total: todos.length };
}

/* =====================================================================
 * 9. RELATÓRIOS PRONTOS
 * ===================================================================== */

function relExecutarDef(def) {
  def = def || {};
  if (def.salva) {
    var salva = relObterConsulta(def.salva);
    if (!salva) throw new Error('Consulta salva não encontrada.');
    def = relCombinarDef(salva.definicao || {}, def);
    if (salva.nome) def.nome = salva.nome;
  }

  /* Consulta SQL salva: reparseia o texto para garantir que a árvore de
   * filtros corresponde à versão atual do tradutor. */
  if (def.tipo === 'sql' && def.sql) {
    var parsed = relSqlParse(def.sql);
    parsed.nome = def.nome || parsed.nome;
    parsed.data_inicio = def.data_inicio;
    parsed.data_fim = def.data_fim;
    parsed.campo_data = def.campo_data || parsed.campo_data;
    parsed.limite = def.limite || parsed.limite;
    def = parsed;
  }

  var id = relTexto(def.id);
  if (id && relCatalogoMapa()[id]) return relExecutarPronto(id, def);
  return relExecutarLivre(def);
}

function relCombinarDef(base, override) {
  var out = {};
  var k;
  for (k in base) if (Object.prototype.hasOwnProperty.call(base, k)) out[k] = base[k];
  for (k in override) {
    if (!Object.prototype.hasOwnProperty.call(override, k)) continue;
    var v = override[k];
    if (v === undefined || v === null || v === '') continue;
    out[k] = v;
  }
  return out;
}

function relExecutarPronto(id, def) {
  if (id === 'auditoria') return relRelatorioAuditoria(def);
  if (id === 'padrao') return relRelatorioPadrao(def);
  if (id === 'dmp') return relRelatorioDMP(def, false);
  if (id === 'dmp_igua') return relRelatorioDMP(def, true);
  if (id === 'dmp_evolucao') return relRelatorioDmpEvolucao(def);
  if (id === 'desabastecimento') return relRelatorioDesabastecimento(def);
  if (id === 'manancial') return relRelatorioManancial(def);
  if (id === 'agrese_resumo') return relRelatorioAgrese(def, true);
  if (id === 'dossie') return relRelatorioDossie(def);
  if (id === 'contatos') return relRelatorioContatos(def);
  throw new Error('Relatório não reconhecido: ' + id);
}

/* Consulta Análise Auditoria: reaproveita a rotina acaoAuditoria() do Código.gs
 * (mesmas regras do banco) e devolve o resultado no formato das demais consultas. */
function relRelatorioAuditoria(def) {
  var periodo = relPeriodo(def);
  if (typeof cisuObjetosPublicados_ === 'function') return relRelatorioAuditoriaSupabase_(periodo);
  var cfg = config();
  var base = cfg.CHATWOOT_URL + '/api/v1/accounts/' + cfg.ACCOUNT_ID + '/conversations';
  var headers = { 'api_access_token': cfg.API_TOKEN };
  var saida = acaoAuditoria({ parameter: { data_ini: periodo.ini, data_fim: periodo.fim } }, cfg, base, headers);
  var dados = JSON.parse(saida.getContent());
  if (!dados || dados.encontrado === false) {
    throw new Error((dados && dados.erro) || 'Não foi possível executar a Análise Auditoria.');
  }
  var colunas = (dados.colunas || []).map(function (nome) {
    return { campo: nome, rotulo: nome.replace(/_/g, ' '), tipo: nome === 'Qtd_Erros' ? 'numero' : 'texto' };
  });
  var linhas = dados.linhas || [];
  var diag = dados.diagnostico || {};
  var obs = '';
  if (Number(diag.conversas_sem_atributos_auditoria || 0) > 0) {
    obs = diag.conversas_sem_atributos_auditoria + ' conversa(s) sem atributos preenchidos';
  }
  return relOk({
    titulo: 'Consulta Análise Auditoria',
    blocos: [{ titulo: 'Inconformidades encontradas', colunas: colunas, linhas: linhas, total: linhas.length }],
    meta: {
      periodo: relDataBR(periodo.ini) + ' a ' + relDataBR(periodo.fim),
      varridos: dados.varridos,
      total: linhas.length,
      truncado: dados.truncado === true,
      observacao: obs
    }
  });
}

function relRelatorioPadrao(def) {
  var periodo = relPeriodo(def);
  return padraoConfigurado_() ? padraoRelatorio_(periodo) : relPadraoChatwoot_(periodo);
}

function relPadraoChatwoot_(periodo) {
  var coleta = relColetar(periodo, function (r) {
    // As duas datas são obrigatórias e inclusivas: a ocorrência precisa
    // começar dentro do período e também terminar dentro do mesmo período.
    var inicioNoPeriodo = !!r.data_inicio && r.data_inicio >= periodo.ini && r.data_inicio <= periodo.fim;
    var conclusaoNoPeriodo = !!r.data_conclusao && r.data_conclusao >= periodo.ini && r.data_conclusao <= periodo.fim;
    return inicioNoPeriodo && conclusaoNoPeriodo;
  }, true);

  var regs = coleta.regs.slice().sort(function (a, b) { return a.id - b.id; });
  var blocos = [relBloco('Chamados iniciados e concluídos no período', REL_COLS_PADRAO, regs)];

  return relOk({
    titulo: 'Consulta Padrão',
    blocos: blocos,
    meta: relMeta(coleta, periodo)
  });
}

var REL_EXCLUSOES_DMP = [
  'desabastecimento/instabilidade de energia',
  'furto de cabos',
  'qualidade do manancial',
  'captacao seca',
  'lavagem de decantador',
  'lavagem de filtro',
  'recuperacao de nivel'
];

function relFiltroDMP(r, periodo, igua) {
  if (r.status_api !== 'resolved') return false;
  if (!r.data_conclusao || r.data_conclusao < periodo.ini || r.data_conclusao > periodo.fim) return false;
  if (relSim(r.programada)) return false;
  if (relSim(r.cancelado)) return false;

  var contato = relNorm(r.tipo_contato);
  if (igua) {
    if (contato !== 'cliente' && contato !== 'igua') return false;
  } else {
    if (contato !== 'operador' && contato !== 'deso') return false;
  }

  if (relDuvida(r.tipo_ocorrencia)) return false;
  if (relNorm(r.tipo_ocorrencia) !== 'parada' && !r.percentual_vazio && !(r.percentual_num > 0)) return false;
  if (relContemAlgum(r.tipo_servico, REL_EXCLUSOES_DMP)) return false;
  return true;
}

function relRelatorioDMP(def, igua) {
  var periodo = relPeriodo(def);
  var coleta = relColetar(periodo, function (r) { return relFiltroDMP(r, periodo, igua); }, true);
  var regs = coleta.regs;

  var enquadrados = regs.filter(function (r) { return r.duracao_seg > 14400; });
  var totalQd002 = enquadrados.length;
  var somaHorasQd003 = 0;
  enquadrados.forEach(function (r) {
    if (r.duracao_seg > 21600) somaHorasQd003 += r.duracao_seg / 3600;
  });
  var dmp = totalQd002 ? somaHorasQd003 / totalQd002 : 0;

  var resumoRows = [
    { indicador: 'QD002 (chamados com duração acima de 4h)', valor: String(totalQd002) },
    { indicador: 'QD003 (soma das horas dos chamados acima de 6h)', valor: relFmtHM(somaHorasQd003) + ' h' },
    { indicador: 'DMP (QD003 / QD002)', valor: relFmtHM(dmp) + ' h' }
  ];

  var porGerencia = {};
  enquadrados.forEach(function (r) {
    var g = r.gerencia || 'OUTRAS REGIONAIS';
    if (!porGerencia[g]) porGerencia[g] = { gerencia: g, qtd: 0, horas: 0 };
    porGerencia[g].qtd++;
    if (r.duracao_seg > 21600) porGerencia[g].horas += r.duracao_seg / 3600;
  });
  var ranking = Object.keys(porGerencia).map(function (g) { return porGerencia[g]; });
  ranking.sort(function (a, b) { return b.qtd - a.qtd; });
  ranking.forEach(function (r) {
    r.dmp = r.qtd ? relFmtHM(r.horas / r.qtd) + ' h' : '00:00 h';
    r.qd003 = relFmtHM(r.horas) + ' h';
  });

  var blocos = [];
  blocos.push({
    titulo: 'Resumo geral DMP',
    colunas: [
      { campo: 'indicador', rotulo: 'Indicador', tipo: 'texto' },
      { campo: 'valor', rotulo: 'Valor', tipo: 'texto' }
    ],
    linhas: resumoRows,
    total: resumoRows.length
  });
  blocos.push({
    titulo: 'Ranking por regional',
    colunas: [
      { campo: 'gerencia', rotulo: 'Gerência', tipo: 'texto' },
      { campo: 'qtd', rotulo: 'QD002 (qtd.)', tipo: 'numero' },
      { campo: 'qd003', rotulo: 'QD003 (horas)', tipo: 'texto' },
      { campo: 'dmp', rotulo: 'DMP', tipo: 'texto' }
    ],
    linhas: ranking,
    total: ranking.length
  });

  var qd002 = enquadrados.slice().sort(function (a, b) { return a.id - b.id; });
  var qd003 = enquadrados.filter(function (r) { return r.duracao_seg > 21600; })
    .sort(function (a, b) { return a.id - b.id; });
  blocos.push(relBloco('Ocorrências QD002 (> 4h)', REL_COLS_PADRAO, qd002));
  blocos.push(relBloco('Ocorrências QD003 (> 6h)', REL_COLS_PADRAO, qd003));

  return relOk({
    titulo: igua ? 'DMP Iguá' : 'DMP',
    blocos: blocos,
    meta: relMeta(coleta, periodo, 'QD002=' + totalQd002 + ' • QD003=' + relFmtHM(somaHorasQd003) + 'h • DMP=' + relFmtHM(dmp) + 'h')
  });
}

function relRelatorioDmpEvolucao(def) {
  var periodo = relPeriodo(def);
  var coleta = relColetar(periodo, function (r) { return relFiltroDMP(r, periodo, false); }, true);
  var regs = coleta.regs.filter(function (r) { return r.duracao_seg > 14400; });

  var meses = relMesesPeriodo_(periodo);
  var regionais = ['GRCO', 'GRSU', 'GRNO', 'GRPM'];
  var rotulosMes = { 1: 'jan', 2: 'fev', 3: 'mar', 4: 'abr', 5: 'mai', 6: 'jun', 7: 'jul', 8: 'ago', 9: 'set', 10: 'out', 11: 'nov', 12: 'dez' };

  function chaveMes(data) { return data ? String(data).slice(0, 7) : ''; }

  var balde = {};
  regs.forEach(function (r) {
    var mes = chaveMes(r.data_conclusao);
    var ger = String(r.gerencia || 'OUTRAS REGIONAIS').toUpperCase();
    var alvos = ['GERAL'];
    if (regionais.indexOf(ger) >= 0) alvos.push(ger);
    else alvos.push('OUTRAS REGIONAIS');
    alvos.forEach(function (linha) {
      var k = linha + '|' + mes;
      if (!balde[k]) balde[k] = { qtd: 0, horas: 0 };
      balde[k].qtd++;
      if (r.duracao_seg > 21600) balde[k].horas += r.duracao_seg / 3600;
    });
  });

  var colunas = [{ campo: 'linha', rotulo: 'Regional', tipo: 'texto' }];
  meses.forEach(function (mes) {
    colunas.push({
      campo: 'm' + mes.replace('-', ''),
      rotulo: rotulosMes[Number(mes.slice(5, 7))] + '/' + mes.slice(2, 4),
      tipo: 'texto'
    });
  });
  colunas.push({ campo: 'total', rotulo: 'Período', tipo: 'texto' });

  var linhasBase = ['GERAL'].concat(regionais);
  var temOutras = meses.some(function (mes) { return !!balde['OUTRAS REGIONAIS|' + mes]; });
  if (temOutras) linhasBase.push('OUTRAS REGIONAIS');

  function celulaDmp(b) {
    return b.qtd > 0 ? relFmtHM(b.horas / b.qtd) + ' h' : '—';
  }

  var linhasHoras = [];
  linhasBase.forEach(function (linha) {
    var rowHoras = { linha: linha };
    var somaQtd = 0;
    var somaHoras = 0;
    meses.forEach(function (mes) {
      var b = balde[linha + '|' + mes] || { qtd: 0, horas: 0 };
      var campo = 'm' + mes.replace('-', '');
      rowHoras[campo] = celulaDmp(b);
      somaQtd += b.qtd;
      somaHoras += b.horas;
    });
    rowHoras.total = celulaDmp({ qtd: somaQtd, horas: somaHoras });
    linhasHoras.push(rowHoras);
  });

  var blocos = [
    { titulo: 'DMP por mês (horas)', colunas: colunas, linhas: linhasHoras, total: linhasHoras.length }
  ];

  return relOk({
    titulo: 'DMP Evolução',
    blocos: blocos,
    meta: relMeta(coleta, periodo, 'DMP = QD003 / QD002 — horas por chamado enquadrado')
  });
}

function relMesesPeriodo_(periodo) {
  var meses = [];
  var atual = new Date(periodo.ini + 'T12:00:00');
  var fim = new Date(periodo.fim + 'T12:00:00');
  if (isNaN(atual.getTime()) || isNaN(fim.getTime())) return meses;
  while (atual <= fim && meses.length < 60) {
    meses.push(atual.getFullYear() + '-' + String(atual.getMonth() + 1).padStart(2, '0'));
    atual = new Date(atual.getFullYear(), atual.getMonth() + 1, 1, 12, 0, 0);
  }
  return meses;
}

function relRelatorioDesabastecimento(def) {
  var periodo = relPeriodo(def);
  var coleta = relColetar(periodo, function (r) {
    if (!r.data_inicio || !r.data_conclusao) return false;
    if (r.data_inicio < periodo.ini || r.data_conclusao > periodo.fim) return false;
    if (relNorm(r.tipo_servico) !== 'desabastecimento/instabilidade de energia eletrica (concessionaria)') return false;
    if (relDuvida(r.tipo_ocorrencia)) return false;
    if (relNorm(r.cancelado) === 'sim') return false;
    return true;
  }, true);

  var regs = coleta.regs.slice().sort(function (a, b) { return a.id - b.id; });
  return relOk({
    titulo: 'Desabastecimento de energia',
    blocos: [relBloco('Chamados de desabastecimento de energia', REL_COLS_PADRAO, regs)],
    meta: relMeta(coleta, periodo)
  });
}

function relRelatorioManancial(def) {
  var periodo = relPeriodo(def);
  var coleta = relColetar(periodo, function (r) {
    if (!r.data_inicio || !r.data_conclusao) return false;
    if (r.data_inicio < periodo.ini || r.data_conclusao > periodo.fim) return false;
    if (r.responsabilidade !== 'Manancial') return false;
    if (relDuvida(r.tipo_ocorrencia)) return false;
    if (relNorm(r.cancelado) === 'sim') return false;
    return true;
  }, true);

  var regs = coleta.regs.slice().sort(function (a, b) { return a.id - b.id; });
  var porGerencia = {};
  regs.forEach(function (r) {
    var g = r.gerencia || 'OUTRAS REGIONAIS';
    if (!porGerencia[g]) porGerencia[g] = { gerencia: g, qtd: 0 };
    porGerencia[g].qtd++;
  });
  var resumo = Object.keys(porGerencia).map(function (g) { return porGerencia[g]; });
  resumo.sort(function (a, b) { return b.qtd - a.qtd; });
  var total = regs.length;
  resumo.push({ gerencia: 'TOTAL', qtd: total });

  var blocos = [
    {
      titulo: 'Resumo por gerência',
      colunas: [
        { campo: 'gerencia', rotulo: 'Gerência', tipo: 'texto' },
        { campo: 'qtd', rotulo: 'Quantidade', tipo: 'numero' }
      ],
      linhas: resumo,
      total: resumo.length
    },
    relBloco('Detalhamento de ocorrências', REL_COLS_PADRAO, regs)
  ];

  return relOk({
    titulo: 'Manancial',
    blocos: blocos,
    meta: relMeta(coleta, periodo)
  });
}

function relFiltroAgrese(r, periodo, comPercentual, criterio) {
  if (r.status_api !== 'resolved') return false;
  if (!r.data_inicio || !r.data_conclusao) return false;

  // Critério do período:
  //   conclusao = chamados finalizados dentro do período, mesmo que tenham começado antes (padrão, como no modelo)
  //   inicio    = chamados finalizados que começaram dentro do período
  var modo = relTexto(criterio).toLowerCase();
  if (modo === 'inicio') {
    if (r.data_inicio < periodo.ini || r.data_conclusao > periodo.fim) return false;
  } else {
    if (r.data_conclusao < periodo.ini || r.data_conclusao > periodo.fim) return false;
  }

  if (relNorm(r.cancelado) !== 'nao') return false;

  var tipo = relNorm(r.tipo_ocorrencia);
  var parada = tipo === 'parada';
  var reducao = tipo === 'reducao de vazao';
  if (!parada && !reducao) return false;
  // Redução de vazão: entra com percentual a partir de 10% ou sem percentual informado (como no modelo).
  if (comPercentual && reducao && !r.percentual_vazio && r.percentual_num < 10) return false;

  var minimo = relSim(r.programada) ? 10800 : 43200;
  return r.duracao_seg >= minimo;
}

function relRelatorioAgrese(def, comResumo) {
  var periodo = relPeriodo(def);
  var criterio = relTexto(def.criterio).toLowerCase() === 'inicio' ? 'inicio' : 'conclusao';
  var coleta = relColetar(periodo, function (r) {
    return relFiltroAgrese(r, periodo, true, criterio);
  }, true);

  var regs = coleta.regs.slice().sort(function (a, b) { return a.id - b.id; });

  // Duração no padrão do modelo (H:MM:SS, sem zero à esquerda nas horas).
  var regsExibir = regs.map(function (r) {
    var copia = {};
    for (var chave in r) if (Object.prototype.hasOwnProperty.call(r, chave)) copia[chave] = r[chave];
    copia.duracao = relFmtDurModelo(r.duracao_seg);
    return copia;
  });

  var blocos = [];

  if (comResumo) {
    var categorias = ['Deso', 'Iguá', 'Terceiros', 'Manancial'];
    var linhas = [];
    var linhasDeso = [];

    categorias.forEach(function (resp) {
      var doResp = regs.filter(function (r) { return relNorm(r.responsabilidade) === relNorm(resp); });
      var prog = doResp.filter(function (r) { return relSim(r.programada); });
      var naoProg = doResp.filter(function (r) { return !relSim(r.programada); });
      var somaProg = 0;
      var somaNao = 0;
      prog.forEach(function (r) { somaProg += r.duracao_seg; });
      naoProg.forEach(function (r) { somaNao += r.duracao_seg; });

      linhas.push({ responsabilidade: resp, tipo: 'Programada', qtd: prog.length, horas: relFmtHMModelo(somaProg) });
      linhas.push({ responsabilidade: resp, tipo: 'Não Programada', qtd: naoProg.length, horas: relFmtHMModelo(somaNao) });
      linhas.push({ responsabilidade: 'SUBTOTAL ' + resp.toUpperCase(), tipo: '', qtd: doResp.length, horas: relFmtHMModelo(somaProg + somaNao) });

      if (resp === 'Deso') {
        linhasDeso.push({ tipo: 'Programada', qtd: prog.length, horas: relFmtHMModelo(somaProg) });
        linhasDeso.push({ tipo: 'Não Programada', qtd: naoProg.length, horas: relFmtHMModelo(somaNao) });
        linhasDeso.push({ tipo: 'TOTAL GERAL DESO', qtd: doResp.length, horas: relFmtHMModelo(somaProg + somaNao) });
      }
    });

    blocos.push({
      titulo: 'Resumo de Paradas',
      colunas: [
        { campo: 'responsabilidade', rotulo: 'Responsabilidade', tipo: 'texto' },
        { campo: 'tipo', rotulo: 'Tipo Ocorrência', tipo: 'texto' },
        { campo: 'qtd', rotulo: 'Quantidade', tipo: 'numero' },
        { campo: 'horas', rotulo: 'Somatório da Duração (hr:min)', tipo: 'texto' }
      ],
      linhas: linhas,
      total: linhas.length
    });

    blocos.push({
      titulo: 'Resumo de Paradas da Deso',
      colunas: [
        { campo: 'tipo', rotulo: 'Tipo de Ocorrência', tipo: 'texto' },
        { campo: 'qtd', rotulo: 'Quantidade', tipo: 'numero' },
        { campo: 'horas', rotulo: 'Somatório das Durações (hr:min)', tipo: 'texto' }
      ],
      linhas: linhasDeso,
      total: linhasDeso.length
    });
  }

  blocos.push(relBloco(comResumo ? 'Detalhamento AGRESE' : 'Ocorrências AGRESE', REL_COLS_AGRESE, regsExibir));

  var observacao = criterio === 'inicio'
    ? 'Período por data de início'
    : 'Período por data de conclusão';

  return relOk({
    titulo: comResumo ? 'AGRESE com resumo' : 'AGRESE detalhado',
    blocos: blocos,
    meta: relMeta(coleta, periodo, observacao)
  });
}

/* =====================================================================
 * 10. DOSSÊ E CADASTRO DE CONTATOS
 * ===================================================================== */

function relLimparMensagem(m) {
  var txt = String((m && m.content) || '');
  if (Number(m && m.message_type) === 2) return txt;
  var limpo = txt.replace(/^\s*(?:>[^\r\n]*(?:\r?\n|$))+/g, '').trim();
  return limpo || txt;
}

function relRemetenteMensagem(m) {
  if (!m || Number(m.message_type) === 2) return 'Sistema';
  var info = relExtrairContent(m.content);
  var nome = info.usuario;
  if (!nome && m.sender && m.sender.name) nome = m.sender.name;
  if (!nome && m.content_attributes && m.content_attributes.portal_sender_name) nome = m.content_attributes.portal_sender_name;
  var empresa = info.empresa;
  if (!empresa && m.sender && m.sender.additional_attributes) empresa = m.sender.additional_attributes.company_name;
  if (!nome) return 'Sistema';
  return empresa ? nome + ' (' + empresa + ')' : nome;
}

function relTodasMensagens(conversaId) {
  var todas = [];
  var vistos = {};
  var before = null;

  for (var i = 0; i < 40; i++) {
    var caminho = '/conversations/' + conversaId + '/messages' + (before ? '?before=' + before : '');
    var arr = relLista(relReq(caminho));
    if (!arr.length) break;

    for (var j = arr.length - 1; j >= 0; j--) {
      var m = arr[j];
      if (!m || m.id === undefined || m.id === null) continue;
      if (vistos[m.id]) continue;
      vistos[m.id] = true;
      todas.unshift(m);
    }

    var menor = arr[0] && arr[0].id;
    if (arr.length < 20 || !menor) break;
    if (before !== null && menor >= before) break;
    before = menor;
  }

  todas.sort(function (a, b) { return Number(a.id) - Number(b.id); });
  return todas;
}

function relRelatorioDossie(def) {
  if (typeof cisuObjetosPublicados_ === 'function') return relRelatorioDossieSupabase_(def);
  var id = String(def.conversa || '').replace(/[^0-9]/g, '');
  if (!id) throw new Error('Informe o número do chamado para montar o dossiê.');

  var conversa = relDados(relReq('/conversations/' + id));
  if (!conversa || !conversa.id) throw new Error('Chamado #' + id + ' não encontrado.');

  var mensagens = relTodasMensagens(id);
  var info = relExtrairMensagem(mensagens);
  var r = relRegistro(conversa, info);

  var resumoLinhas = [
    { campo: 'Número do Chamado', valor: '#' + conversa.id },
    { campo: 'Título', valor: r.titulo },
    { campo: 'Usuário', valor: r.usuario },
    { campo: 'Empresa', valor: r.empresa },
    { campo: 'Unidade', valor: r.unidade },
    { campo: 'Status', valor: r.status },
    { campo: 'Programada', valor: r.programada },
    { campo: 'Cancelado', valor: r.cancelado },
    { campo: 'Tipo de Ocorrência', valor: r.tipo_ocorrencia },
    { campo: 'Percentual de redução', valor: r.percentual_reducao },
    { campo: 'Tipo de Serviço', valor: r.tipo_servico },
    { campo: 'Responsabilidade', valor: r.responsabilidade },
    { campo: 'Início', valor: relDataBR(r.data_inicio) + (r.hora_inicio ? ' ' + r.hora_inicio : '') },
    { campo: 'Previsão de retorno', valor: relDataBR(r.data_retorno) + (r.hora_retorno ? ' ' + r.hora_retorno : '') },
    { campo: 'Conclusão', valor: relDataBR(r.data_conclusao) + (r.hora_conclusao ? ' ' + r.hora_conclusao : '') },
    { campo: 'Duração', valor: r.duracao },
    { campo: 'Concessionária de Energia', valor: r.concessionaria },
    { campo: 'Protocolo de Energia', valor: r.protocolo_energia },
    { campo: 'CISU de Abertura', valor: r.cisu_abertura },
    { campo: 'CISU de Fechamento', valor: r.cisu_fechamento },
    { campo: 'Criado em', valor: r.criado_em },
    { campo: 'Resumo da Ocorrência', valor: r.resumo },
    { campo: 'Informações Adicionais', valor: r.informacoes_adicionais }
  ];

  var historico = [];
  var anterior = 0;
  mensagens.forEach(function (m) {
    var criado = Number(m.created_at) || 0;
    var sla = anterior ? relFmtDur(Math.max(0, criado - anterior)) : '00:00:00 (primeira mensagem)';
    anterior = criado;
    historico.push({
      remetente: relRemetenteMensagem(m),
      visibilidade: m.private ? 'Privada (Nota Interna)' : 'Pública',
      mensagem: relLimparMensagem(m),
      data: relEpochFmt(criado),
      sla: sla
    });
  });

  return relOk({
    titulo: 'Dossiê do chamado #' + conversa.id,
    blocos: [
      {
        titulo: 'Resumo do chamado',
        colunas: [
          { campo: 'campo', rotulo: 'Campo', tipo: 'texto' },
          { campo: 'valor', rotulo: 'Conteúdo', tipo: 'texto' }
        ],
        linhas: resumoLinhas,
        total: resumoLinhas.length
      },
      {
        titulo: 'Histórico de mensagens (' + historico.length + ')',
        colunas: [
          { campo: 'remetente', rotulo: 'Remetente', tipo: 'texto' },
          { campo: 'visibilidade', rotulo: 'Visibilidade', tipo: 'texto' },
          { campo: 'mensagem', rotulo: 'Mensagem', tipo: 'texto' },
          { campo: 'data', rotulo: 'Data/Hora', tipo: 'texto' },
          { campo: 'sla', rotulo: 'SLA (tempo de resposta)', tipo: 'texto' }
        ],
        linhas: historico,
        total: historico.length
      }
    ],
    meta: {
      total: historico.length,
      varridos: 1,
      paginas: 1,
      truncado: false,
      mensagens_parciais: false
    }
  });
}

function relNotasContatos(ids) {
  var mapa = {};
  var truncado = false;
  var inicioExec = Date.now();
  if (relPrazoEstourado(REL_RESERVA_MS + 15000)) return { mapa: {}, truncado: true };
  for (var p = 0; p < ids.length; p += 50) {
    var lote = ids.slice(p, p + 50);
    var reqs = lote.map(function (id) { return relReqParams('/contacts/' + id + '/notes'); });
    var respostas = relFetchAll(reqs);
    for (var r = 0; r < lote.length; r++) {
      var resp = respostas[r];
      if (!resp || resp.getResponseCode() !== 200) { mapa[lote[r]] = '__PENDENTE__'; continue; }
      var notas = [];
      try { notas = JSON.parse(resp.getContentText()) || []; } catch (e) { notas = []; }
      mapa[lote[r]] = notas.map(function (n) { return relTexto(n.content); })
        .filter(function (s) { return !!s; }).join('\n\n');
    }
    if (Date.now() - inicioExec > REL_GUARDA_MS || relPrazoEstourado(REL_RESERVA_MS + 15000)) { truncado = true; break; }
  }
  if (truncado) {
    for (var tr = 0; tr < ids.length; tr++) {
      if (mapa[ids[tr]] === undefined) mapa[ids[tr]] = '__PENDENTE__';
    }
  }
  return { mapa: mapa, truncado: truncado };
}

function relRelatorioContatos(def) {
  if (typeof cisuObjetosPublicados_ === 'function') return relRelatorioContatosSupabase_();
  var inicioExec = Date.now();
  var contatos = [];
  var truncado = false;
  var paginas = 0;

  // 1) Primeira pagina: descobre o total de contatos e quantas paginas existem.
  var primeiro = relReq('/contacts?page=1');
  var lista1 = relLista(primeiro);
  var dados1 = relDados(primeiro) || {};
  var totalContatos = Number(dados1.meta && dados1.meta.count ? dados1.meta.count : 0);
  var totalPaginas = lista1.length < 15
    ? 1
    : (totalContatos > 0 ? Math.ceil(totalContatos / 15) : 80);

  paginas = 1;
  contatos = contatos.concat(lista1);

  // 2) Demais paginas em paralelo, em lotes, respeitando a guarda de tempo.
  for (var iniPag = 2; iniPag <= totalPaginas; iniPag += 10) {
    if (Date.now() - inicioExec > REL_GUARDA_MS || relPrazoEstourado(REL_RESERVA_MS + 30000)) { truncado = true; break; }
    var fimPag = Math.min(iniPag + 9, totalPaginas);
    var reqs = [];
    for (var pg = iniPag; pg <= fimPag; pg++) reqs.push(relReqParams('/contacts?page=' + pg));
    var respostas = relFetchAll(reqs);
    var parar = false;
    for (var q = 0; q < respostas.length; q++) {
      paginas++;
      var itensPag = relLista(respostas[q]);
      if (!itensPag.length) { truncado = true; parar = true; break; }
      contatos = contatos.concat(itensPag);
    }
    if (parar) break;
  }

  var notasInfo = relNotasContatos(contatos.map(function (c) { return c.id; }));
  var notas = notasInfo.mapa;

  var linhas = contatos.map(function (c) {
    var aa = c.additional_attributes || {};
    var ca = c.custom_attributes || {};
    var biografia = relTexto(aa.description) || relTexto(c.location) || relTexto(ca.biografia);
    var empresa = relTexto(aa.company_name) || relTexto(ca.empresa);
    var tipo = relTexto(ca.tipo_contato) || relTexto(aa.tipo_contato);
    return {
      id: c.id,
      nome: relTexto(c.name),
      email: relTexto(c.email),
      biografia: biografia,
      empresa: empresa,
      tipo_contato: tipo,
      notas: (notas[c.id] === undefined) ? 'Sem notas cadastradas' : (notas[c.id] === '__PENDENTE__' ? 'Notas não carregadas — limite de tempo ou falha de leitura' : (notas[c.id] || 'Sem notas cadastradas')),
      criado_em: relEpochFmt(c.created_at)
    };
  });

  linhas.sort(function (a, b) { return b.id - a.id; });

  var colunas = [
    { campo: 'id', rotulo: 'ID', tipo: 'numero' },
    { campo: 'nome', rotulo: 'Nome Cadastrado', tipo: 'texto' },
    { campo: 'email', rotulo: 'E-mail Cadastrado', tipo: 'texto' },
    { campo: 'biografia', rotulo: 'Biografia', tipo: 'texto' },
    { campo: 'empresa', rotulo: 'Empresa (Unid. Operacional)', tipo: 'texto' },
    { campo: 'tipo_contato', rotulo: 'Tipo de Contato', tipo: 'texto' },
    { campo: 'notas', rotulo: 'Notas (Unid. Operacional)', tipo: 'texto' },
    { campo: 'criado_em', rotulo: 'Criado em', tipo: 'texto' }
  ];

  return relOk({
    titulo: 'Cadastro de usuários',
    blocos: [relBloco('Contatos cadastrados', colunas, linhas)],
    meta: {
      total: linhas.length,
      varridos: contatos.length,
      paginas: paginas,
      truncado: truncado || notasInfo.truncado,
      mensagens_parciais: false
    }
  });
}

/* =====================================================================
 * 11. CONSULTA PERSONALIZADA (CONSTRUTOR SEM SQL)
 * ===================================================================== */

function relPrecisaMensagens(def) {
  var campos = (def.colunas || []).concat(def.ordem || []);
  (def.filtros || []).forEach(function (f) { if (f && f.campo) campos.push(f.campo); });
  (def.selecao || []).forEach(function (item) { if (item && item.campo) campos.push(item.campo); });
  if (def.agrupar) campos.push(def.agrupar);
  (def.metricas || []).forEach(function (m) { if (m && m.campo) campos.push(m.campo); });
  relCamposArvore(def.filtros_arvore, campos);
  for (var i = 0; i < campos.length; i++) {
    if (campos[i] === 'titulo' || campos[i] === 'resumo' || campos[i] === 'usuario' || campos[i] === 'empresa') return true;
  }
  return false;
}

function relPrecisaPontos(def) {
  var campos = (def.colunas || []).concat(def.ordem || []);
  (def.filtros || []).forEach(function (f) { if (f && f.campo) campos.push(f.campo); });
  (def.selecao || []).forEach(function (item) { if (item && item.campo) campos.push(item.campo); });
  if (def.agrupar) campos.push(def.agrupar);
  (def.metricas || []).forEach(function (m) { if (m && m.campo) campos.push(m.campo); });
  relCamposArvore(def.filtros_arvore, campos);
  for (var i = 0; i < campos.length; i++) {
    if (campos[i] === 'pe_afetado') return true;
  }
  return false;
}

/* Le a coluna Q (Pontos de Entrega Afetados) da planilha de controle e
 * monta o mapa chamado -> pontos. Usado quando a consulta filtra/exibe
 * pe_afetado, campo que nao vem da API do Chatwoot. */
function relMapaPontosEntrega_(exigirLeitura) {
  var mapa = {};
  try {
    var conf = relConfig_();
    var ss = SpreadsheetApp.openById(conf.PLANILHA_ID);
    var aba = ss.getSheetByName(conf.ABA_REGISTROS || 'Página1');
    if (!aba) {
      if (exigirLeitura) throw new Error('Aba de registros não encontrada para ler os pontos de entrega.');
      return mapa;
    }
    var ultima = aba.getLastRow();
    if (ultima < 2) return mapa;
    var valores = aba.getRange(2, 2, ultima - 1, 16).getValues();
    for (var i = 0; i < valores.length; i++) {
      var id = relTexto(valores[i][0]).replace(/^#/, '').trim();
      var pe = relTexto(valores[i][15]).trim();
      if (id && pe) mapa[id] = pe;
    }
  } catch (e) {
    if (exigirLeitura) throw e;
    return {};
  }
  return mapa;
}

function relPreencherPontos(regs) {
  var faltam = regs.filter(function (r) { return r.pe_afetado === undefined; });
  if (!faltam.length) return;
  var mapa = relMapaPontosEntrega_();
  faltam.forEach(function (r) { r.pe_afetado = mapa[String(r.id)] || ''; });
}

function relColunasSelecionadas(campos) {
  var nomes = (campos && campos.length)
    ? campos
    : ['protocolo', 'status', 'tipo_ocorrencia', 'gerencia', 'unidade', 'data_inicio', 'data_conclusao', 'duracao', 'responsabilidade'];
  var cols = [];
  nomes.forEach(function (nome) {
    for (var i = 0; i < REL_CAMPOS_BUILDER.length; i++) {
      if (REL_CAMPOS_BUILDER[i].campo === nome) { cols.push(REL_CAMPOS_BUILDER[i]); break; }
    }
  });
  return cols.length ? cols : REL_COLS_PADRAO;
}

function relOrdenar(regs, campo, direcao) {
  if (!campo) return regs;
  var dir = relTexto(direcao).toLowerCase() === 'desc' ? -1 : 1;
  return regs.slice().sort(function (a, b) {
    var va = a[campo];
    var vb = b[campo];
    var na = relValorNumerico(va);
    var nb = relValorNumerico(vb);
    if (!isNaN(na) && !isNaN(nb) && relTexto(va) !== '' && relTexto(vb) !== '') return (na - nb) * dir;
    var sa = relNorm(va);
    var sb = relNorm(vb);
    return (sa < sb ? -1 : sa > sb ? 1 : 0) * dir;
  });
}

function relExecutarLivre(def) {
  def = def || {};
  var campoData = relTexto(def.campo_data) || 'data_conclusao';
  var temPeriodo = !!(relTexto(def.data_inicio) || relTexto(def.data_fim));
  var periodo = temPeriodo ? relPeriodo(def) : { ini: '', fim: '' };
  var ini = periodo.ini;
  var fim = periodo.fim;

  var conjunto = relBuscarConjunto({
    dataFim: fim || '',
    limiteMs: temPeriodo ? (relTs(ini, '00:00') - REL_MARGEM_DIAS * 86400000) : 0
  });

  var coleta = relRegistros(conjunto.itens, {
    filtro: function (r) {
      if (!temPeriodo) return true;
      var v = relDataISO(r[campoData]);
      if (!v) return false;
      return v >= ini && v <= fim;
    },
    mensagens: relPrecisaMensagens(def)
  });

  if (relPrecisaPontos(def)) relPreencherPontos(coleta.regs);

  var regs = relAplicarFiltros(coleta.regs, def.filtros || []);
  if (def.filtros_arvore) regs = relAplicarFiltrosArvore(regs, def.filtros_arvore);

  var total = regs.length;
  var limite = Math.min(Math.max(Number(def.limite) || 500, 1), REL_LIMITE_LINHAS);
  var blocos = [];
  var agrupado = relAgrupar(regs, def);

  if (agrupado) {
    var linhasAgrupadas = agrupado.linhas;

    /* No modo SQL, o LIMIT vale para as linhas de dados; o TOTAL continua no fim. */
    if (def.tipo === 'sql' && !agrupado.global) {
      var temTotal = (def.metricas || []).length > 0;
      var linhaTotal = temTotal ? linhasAgrupadas[linhasAgrupadas.length - 1] : null;
      var linhasDados = temTotal ? linhasAgrupadas.slice(0, -1) : linhasAgrupadas;
      linhasDados = linhasDados.slice(0, limite);
      if (linhaTotal) linhasDados.push(linhaTotal);
      linhasAgrupadas = linhasDados;
    }

    var tituloGrupo = agrupado.global
      ? 'Total geral'
      : (def.agrupar ? 'Resultado agrupado por ' + relRotuloCampo(def.agrupar) : 'Resultado');

    blocos.push({
      titulo: tituloGrupo,
      colunas: agrupado.colunas,
      linhas: linhasAgrupadas,
      total: agrupado.global ? 1 : agrupado.linhas.length
    });
  } else {
    var cols = def.selecao ? relColunasSql(def.selecao) : relColunasSelecionadas(def.colunas);
    var ordenados = relOrdenar(regs, def.ordem, def.direcao);
    var exibidos = ordenados.slice(0, limite);
    blocos.push({
      titulo: 'Resultado',
      colunas: cols,
      linhas: relProjetar(exibidos, cols),
      total: total,
      exibidos: exibidos.length
    });
  }

  return relOk({
    titulo: relTexto(def.nome) || 'Consulta personalizada',
    blocos: blocos,
    meta: {
      periodo: temPeriodo ? relDataBR(ini) + ' a ' + relDataBR(fim) : '',
      varridos: conjunto.itens.length,
      paginas: conjunto.paginas,
      truncado: conjunto.truncado === true,
      mensagens_parciais: coleta.mensagensParciais === true,
      total: total,
      limite: limite,
      campo_data: campoData
    }
  });
}

/* =====================================================================
 * 12. CONSULTAS SALVAS (ABA "Consultas")
 * ===================================================================== */

function relAbaConsultas() {
  var conf = relConfig_();
  var ss = SpreadsheetApp.openById(conf.PLANILHA_ID);
  var aba = ss.getSheetByName(REL_ABA_CONSULTAS);
  if (!aba) {
    aba = ss.insertSheet(REL_ABA_CONSULTAS);
    aba.appendRow(['ID', 'NOME', 'DESCRICAO', 'DEFINICAO', 'CRIADO_POR', 'CRIADO_EM', 'ATUALIZADO_EM']);
    aba.getRange(1, 1, 1, 7).setFontWeight('bold');
    aba.setFrozenRows(1);
    aba.setColumnWidth(1, 140);
    aba.setColumnWidth(2, 220);
    aba.setColumnWidth(3, 320);
    aba.setColumnWidth(4, 420);
  }
  return aba;
}

function relLerConsultasBrutas() {
  var aba = relAbaConsultas();
  var ultima = aba.getLastRow();
  if (ultima < 2) return [];
  var valores = aba.getRange(2, 1, ultima - 1, 7).getValues();
  return valores.map(function (row, idx) {
    return {
      linha: idx + 2,
      id: relTexto(row[0]),
      nome: relTexto(row[1]),
      descricao: relTexto(row[2]),
      definicao_raw: row[3],
      criado_por: relTexto(row[4]),
      criado_em: row[5] instanceof Date ? Utilities.formatDate(row[5], Session.getScriptTimeZone(), 'yyyy-MM-dd HH:mm:ss') : relTexto(row[5]),
      atualizado_em: row[6] instanceof Date ? Utilities.formatDate(row[6], Session.getScriptTimeZone(), 'yyyy-MM-dd HH:mm:ss') : relTexto(row[6])
    };
  }).filter(function (q) { return q.id || q.nome; });
}

function relListarConsultas() {
  return relLerConsultasBrutas().map(function (q) {
    var def = null;
    try { def = q.definicao_raw ? JSON.parse(q.definicao_raw) : null; } catch (e) { def = null; }
    return {
      id: q.id,
      nome: q.nome,
      descricao: q.descricao,
      definicao: def,
      criado_por: q.criado_por,
      criado_em: q.criado_em,
      atualizado_em: q.atualizado_em
    };
  });
}

function relObterConsulta(id) {
  var alvo = relTexto(id);
  if (!alvo) return null;
  var consultas = relListarConsultas();
  for (var i = 0; i < consultas.length; i++) {
    if (consultas[i].id === alvo) return consultas[i];
  }
  return null;
}

function relParseDados(e) {
  var raw = (e && e.parameter) ? e.parameter.data : '';
  if (!raw) return {};
  try { return JSON.parse(raw); } catch (err) {
    throw new Error('Os dados enviados são inválidos: ' + err.message);
  }
}

function relSalvarConsulta(e) {
  try {
    var dados = relParseDados(e);
    var nome = relTexto(dados.nome);
    var definicao = dados.definicao || dados.def || null;
    if (!nome) throw new Error('Informe um nome para a consulta.');
    if (!definicao || typeof definicao !== 'object') throw new Error('A definição da consulta não foi enviada.');

    if (definicao.tipo === 'sql') {
      if (!relTexto(definicao.sql)) throw new Error('O texto da consulta SQL não foi enviado.');
      var parsedSql = relSqlParse(definicao.sql);
      parsedSql.nome = definicao.nome || nome;
      parsedSql.data_inicio = definicao.data_inicio;
      parsedSql.data_fim = definicao.data_fim;
      parsedSql.campo_data = definicao.campo_data || parsedSql.campo_data;
      parsedSql.limite = definicao.limite || parsedSql.limite;
      definicao = parsedSql;
    } else if (!definicao.colunas || !definicao.colunas.length) {
      if (!definicao.metricas || !definicao.metricas.length) {
        throw new Error('Selecione ao menos uma coluna, uma métrica ou salve uma consulta SQL.');
      }
    }

    var id = relTexto(dados.id);
    var agora = relAgora();
    var usuario = '';
    try { usuario = Session.getActiveUser().getEmail() || ''; } catch (e2) { usuario = ''; }
    var aba = relAbaConsultas();
    var brutas = relLerConsultasBrutas();
    var existente = null;
    for (var i = 0; i < brutas.length; i++) {
      if (id && brutas[i].id === id) { existente = brutas[i]; break; }
    }

    var json = JSON.stringify(definicao);

    if (existente) {
      aba.getRange(existente.linha, 2, 1, 6).setValues([[nome, relTexto(dados.descricao), json, existente.criado_por || usuario, existente.criado_em || agora, agora]]);
      return relOk({ consulta: { id: existente.id, nome: nome, descricao: relTexto(dados.descricao), definicao: definicao, atualizado_em: agora } });
    }

    id = id || ('q' + Date.now() + Math.floor(Math.random() * 900) + 100);
    aba.appendRow([id, nome, relTexto(dados.descricao), json, usuario, agora, agora]);
    return relOk({ consulta: { id: id, nome: nome, descricao: relTexto(dados.descricao), definicao: definicao, criado_em: agora, atualizado_em: agora } });
  } catch (err) {
    return relErro(err);
  }
}

function relExcluirConsulta(e) {
  try {
    var dados = relParseDados(e);
    var id = relTexto(dados.id);
    if (!id) throw new Error('Informe a consulta que deseja excluir.');
    var aba = relAbaConsultas();
    var brutas = relLerConsultasBrutas();
    for (var i = 0; i < brutas.length; i++) {
      if (brutas[i].id === id) {
        aba.deleteRow(brutas[i].linha);
        return relOk({ id: id, excluida: true });
      }
    }
    throw new Error('Consulta não encontrada.');
  } catch (err) {
    return relErro(err);
  }
}

function relRelatorioAuditoriaSupabase_(periodo) {
  var itens = cisuObjetosPublicados_('conversa').map(function (x) { return x.dados; });
  var colunas = [
    'Protocolo/Chamado', 'Unidade Operacional', 'Aberto Por', 'Tipo Ocorrência', 'Tipo Serviço',
    'Inconformidades_Encontradas', 'Qtd_Erros', 'Concessionária Energia', 'Protocolo Energia',
    'Início Lançado', 'Conclusão Lançada', 'CISU Abertura', 'CISU Fechamento'
  ];
  var linhas = [];
  var selecionadas = [];
  itens.forEach(function (conv) {
    var criado = Number(conv.created_at);
    if (!isFinite(criado) || criado <= 0) return;
    var diaLocal = Utilities.formatDate(new Date(criado * 1000), 'Etc/GMT+3', 'yyyy-MM-dd');
    if (diaLocal < periodo.ini || diaLocal > periodo.fim) return;
    selecionadas.push(conv);
  });
  var varridos = selecionadas.length;
  var duplicados = auditoriaMapaDuplicados(selecionadas);
  selecionadas.forEach(function (conv) {
    var d = conv.custom_attributes || {};
    var falhas = auditoriaRegrasBanco(d, conv.status)
      .concat(auditoriaFalhasDuplicidade(d, conv.id, duplicados));
    if (!falhas.length) return;
    linhas.push({
      'Protocolo/Chamado': '#' + conv.id,
      'Unidade Operacional': auditoriaValor(d.unidade_operacional, ''),
      'Aberto Por': auditoriaValor(d.tipo_contato, ''),
      'Tipo Ocorrência': auditoriaValor(d.tipo_ocorrencia, ''),
      'Tipo Serviço': auditoriaValor(d.tipo_servico, ''),
      'Inconformidades_Encontradas': falhas.join(' | '),
      'Qtd_Erros': falhas.length,
      'Concessionária Energia': auditoriaValor(d.concessionaria_de_energia, ''),
      'Protocolo Energia': auditoriaValor(d.protocolo_energia, ''),
      'Início Lançado': auditoriaDataHoraBanco(d.data_ocorrencia, d.hora_ocorrencia),
      'Conclusão Lançada': auditoriaDataHoraBanco(d.data_conclusao, d.hora_conclusao),
      'CISU Abertura': auditoriaValor(d.cisu_abertura, ''),
      'CISU Fechamento': auditoriaValor(d.cisu_fechamento, '')
    });
  });
  return relOk({ titulo: 'Consulta Análise Auditoria',
    blocos: [{ titulo: 'Inconformidades encontradas', colunas: colunas.map(function (n) {
      return { campo: n, rotulo: n.replace(/_/g, ' '), tipo: n === 'Qtd_Erros' ? 'numero' : 'texto' };
    }), linhas: linhas, total: linhas.length }],
    meta: { periodo: relDataBR(periodo.ini) + ' a ' + relDataBR(periodo.fim), varridos: varridos,
      total: linhas.length, truncado: false, observacao: 'Fonte: carga publicada do Chatwoot no Supabase.' } });
}

function relRelatorioDossieSupabase_(def) {
  var id = String((def && def.conversa) || '').replace(/[^0-9]/g, '');
  if (!id) throw new Error('Informe o número do chamado para montar o dossiê.');
  var encontrados = cisuObjetosPublicados_('conversa', 'id=eq.' + id);
  if (!encontrados.length) throw new Error('Chamado #' + id + ' não encontrado na carga publicada do Supabase.');
  var conversa = encontrados[0].dados;
  var msgsMapa = cisuMensagensPublicadas_([id]);
  var mensagens = msgsMapa[id] || [];
  var info = relExtrairMensagem(mensagens);
  var r = relRegistro(conversa, info);
  var resumoLinhas = [
    { campo: 'Número do Chamado', valor: '#' + conversa.id }, { campo: 'Título', valor: r.titulo },
    { campo: 'Usuário', valor: r.usuario }, { campo: 'Empresa', valor: r.empresa }, { campo: 'Unidade', valor: r.unidade },
    { campo: 'Status', valor: r.status }, { campo: 'Programada', valor: r.programada }, { campo: 'Cancelado', valor: r.cancelado },
    { campo: 'Tipo de Ocorrência', valor: r.tipo_ocorrencia }, { campo: 'Percentual de redução', valor: r.percentual_reducao },
    { campo: 'Tipo de Serviço', valor: r.tipo_servico }, { campo: 'Responsabilidade', valor: r.responsabilidade },
    { campo: 'Início', valor: relDataBR(r.data_inicio) + (r.hora_inicio ? ' ' + r.hora_inicio : '') },
    { campo: 'Previsão de retorno', valor: relDataBR(r.data_retorno) + (r.hora_retorno ? ' ' + r.hora_retorno : '') },
    { campo: 'Conclusão', valor: relDataBR(r.data_conclusao) + (r.hora_conclusao ? ' ' + r.hora_conclusao : '') },
    { campo: 'Duração', valor: r.duracao }, { campo: 'Concessionária de Energia', valor: r.concessionaria },
    { campo: 'Protocolo de Energia', valor: r.protocolo_energia }, { campo: 'CISU de Abertura', valor: r.cisu_abertura },
    { campo: 'CISU de Fechamento', valor: r.cisu_fechamento }, { campo: 'Criado em', valor: r.criado_em },
    { campo: 'Resumo da Ocorrência', valor: r.resumo }, { campo: 'Informações Adicionais', valor: r.informacoes_adicionais }
  ];
  var historico = [];
  var anterior = 0;
  mensagens.forEach(function (m) {
    var criado = Number(m.created_at) || 0;
    historico.push({ remetente: relRemetenteMensagem(m), visibilidade: m.private ? 'Privada (Nota Interna)' : 'Pública',
      mensagem: relLimparMensagem(m), data: relEpochFmt(criado),
      sla: anterior ? relFmtDur(Math.max(0, criado - anterior)) : '00:00:00 (primeira mensagem)' });
    anterior = criado;
  });
  return relOk({ titulo: 'Dossi? do chamado #' + conversa.id, blocos: [
    { titulo: 'Resumo do chamado', colunas: [{ campo: 'campo', rotulo: 'Campo', tipo: 'texto' }, { campo: 'valor', rotulo: 'Conteúdo', tipo: 'texto' }], linhas: resumoLinhas, total: resumoLinhas.length },
    { titulo: 'Histórico de mensagens (' + historico.length + ')', colunas: [
      { campo: 'remetente', rotulo: 'Remetente', tipo: 'texto' }, { campo: 'visibilidade', rotulo: 'Visibilidade', tipo: 'texto' },
      { campo: 'mensagem', rotulo: 'Mensagem', tipo: 'texto' }, { campo: 'data', rotulo: 'Data/Hora', tipo: 'texto' },
      { campo: 'sla', rotulo: 'SLA (tempo de resposta)', tipo: 'texto' }], linhas: historico, total: historico.length }
  ], meta: { total: historico.length, varridos: 1, paginas: 1, truncado: false, mensagens_parciais: false } });
}

function relRelatorioContatosSupabase_() {
  var contatos = cisuObjetosPublicados_('contato').map(function (x) { return x.dados; });
  var notas = {};
  cisuObjetosPublicados_('nota_contato').forEach(function (x) {
    var id = String(x.conversa_id || '');
    if (!notas[id]) notas[id] = [];
    if (x.dados && x.dados.content) notas[id].push(relTexto(x.dados.content));
  });
  var linhas = contatos.map(function (c) {
    var aa = c.additional_attributes || {}, ca = c.custom_attributes || {};
    var textos = (notas[String(c.id)] || []).filter(Boolean);
    return { id: c.id, nome: relTexto(c.name), email: relTexto(c.email),
      biografia: relTexto(aa.description) || relTexto(c.location) || relTexto(ca.biografia),
      empresa: relTexto(aa.company_name) || relTexto(ca.empresa),
      tipo_contato: relTexto(ca.tipo_contato) || relTexto(aa.tipo_contato),
      notas: textos.length ? textos.join('\n\n') : 'Sem notas cadastradas', criado_em: relEpochFmt(c.created_at) };
  });
  linhas.sort(function (a, b) { return Number(b.id) - Number(a.id); });
  var colunas = [
    { campo: 'id', rotulo: 'ID', tipo: 'numero' }, { campo: 'nome', rotulo: 'Nome Cadastrado', tipo: 'texto' },
    { campo: 'email', rotulo: 'E-mail Cadastrado', tipo: 'texto' }, { campo: 'biografia', rotulo: 'Biografia', tipo: 'texto' },
    { campo: 'empresa', rotulo: 'Empresa (Unid. Operacional)', tipo: 'texto' }, { campo: 'tipo_contato', rotulo: 'Tipo de Contato', tipo: 'texto' },
    { campo: 'notas', rotulo: 'Notas (Unid. Operacional)', tipo: 'texto' }, { campo: 'criado_em', rotulo: 'Criado em', tipo: 'texto' }
  ];
  return relOk({ titulo: 'Cadastro de usuários', blocos: [relBloco('Contatos cadastrados', colunas, linhas)],
    meta: { total: linhas.length, varridos: contatos.length, paginas: Math.ceil(contatos.length / 15), truncado: false, mensagens_parciais: false } });
}

/* =====================================================================
 * 13. AÇÕES PÚBLICAS (CHAMADAS PELO doGet / doPost)
 * ===================================================================== */

function relExecutar(e) {
  try {
    relIniciarPrazo();
    var p = (e && e.parameter) || {};
    if (p.id === 'padrao_situacao' && padraoConfigurado_()) return padraoSituacao_();
    return relExecutarDef({
      id: relTexto(p.id),
      salva: relTexto(p.salva),
      data_inicio: relTexto(p.inicio),
      data_fim: relTexto(p.fim),
      conversa: relTexto(p.conversa),
      criterio: relTexto(p.criterio),
      limite: p.limite
    });
  } catch (err) {
    return relErro(err);
  }
}

function relTestarConsulta(e) {
  try {
    relIniciarPrazo();
    var dados = relParseDados(e);
    var definicao = dados.definicao || dados.def || dados;
    return relExecutarLivre(definicao);
  } catch (err) {
    return relErro(err);
  }
}
