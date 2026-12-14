import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import { resolve } from 'path';

// Latência de login (lote 2): rota pública não espera a restauração de
// sessão. Com token velho, /login pinta de imediato; a invariante R1A
// (UI protegida exige /auth/me autoritativo) segue no ProtectedRoute.
describe('splash inicial só bloqueia rota protegida', () => {
  const app = readFileSync(resolve(process.cwd(), 'src/App.tsx'), 'utf8');

  it('lista as rotas públicas que pintam sem esperar /auth/me', () => {
    for (const rota of ['/login', '/reset-password', '/planos', '/cadastro', '/confirmado', '/motorista-codigo']) {
      expect(app).toContain(`'${rota}'`);
    }
    expect(app).toContain('ROTAS_PUBLICAS.has(location.pathname)');
  });

  it('splash continua existindo para a restauração em rota protegida', () => {
    expect(app).toContain('if (inicializando && !ROTAS_PUBLICAS.has(location.pathname)) return <SplashInicial />;');
  });
});
