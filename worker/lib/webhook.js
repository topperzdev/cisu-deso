'use strict';

const crypto = require('crypto');
const { inteiroPositivo } = require('./chatwoot');

// Eventos assinados pelo Chatwoot que interessam à Consulta Padrão e aos
// relatórios de contatos. Os demais eventos são ignorados sem erro.
const EVENTOS_RELEVANTES = [
  'conversation_created',
  'conversation_status_changed',
  'conversation_updated',
  'message_created',
  'message_updated',
  'contact_created',
  'contact_updated'
];

function validarAssinatura(opcoes) {
  const opt = opcoes || {};
  const secret = opt.secret;
  const timestamp = opt.timestamp === undefined || opt.timestamp === null ? '' : String(opt.timestamp).trim();
  const assinatura = opt.signature === undefined || opt.signature === null ? '' : String(opt.signature).trim();
  if (!secret || !timestamp || !assinatura) return false;
  if (!/^\d+$/.test(timestamp)) return false;
  const m = assinatura.match(/^sha256=([0-9a-fA-F]{64})$/);
  if (!m) return false;

  const tolerancia = Number(opt.toleranceSeconds) || 0;
  if (tolerancia > 0) {
    const agora = Number.isFinite(Number(opt.nowSeconds)) ? Number(opt.nowSeconds) : Math.floor(Date.now() / 1000);
    let ts = Number(timestamp);
    if (!Number.isFinite(ts)) return false;
    if (ts > 1e12) ts = Math.floor(ts / 1000);
    if (Math.abs(agora - ts) > tolerancia) return false;
  }

  const corpo = Buffer.isBuffer(opt.rawBody) ? opt.rawBody.toString('utf8') : String(opt.rawBody == null ? '' : opt.rawBody);
  const esperado = crypto.createHmac('sha256', String(secret))
    .update(timestamp + '.' + corpo, 'utf8')
    .digest('hex');
  const recebido = m[1].toLowerCase();
  if (recebido.length !== esperado.length) return false;
  try {
    return crypto.timingSafeEqual(Buffer.from(recebido, 'utf8'), Buffer.from(esperado, 'utf8'));
  } catch (e) {
    return false;
  }
}

function primeiroId() {
  for (let i = 0; i < arguments.length; i++) {
    const n = inteiroPositivo(arguments[i]);
    if (n) return n;
  }
  return 0;
}

function extrairEvento(payload) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    return { relevante: false, evento: '', tipo: '', motivo: 'payload_invalido' };
  }
  const evento = String(payload.event || '').trim();
  if (!evento) return { relevante: false, evento: '', tipo: '', motivo: 'sem_evento' };
  if (EVENTOS_RELEVANTES.indexOf(evento) === -1) {
    return { relevante: false, evento: evento, tipo: '', motivo: 'evento_ignorado' };
  }

  if (evento.indexOf('contact_') === 0) {
    const contato = payload.contact && typeof payload.contact === 'object' ? payload.contact : null;
    const interno = payload.payload && typeof payload.payload === 'object' ? payload.payload : null;
    const contatoId = primeiroId(
      contato && contato.id,
      payload.id,
      interno && (interno.contact ? interno.contact.id : interno.id)
    );
    if (!contatoId) return { relevante: false, evento: evento, tipo: 'contato', motivo: 'id_ausente' };
    return {
      relevante: true, evento: evento, tipo: 'contato',
      conversaId: 0, contatoId: contatoId, mensagemId: 0
    };
  }

  if (evento.indexOf('message_') === 0) {
    const conversa = payload.conversation && typeof payload.conversation === 'object' ? payload.conversation : null;
    const conversaId = primeiroId(
      conversa && conversa.id,
      payload.conversation_id,
      payload.conversa_id
    );
    const remetente = payload.sender && typeof payload.sender === 'object' ? payload.sender : null;
    const metaConversa = conversa && conversa.meta && typeof conversa.meta === 'object' ? conversa.meta : null;
    const remetenteConversa = metaConversa && metaConversa.sender && typeof metaConversa.sender === 'object' ? metaConversa.sender : null;
    const meta = payload.meta && typeof payload.meta === 'object' ? payload.meta : null;
    const remetenteMeta = meta && meta.sender && typeof meta.sender === 'object' ? meta.sender : null;
    const contatoId = primeiroId(
      remetente && remetente.id,
      remetenteMeta && remetenteMeta.id,
      remetenteConversa && remetenteConversa.id
    );
    const mensagemId = primeiroId(payload.id, payload.message && payload.message.id);
    if (!conversaId) {
      return { relevante: false, evento: evento, tipo: 'mensagem', motivo: 'id_ausente' };
    }
    return {
      relevante: true, evento: evento, tipo: 'mensagem',
      conversaId: conversaId, contatoId: contatoId, mensagemId: mensagemId
    };
  }

  return extrairEventoConversa(payload, evento);
}

function extrairEventoConversa(payload, evento) {
  const interna = payload.conversation && typeof payload.conversation === 'object' ? payload.conversation : null;
  const envolto = payload.payload && typeof payload.payload === 'object' ? payload.payload : null;
  const conversaId = primeiroId(
    payload.id,
    interna && interna.id,
    envolto && envolto.id,
    envolto && envolto.conversation && envolto.conversation.id
  );
  if (!conversaId) {
    return { relevante: false, evento: evento, tipo: 'conversa', motivo: 'id_ausente' };
  }
  const base = envolto && envolto.conversation ? envolto.conversation : (interna || payload);
  const meta = base && base.meta && typeof base.meta === 'object' ? base.meta : null;
  const remetente = meta && meta.sender && typeof meta.sender === 'object' ? meta.sender : null;
  const contatoId = primeiroId(
    remetente && remetente.id,
    payload.contact && payload.contact.id,
    payload.contact_id,
    payload.sender && payload.sender.id
  );
  return {
    relevante: true, evento: evento, tipo: 'conversa',
    conversaId: conversaId, contatoId: contatoId, mensagemId: 0
  };
}

module.exports = {
  EVENTOS_RELEVANTES: EVENTOS_RELEVANTES,
  validarAssinatura: validarAssinatura,
  extrairEvento: extrairEvento
};
