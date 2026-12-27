// PG real (CI pg-rpc): valida a migration 155 (RPC de restauração
// compensatória sob o advisory lock guarda_ultimo_admin) contra
// Postgres efêmero. Cobre: restauração para NULL + tipo + auditoria na
// mesma transação, CAS divergente sem sobrescrever, guarda de último
// admin, template de outra empresa, motivo fora da allowlist e ACL
// fail-closed (só service_role executa). Nunca roda contra produção:
// exige DATABASE_URL do banco de teste. A migration NÃO é aplicada em
// produção por este teste — aplicação é gate próprio.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import pg from 'pg';

const { Pool } = pg;
const CONN = process.env.DATABASE_URL;

if (!CONN) {
  test('restaurar template 155 PG (pulado: sem DATABASE_URL)', { skip: true }, () => {});
} else {
  registrar();
}

function registrar() {
  const here = dirname(fileURLToPath(import.meta.url));
  const sql155 = readFileSync(
    join(here, '..', 'migrations',
      '155_restaurar_template_anterior_guardando_ultimo_admin.sql'), 'utf8');

  const EMP = '15500000-0000-4000-a000-000000000001';
  const EMP2 = '15500000-0000-4000-a000-000000000002';
  const ADMIN = '15500000-0000-4000-a000-0000000000a1';
  const ADMIN2 = '15500000-0000-4000-a000-0000000000a2';
  const SOLO = '15500000-0000-4000-a000-0000000000b1';
  const EMP3 = '15500000-0000-4000-a000-000000000003';
  const ADM_X = '15500000-0000-4000-a000-0000000000c1';
  const ADM_Y = '15500000-0000-4000-a000-0000000000c2';

  const pool = new Pool({ connectionString: CONN });
  const tplId = async (emp, sk) => (await pool.query(
    `SELECT id FROM public.permission_templates WHERE empresa_id=$1 AND stable_key=$2`,
    [emp, sk])).rows[0].id;
  const restaurar = (uid, emp, tpl, tipo, esperado, motivo = 'vinculo_escopo_falhou') =>
    pool.query(
      // SELECT * FROM (não (func()).*): a forma com parênteses pode
      // avaliar a função volátil várias vezes — a 1ª restaura e a 2ª
      // diverge no CAS. PostgREST chama a RPC uma vez só.
      `SELECT * FROM public.restaurar_template_anterior_guardando_ultimo_admin($1,$2,$3,$4,$5,$6,$7)`,
      [uid, emp, tpl, tipo, esperado, ADMIN, motivo]);

  before(async () => {
    await pool.query(sql155);
    await pool.query(
      `INSERT INTO public.empresas (id, nome) VALUES ($1,'PG155 Emp'),($2,'PG155 Emp2'),($3,'PG155 Emp3')
       ON CONFLICT (id) DO NOTHING`, [EMP, EMP2, EMP3]);
    for (const [id, emp, tipo] of [[ADMIN, EMP, 'admin'], [ADMIN2, EMP, 'admin'], [SOLO, EMP2, 'admin'], [ADM_X, EMP3, 'admin'], [ADM_Y, EMP3, 'admin']]) {
      await pool.query(
        `INSERT INTO public.usuarios (id, empresa_id, tipo, status)
         VALUES ($1,$2,$3,'ativo')
         ON CONFLICT (id) DO UPDATE SET empresa_id=EXCLUDED.empresa_id,
           tipo=EXCLUDED.tipo, status='ativo', permission_template_id=NULL`,
        [id, emp, tipo]);
    }
    await pool.query(`SELECT public.ensure_permission_templates_for_empresa($1)`, [EMP]);
    await pool.query(`SELECT public.ensure_permission_templates_for_empresa($1)`, [EMP2]);
    await pool.query(`SELECT public.ensure_permission_templates_for_empresa($1)`, [EMP3]);
  });

  after(async () => {
    await pool.query(`UPDATE public.usuarios SET permission_template_id=NULL WHERE empresa_id IN ($1,$2,$3)`, [EMP, EMP2, EMP3]);
    await pool.query(`DELETE FROM public.permission_template_permissions WHERE template_id IN (SELECT id FROM public.permission_templates WHERE empresa_id IN ($1,$2,$3))`, [EMP, EMP2, EMP3]);
    await pool.query(`DELETE FROM public.permission_templates WHERE empresa_id IN ($1,$2,$3)`, [EMP, EMP2, EMP3]);
    await pool.query(`DELETE FROM public.usuarios WHERE empresa_id IN ($1,$2,$3)`, [EMP, EMP2, EMP3]);
    await pool.query(`DELETE FROM public.empresas WHERE id IN ($1,$2,$3)`, [EMP, EMP2, EMP3]);
    await pool.end();
  });

  test('155: restaura NULL + tipo anterior e grava auditoria na transação', async () => {
    const op = await tplId(EMP, 'operador');
    await pool.query(
      `SELECT public.atribuir_template_guardando_ultimo_admin($1,$2,$3,$4)`,
      [ADMIN, EMP, op, ADMIN2]);
    const { rows } = await restaurar(ADMIN, EMP, null, 'admin', op);
    assert.equal(rows[0].permission_template_id, null);
    assert.equal(rows[0].tipo, 'admin');
    const ev = await pool.query(
      `SELECT before_value, after_value, metadata FROM public.permission_change_events
        WHERE empresa_id=$1 AND target_id=$2
          AND metadata->>'restauracao_compensatoria'='true'
        ORDER BY occurred_at DESC LIMIT 1`, [EMP, ADMIN]);
    assert.equal(ev.rows[0].before_value, op);
    assert.equal(ev.rows[0].after_value, null);
    assert.equal(ev.rows[0].metadata.motivo, 'vinculo_escopo_falhou');
  });

  test('155: CAS divergente recusa sem sobrescrever mudança concorrente', async () => {
    const op = await tplId(EMP, 'operador');
    const adm = await tplId(EMP, 'administrador');
    await pool.query(`UPDATE public.usuarios SET permission_template_id=$2, tipo='operador' WHERE id=$1`, [ADMIN, op]);
    await assert.rejects(
      restaurar(ADMIN, EMP, null, 'admin', adm),
      /restauracao_template_divergente/);
    const { rows } = await pool.query(
      `SELECT permission_template_id, tipo FROM public.usuarios WHERE id=$1`, [ADMIN]);
    assert.equal(rows[0].permission_template_id, op, 'estado concorrente preservado');
    assert.equal(rows[0].tipo, 'operador');
  });

  test('155: restaurar não deixa a empresa sem governance admin', async () => {
    const adm = await tplId(EMP2, 'administrador');
    await pool.query(
      `UPDATE public.usuarios SET permission_template_id=$2, tipo='admin' WHERE id=$1`,
      [SOLO, adm]);
    await assert.rejects(
      restaurar(SOLO, EMP2, null, 'operador', adm),
      /ultimo_admin_da_empresa/);
    const { rows } = await pool.query(
      `SELECT permission_template_id FROM public.usuarios WHERE id=$1`, [SOLO]);
    assert.equal(rows[0].permission_template_id, adm, 'rollback da transação');
  });

  test('155: template de outra empresa e motivo fora da allowlist recusam', async () => {
    const op = await tplId(EMP, 'operador');
    const opOutra = await tplId(EMP2, 'operador');
    await pool.query(`UPDATE public.usuarios SET permission_template_id=$2, tipo='operador' WHERE id=$1`, [ADMIN, op]);
    await assert.rejects(
      restaurar(ADMIN, EMP, opOutra, 'operador', op),
      /template_nao_encontrado/);
    await assert.rejects(
      restaurar(ADMIN, EMP, null, 'admin', op, 'motivo_livre'),
      /guarda_admin_payload_invalido/);
  });

  test('155: concorrência — restaurar X × rebaixar Y nunca zera governance', async () => {
    const adm = await tplId(EMP3, 'administrador');
    const op = await tplId(EMP3, 'operador');
    await pool.query(
      `UPDATE public.usuarios SET permission_template_id=$2, tipo='admin' WHERE empresa_id=$1`,
      [EMP3, adm]);
    // Duas transações reais disputando o advisory lock da empresa:
    // restaurar X para null/operador e atribuir operador a Y. Sem o
    // lock compartilhado com a 072, as duas poderiam passar e deixar
    // a empresa sem governance admin.
    const resultados = await Promise.allSettled([
      restaurar(ADM_X, EMP3, null, 'operador', adm),
      pool.query(
        `SELECT public.atribuir_template_guardando_ultimo_admin($1,$2,$3,$4)`,
        [ADM_Y, EMP3, op, ADM_X]),
    ]);
    const sucessos = resultados.filter((r) => r.status === 'fulfilled').length;
    assert.equal(sucessos, 1, 'exatamente uma das duas passa');
    const { rows } = await pool.query(
      `SELECT public.contar_governance_admins($1) AS n`, [EMP3]);
    assert.ok(rows[0].n >= 1, 'empresa nunca fica sem governance admin');
  });

  test('155: ACL fail-closed — só service_role executa', async () => {
    const sig = 'public.restaurar_template_anterior_guardando_ultimo_admin(uuid,uuid,uuid,text,uuid,uuid,text)';
    const priv = async (role) => (await pool.query(
      `SELECT has_function_privilege($1, $2, 'EXECUTE') AS ok`, [role, sig])).rows[0].ok;
    assert.equal(await priv('service_role'), true);
    assert.equal(await priv('anon'), false);
    assert.equal(await priv('authenticated'), false);
    assert.equal(await priv('public'), false);
  });
}
