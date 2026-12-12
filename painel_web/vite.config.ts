import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
// @ts-expect-error script .mjs sem tipos: gera favicon/Apple/manifest
// a partir da logomarca oficial (app_android/assets/Logo_icon.png)
import { pluginIconesLogomarca } from './iconesLogomarca.mjs'

const buildSha =
  process.env.VITE_BUILD_SHA || process.env.GITHUB_SHA || 'dev'

// Emite dist/version.json com o SHA do build (lido pela verificação de
// versão). Feito no Vite porque a integração do GitHub não tem
// permissão para editar .github/workflows/*; o Actions já expõe
// GITHUB_SHA automaticamente no build de deploy.
const versionJsonPlugin = {
  name: 'matopiba-version-json',
  generateBundle() {
    // @ts-expect-error emitFile existe no contexto do plugin Rollup
    this.emitFile({
      type: 'asset',
      fileName: 'version.json',
      source: JSON.stringify({ sha: buildSha }) + '\n',
    })
  },
}

// https://vite.dev/config/
export default defineConfig({
  base: '/',
  // SHA do commit embutido no build para a verificação de versão
  // (src/utils/versionCheck.ts) detectar deploy novo atrás do cache
  // de HTML do GitHub Pages. Sem env (dev local) vira 'dev' e a
  // verificação fica desligada.
  define: {
    __BUILD_SHA__: JSON.stringify(buildSha),
  },
  plugins: [react(), tailwindcss(), versionJsonPlugin, pluginIconesLogomarca()],
})
