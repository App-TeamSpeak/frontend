import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MemoryRouter, useLocation } from 'react-router-dom';
import type { ReactNode } from 'react';
import { AccessibilityPage, EmailVerificationPage, HelpPage, LoggedOutPage, NotFoundPage, RecoveryPage } from './PlaceholderPages';

const mocks = vi.hoisted(() => ({
  setUser: vi.fn(),
  refreshCurrentUser: vi.fn(),
  resendVerification: vi.fn(),
  registrationVerification: vi.fn(),
  resetPassword: vi.fn(),
}));
const user = { id: 'u1', name: 'Ana', apellido: 'Martínez', username: 'ana_user', email: 'ana@test.edu', avatarUrl: null, emailVerified: false };
vi.mock('../auth/AuthContext', () => ({ useAuth: () => ({ user, setUser: mocks.setUser }) }));
vi.mock('../services/auth', () => ({
  AuthError: class AuthError extends Error {},
  refreshCurrentUser: mocks.refreshCurrentUser,
  resendVerification: mocks.resendVerification,
  registrationVerification: mocks.registrationVerification,
  resetPassword: mocks.resetPassword,
  completeProfile: vi.fn(),
}));
vi.mock('../services/api', () => ({ ApiError: class ApiError extends Error {}, api: {} }));

function LocationProbe() { return <span data-testid="location">{useLocation().pathname}</span>; }
function renderPage(element: ReactNode) { return render(<MemoryRouter><LocationProbe />{element}</MemoryRouter>); }

afterEach(() => { cleanup(); vi.clearAllMocks(); mocks.registrationVerification.mockReset(); });

describe('PlaceholderPages', () => {
  it('renders the complete help center and public informational pages', () => {
    renderPage(<HelpPage />);
    expect(screen.getByRole('heading', { name: 'Ayuda' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Tu cuenta' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Salas de estudio' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Chat y controles' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Si algo no funciona' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Recuperar contraseña' })).toHaveAttribute('href', '/recuperar-contrasena');
    cleanup();
    renderPage(<AccessibilityPage />);
    expect(screen.getByRole('heading', { name: 'Accesibilidad' })).toBeInTheDocument();
    cleanup();
    renderPage(<LoggedOutPage />);
    expect(screen.getByRole('heading', { name: 'Sesión cerrada' })).toBeInTheDocument();
    cleanup();
    renderPage(<NotFoundPage />);
    expect(screen.getByRole('heading', { name: 'Página no encontrada' })).toBeInTheDocument();
  });

  it('checks email verification and supports resending the message', async () => {
    mocks.refreshCurrentUser.mockResolvedValue({ emailVerified: true });
    mocks.resendVerification.mockResolvedValue(undefined);
    renderPage(<EmailVerificationPage />);
    fireEvent.click(screen.getByRole('button', { name: 'Ya verifiqué mi correo' }));
    await waitFor(() => expect(screen.getByTestId('location')).toHaveTextContent('/dashboard'));
    expect(mocks.setUser).toHaveBeenCalledWith(expect.objectContaining({ emailVerified: true }));

    cleanup();
    mocks.refreshCurrentUser.mockResolvedValue({ emailVerified: false });
    renderPage(<EmailVerificationPage />);
    fireEvent.click(screen.getByRole('button', { name: 'Ya verifiqué mi correo' }));
    expect(await screen.findByRole('status')).toHaveTextContent('todavía no está verificado');
    fireEvent.click(screen.getByRole('button', { name: 'Reenviar correo' }));
    expect(await screen.findByRole('status')).toHaveTextContent('nuevo correo');
  });

  it('shows the verification screen during mail delivery and allows recovery if delivery fails', async () => {
    let finish!: (status: 'sent' | 'failed') => void;
    mocks.registrationVerification.mockReturnValue(new Promise<'sent' | 'failed'>(resolve => { finish = resolve; }));
    mocks.resendVerification.mockResolvedValue(undefined);
    renderPage(<EmailVerificationPage />);
    expect(screen.getByRole('heading', { name: 'Verifica tu correo' })).toBeVisible();
    expect(screen.getByRole('status')).toHaveTextContent('Estamos enviando el enlace');
    expect(screen.getByRole('button', { name: 'Reenviar correo' })).toBeDisabled();
    finish('failed');
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('no pudimos enviar el correo'));
    fireEvent.click(screen.getByRole('button', { name: 'Reenviar correo' }));
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('nuevo correo'));
    expect(mocks.resendVerification).toHaveBeenCalledOnce();
  });

  it('confirms successful initial mail delivery', async () => {
    mocks.registrationVerification.mockResolvedValue('sent');
    renderPage(<EmailVerificationPage />);
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('Correo de verificación enviado'));
    expect(screen.getByRole('button', { name: 'Reenviar correo' })).toBeEnabled();
  });

  it('aligns verification actions with the authentication card', () => {
    renderPage(<EmailVerificationPage />);
    const verify = screen.getByRole('button', { name: 'Ya verifiqué mi correo' });
    const resend = screen.getByRole('button', { name: 'Reenviar correo' });
    const card = verify.closest('.auth-card');
    expect(card).toContainElement(screen.getByRole('heading', { name: 'Verifica tu correo' }));
    expect(card).toContainElement(resend);
    expect(verify.parentElement).toBe(resend.parentElement);
  });

  it('recovers a password and reports service errors', async () => {
    mocks.resetPassword.mockResolvedValue(undefined);
    renderPage(<RecoveryPage />);
    fireEvent.change(screen.getByLabelText('Correo electrónico'), { target: { value: 'ana@test.edu' } });
    fireEvent.click(screen.getByRole('button', { name: 'Enviar enlace' }));
    expect(await screen.findByRole('status')).toHaveTextContent('recibirás instrucciones');
    expect(mocks.resetPassword).toHaveBeenCalledWith('ana@test.edu');

    cleanup();
    mocks.resetPassword.mockRejectedValue(new Error('No disponible'));
    renderPage(<RecoveryPage />);
    fireEvent.change(screen.getByLabelText('Correo electrónico'), { target: { value: 'ana@test.edu' } });
    fireEvent.click(screen.getByRole('button', { name: 'Enviar enlace' }));
    expect(await screen.findByRole('status')).toHaveTextContent('No disponible');
  });
});
