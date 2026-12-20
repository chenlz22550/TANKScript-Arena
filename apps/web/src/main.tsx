import React, { Suspense, lazy } from 'react'
import ReactDOM from 'react-dom/client'
import App from './App'
import './styles.css'

const isTitanPreview = new URLSearchParams(window.location.search).get('preview') === 'titan'
const TitanShowcase = lazy(() => import('./TitanShowcase').then(m => ({ default: m.TitanShowcase })))

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    {isTitanPreview ? (
      <Suspense fallback={<div style={{ color: '#e6d8c3', background: '#161310', height: '100vh', display: 'grid', placeItems: 'center' }}>Loading Titan 3D…</div>}>
        <TitanShowcase />
      </Suspense>
    ) : <App />}
  </React.StrictMode>,
)
