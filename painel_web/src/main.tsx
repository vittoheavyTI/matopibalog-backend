import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import App from './App.tsx'
import { initVersionCheck } from './utils/versionCheck'
import { iniciarTemaInterface } from './theme/interfaceTheme'

initVersionCheck()
iniciarTemaInterface()

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>
)
