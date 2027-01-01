// Teste REAL (PostgreSQL isolado) da migration 139 (disponibilidade do
// motorista, NÃO aplicada em produção por este teste).
//
// A migration é aditiva/idempotente: 6 colunas com defaults neutros
// (disponivel/sem horário/fuso -180/pausa ligada) + CHECK de status.
// Este teste aplica a migration DUAS vezes dentro de uma transação
// (rollback no fim: o banco de teste volta ao estado anterior), confere
// defaults numa linha nova, rejeição de status inválido e a forma das
// colunas/constraint. Fixtures sintéticas; pula sem DATABASE_URL e
// recusa host Supabase.

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import pg from 'pg';

const CONN = process.env.DATABASE_URL;
const migration = readFileSync(
  join(dirname(fileURLToPath(import.meta.url)), '..', 'migrations',
    '139_disponibilidade_motorista.sql'), 'utf8');

if (!CONN) {
  test('migration 139 (pulado: sem DATABASE_URL)', { skip: true }, () => {});
} else if (/supabase\.co|pooler\.supabase/.test(CONN)) {
  test('migration 139 (recusado: DATABASE_URL de Supabase)', { skip: true }, () => {});
} else {
  registrar();
}

function registrar() {
  const client = new pg.Client({ connectionString: CONN });
  let criouMotoristas = false;
  let criouUsuarios = false;

  before(async () => {
    await client.connect();
    const { rows } = await client.query(
      `SELECT to_regclass('public.motoristas') AS m,
              to_regclass('public.usuarios') AS u`);
    criouUsuarios = !rows[0].u;
    criouMotoristas = !rows[0].m;
    // Tabelas mínimas só se ausentes (no CI vêm do 00_bootstrap_pre.sql).
    await client.query(`
      CREATE TABLE IF NOT EXISTS public.usuarios (id uuid PRIMARY KEY);
      CREATE TABLE IF NOT EXISTS public.motoristas (
        id uuid PRIMARY KEY REFERENCES public.usuarios(id) ON DELETE CASCADE,
        empresa_id uuid NULL)`);
  });

  after(async () => {
    if (criouMotoristas) await client.query('DROP TABLE IF EXISTS public.motoristas');
    if (criouUsuarios) await client.query('DROP TABLE IF EXISTS public.usuarios');
    await client.end();
  });

  test('139: aplica 2x (idempotente), defaults neutros, CHECK rejeita status inválido', async () => {
    await client.query('BEGIN');
    try {
      await client.query(migration);
      await client.query(migration); // reaplicação não pode falhar

      const { rows: colunas } = await client.query(
        `SELECT column_name, data_type, is_nullable, column_default
           FROM information_schema.columns
          WHERE table_schema = 'public' AND table_name = 'motoristas'
            AND column_name IN ('disponibilidade_status','disponibilidade_ate',
              'horario_chamada_inicio_min','horario_chamada_fim_min',
              'fuso_offset_min','pausa_automatica_descanso')
          ORDER BY column_name`);
      assert.equal(colunas.length, 6);
      const porNome = new Map(colunas.map((c) => [c.column_name, c]));
      assert.equal(porNome.get('disponibilidade_status').is_nullable, 'NO');
      assert.match(porNome.get('disponibilidade_status').column_default, /disponivel/);
      assert.equal(porNome.get('fuso_offset_min').is_nullable, 'NO');
      assert.equal(porNome.get('pausa_automatica_descanso').is_nullable, 'NO');

      const { rows: constraints } = await client.query(
        `SELECT pg_get_constraintdef(oid) AS def FROM pg_constraint
          WHERE conname = 'motoristas_disponibilidade_status_check'
            AND conrelid = 'public.motoristas'::regclass`);
      assert.equal(constraints.length, 1);
      assert.match(constraints[0].def, /descansando/);
      assert.match(constraints[0].def, /ferias/);

      const id = '13900000-0000-4000-8000-000000000139';
      await client.query('INSERT INTO public.usuarios (id) VALUES ($1) ON CONFLICT DO NOTHING', [id]);
      const { rows: inserido } = await client.query(
        `INSERT INTO public.motoristas (id) VALUES ($1)
         RETURNING disponibilidade_status, disponibilidade_ate,
           horario_chamada_inicio_min, horario_chamada_fim_min,
           fuso_offset_min, pausa_automatica_descanso`, [id]);
      assert.deepEqual(inserido[0], {
        disponibilidade_status: 'disponivel',
        disponibilidade_ate: null,
        horario_chamada_inicio_min: null,
        horario_chamada_fim_min: null,
        fuso_offset_min: -180,
        pausa_automatica_descanso: true,
      });

      await client.query('SAVEPOINT status_invalido');
      await assert.rejects(
        client.query(
          `UPDATE public.motoristas SET disponibilidade_status = 'sumido' WHERE id = $1`, [id]),
        (e) => e.code === '23514',
      );
      await client.query('ROLLBACK TO SAVEPOINT status_invalido');
    } finally {
      await client.query('ROLLBACK');
    }
  });
}
