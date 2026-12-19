'use strict';

// Layout do Dashboard editável no backend (migration 095).
// Decisão de Jordão (2026-12-12): pessoal + modelo da empresa.
// Precedência: pessoal > modelo da empresa > padrão do sistema (frontend).
// Antes da migration a leitura devolve available=false e o painel segue no
// localStorage; a escrita fica bloqueada com erro claro (503), sem derrubar
// o Dashboard.
//
// Super-admin/analista SEM empresa vinculada (migration 114): o layout
// pessoal existe com empresa_id NULL (segue a conta, não o navegador).
// Antes disso a API devolvia available=false/422 para quem não tinha
// empresa e o "Meu painel" do super-admin vivia só no localStorage do
// aparelho. Modelo da empresa continua exigindo empresa.

class DashboardLayoutError extends Error {
  constructor(status, message, code = 'dashboard_layout_error') {
    super(message);
    this.name = 'DashboardLayoutError';
    this.status = status;
    this.code = code;
  }
}

// Mesmos tipos/métricas do painel (DashboardEditavel.tsx). Valor fora da
// lista é rejeitado: layout inválido nunca vira configuração silenciosa.
const TIPOS_WIDGET = Object.freeze([
  'contador', 'contador-cor', 'contador-gradiente', 'contador-anel', 'contador-relogio',
  'relogio-analogico', 'relogio-digital',
  'barras', 'barras-horizontais', 'linha', 'area', 'donut', 'medidor', 'velocimetro', 'lista',
]);
const METRICAS = Object.freeze([
  'pendencias-abertas', 'sla-vencido', 'vencem-7-dias', 'agendadas-adiadas',
  'motoristas-em-viagem', 'motoristas-bloqueados', 'empresas-em-frete', 'incidentes-saude', 'relogio',
]);
const COLUNAS = 12;
const MAX_WIDGETS = 40;
const HEX = /^#[0-9a-fA-F]{6}$/;

const invalido = (message) => new DashboardLayoutError(422, message, 'invalid_dashboard_layout');

function normalizarWidgets(input) {
  if (!Array.isArray(input) || input.length === 0 || input.length > MAX_WIDGETS) {
    throw invalido(`Layout inválido: informe de 1 a ${MAX_WIDGETS} cards.`);
  }
  const ids = new Set();
  const widgets = input.map((w, i) => {
    if (!w || typeof w !== 'object' || Array.isArray(w)) throw invalido(`Card ${i + 1} inválido.`);
    const id = String(w.id || '').trim();
    if (!id || id.length > 64 || ids.has(id)) throw invalido(`Card ${i + 1} com identificador inválido ou repetido.`);
    ids.add(id);
    if (!TIPOS_WIDGET.includes(w.tipo)) throw invalido(`Tipo de card desconhecido: ${w.tipo}.`);
    if (!METRICAS.includes(w.metrica)) throw invalido(`Dado do card desconhecido: ${w.metrica}.`);
    const titulo = String(w.titulo || '').trim();
    if (!titulo || titulo.length > 48) throw invalido(`Título do card ${i + 1} inválido (1 a 48 caracteres).`);
    if (!HEX.test(String(w.cor || ''))) throw invalido(`Cor do card ${i + 1} inválida.`);
    const widget = { id, tipo: w.tipo, metrica: w.metrica, titulo, cor: String(w.cor).toLowerCase() };
    if (w.corBorda != null) {
      if (!HEX.test(String(w.corBorda))) throw invalido(`Cor da borda do card ${i + 1} inválida.`);
      widget.corBorda = String(w.corBorda).toLowerCase();
    }
    if (w.larguraBorda != null) {
      if (!Number.isInteger(w.larguraBorda) || w.larguraBorda < 0 || w.larguraBorda > 6) {
        throw invalido(`Largura da borda do card ${i + 1} inválida (0 a 6).`);
      }
      widget.larguraBorda = w.larguraBorda;
    }
    for (const campo of ['x', 'y', 'w', 'h']) {
      if (!Number.isInteger(w[campo])) throw invalido(`Posição/tamanho do card ${i + 1} inválido.`);
      widget[campo] = w[campo];
    }
    if (widget.x < 0 || widget.y < 0 || widget.y > 60 || widget.w < 2 || widget.w > COLUNAS
      || widget.h < 2 || widget.h > 12 || widget.x + widget.w > COLUNAS) {
      throw invalido(`Posição/tamanho do card ${i + 1} fora da grade de ${COLUNAS} colunas.`);
    }
    return widget;
  });
  for (let i = 0; i < widgets.length; i++) {
    for (let j = i + 1; j < widgets.length; j++) {
      const a = widgets[i];
      const b = widgets[j];
      if (a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y) {
        throw invalido(`Cards "${a.titulo}" e "${b.titulo}" se sobrepõem na grade.`);
      }
    }
  }
  return widgets;
}

const isMissingTable = (error) => Boolean(error) && (
  error.code === '42P01' || error.code === 'PGRST205'
  || /dashboard_layout/.test(String(error.message || '')) && /not exist|schema cache|Could not find/.test(String(error.message || ''))
);

