import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    host: '0.0.0.0',
    proxy: { '/api': 'http://localhost:8787' },
  },
  build: {
    rolldownOptions: {
      output: {
        // Three.js gets its own vendor chunk; it is only fetched when the lazily imported 3D scene loads.
        codeSplitting: {
          groups: [
            { name: 'three', test: /node_modules[\\/]three[\\/]/, priority: 20 },
            { name: 'codemirror', test: /node_modules[\\/](@codemirror|@lezer)[\\/]/, priority: 18 },
            { name: 'react', test: /node_modules[\\/](react|react-dom|scheduler)[\\/]/, priority: 15 },
          ],
        },
      },
    },
    // The lazily loaded three vendor chunk alone is ~550 kB; the main entry stays well below this limit.
    chunkSizeWarningLimit: 600,
  },
})
