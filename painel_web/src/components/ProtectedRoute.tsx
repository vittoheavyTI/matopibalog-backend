import React, { useEffect, useState } from 'react';
import { Navigate } from 'react-router-dom';
import { LIMITE_AVISO_VALIDACAO_LENTA_MS, useAuth } from '../contexts/AuthContext';

export const ProtectedRoute: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const { user, loading, logout, sessionValidationUnavailable, revalidarSessao } = useAuth();
  const [validacaoLenta, setValidacaoLenta] = useState(false);

  useEffect(() => {
    if (!loading) {
      setValidacaoLenta(false);
      return;
    }
    const timer = window.setTimeout(() => setValidacaoLenta(true), LIMITE_AVISO_VALIDACAO_LENTA_MS);
    return () => window.clearTimeout(timer);
  }, [loading]);

  if (loading) {
    // Shell skeleton (sidebar + conteúdo) em vez de null/tela branca enquanto
    // a sessão valida. A marca ML já aparece; nada "pula" quando libera.
    return (
      <div className="flex h-screen overflow-hidden bg-gray-50" role="status" aria-label="Carregando">
        <div className="m-3 flex w-[88px] flex-col items-center rounded-[34px] pt-5 md:w-[272px]" style={{ background: 'linear-gradient(160deg, rgba(16,59,52,0.96), rgba(7,38,34,0.94))' }}>
          <span aria-hidden="true" className="grid h-12 w-12 place-items-center rounded-full bg-emerald-500/20 text-base font-extrabold tracking-tight text-emerald-300 ring-1 ring-emerald-300/30">ML</span>
        </div>
        <div className="flex-1 p-6">
          {validacaoLenta ? (
            <div className="max-w-xl rounded-2xl border border-amber-200 bg-amber-50 p-6 text-amber-950" role="alert">
              <h2 className="text-lg font-bold">A validação da sessão está demorando</h2>
              <p className="mt-2 text-sm leading-6">
                O servidor ainda não respondeu. Você não precisa atualizar a página: tente validar novamente e o painel se recupera sozinho quando a resposta chegar.
              </p>
              <button
                type="button"
                onClick={() => void revalidarSessao()}
                className="mt-4 inline-flex items-center justify-center rounded-lg bg-green-700 px-5 py-2.5 font-semibold text-white transition hover:bg-green-800 focus:outline-none focus:ring-2 focus:ring-green-600 focus:ring-offset-2 cursor-pointer"
              >
                Tentar novamente agora
              </button>
            </div>
          ) : (
            <div className="animate-pulse space-y-4"><div className="h-8 w-56 rounded-lg bg-black/10" /><div className="h-64 rounded-2xl bg-black/10" /></div>
          )}
        </div>
      </div>
    );
  }

  if (sessionValidationUnavailable) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-gray-50" data-testid="session-validation-unavailable">
        <div className="text-center max-w-sm px-4">
          <h2 className="text-2xl font-bold text-amber-600 mb-2">Validação de Sessão Indisponível</h2>
          <p className="text-gray-600 mb-6">Não foi possível validar sua sessão junto ao servidor. Por favor, tente novamente.</p>
          <div className="flex flex-col gap-3">
            <button
              type="button"
              onClick={() => revalidarSessao()}
              className="inline-flex items-center justify-center rounded-lg bg-green-700 px-5 py-2.5 font-semibold text-white transition hover:bg-green-800 focus:outline-none focus:ring-2 focus:ring-green-600 focus:ring-offset-2 cursor-pointer"
            >
              Tentar novamente
            </button>
            <button
              type="button"
              onClick={() => logout('manual')}
              className="inline-flex items-center justify-center rounded-lg bg-gray-200 px-5 py-2.5 font-semibold text-gray-700 transition hover:bg-gray-300 focus:outline-none focus:ring-2 focus:ring-gray-400 focus:ring-offset-2 cursor-pointer"
            >
              Sair e voltar ao login
            </button>
          </div>
        </div>
      </div>
    );
  }

  if (!user) {
    return <Navigate to="/login" replace />;
  }

  if (user.role !== 'admin') {
    // Não-admin (ex.: motorista) fica bloqueado no painel web, mas precisa de uma
    // saída explícita: sem isto a sessão permanece ativa e o usuário fica preso
    // (o Login redireciona quem está autenticado de volta para "/"). O botão usa
    // o logout oficial (logout('manual') → setUser(null)), que sempre encerra a
    // sessão e leva a /login pelo fluxo já existente, mesmo se o POST falhar.
    return (
      <div className="min-h-screen flex items-center justify-center bg-gray-50">
        <div className="text-center max-w-sm px-4">
          <h2 className="text-2xl font-bold text-red-600 mb-2">Acesso Negado</h2>
          <p className="text-gray-600 mb-1">Apenas administradores podem acessar o painel web.</p>
          <p className="text-gray-500 text-sm mb-6">Motoristas devem utilizar o aplicativo Matopiba Log.</p>
          <button
            type="button"
            onClick={() => logout('manual')}
            className="inline-flex items-center justify-center rounded-lg bg-green-700 px-5 py-2.5 font-semibold text-white transition hover:bg-green-800 focus:outline-none focus:ring-2 focus:ring-green-600 focus:ring-offset-2 cursor-pointer"
          >
            Sair e voltar ao login
          </button>
        </div>
      </div>
    );
  }

  // Senha temporária: bloqueia qualquer rota interna até a troca obrigatória.
  // Vale para super-admin, admin comum e auxiliar — todos passam por aqui antes
  // de renderizar o Layout (e o SuperAdminRoute aninhado). A rota /trocar-senha
  // fica FORA do ProtectedRoute, então não entra em loop de redirecionamento.
  if (user.senha_temporaria) {
    return <Navigate to="/trocar-senha" replace />;
  }

  // Termos LGPD pendentes: bloqueia o painel até o usuário aceitar os termos.
  // Fica DEPOIS de senha_temporaria, então se o usuário tem ambos, primeiro troca
  // a senha, depois (se ainda houver pendências) é redirecionado para /termos-pendentes.
  // A rota /termos-pendentes fica FORA do ProtectedRoute, evitando loop.
  if (user.termos_pendentes) {
    return <Navigate to="/termos-pendentes" replace />;
  }

  return <>{children}</>;
};
