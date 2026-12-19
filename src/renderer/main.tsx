import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { App } from './App'
import './styles.css'
import { installPreview } from './preview'

// Design preview in a plain browser during development only (no preload there).
if (import.meta.env.DEV && !('eva' in window)) installPreview()

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>
)
