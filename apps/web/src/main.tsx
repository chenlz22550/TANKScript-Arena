import React, { Suspense, lazy } from 'react';
import ReactDOM from 'react-dom/client';
import App from './App';
import './styles.css';

const preview = new URLSearchParams(window.location.search).get('preview');
const TitanShowcase = lazy(() => import('./TitanShowcase').then((m) => ({ default: m.TitanShowcase })));
const ModelsShowcase = lazy(() => import('./ModelsShowcase'));
const MapShowcase = lazy(() => import('./MapShowcase'));
const Preview =
  preview === 'map' ? MapShowcase : preview === 'models' ? ModelsShowcase : preview === 'titan' ? TitanShowcase : null;

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    {Preview ? (
      <Suspense
        fallback={
          <div
            style={{ color: '#e6d8c3', background: '#161310', height: '100vh', display: 'grid', placeItems: 'center' }}
          >
            正在载入三维模型…
          </div>
        }
      >
        <Preview />
      </Suspense>
    ) : (
      <App />
    )}
  </React.StrictMode>,
);
