import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
// Self-hosted type (no third-party font requests from a privacy tool).
// Source Serif 4: headings and document text. IBM Plex Sans: interface. IBM Plex Mono: raw API values only.
import '@fontsource-variable/source-serif-4/opsz.css'
import '@fontsource/ibm-plex-sans/latin-400.css'
import '@fontsource/ibm-plex-sans/latin-500.css'
import '@fontsource/ibm-plex-sans/latin-600.css'
import '@fontsource/ibm-plex-mono/latin-400.css'
import '@fontsource/ibm-plex-mono/latin-500.css'
import './index.css'
import App from './App.tsx'

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
)
