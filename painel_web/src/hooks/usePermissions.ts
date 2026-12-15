import { useCallback } from 'react';
import { useAuth } from '../contexts/AuthContext';

// Hook de conveniência para gates de UI baseados nas permissões efetivas V9.
// O backend continua sendo a autoridade real; isto só decide menu/botões.
//
// can/canAny são ESTÁVEIS entre renders (useCallback): consumidores usam `can`
// em dependências de useEffect; identidade nova a cada render refazia o
// efeito a cada render — no DashboardEditavel isso virava loop apertado de
// fetch+render (cache de GET resolvendo na hora) e travava o editor inteiro
// (relato de Jordão, 2026-12-15). Não remover o useCallback.
export function usePermissions() {
  const { user } = useAuth();
  const eff = user?.effective_permissions;
  const isSuper = user?.is_super_admin === true;

  const can = useCallback((key: string): boolean => {
    if (isSuper) return true;
    if (!eff) {
      // R1A: MISSING_EFFECTIVE_PERMISSIONS=DENY
      // role='admin' não confere autoridade de permissão. Sem permissões efetivas V9 hidratadas,
      // nega acesso a capabilities da UI por padrão (exceto super-admin).
      return false;
    }
    return eff[key] === true;
  }, [isSuper, eff]);

  const canAny = useCallback((...keys: string[]) => keys.some((k) => can(k)), [can]);

  return { can, canAny, isSuper, template: user?.permission_template ?? null };
}
