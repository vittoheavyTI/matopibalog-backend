import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import App from './App.tsx'
import { initVersionCheck } from './utils/versionCheck'
import { iniciarTemaInterface } from './theme/interfaceTheme'

// Marca de boot para o watchdog (public/boot-recovery.js): se o bundle
// principal não carregar, o splash estático não fica infinito.
document.documentElement.dataset.matopibaBoot = '1'
initVersionCheck()
iniciarTemaInterface()

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>
)
