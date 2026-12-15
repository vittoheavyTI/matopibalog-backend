'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {
  DashboardLayoutError, normalizarWidgets, obterLayout, salvarLayout, removerLayout,
} = require('../services/dashboard/dashboardLayoutService');

const widget = (patch = {}) => ({
  id: 'w1', tipo: 'contador', metrica: 'pendencias-abertas', titulo: 'Pendências',
  cor: '#185428', x: 0, y: 0, w: 3, h: 2, ...patch,
});

// Supabase falso mínimo: tabelas em memória com a cadeia usada pelo serviço.
function fakeSupabase({ missing = false } = {}) {
  const tabelas = { dashboard_layouts: [], dashboard_layout_events: [] };
  let seq = 0;
  const erroMissing = { code: 'PGRST205', message: "Could not find the table 'public.dashboard_layouts' in the schema cache" };
  function from(tabela) {
    const filtros = [];
    const aplicar = (linhas) => linhas.filter((l) => filtros.every(([campo, valor, op]) => (
      op === 'is' ? l[campo] === valor : l[campo] === valor
    )));
    const builder = {
      select: () => builder,
      eq: (campo, valor) => { filtros.push([campo, valor, 'eq']); return builder; },
      is: (campo, valor) => { filtros.push([campo, valor, 'is']); return builder; },
      maybeSingle: async () => (missing
        ? { data: null, error: erroMissing }
        : { data: aplicar(tabelas[tabela])[0] || null, error: null }),
      insert: (registro) => {
        if (missing) return { select: () => ({ single: async () => ({ data: null, error: erroMissing }) }), then: undefined };
        const linha = { id: `id-${++seq}`, created_at: '2026-12-12T12:00:00Z', ...registro };
        tabelas[tabela].push(linha);
        return {
          select: () => ({ single: async () => ({ data: linha, error: null }) }),
          then: (resolve) => resolve({ data: null, error: null }),
        };
      },
      update: (patch) => ({
        eq: (campo, valor) => ({
          select: () => ({
            single: async () => {
              const linha = tabelas[tabela].find((l) => l[campo] === valor);
              Object.assign(linha, patch);
              return { data: linha, error: null };
            },
          }),
        }),
      }),
      delete: () => ({
        eq: async (campo, valor) => {
          tabelas[tabela] = tabelas[tabela].filter((l) => l[campo] !== valor);
          return { data: null, error: null };
        },
      }),
    };
    return builder;
  }
  return { from, tabelas };
}

test('validação rejeita tipo/métrica desconhecidos, sobreposição e fora da grade', () => {
  assert.equal(normalizarWidgets([widget()]).length, 1);
  for (const entrada of [
    [],
    [widget({ tipo: 'pizza' })],
    [widget({ metrica: 'lucro' })],
    [widget({ cor: 'verde' })],
    [widget({ titulo: 'x'.repeat(49) })],
    [widget({ x: 10, w: 3 })],
    [widget(), widget({ id: 'w2', x: 1 })],
    [widget(), widget()],
  ]) {
    assert.throws(() => normalizarWidgets(entrada),
      (e) => e instanceof DashboardLayoutError && e.status === 422);
  }
});

test('precedência: pessoal vence modelo da empresa; sem pessoal vale o modelo', async () => {
  const supabase = fakeSupabase();
  const base = { empresaId: 'e1', usuarioId: 'u1', actorId: 'u1' };
  assert.equal((await obterLayout(supabase, base)).fonte, null);

  await salvarLayout(supabase, { ...base, escopo: 'empresa', widgets: [widget({ titulo: 'Modelo' })] });
  let leitura = await obterLayout(supabase, base);
  assert.equal(leitura.fonte, 'empresa');
  assert.equal(leitura.efetivo[0].titulo, 'Modelo');

  await salvarLayout(supabase, { ...base, escopo: 'pessoal', widgets: [widget({ titulo: 'Meu' })] });
  leitura = await obterLayout(supabase, base);
  assert.equal(leitura.fonte, 'pessoal');
  assert.equal(leitura.efetivo[0].titulo, 'Meu');
  // Outro usuário da mesma empresa continua no modelo.
  assert.equal((await obterLayout(supabase, { empresaId: 'e1', usuarioId: 'u2' })).fonte, 'empresa');

  // Atualizar não duplica linha; remover o pessoal volta ao modelo.
  await salvarLayout(supabase, { ...base, escopo: 'pessoal', widgets: [widget({ titulo: 'Meu 2' })] });
  assert.equal(supabase.tabelas.dashboard_layouts.filter((l) => l.escopo === 'pessoal').length, 1);
  assert.deepEqual(await removerLayout(supabase, { ...base, escopo: 'pessoal' }), { removed: true });
  assert.equal((await obterLayout(supabase, base)).fonte, 'empresa');

  // Auditoria: saved empresa, saved pessoal, saved pessoal, removed pessoal.
  const eventos = supabase.tabelas.dashboard_layout_events;
  assert.deepEqual(eventos.map((e) => `${e.escopo}:${e.action}`),
    ['empresa:saved', 'pessoal:saved', 'pessoal:saved', 'pessoal:removed']);
  assert.equal(eventos[3].previous_widgets[0].titulo, 'Meu 2');
  assert.equal(eventos[3].new_widgets, null);
});

