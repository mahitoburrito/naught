import React from 'react'
import ReactDOM from 'react-dom/client'
import { MotionConfig } from 'framer-motion'
import App from './App'
import Multiplayer from './Multiplayer'
import '@vscode/codicons/dist/codicon.css'
import './index.css'

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <MotionConfig reducedMotion="user">
      {location.pathname === "/multiplayer" ? <Multiplayer /> : <App />}
    </MotionConfig>
  </React.StrictMode>,
)
