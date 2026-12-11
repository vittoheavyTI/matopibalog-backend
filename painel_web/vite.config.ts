import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'

// https://vite.dev/config/
export default defineConfig({
  base: '/',
  // SHA do commit embutido no build para a verificação de versão
  // (src/utils/versionCheck.ts) detectar deploy novo atrás do cache
  // de HTML do GitHub Pages. Sem env (dev local) vira 'dev' e a
  // verificação fica desligada.
  define: {
    __BUILD_SHA__: JSON.stringify(
      process.env.VITE_BUILD_SHA || process.env.GITHUB_SHA || 'dev',
    ),
  },
  plugins: [react(), tailwindcss()],
})
