import { resolve } from 'node:path'
import { defineConfig } from 'electron-vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'

export default defineConfig({
  main: {},
  preload: {},
  // The window and the hidden page that draws a Reel's silent preview.
  renderer: {
    plugins: [react(), tailwindcss()],
    build: { rollupOptions: { input: { index: resolve('src/renderer/index.html'), preview: resolve('src/renderer/preview.html'), map: resolve('src/renderer/map.html') } } },
  },
})
