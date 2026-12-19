import { StrictMode, Suspense, lazy } from 'react';
import { createRoot } from 'react-dom/client';
import '@fontsource-variable/inter';
import '@fontsource-variable/space-grotesk';
import './styles.css';
import { captureInstallPrompt, registerServiceWorker } from './install';
import { ManagePage } from './pages/ManagePage';
import { HomePage, NotFoundPage, QrPage } from './pages/OtherPages';
import { ShopPage } from './pages/ShopPage';
import { parseRoute, usePathname } from './router';
import { Loading } from './ui';

// Sıra ekranı yalnızca dükkândaki tablet ve TV'de açılır: müşterinin telefonuna indirilmesin
const BoardApp = lazy(() => import('./board/BoardApp').then((m) => ({ default: m.BoardApp })));
const PanelApp = lazy(() => import('./panel/PanelApp').then((m) => ({ default: m.PanelApp })));
const AdminApp = lazy(() => import('./admin/AdminApp').then((m) => ({ default: m.AdminApp })));

captureInstallPrompt();
registerServiceWorker();

function App() {
  const route = parseRoute(usePathname());
  switch (route.name) {
    case 'home':
      return <HomePage />;
    case 'shop':
      return <ShopPage key={route.slug} slug={route.slug} />;
    case 'qr':
      return <QrPage code={route.code} />;
    case 'manage':
      return <ManagePage key={route.token} token={route.token} />;
    case 'board':
      return (
        <Suspense fallback={<Loading />}>
          <BoardApp />
        </Suspense>
      );
    case 'panel':
      return (
        <Suspense fallback={<Loading />}>
          <PanelApp />
        </Suspense>
      );
    case 'admin':
      return (
        <Suspense fallback={<Loading />}>
          <AdminApp />
        </Suspense>
      );
    case 'notFound':
      return <NotFoundPage />;
  }
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
