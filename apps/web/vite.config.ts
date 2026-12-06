import { defineConfig } from 'vite';

export default defineConfig({
  server: { proxy: { '/api': 'http://127.0.0.1:3001', '/auth': 'http://127.0.0.1:3001', '/live': { target: 'http://127.0.0.1:3001', ws: true }, '/media': { target: 'http://127.0.0.1:7880', ws: true } } },
});
