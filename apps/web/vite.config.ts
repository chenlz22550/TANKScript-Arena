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
        // Share the Three.js core but load add-ons like OrbitControls only where used.
        codeSplitting: {
          groups: [
            { name: 'three', test: /node_modules[\\/]three[\\/]build[\\/]/, priority: 20 },
            { name: 'codemirror', test: /node_modules[\\/](@codemirror|@lezer)[\\/]/, priority: 18 },
            { name: 'react', test: /node_modules[\\/](react|react-dom|scheduler)[\\/]/, priority: 15 },
          ],
        },
      },
    },
    // The lazily loaded three vendor chunk alone is ~585 kB; the main entry stays well below this limit.
    chunkSizeWarningLimit: 600,
  },
})
