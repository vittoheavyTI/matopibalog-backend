import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import App from './App.tsx'
import { initVersionCheck } from './utils/versionCheck'
import { iniciarTemaInterface } from './theme/interfaceTheme'

// Marca de boot para o watchdog (public/boot-recovery.js): se o bundle
// principal não carregar, o splash estático não fica infinito.
document.documentElement.dataset.matopibaBoot = '1'
// Boot OK zera as tentativas do watchdog: o próximo deploy volta a ter
// as recuperações automáticas (a trava em sessionStorage sobrevivia ao
// Ctrl+Shift+R e prendia a aba — incidente 2026-12-14).
try { sessionStorage.removeItem('matopiba:boot-recovery') } catch { /* noop */ }
initVersionCheck()
iniciarTemaInterface()

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>
)
