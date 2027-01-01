'use strict';

// disponibilidadeMotorista — autoridade ÚNICA da disponibilidade do motorista
// (migration 139: Disponível/Descansando/Férias + horário de chamada + pausa
// automática em viagem). Usada pela chamada de frete (distribuição, aceite,
// inserção manual, GET/PUT do próprio motorista) e pelo dispatch de campanha
// (elegibilidade e aceite), para a regra nunca divergir entre os dois fluxos.
//
// Sem a migration 139 NÃO existe preferência persistida: quem lê cai no
// padrão (disponivel, sem horário, pausa ligada) e sinaliza
// _semMigration139/schema_139_pendente — nunca finge que uma preferência foi
// gravada. Quem grava patch novo sem a 139 recebe erro explícito de quem
// chama (ver freightCallService.atualizarDisponibilidade).

const COLUNAS_139 = Object.freeze([
  'disponibilidade_status',
  'disponibilidade_ate',
  'horario_chamada_inicio_min',
  'horario_chamada_fim_min',
  'fuso_offset_min',
  'pausa_automatica_descanso',
]);
const PADRAO_COLUNA_139 = new RegExp(COLUNAS_139.join('|'), 'i');
const SELECT_139 = COLUNAS_139.join(', ');

function textoErroDb(error) {
  return [error?.message, error?.details, error?.hint].filter(Boolean).join(' ');
}

// Detecção da 139 pendente por CÓDIGO + COLUNA (mesmo padrão da 132):
// 42703 = undefined_column (Postgres), PGRST204 = coluna fora do schema
// cache (PostgREST). Erro com outro código citando a coluna (ex.: 42501
// permission denied) NÃO é migration pendente — é grant/RLS e propaga.
function ehColuna139Ausente(error) {
  if (!error || !['42703', 'PGRST204'].includes(error.code)) return false;
  return PADRAO_COLUNA_139.test(textoErroDb(error));
}

// Regra pura. Ordem do motivo é deliberada: status (descansando/férias) e
// horário vencem a pausa em viagem — incluir_em_viagem só pode dispensar
// 'em_viagem_descanso', nunca um descanso/férias/fora de horário que por
// acaso também esteja em viagem.
function avaliarDisponibilidade(m = {}, agora = new Date(), emViagem = false) {
  const status = m.disponibilidade_status || 'disponivel';
  if (status !== 'disponivel') {
    const ate = m.disponibilidade_ate ? new Date(m.disponibilidade_ate) : null;
    if (!ate || Number.isNaN(ate.getTime()) || agora < ate) {
      return { disponivel: false, motivo: status };
    }
  }
  const ini = m.horario_chamada_inicio_min;
  const fim = m.horario_chamada_fim_min;
  if (Number.isInteger(ini) && Number.isInteger(fim) && ini !== fim) {
    const local = new Date(agora.getTime() + (Number(m.fuso_offset_min ?? -180)) * 60000);
    const min = local.getUTCHours() * 60 + local.getUTCMinutes();
    const dentro = ini < fim ? (min >= ini && min < fim) : (min >= ini || min < fim);
    if (!dentro) return { disponivel: false, motivo: 'fora_do_horario' };
  }
  if (emViagem && m.pausa_automatica_descanso !== false) {
    return { disponivel: false, motivo: 'em_viagem_descanso' };
  }
  return { disponivel: true, motivo: null };
}

const MOTIVO_TEXTO = Object.freeze({
  descansando: 'descansando',
  ferias: 'de férias',
  fora_do_horario: 'fora do seu horário de chamada',
  em_viagem_descanso: 'em viagem, com a pausa automática de descanso ligada',
});

function textoMotivo(motivo) {
  return MOTIVO_TEXTO[motivo] || 'indisponível para chamadas';
}

// Lê a linha do motorista com as colunas da 139. empresaId opcional: o
// autônomo externo é avaliado pela PRÓPRIA linha (empresa dele), nunca pela
// empresa chamadora. Retorna { motorista, error } — error só para falha de
// banco que não seja a 139 pendente; sem a 139, motorista vem com
// _semMigration139=true e os campos no padrão implícito (ausentes).
async function buscarMotoristaDisponibilidade(supabase, {
  motoristaId, empresaId = null, colunasExtras = '',
} = {}) {
  const extras = colunasExtras ? `, ${colunasExtras}` : '';
  const montar = (com139) => {
    let q = supabase.from('motoristas')
      .select(`id, empresa_id, status_cadastro, disponivel_desde${extras}${com139 ? `, ${SELECT_139}` : ''}`)
      .eq('id', motoristaId);
    if (empresaId) q = q.eq('empresa_id', empresaId);
    return q.maybeSingle();
  };
  const { data, error } = await montar(true);
  if (!error) return { motorista: data || null, error: null };
  if (!ehColuna139Ausente(error)) return { motorista: null, error };
  const fb = await montar(false);
  if (fb.error) return { motorista: null, error: fb.error };
  return {
    motorista: fb.data ? { ...fb.data, _semMigration139: true } : null,
    error: null,
  };
}

// O motorista pode receber/aceitar chamada agora?
// - sem linha de motorista: não bloqueia aqui (a RPC de aceite é a
//   autoridade de ownership/existência da oferta);
// - sem a 139: não há preferência persistida para respeitar — não bloqueia,
//   mas sinaliza schema139Pendente para quem chama ser honesto na resposta;
// - incluirEmViagem dispensa SOMENTE em_viagem_descanso.
async function verificarDisponibilidadeMotorista(supabase, {
  motoristaId, empresaId = null, incluirEmViagem = false, agora = new Date(),
} = {}) {
  const { motorista, error } = await buscarMotoristaDisponibilidade(supabase, {
    motoristaId, empresaId,
  });
  if (error) return { ok: false, erroBanco: error, motivo: null, motorista: null };
  if (!motorista) {
    return { ok: true, motivo: null, motorista: null, schema139Pendente: false };
  }
  const { data: viagens, error: viagemError } = await supabase
    .from('fretes').select('id')
    .eq('motorista_id', motoristaId).eq('status', 'ativo').limit(1);
  if (viagemError) {
    return { ok: false, erroBanco: viagemError, motivo: null, motorista };
  }
  const emViagem = Array.isArray(viagens) && viagens.length > 0;
  const avaliacao = avaliarDisponibilidade(motorista, agora, emViagem);
  const dispensado = incluirEmViagem === true && avaliacao.motivo === 'em_viagem_descanso';
  return {
    ok: avaliacao.disponivel || dispensado,
    motivo: avaliacao.disponivel || dispensado ? null : avaliacao.motivo,
    motorista,
    emViagem,
    schema139Pendente: motorista._semMigration139 === true,
  };
}

module.exports = {
  COLUNAS_139,
  SELECT_139,
  ehColuna139Ausente,
  avaliarDisponibilidade,
  textoMotivo,
  buscarMotoristaDisponibilidade,
  verificarDisponibilidadeMotorista,
};
