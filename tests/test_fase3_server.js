'use strict';

const assert = require('assert');
const { deveReconciliarNoInicio } = require('../worker/server');
const { carregarConfig } = require('../worker/lib/config');

const INTERVALO = 12 * 3600 * 1000;
const AGORA = Date.parse('2026-12-24T01:30:00.000Z');

function grupoReconcileInicio() {
  // Sem estado ou estado inválido: roda.
  assert.strictEqual(deveReconciliarNoInicio(null, AGORA, INTERVALO), true);
  assert.strictEqual(deveReconciliarNoInicio({}, AGORA, INTERVALO), true);
  assert.strictEqual(deveReconciliarNoInicio({ ultima_em: 'data-invalida' }, AGORA, INTERVALO), true);

  // Reconciliação completa e recente: não repete.
  const completaRecente = {
    ultima_em: new Date(AGORA - 60 * 60 * 1000).toISOString(),
    completo: true, status: 'ok'
  };
  assert.strictEqual(deveReconciliarNoInicio(completaRecente, AGORA, INTERVALO), false);

  // Completa, mas vencida pelo intervalo: roda.
  const completaVencida = {
    ultima_em: new Date(AGORA - INTERVALO - 1).toISOString(),
    completo: true, status: 'ok'
  };
  assert.strictEqual(deveReconciliarNoInicio(completaVencida, AGORA, INTERVALO), true);

  // Parcial recente (orçamento esgotado): precisa rodar de novo.
  assert.strictEqual(deveReconciliarNoInicio({
    ultima_em: new Date(AGORA - 10 * 60 * 1000).toISOString(),
    completo: false, status: 'parcial'
  }, AGORA, INTERVALO), true);

  // Estado inconsistente: não considerar concluído.
  assert.strictEqual(deveReconciliarNoInicio({
    ultima_em: new Date(AGORA - 10 * 60 * 1000).toISOString(),
    completo: true, status: 'parcial'
  }, AGORA, INTERVALO), true);
  assert.strictEqual(deveReconciliarNoInicio({
    ultima_em: new Date(AGORA - 10 * 60 * 1000).toISOString(),
    status: 'ok'
  }, AGORA, INTERVALO), true);
}

function grupoConfigReconcile() {
  const padrao = carregarConfig({});
  assert.strictEqual(padrao.reconcileBudgetMs, 900000);

  const personalizado = carregarConfig({ RECONCILE_BUDGET_MS: '600000' });
  assert.strictEqual(personalizado.reconcileBudgetMs, 600000);

  const limitado = carregarConfig({ RECONCILE_BUDGET_MS: '99999999' });
  assert.strictEqual(limitado.reconcileBudgetMs, 1800000);

  // A reconciliação é a única rotina que captura alterações sem mudança de
  // last_activity_at (atributos personalizados, status, equipe); por isso o
  // padrão é de 15 min, e não 12 h.
  assert.strictEqual(padrao.reconcileIntervalMs, 15 * 60 * 1000);

  const intervalo = carregarConfig({ SYNC_RECONCILE_INTERVAL_MS: '600000' });
  assert.strictEqual(intervalo.reconcileIntervalMs, 600000);

  assert.strictEqual(carregarConfig({ SYNC_RECONCILE_INTERVAL_MS: '1000' }).reconcileIntervalMs, 60000);
  assert.strictEqual(carregarConfig({ SYNC_RECONCILE_INTERVAL_MS: '99999999999' }).reconcileIntervalMs, 7 * 24 * 3600 * 1000);
}

grupoReconcileInicio();
grupoConfigReconcile();
console.log('FASE 3 SERVER: 2 grupos ALL PASSED');
