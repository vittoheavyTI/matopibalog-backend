// Simulação A2 (2026-12-19): RPCs REAIS da chamada Uber (migration 129) +
// colunas da 132 contra Postgres descartável — aceite concorrente, frações
// multi-coleta, recusa, expiração, grants e idempotência das migrations.
// Nunca roda contra produção: exige DATABASE_URL do Postgres efêmero (CI ou
// local descartável). Setup não-destrutivo (stubs IF NOT EXISTS + limpeza só
// das linhas semeadas aqui) para coexistir com a suíte tests-pg inteira.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const CONN = process.env.DATABASE_URL;

if (!CONN) {
  if (process.env.CI) {
    test('freight call RPC 129 PG exige DATABASE_URL na CI', () => {
      assert.fail('DATABASE_URL ausente em CI; teste 129 nao pode ser pulado');
    });
  } else {
    test('freight call RPC 129 PG (pulado: sem DATABASE_URL local)', { skip: true }, () => {});
  }
} else {
  const pg = await import('pg');
  registrar(pg.default ?? pg);
}

function registrar(pg) {
  const { Pool } = pg;
  const here = dirname(fileURLToPath(import.meta.url));
  const migration = (name) => readFileSync(join(here, '..', 'migrations', name), 'utf8');
  const pool = new Pool({ connectionString: CONN, max: 6 });

  const EMP_A = '12900000-0000-4000-a000-000000000001';
  const EMP_B = '12900000-0000-4000-a000-000000000002';
  const GESTOR = '12900000-0000-4000-a000-000000000101';
  const MOT = [1, 2, 3, 4].map((n) => `12900000-0000-4000-a000-00000000020${n}`);
  let seq = 0;
  const uid = () => `12900000-0000-4000-a000-${String(++seq).padStart(12, '0')}`;

  async function limparSeed() {
    await pool.query('DELETE FROM public.freight_calls WHERE empresa_id IN ($1, $2)', [EMP_A, EMP_B])
      .catch(() => {});
    await pool.query('DELETE FROM public.motoristas WHERE id = ANY($1)', [MOT]).catch(() => {});
    await pool.query('DELETE FROM public.usuarios WHERE id = ANY($1)', [[GESTOR, ...MOT]])
      .catch(() => {});
    await pool.query('DELETE FROM public.empresas WHERE id IN ($1, $2)', [EMP_A, EMP_B])
      .catch(() => {});
  }

  before(async () => {
    // Papéis do Supabase + stubs mínimos das tabelas pré-existentes das quais
    // 129/131/132 dependem (só cria o que faltar; em CI com schema aplicado,
    // as tabelas reais já existem e nada é sobrescrito).
    await pool.query(`
      DO $$ BEGIN CREATE ROLE anon NOLOGIN; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
      DO $$ BEGIN CREATE ROLE authenticated NOLOGIN; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
      DO $$ BEGIN CREATE ROLE service_role NOLOGIN; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
      CREATE TABLE IF NOT EXISTS public.empresas (id uuid PRIMARY KEY);
      CREATE TABLE IF NOT EXISTS public.usuarios (id uuid PRIMARY KEY);
      ALTER TABLE public.usuarios ADD COLUMN IF NOT EXISTS empresa_id uuid;
      ALTER TABLE public.usuarios ADD COLUMN IF NOT EXISTS tipo text;
      ALTER TABLE public.usuarios ADD COLUMN IF NOT EXISTS is_super_admin boolean NOT NULL DEFAULT false;
      CREATE TABLE IF NOT EXISTS public.motoristas (id uuid PRIMARY KEY);
      ALTER TABLE public.motoristas ADD COLUMN IF NOT EXISTS empresa_id uuid;
      ALTER TABLE public.motoristas ADD COLUMN IF NOT EXISTS status_cadastro text;
      CREATE TABLE IF NOT EXISTS public.fleet_assets (id uuid PRIMARY KEY);
      CREATE TABLE IF NOT EXISTS public.vehicle_compositions (id uuid PRIMARY KEY);
      CREATE TABLE IF NOT EXISTS public.fretes (id uuid PRIMARY KEY);
    `);
    // Helpers RLS citados pelas policies da 129: só cria se ainda não existirem
    // (nunca substitui a definição real já aplicada por outra migration).
    await pool.query(`
      CREATE SCHEMA IF NOT EXISTS auth;
      DO $$ BEGIN
        IF NOT EXISTS (SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
                       WHERE n.nspname = 'auth' AND p.proname = 'uid') THEN
          CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE
            AS $f$ SELECT NULLIF(current_setting('request.jwt.claim.sub', true), '')::uuid $f$;
        END IF;
        IF NOT EXISTS (SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
                       WHERE n.nspname = 'public' AND p.proname = 'rls_is_super_admin') THEN
          CREATE FUNCTION public.rls_is_super_admin() RETURNS boolean LANGUAGE sql STABLE
            SECURITY DEFINER SET search_path = public
            AS $f$ SELECT COALESCE((SELECT is_super_admin FROM usuarios WHERE id = auth.uid()), false) $f$;
        END IF;
        IF NOT EXISTS (SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
                       WHERE n.nspname = 'public' AND p.proname = 'rls_is_company_admin') THEN
          CREATE FUNCTION public.rls_is_company_admin() RETURNS boolean LANGUAGE sql STABLE
            SECURITY DEFINER SET search_path = public
            AS $f$ SELECT COALESCE((SELECT tipo = 'admin' FROM usuarios WHERE id = auth.uid()), false) $f$;
        END IF;
        IF NOT EXISTS (SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
                       WHERE n.nspname = 'public' AND p.proname = 'rls_empresa_id') THEN
          CREATE FUNCTION public.rls_empresa_id() RETURNS uuid LANGUAGE sql STABLE
            SECURITY DEFINER SET search_path = public
            AS $f$ SELECT empresa_id FROM usuarios WHERE id = auth.uid() $f$;
        END IF;
      END $$;
    `);

    // Migrations REAIS, duas vezes: a segunda aplicação prova a idempotência
    // declarada nos cabeçalhos (reaplicar não pode quebrar nem duplicar).
    for (let rodada = 0; rodada < 2; rodada += 1) {
      await pool.query(migration('129_chamada_frete_uber.sql'));
      await pool.query(migration('131_motoristas_ativados_chamada.sql'));
      await pool.query(migration('132_chamada_valor_comissao_externo.sql'));
    }

    await limparSeed();
    await pool.query('INSERT INTO public.empresas (id) VALUES ($1), ($2)', [EMP_A, EMP_B]);
    await pool.query(
      'INSERT INTO public.usuarios (id, empresa_id) VALUES ($1, $2)',
      [GESTOR, EMP_A],
    );
    for (const mot of MOT) {
      await pool.query('INSERT INTO public.usuarios (id, empresa_id) VALUES ($1, $2)', [mot, EMP_A]);
      await pool.query(
        `INSERT INTO public.motoristas (id, empresa_id, status_cadastro)
         VALUES ($1, $2, 'aprovado')`,
        [mot, EMP_A],
      );
    }
  });

  after(async () => {
    await limparSeed();
    await pool.end();
  });

  async function criarChamada({
    caminhoes = 1, pontos = [], peso = 20000, expiraEmMinutos = 30,
    empresaId = EMP_A, clientRequestId = null, modalidade = 'valor_fixo_caminhao',
    escopo = 'frota_propria',
  } = {}) {
    const id = uid();
    await pool.query(
      `INSERT INTO public.freight_calls
         (id, empresa_id, origem, destino, pontos_coleta, peso_total_kg,
          valor_por_caminhao, modalidade_valor, valor_unitario, escopo_motoristas,
          caminhoes_necessarios, status, expires_at, client_request_id, created_by)
       VALUES ($1, $2, 'Fazenda A', 'Armazem B', $3::jsonb, $4, 3000, $5, 3000, $6,
               $7, 'aberta', now() + ($8 || ' minutes')::interval, $9, $10)`,
      [id, empresaId, JSON.stringify(pontos), peso, modalidade, escopo,
        caminhoes, String(expiraEmMinutos), clientRequestId, GESTOR],
    );
    return id;
  }

  async function criarOferta(callId, motoristaId, capacidadeKg = 20000) {
    const id = uid();
    await pool.query(
      `INSERT INTO public.freight_call_offers
         (id, empresa_id, call_id, motorista_id, capacidade_kg, status)
       VALUES ($1, $2, $3, $4, $5, 'pendente')`,
      [id, EMP_A, callId, motoristaId, capacidadeKg],
    );
    return id;
  }

  async function aceitar(offerId, motoristaId, client = pool) {
    const { rows } = await client.query(
      'SELECT public.freight_call_accept($1, $2) AS r', [offerId, motoristaId],
    );
    return rows[0].r;
  }

  async function recusar(offerId, motoristaId, reason = null) {
    const { rows } = await pool.query(
      'SELECT public.freight_call_decline($1, $2, $3) AS r', [offerId, motoristaId, reason],
    );
    return rows[0].r;
  }

  test('129/131/132 aplicadas 2x: colunas 132, checks e grants service_role-only', async () => {
    const { rows: colunas } = await pool.query(
      `SELECT table_name, column_name FROM information_schema.columns
        WHERE table_schema = 'public'
          AND ((table_name = 'freight_calls' AND column_name IN
                 ('modalidade_valor', 'valor_unitario', 'escopo_motoristas',
                  'origem_latitude', 'origem_longitude'))
            OR (table_name = 'freight_call_offers' AND column_name IN
                 ('motorista_empresa_id', 'vinculo_tipo', 'distancia_origem_km',
                  'toneladas_estimadas', 'valor_bruto_estimado', 'mostrar_valor',
                  'comissao_percentual', 'valor_motorista_estimado')))`,
    );
    assert.equal(colunas.length, 13);

    // CHECKs da 132 rejeitam modalidade/escopo fora do domínio.
    await assert.rejects(criarChamada({ modalidade: 'por_km' }), (e) => e.code === '23514');
    await assert.rejects(criarChamada({ escopo: 'todos' }), (e) => e.code === '23514');

    const { rows: [grants] } = await pool.query(`
      SELECT
        has_function_privilege('anon', 'public.freight_call_accept(uuid,uuid)', 'EXECUTE') AS anon_accept,
        has_function_privilege('authenticated', 'public.freight_call_accept(uuid,uuid)', 'EXECUTE') AS auth_accept,
        has_function_privilege('service_role', 'public.freight_call_accept(uuid,uuid)', 'EXECUTE') AS svc_accept,
        has_function_privilege('anon', 'public.freight_call_decline(uuid,uuid,text)', 'EXECUTE') AS anon_decline,
        has_function_privilege('service_role', 'public.freight_call_decline(uuid,uuid,text)', 'EXECUTE') AS svc_decline,
        has_table_privilege('anon', 'public.freight_calls', 'SELECT') AS anon_calls,
        has_table_privilege('authenticated', 'public.freight_call_offers', 'SELECT') AS auth_offers,
        has_table_privilege('service_role', 'public.freight_calls', 'SELECT') AS svc_calls,
        (SELECT relrowsecurity FROM pg_class WHERE oid = 'public.freight_calls'::regclass) AS rls_calls,
        (SELECT relrowsecurity FROM pg_class WHERE oid = 'public.freight_call_offers'::regclass) AS rls_offers
    `);
    assert.deepEqual(grants, {
      anon_accept: false, auth_accept: false, svc_accept: true,
      anon_decline: false, svc_decline: true,
      anon_calls: false, auth_offers: false, svc_calls: true,
      rls_calls: true, rls_offers: true,
    });
  });

  test('aceite concorrente na última vaga: exatamente um vence, demais perdem a oferta', async () => {
    const callId = await criarChamada({ caminhoes: 1 });
    const ofertas = [];
    for (const mot of MOT.slice(0, 3)) ofertas.push(await criarOferta(callId, mot));

    const clients = await Promise.all([pool.connect(), pool.connect(), pool.connect()]);
    try {
      const resultados = await Promise.all(
        ofertas.map((offerId, i) => aceitar(offerId, MOT[i], clients[i])),
      );
      const vencedores = resultados.filter((r) => r.ok === true);
      assert.equal(vencedores.length, 1);
      assert.equal(vencedores[0].code, 'aceita');
      assert.equal(vencedores[0].confirmados, 1);
      assert.equal(vencedores[0].chamada_status, 'preenchida');
      for (const perdedor of resultados.filter((r) => r.ok !== true)) {
        assert.ok(['chamada_preenchida', 'oferta_nao_pendente'].includes(perdedor.code),
          `codigo inesperado do perdedor: ${perdedor.code}`);
      }
    } finally {
      for (const c of clients) c.release();
    }
    const { rows } = await pool.query(
      'SELECT status, count(*)::int AS n FROM public.freight_call_offers WHERE call_id = $1 GROUP BY status',
      [callId],
    );
    assert.deepEqual(Object.fromEntries(rows.map((r) => [r.status, r.n])),
      { aceita: 1, perdida: 2 });
  });

  test('frações multi-coleta na RPC: ponto fraciona entre caminhões e replay devolve as mesmas frações', async () => {
    const pontos = [
      { nome: 'Fazenda Boa Vista', endereco: 'Estrada km 12', peso_kg: 30000 },
      { nome: 'Fazenda Santa Rita', endereco: null, peso_kg: 10000 },
    ];
    const callId = await criarChamada({ caminhoes: 2, pontos, peso: 40000 });
    const o1 = await criarOferta(callId, MOT[0], 25000);
    const o2 = await criarOferta(callId, MOT[1], 20000);
    const o3 = await criarOferta(callId, MOT[2], 20000);

    const r1 = await aceitar(o1, MOT[0]);
    assert.equal(r1.ok, true);
    assert.deepEqual(r1.fracoes.map((f) => [f.sequencia, Number(f.peso_kg)]), [[1, 25000]]);
    assert.equal(r1.chamada_status, 'aberta');

    const r2 = await aceitar(o2, MOT[1]);
    assert.equal(r2.ok, true);
    assert.deepEqual(r2.fracoes.map((f) => [f.sequencia, Number(f.peso_kg)]),
      [[1, 5000], [2, 10000]]);
    assert.equal(r2.chamada_status, 'preenchida');

    const total = [...r1.fracoes, ...r2.fracoes]
      .reduce((soma, f) => soma + Number(f.peso_kg), 0);
    assert.equal(total, 40000); // nenhum kg duplicado nem órfão

    // Replay do próprio aceite: idempotente, mesmas frações, sem realocar.
    const replay = await aceitar(o1, MOT[0]);
    assert.equal(replay.ok, true);
    assert.equal(replay.code, 'ja_aceita');
    assert.deepEqual(replay.fracoes, r1.fracoes);

    // Quem perdeu não aceita depois do preenchimento.
    const tardio = await aceitar(o3, MOT[2]);
    assert.equal(tardio.ok, false);
    assert.ok(['chamada_preenchida', 'oferta_nao_pendente'].includes(tardio.code));
  });

  test('capacidade desconhecida na última vaga aloca o restante; conhecida nunca estoura', async () => {
    const pontos = [
      { nome: 'Ponto Um', endereco: null, peso_kg: 18000 },
      { nome: 'Ponto Dois', endereco: null, peso_kg: 12000 },
    ];
    const callSemCap = await criarChamada({ caminhoes: 1, pontos, peso: 30000 });
    const oSemCap = await criarOferta(callSemCap, MOT[0], null);
    const rSemCap = await aceitar(oSemCap, MOT[0]);
    assert.equal(rSemCap.ok, true);
    assert.deepEqual(rSemCap.fracoes.map((f) => [f.sequencia, Number(f.peso_kg)]),
      [[1, 18000], [2, 12000]]);

    const callComCap = await criarChamada({ caminhoes: 1, pontos, peso: 30000 });
    const oComCap = await criarOferta(callComCap, MOT[1], 20000);
    const rComCap = await aceitar(oComCap, MOT[1]);
    assert.equal(rComCap.ok, true);
    // 20t de capacidade < 30t de carga: aloca 20t e o restante fica visível
    // para nova chamada (peso_restante_kg no backend), nunca estoura.
    assert.deepEqual(rComCap.fracoes.map((f) => [f.sequencia, Number(f.peso_kg)]),
      [[1, 18000], [2, 2000]]);
  });

  test('recusa não consome vaga, é idempotente e bloqueia aceite posterior do mesmo motorista', async () => {
    const callId = await criarChamada({ caminhoes: 1 });
    const o1 = await criarOferta(callId, MOT[0]);
    const o2 = await criarOferta(callId, MOT[1]);

    const recusa = await recusar(o1, MOT[0], 'sem disponibilidade');
    assert.equal(recusa.ok, true);
    assert.equal(recusa.code, 'recusada');
    assert.equal(recusa.confirmados, 0);
    assert.equal(recusa.chamada_status, 'aberta');

    const replay = await recusar(o1, MOT[0], 'outro motivo');
    assert.equal(replay.ok, true);
    assert.equal(replay.code, 'ja_recusada');
    const { rows: [linha] } = await pool.query(
      'SELECT decline_reason FROM public.freight_call_offers WHERE id = $1', [o1],
    );
    assert.equal(linha.decline_reason, 'sem disponibilidade'); // motivo original preservado

    const aceiteAposRecusa = await aceitar(o1, MOT[0]);
    assert.equal(aceiteAposRecusa.ok, false);
    assert.equal(aceiteAposRecusa.code, 'oferta_nao_pendente');

    // A vaga continua livre para o outro motorista.
    const aceite = await aceitar(o2, MOT[1]);
    assert.equal(aceite.ok, true);
    assert.equal(aceite.chamada_status, 'preenchida');
  });

  test('oferta de outro motorista e oferta inexistente são recusadas sem mutação', async () => {
    const callId = await criarChamada({ caminhoes: 1 });
    const o1 = await criarOferta(callId, MOT[0]);
    const alheio = await aceitar(o1, MOT[1]);
    assert.deepEqual([alheio.ok, alheio.code], [false, 'oferta_de_outro_motorista']);
    const recusaAlheia = await recusar(o1, MOT[1], 'tentativa');
    assert.deepEqual([recusaAlheia.ok, recusaAlheia.code], [false, 'oferta_de_outro_motorista']);
    const inexistente = await aceitar(uid(), MOT[0]);
    assert.deepEqual([inexistente.ok, inexistente.code], [false, 'oferta_nao_encontrada']);
    const { rows: [linha] } = await pool.query(
      'SELECT status FROM public.freight_call_offers WHERE id = $1', [o1],
    );
    assert.equal(linha.status, 'pendente');
  });

  test('chamada vencida: aceite recusado como chamada_expirada sem persistir expiração', async () => {
    const callId = await criarChamada({ caminhoes: 1, expiraEmMinutos: -5 });
    const o1 = await criarOferta(callId, MOT[0]);
    const r = await aceitar(o1, MOT[0]);
    assert.deepEqual([r.ok, r.code], [false, 'chamada_expirada']);
    const { rows: [chamada] } = await pool.query(
      'SELECT status FROM public.freight_calls WHERE id = $1', [callId],
    );
    const { rows: [oferta] } = await pool.query(
      'SELECT status FROM public.freight_call_offers WHERE id = $1', [o1],
    );
    // Expiração persistida é preguiçosa (service/listagens), não da RPC.
    assert.equal(chamada.status, 'aberta');
    assert.equal(oferta.status, 'pendente');
  });

  test('unicidade: client_request_id por empresa e uma oferta por motorista na chamada', async () => {
    const req = uid();
    const callA = await criarChamada({ clientRequestId: req });
    await assert.rejects(criarChamada({ clientRequestId: req }), (e) => e.code === '23505');
    // Mesmo client_request_id em outra empresa é outra chamada.
    const callB = await criarChamada({ empresaId: EMP_B, clientRequestId: req });
    assert.notEqual(callA, callB);

    await criarOferta(callA, MOT[0]);
    await assert.rejects(criarOferta(callA, MOT[0]), (e) => e.code === '23505');
  });
}
