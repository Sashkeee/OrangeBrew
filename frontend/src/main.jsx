import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import App from './App.jsx'
import './modern.css'
import './pages/modern-operations.css'
import './pages/modern-management.css'
import './pages/modern-recipes.css'
import './appearance.css'

createRoot(document.getElementById('root')).render(
  <StrictMode>
    <App />
  </StrictMode>,
)
