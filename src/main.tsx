import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { MotionConfig } from 'motion/react'

import { App } from './App'
import { SessionProvider } from './lib/session'
import './styles.css'

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <MotionConfig reducedMotion="user">
      <SessionProvider>
        <App />
      </SessionProvider>
    </MotionConfig>
  </StrictMode>,
)
