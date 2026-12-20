const test = require('node:test');
const assert = require('node:assert/strict');
const { validarCodigoEmpresa, reivindicarMotorista } = require('../services/motoristaCodigoService');
const { gerarCodigoConvite, normalizarCodigoConvite } = require('../utils/codigoConvite');

const CPF = '52998224725'; // CPF válido de teste

function mockSupabase(cenario = {}) {
  const chamadas = { updates: [], authUpdates: [] };
  const empresa = cenario.empresa === undefined
    ? { id: 'emp-1', nome: 'Transportes Teste', codigo_convite: 'MATO-A1B2C3', status: 'ativo', arquivada_em: null }
    : cenario.empresa;
  const usuario = cenario.usuario === undefined
    ? { id: 'user-1', nome: 'Motorista Teste', email: 'mot@teste.com', tipo: 'motorista', status: 'ativo', empresa_id: 'emp-1', senha_temporaria: true }
    : cenario.usuario;
  const motorista = cenario.motorista === undefined
    ? { id: 'user-1', empresa_id: 'emp-1', cpf: CPF, status_cadastro: 'aprovado' }
    : cenario.motorista;

  const supabase = {
    auth: { admin: {
      async getUserById() { return { data: { user: { email_confirmed_at: cenario.emailConfirmado === false ? null : '2026-12-20T00:00:00Z' } }, error: null }; },
      async updateUserById(id, patch) { chamadas.authUpdates.push({ id, patch }); return { error: cenario.authError || null }; },
    } },
    from(tabela) {
      const chain = {
        _update: null,
        select() { return this; },
        eq() { return this; },
        ilike() { return this; },
        not() { return this; },
        update(patch) { this._update = patch; chamadas.updates.push({ tabela, patch }); return this; },
        async maybeSingle() {
          if (tabela === 'motoristas') return { data: motorista, error: null };
          return { data: null, error: null };
        },
        then(resolve) {
          if (this._update) return resolve({ error: (cenario.updateErrors || {})[tabela] || null });
          if (tabela === 'empresas') return resolve({ data: empresa ? [empresa] : [], error: null });
          if (tabela === 'usuarios') return resolve({ data: usuario ? [usuario] : [], error: null });
          return resolve({ data: null, error: null });
        },
      };
      return chain;
    },
  };
  return { supabase, chamadas };
}

const notif = { criarParaUsuario: () => Promise.resolve(), criarParaEmpresa: () => Promise.resolve() };
const base = { codigo_convite: 'mato a1b2c3', email: 'MOT@teste.com', cpf: '529.982.247-25', senha: 'senha123' };

test('gerarCodigoConvite: formato MATO-XXXXXX', () => {
  for (let i = 0; i < 50; i++) assert.match(gerarCodigoConvite(), /^MATO-[A-Z0-9]{6}$/);
  assert.equal(normalizarCodigoConvite(' mato-a1 b2c3 '), 'MATOA1B2C3');
});

test('validar código: identifica a empresa sem expor dados sensíveis', async () => {
  const { supabase } = mockSupabase();
  const r = await validarCodigoEmpresa(supabase, 'MATOA1B2C3');
  assert.deepEqual(r, { ok: true, empresa_nome: 'Transportes Teste' });
});

test('validar código inválido e empresa suspensa', async () => {
  const { supabase } = mockSupabase();
  assert.equal((await validarCodigoEmpresa(supabase, 'MATO-ZZZZZZ')).status, 400);
  const suspensa = mockSupabase({ empresa: { id: 'emp-1', nome: 'X', codigo_convite: 'MATO-A1B2C3', status: 'suspenso', arquivada_em: null } });
  assert.equal((await validarCodigoEmpresa(suspensa.supabase, 'MATO-A1B2C3')).status, 400);
});

test('reivindicar: cadastro prévio ativa, define senha e limpa temporária', async () => {
  const { supabase, chamadas } = mockSupabase();
  const r = await reivindicarMotorista(supabase, base, notif);
  assert.equal(r.ok, true);
  assert.equal(r.empresa_nome, 'Transportes Teste');
  assert.equal(chamadas.authUpdates.length, 1);
  assert.equal(chamadas.authUpdates[0].patch.password, 'senha123');
  assert.equal(chamadas.authUpdates[0].patch.email_confirm, undefined);
  assert.ok(chamadas.updates.some((u) => u.tabela === 'usuarios' && u.patch.senha_temporaria === false));
});

test('reivindicar: conta já ativada não é tomada só com código (idempotência)', async () => {
  const { supabase, chamadas } = mockSupabase({
    usuario: { id: 'user-1', nome: 'M', email: 'mot@teste.com', tipo: 'motorista', status: 'ativo', empresa_id: 'emp-1', senha_temporaria: false },
  });
  const r = await reivindicarMotorista(supabase, base, notif);
  assert.equal(r.status, 409);
  assert.equal(chamadas.authUpdates.length, 0);
});

test('reivindicar: CPF divergente e cadastro inexistente não ativam', async () => {
  const divergente = mockSupabase({ motorista: { id: 'user-1', empresa_id: 'emp-1', cpf: '11144477735', status_cadastro: 'aprovado' } });
  assert.equal((await reivindicarMotorista(divergente.supabase, base, notif)).status, 400);
  assert.equal(divergente.chamadas.authUpdates.length, 0);

  const semCadastro = mockSupabase({ usuario: null });
  assert.equal((await reivindicarMotorista(semCadastro.supabase, base, notif)).status, 404);
});

test('reivindicar: CPF inválido e senha curta barrados antes de qualquer escrita', async () => {
  const { supabase, chamadas } = mockSupabase();
  assert.equal((await reivindicarMotorista(supabase, { ...base, cpf: '123' }, notif)).status, 400);
  assert.equal((await reivindicarMotorista(supabase, { ...base, senha: '123' }, notif)).status, 400);
  assert.equal(chamadas.authUpdates.length, 0);
});

test('reivindicar: motorista inativo e empresa arquivada barrados', async () => {
  const inativo = mockSupabase({
    usuario: { id: 'user-1', nome: 'M', email: 'mot@teste.com', tipo: 'motorista', status: 'inativo', empresa_id: 'emp-1', senha_temporaria: true },
  });
  assert.equal((await reivindicarMotorista(inativo.supabase, base, notif)).status, 403);

  const arquivada = mockSupabase({ empresa: { id: 'emp-1', nome: 'X', codigo_convite: 'MATO-A1B2C3', status: 'ativo', arquivada_em: '2026-12-01' } });
  assert.equal((await reivindicarMotorista(arquivada.supabase, base, notif)).status, 400);
});

test('reivindicar: e-mail não validado não ativa', async () => {
  const { supabase, chamadas } = mockSupabase({ emailConfirmado: false });
  const r = await reivindicarMotorista(supabase, base, notif);
  assert.equal(r.status, 403);
  assert.equal(r.codigo, 'email_nao_confirmado');
  assert.equal(chamadas.authUpdates.length, 0);
});
