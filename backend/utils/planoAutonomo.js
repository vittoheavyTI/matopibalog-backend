// Fonte única para separar os planos de autônomo pelo tipo de conta.
//
// O catálogo atual não tem uma coluna estrutural "com administrador": os dois
// planos são categoria='autonomo' e se distinguem pelo nome/recursos
// ("Autônomo Solo" x "Autônomo + Admin" / "Administrador no painel web").
// Se um dia existir uma coluna explícita, ela tem prioridade sobre o texto.
function normalizarTexto(valor) {
  return String(valor || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();
}

function recursosComoTexto(recursos) {
  if (Array.isArray(recursos)) return recursos.join(' ');
  return String(recursos || '');
}

function planoComAdministrador(plano) {
  if (!plano) return false;

  for (const campo of [
    'com_administrador',
    'requer_administrador',
    'administrador_incluso',
    'inclui_administrador',
  ]) {
    if (typeof plano[campo] === 'boolean') return plano[campo];
  }

  const texto = normalizarTexto(
    `${plano.nome || ''} ${recursosComoTexto(plano.recursos)}`,
  );
  return /(^|[^a-z])admin(istrador)?([^a-z]|$)/.test(texto);
}

function planoAutonomoCompativel(plano, comAdministrador) {
  if (!plano || plano.ativo === false) return false;
  const categoria = String(plano.categoria || 'ambos').trim().toLowerCase();
  if (!['autonomo', 'ambos'].includes(categoria)) return false;
  return planoComAdministrador(plano) === Boolean(comAdministrador);
}

function selecionarPlanoAutonomo(planos, comAdministrador) {
  return (planos || []).find((plano) =>
    planoAutonomoCompativel(plano, comAdministrador)) || null;
}

module.exports = {
  planoComAdministrador,
  planoAutonomoCompativel,
  selecionarPlanoAutonomo,
};
