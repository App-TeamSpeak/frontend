import { lazy, Suspense, useEffect, useState, type ComponentType } from 'react';
import { createBrowserRouter, createRoutesFromElements, Navigate, Route, RouterProvider } from 'react-router-dom';
import { AuthProvider } from './auth/AuthContext';
import { ProtectedRoute } from './components/ProtectedRoute';
import { PublicOnlyRoute } from './components/PublicOnlyRoute';
import { RouteLoadingCard } from './components/RouteLoadingCard';
import { MainLayout } from './layouts/MainLayout';
import { RoomCreationSession } from './pages/RoomCreationSession';

const { AccessibilityPage, CompleteUsernamePage, EmailVerificationPage, HelpPage, LoggedOutPage, NotFoundPage,
  RecoveryPage } = {
  AccessibilityPage: lazy(() => import('./pages/PlaceholderPages').then(page => ({ default: page.AccessibilityPage }))),
  CompleteUsernamePage: lazy(() => import('./pages/PlaceholderPages').then(page => ({ default: page.CompleteUsernamePage }))),
  EmailVerificationPage: lazy(() => import('./pages/PlaceholderPages').then(page => ({ default: page.EmailVerificationPage }))),
  HelpPage: lazy(() => import('./pages/PlaceholderPages').then(page => ({ default: page.HelpPage }))),
  LoggedOutPage: lazy(() => import('./pages/PlaceholderPages').then(page => ({ default: page.LoggedOutPage }))),
  NotFoundPage: lazy(() => import('./pages/PlaceholderPages').then(page => ({ default: page.NotFoundPage }))),
  RecoveryPage: lazy(() => import('./pages/PlaceholderPages').then(page => ({ default: page.RecoveryPage }))),
};
const LoginPage = lazy(() => import('./pages/AuthPages').then(page => ({ default: page.LoginPage })));
const RegisterPage = lazy(() => import('./pages/AuthPages').then(page => ({ default: page.RegisterPage })));
const DashboardPage = lazy(() => import('./pages/DashboardPage').then(page => ({ default: page.DashboardPage })));
const ProfilePage = lazy(() => import('./pages/ProfilePage').then(page => ({ default: page.ProfilePage })));
const RoomPage = lazy(() => import('./pages/RoomPage').then(page => ({ default: page.RoomPage })));
const RoomEntryPage = lazy(() => import('./pages/RoomEntryPage').then(page => ({ default: page.RoomEntryPage })));
const CreateRoomPage = lazy(() => import('./pages/RoomEntryPage').then(page => ({ default: () => <page.RoomEntryPage create /> })));

function lazyPage(Page: ComponentType) {
  return <Suspense fallback={<RouteLoadingCard />}><Page /></Suspense>;
}

function RouteChunkError() {
  return <main className="mx-auto grid min-h-[60dvh] w-full max-w-3xl content-center gap-4 px-6" role="alert">
    <h1 className="font-heading text-2xl font-semibold">No se pudo cargar esta pantalla</h1>
    <p className="text-muted">Comprueba tu conexión e inténtalo de nuevo.</p>
    <button className="min-h-11 w-fit rounded-lg border border-link bg-primary px-5 font-semibold text-text" type="button" onClick={() => window.location.reload()}>
      Recargar
    </button>
  </main>;
}

const routes = createRoutesFromElements(
  <Route element={<MainLayout />} errorElement={<RouteChunkError />}>
    <Route element={<Navigate replace to="/login" />} path="/" />
    <Route element={<PublicOnlyRoute>{lazyPage(RegisterPage)}</PublicOnlyRoute>} path="/registro" />
    <Route element={<PublicOnlyRoute>{lazyPage(LoginPage)}</PublicOnlyRoute>} path="/login" />
    <Route element={<ProtectedRoute allowIncomplete>{lazyPage(CompleteUsernamePage)}</ProtectedRoute>} path="/completar-username" />
    <Route element={<ProtectedRoute allowIncomplete allowUnverified>{lazyPage(EmailVerificationPage)}</ProtectedRoute>} path="/verificar-correo" />
    <Route element={<ProtectedRoute>{lazyPage(DashboardPage)}</ProtectedRoute>} path="/dashboard" />
    <Route element={<ProtectedRoute showProfileStatus>{lazyPage(ProfilePage)}</ProtectedRoute>} path="/perfil" />
    <Route element={<ProtectedRoute>{lazyPage(CreateRoomPage)}</ProtectedRoute>} path="/salas/crear" />
    <Route element={<ProtectedRoute>{lazyPage(RoomEntryPage)}</ProtectedRoute>} path="/salas/unirse" />
    <Route element={<ProtectedRoute>{lazyPage(RoomPage)}</ProtectedRoute>} path="/salas/:id" />
    <Route element={lazyPage(HelpPage)} path="/ayuda" />
    <Route element={lazyPage(AccessibilityPage)} path="/accesibilidad" />
    <Route element={lazyPage(RecoveryPage)} path="/recuperar-contrasena" />
    <Route element={lazyPage(LoggedOutPage)} path="/sesion-cerrada" />
    <Route element={lazyPage(NotFoundPage)} path="*" />
  </Route>,
);

export default function App() {
  const [router, setRouter] = useState<ReturnType<typeof createBrowserRouter>>();
  useEffect(() => {
    const instance = createBrowserRouter(routes);
    setRouter(instance);
    return () => instance.dispose();
  }, []);
  return <AuthProvider><RoomCreationSession>{router && <RouterProvider router={router} />}</RoomCreationSession></AuthProvider>;
}
