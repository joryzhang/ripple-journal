import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import pkg from './package.json'

export default defineConfig({
  plugins: [react()],
  optimizeDeps: {
    include: [
      ...Object.keys(pkg.dependencies).filter(
        (name) => !['@neteasecloudmusicapienhanced/api', 'qrcode'].includes(name),
      ),
      'react-dom/client',
    ],
    exclude: ['@neteasecloudmusicapienhanced/api', 'qrcode'],
  },
  server: { watch: { ignored: ['**/artifacts/**', '**/test-results/**', '**/.local/**'] } },
  build: {
    manifest: true,
    rollupOptions: {
      input: { main: 'index.html', login: 'login/index.html', reader: 'reader/index.html' },
    },
  },
})
