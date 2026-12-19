import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// Geliştirmede müşteri sayfası ve API aynı adresten görünür: /public/... istekleri API'ye aktarılır.
// Böylece telefondan http://<bilgisayarın-ip'si>:5173/berber-mehmet açıldığında da çalışır.
// Canlıda aynı işi ters vekil (nginx, Caddy) yapar: /public → API, geri kalan her şey → dist/ (SPA).
const api = process.env.API_URL ?? 'http://localhost:3000';

// /public/... müşteri sayfasının, /board ve /board/... sıra ekranının API'si. Yalnızca bu yollar aktarılır;
// "/publicbarber" gibi bir dükkân adresi sayfada kalır.
const proxy = {
  '^/public/': api,
  '^/board(?:/|$|\\?)': api,
  '^/panel/': api, // /panel sayfanın kendisi; /panel/... API
  '^/auth/': api,
  '^/admin/': api, // /admin sayfanın kendisi; /admin/... Süper Admin API'si
};

export default defineConfig({
  plugins: [react()],
  server: { host: true, port: 5173, strictPort: true, proxy },
  preview: { host: true, port: 4173, strictPort: true, proxy },
});
