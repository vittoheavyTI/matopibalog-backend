const { getAuthRuntime } = require('./authRuntime');

async function revogarSessoesDoUsuarioSeSec1(usuarioId, motivo) {
  const { cfg, sessionService } = getAuthRuntime();
  if (!cfg.sessionsEnabled || !sessionService) return { skipped: true };
  return sessionService.revogarTodasDoUsuario(usuarioId, motivo);
}

// Troca de senha pelo próprio usuário: revoga as outras sessões e preserva
// a atual (senão o fluxo seguinte — termos pendentes — cai em 401).
async function revogarOutrasSessoesDoUsuarioSeSec1(usuarioId, sidAtual, motivo) {
  const { cfg, sessionService } = getAuthRuntime();
  if (!cfg.sessionsEnabled || !sessionService) return { skipped: true };
  return sessionService.revogarOutrasDoUsuario(usuarioId, sidAtual, motivo);
}

function responderErroRevogacao(res, error) {
  if (error && typeof error.httpStatus === 'number' && typeof error.toPublic === 'function') {
    return res.status(error.httpStatus).json(error.toPublic());
  }
  return res.status(500).json({ message: 'Erro ao revogar sessoes do usuario.' });
}

module.exports = { revogarSessoesDoUsuarioSeSec1, revogarOutrasSessoesDoUsuarioSeSec1, responderErroRevogacao };