const migrationPendente = () => new DashboardLayoutError(
  503,
  'Layout do painel aguardando a migration 095 em produção.',
  'dashboard_layout_migration_pending',
);

async function lerLinha(supabase, { empresaId, usuarioId, escopo }) {
  let query = supabase.from('dashboard_layouts').select('*').eq('escopo', escopo);
  // eq('empresa_id', null) não casa NULL no PostgREST: sem empresa é `is`.
  query = empresaId ? query.eq('empresa_id', empresaId) : query.is('empresa_id', null);
  query = escopo === 'pessoal' ? query.eq('usuario_id', usuarioId) : query.is('usuario_id', null);
  const { data, error } = await query.maybeSingle();
  if (error) {
    if (isMissingTable(error)) return { linha: null, available: false };
    throw error;
  }
  return { linha: data || null, available: true };
}

const resumir = (linha) => (linha ? {
  widgets: linha.widgets,
  updated_at: linha.updated_at,
  updated_by: linha.updated_by,
} : null);

// Leitura efetiva: pessoal vence; sem pessoal vale o modelo da empresa;
// sem nenhum, fonte null e o painel usa o padrão do sistema.
async function obterLayout(supabase, { empresaId, usuarioId }) {
  const pessoal = await lerLinha(supabase, { empresaId, usuarioId, escopo: 'pessoal' });
  if (!pessoal.available) {
    return { available: false, pessoal: null, empresa: null, efetivo: null, fonte: null };
  }
  const empresa = empresaId
    ? await lerLinha(supabase, { empresaId, usuarioId, escopo: 'empresa' })
    : { linha: null, available: true };
  const fonte = pessoal.linha ? 'pessoal' : empresa.linha ? 'empresa' : null;
  return {
    available: true,
    pessoal: resumir(pessoal.linha),
    empresa: resumir(empresa.linha),
    efetivo: fonte === 'pessoal' ? pessoal.linha.widgets
      : fonte === 'empresa' ? empresa.linha.widgets : null,
    fonte,
  };
}

async function registrarEvento(supabase, { empresaId, usuarioId, escopo, action, previous, next, actorId }) {
  const { error } = await supabase.from('dashboard_layout_events').insert({
    empresa_id: empresaId,
    usuario_id: escopo === 'pessoal' ? usuarioId : null,
    escopo,
    action,
    previous_widgets: previous ?? null,
    new_widgets: next ?? null,
    actor_id: actorId,
  });
  if (error && !isMissingTable(error)) throw error;
}

const semEmpresa = () => new DashboardLayoutError(
  422, 'Modelo da empresa exige usuário vinculado a uma empresa.', 'sem_empresa');

async function salvarLayout(supabase, { empresaId, usuarioId, escopo, widgets: entrada, actorId }) {
  if (escopo === 'empresa' && !empresaId) throw semEmpresa();
  const widgets = normalizarWidgets(entrada);
  const atual = await lerLinha(supabase, { empresaId, usuarioId, escopo });
  if (!atual.available) throw migrationPendente();
  const now = new Date().toISOString();
  const registro = {
    empresa_id: empresaId,
    usuario_id: escopo === 'pessoal' ? usuarioId : null,
    escopo,
    widgets,
    created_by: atual.linha?.created_by || actorId,
    updated_by: actorId,
    updated_at: now,
  };
  // Upsert manual por escopo: os índices únicos são parciais, então o
  // onConflict do PostgREST não os enxerga; atualizar/inserir pela linha lida.
  let resultado;
  if (atual.linha) {
    resultado = await supabase.from('dashboard_layouts')
      .update(registro).eq('id', atual.linha.id).select('*').single();
  } else {
    resultado = await supabase.from('dashboard_layouts')
      .insert(registro).select('*').single();
  }
  if (resultado.error) {
    if (isMissingTable(resultado.error)) throw migrationPendente();
    // 23502 = empresa_id ainda NOT NULL (migration 114 pendente) ao gravar
    // o pessoal sem empresa: 503 claro, painel segue no navegador.
    if (resultado.error.code === '23502') throw migrationPendente();
    throw resultado.error;
  }
  await registrarEvento(supabase, {
    empresaId, usuarioId, escopo, action: 'saved',
    previous: atual.linha?.widgets ?? null, next: widgets, actorId,
  });
  return resumir(resultado.data);
}

async function removerLayout(supabase, { empresaId, usuarioId, escopo, actorId }) {
  if (escopo === 'empresa' && !empresaId) throw semEmpresa();
  const atual = await lerLinha(supabase, { empresaId, usuarioId, escopo });
  if (!atual.available) throw migrationPendente();
  if (!atual.linha) return { removed: false };
  const { error } = await supabase.from('dashboard_layouts').delete().eq('id', atual.linha.id);
  if (error) {
    if (isMissingTable(error)) throw migrationPendente();
    throw error;
  }
  await registrarEvento(supabase, {
    empresaId, usuarioId, escopo, action: 'removed',
    previous: atual.linha.widgets, next: null, actorId,
  });
  return { removed: true };
}

module.exports = {
  DashboardLayoutError,
  TIPOS_WIDGET,
  METRICAS,
  normalizarWidgets,
  obterLayout,
  salvarLayout,
  removerLayout,
};
