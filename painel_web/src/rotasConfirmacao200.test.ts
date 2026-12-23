import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

// /confirmado e /reset-password são destino dos links de e-mail do Supabase.
// Sem um index.html próprio em public/, o GitHub Pages responde HTTP 404
// (truque do 404.html) antes de a SPA abrir — cliente de e-mail/antivírus
// pode barrar e o status mente. Com a pasta, a resposta é 200 e o mesmo
// sessionStorage.redirect preserva query/hash (tokens do recovery) para a
// SPA restaurar a rota em spa-redirect.js.
const raiz = path.resolve(__dirname, '..');

describe('rotas de e-mail respondem 200 no GitHub Pages', () => {
  for (const rota of ['confirmado', 'reset-password']) {
    it(`public/${rota}/index.html existe e preserva a URL original`, () => {
      const html = fs.readFileSync(
        path.join(raiz, 'public', rota, 'index.html'),
        'utf8',
      );
      expect(html).toContain('sessionStorage.redirect = location.href');
      expect(html).toContain("content=\"0;URL='/'\"");
    });
  }
});