test('antes da migration: leitura available=false e escrita 503 claro', async () => {
  const supabase = fakeSupabase({ missing: true });
  const base = { empresaId: 'e1', usuarioId: 'u1', actorId: 'u1' };
  assert.equal((await obterLayout(supabase, base)).available, false);
  await assert.rejects(
    salvarLayout(supabase, { ...base, escopo: 'pessoal', widgets: [widget()] }),
    (e) => e instanceof DashboardLayoutError && e.status === 503
      && e.code === 'dashboard_layout_migration_pending',
  );
});

test('migration 095 é aditiva, idempotente e com RLS', () => {
  const sql = fs.readFileSync(
    path.join(__dirname, '..', 'migrations', '095_dashboard_layouts.sql'), 'utf8');
  assert.match(sql, /CREATE TABLE IF NOT EXISTS public\.dashboard_layouts/);
  assert.match(sql, /CREATE UNIQUE INDEX IF NOT EXISTS dashboard_layouts_pessoal_unico/);
  assert.match(sql, /CREATE UNIQUE INDEX IF NOT EXISTS dashboard_layouts_empresa_unico/);
  assert.match(sql, /ENABLE ROW LEVEL SECURITY/);
  assert.doesNotMatch(sql, /DROP TABLE|DELETE FROM|TRUNCATE/i);
});


test('rotas de layout exigem tickets.view_all (só super-admin e Analistas)', () => {
  const fonte = fs.readFileSync(path.join(__dirname, '..', 'routes', 'dashboard.js'), 'utf8');
  const rotasLayout = fonte.split('\n').filter((l) => l.includes("'/layout"));
  assert.equal(rotasLayout.length, 5);
  for (const rota of rotasLayout) {
    assert.match(rota, /requirePermission\('tickets\.view_all'\)/);
  }
  assert.doesNotMatch(fonte, /layout[^\n]*company\.settings\.manage/);
});

test('pessoal sem empresa (super-admin): salva, lê, atualiza e remove seguindo a conta', async () => {
  const supabase = fakeSupabase();
  const base = { empresaId: null, usuarioId: 'super1', actorId: 'super1' };
  assert.equal((await obterLayout(supabase, base)).fonte, null);

  await salvarLayout(supabase, { ...base, escopo: 'pessoal', widgets: [widget({ titulo: 'Painel do super' })] });
  let leitura = await obterLayout(supabase, base);
  assert.equal(leitura.available, true);
  assert.equal(leitura.fonte, 'pessoal');
  assert.equal(leitura.empresa, null);
  assert.equal(leitura.efetivo[0].titulo, 'Painel do super');
  assert.equal(supabase.tabelas.dashboard_layouts[0].empresa_id, null);

  // Outro usuário sem empresa não enxerga o layout alheio.
  assert.equal((await obterLayout(supabase, { empresaId: null, usuarioId: 'super2' })).fonte, null);

  await salvarLayout(supabase, { ...base, escopo: 'pessoal', widgets: [widget({ titulo: 'Painel 2' })] });
  assert.equal(supabase.tabelas.dashboard_layouts.length, 1);
  assert.deepEqual(await removerLayout(supabase, { ...base, escopo: 'pessoal' }), { removed: true });
  assert.equal((await obterLayout(supabase, base)).fonte, null);
});

test('modelo da empresa sem empresa vinculada é 422 claro (salvar e remover)', async () => {
  const supabase = fakeSupabase();
  const base = { empresaId: null, usuarioId: 'super1', actorId: 'super1' };
  await assert.rejects(
    salvarLayout(supabase, { ...base, escopo: 'empresa', widgets: [widget()] }),
    (e) => e instanceof DashboardLayoutError && e.status === 422 && e.code === 'sem_empresa',
  );
  await assert.rejects(
    removerLayout(supabase, { ...base, escopo: 'empresa' }),
    (e) => e instanceof DashboardLayoutError && e.status === 422 && e.code === 'sem_empresa',
  );
});

test('migration 114 é aditiva/idempotente e libera pessoal sem empresa com RLS', () => {
  const sql = fs.readFileSync(
    path.join(__dirname, '..', 'migrations', '114_dashboard_layout_sem_empresa.sql'), 'utf8');
  assert.match(sql, /ALTER COLUMN empresa_id DROP NOT NULL/);
  assert.match(sql, /dashboard_layouts_pessoal_sem_empresa_unico/);
  assert.match(sql, /empresa_id IS NULL AND usuario_id = auth\.uid\(\)/);
  assert.doesNotMatch(sql, /DROP TABLE|DELETE FROM|TRUNCATE/i);
});
