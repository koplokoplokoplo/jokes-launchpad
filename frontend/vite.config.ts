import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

// Vercel serves the app at the domain root.
export default defineConfig({
  plugins: [react()],
  base: '/',
})
