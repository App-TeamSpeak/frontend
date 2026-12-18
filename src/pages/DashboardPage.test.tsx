import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { Link, MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '../services/api';
import { DashboardPage } from './DashboardPage';
import { RoomCreationSession } from './RoomCreationSession';

const { listRooms, createRoom, updateRoom, deleteRoom, joinRoom, auth } = vi.hoisted(() => ({ listRooms: vi.fn().mockResolvedValue([]), createRoom: vi.fn(), updateRoom: vi.fn(), deleteRoom: vi.fn(), joinRoom: vi.fn(), auth: { user: undefined as undefined | { id: string } } }));
beforeEach(() => { vi.clearAllMocks(); listRooms.mockReset().mockResolvedValue([]); auth.user = undefined; });
afterEach(() => cleanup());
vi.mock('../auth/AuthContext', () => ({ useOptionalAuth: () => auth }));
vi.mock('../firebase', () => ({ firebaseAuth: { currentUser: null } }));
vi.mock('../services/api', () => {
  class MockApiError extends Error {
    readonly code: string;
    readonly status: number;
    constructor(status: number, payload: { code: string; message: string }) {
      super(payload.message);
      this.name = 'ApiError';
      this.status = status;
      this.code = payload.code;
    }
  }
  return { api: { listRooms, createRoom, updateRoom, deleteRoom, joinRoom }, ApiError: MockApiError };
});

function LocationProbe() {
  return <span data-testid="location">{useLocation().pathname}</span>;
}

describe('DashboardPage', () => {
  it('conserva las salas al volver de otra ruta y revalida sin mostrar la carga ni animar de nuevo', async () => {
    const room = { id: 'room-1', name: 'Física', ownerId: 'u1', connected: 0 };
    auth.user = { id: 'u1' };
    let finish!: (rooms: unknown) => void;
    listRooms.mockResolvedValueOnce([room]).mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
    const now = vi.spyOn(Date, 'now');
    try {
      const started = Date.now();
      now.mockReturnValue(started);
      render(<MemoryRouter><RoomCreationSession>
        <Link to="/otro">Otra pantalla</Link><Link to="/">Mis salas</Link>
        <Routes><Route path="/" element={<DashboardPage />} /><Route path="/otro" element={<p>Otra pantalla abierta</p>} /></Routes>
      </RoomCreationSession></MemoryRouter>);
      await screen.findByRole('heading', { name: 'Física' });
      fireEvent.click(screen.getByRole('link', { name: 'Otra pantalla' }));
      now.mockReturnValue(started + 2000);
      fireEvent.click(screen.getByRole('link', { name: 'Mis salas' }));
      const card = screen.getByRole('heading', { name: 'Física' }).closest('article');
      expect(card).not.toHaveClass('room-card-enter');
      expect(screen.queryByText(/Estamos obteniendo tus salas/)).not.toBeInTheDocument();
      expect(listRooms).toHaveBeenCalledTimes(2);
      await act(async () => finish([{ ...room, roomCode: 'CTK-123', connected: 2 }]));
      expect(screen.getByText('2 personas conectadas ahora')).toBeVisible();
      expect(card).toHaveTextContent('CTK-123');
      expect(screen.getByRole('heading', { name: 'Física' }).closest('article')).toBe(card);
    } finally { now.mockRestore(); }
  });

  it('no muestra las salas almacenadas después de cambiar de cuenta', async () => {
    auth.user = { id: 'u1' };
    listRooms.mockResolvedValueOnce([{ id: 'room-1', name: 'Privada', ownerId: 'u1' }]);
    const page = <MemoryRouter><RoomCreationSession><DashboardPage /></RoomCreationSession></MemoryRouter>;
    const view = render(page);
    await screen.findByRole('heading', { name: 'Privada' });
    auth.user = { id: 'u2' };
    listRooms.mockResolvedValueOnce([{ id: 'room-2', name: 'Nueva cuenta', ownerId: 'u2' }]);
    view.rerender(<MemoryRouter><RoomCreationSession><DashboardPage /></RoomCreationSession></MemoryRouter>);
    expect(screen.queryByRole('heading', { name: 'Privada' })).not.toBeInTheDocument();
    expect(await screen.findByRole('heading', { name: 'Nueva cuenta' })).toBeVisible();
  });

  it('muestra y copia el código corto manteniendo el ID interno para la navegación', async () => {
    const internalId = 'G3Lm0zA9gn5b6LquDxYd';
    listRooms.mockResolvedValue([{ id: internalId, roomCode: 'CTK-123', name: 'Sala migrada', ownerId: 'u1' }]);
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
    try {
      render(<MemoryRouter><DashboardPage /></MemoryRouter>);
      const card = (await screen.findByRole('heading', { name: 'Sala migrada' })).closest('article')!;
      expect(card).toHaveTextContent('CTK-123');
      expect(card).not.toHaveTextContent(internalId);
      expect(within(card).getByRole('link', { name: 'Entrar' })).toHaveAttribute('href', '/salas/CTK-123');
      fireEvent.click(within(card).getByRole('button', { name: 'Copiar ID' }));
      await waitFor(() => expect(writeText).toHaveBeenCalledWith('CTK-123'));
    } finally { Reflect.deleteProperty(navigator, 'clipboard'); }
  });

  it('carga el estado vacío desde la API', async () => {
    render(<MemoryRouter><DashboardPage /></MemoryRouter>);
    expect(await screen.findByRole('heading', { name: 'No tienes salas' })).toBeInTheDocument();
    expect(listRooms).toHaveBeenCalled();
  });
  it('abre el modal para crear una sala', async () => {
    render(<MemoryRouter><DashboardPage /></MemoryRouter>);
    await screen.findByRole('heading', { name: 'No tienes salas' });
    fireEvent.click(screen.getByRole('button', { name: 'Crear mi primera sala' }));
    expect(screen.getByRole('dialog', { name: 'Crear sala' })).toBeInTheDocument();
  });

  it('anuncia los errores del formulario de sala', async () => {
    render(<MemoryRouter><DashboardPage /></MemoryRouter>);
    await screen.findByRole('heading', { name: 'No tienes salas' });
    fireEvent.click(screen.getByRole('button', { name: 'Crear mi primera sala' }));
    fireEvent.click(screen.getByRole('button', { name: 'Crear sala' }));
    expect(screen.getByRole('alert')).toHaveTextContent('Ingresa un nombre de entre 1 y 80 caracteres');
  });

  it('cancela sin eliminar y devuelve el foco; permite navegar el menú con teclado', async () => {
    listRooms.mockResolvedValue([{ id: 'room-1', name: 'Física', ownerId: 'u1' }]);
    render(<MemoryRouter><DashboardPage /></MemoryRouter>);
    const trigger = await screen.findByRole('button', { name: 'Más opciones de Física' });
    fireEvent.click(trigger);
    const share = screen.getByRole('menuitem', { name: 'Compartir sala' });
    share.focus();
    fireEvent.keyDown(share, { key: 'ArrowDown' });
    expect(screen.getByRole('menuitem', { name: 'Editar sala' })).toHaveFocus();
    fireEvent.keyDown(screen.getByRole('menuitem', { name: 'Editar sala' }), { key: 'ArrowDown' });
    expect(screen.getByRole('menuitem', { name: 'Eliminar sala' })).toHaveFocus();
    fireEvent.click(screen.getByRole('menuitem', { name: 'Cancelar' }));
    expect(trigger).toHaveFocus();
    expect(deleteRoom).not.toHaveBeenCalled();
    fireEvent.click(trigger);
    fireEvent.click(screen.getByRole('menuitem', { name: 'Eliminar sala' }));
    fireEvent.click(screen.getByRole('button', { name: 'Cancelar' }));
    await waitFor(() => expect(trigger).toHaveFocus());
    expect(deleteRoom).not.toHaveBeenCalled();
  });

  it('abre la edición desde las opciones de sala y restaura el foco', async () => {
    listRooms.mockResolvedValue([{ id: 'room-1', name: 'Física', ownerId: 'u1' }]);
    render(<MemoryRouter><DashboardPage /></MemoryRouter>);
    const trigger = await screen.findByRole('button', { name: 'Más opciones de Física' });
    fireEvent.click(trigger);
    fireEvent.click(screen.getByRole('menuitem', { name: 'Editar sala' }));
    expect(screen.getByRole('dialog', { name: 'Editar sala' })).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Cancelar' }));
    await waitFor(() => expect(trigger).toHaveFocus());
  });

  it.each(['success', 'error'])('comparte el ID de la sala seleccionada y anuncia el portapapeles: %s', async outcome => {
    const writeText = outcome === 'success' ? vi.fn().mockResolvedValue(undefined) : vi.fn().mockRejectedValue(new Error('permission'));
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
    try {
      listRooms.mockResolvedValue([{ id: 'room-1', name: 'Física', ownerId: 'u1' }, { id: 'room-2', name: 'Química', ownerId: 'u1' }]);
      render(<MemoryRouter><DashboardPage /></MemoryRouter>);
      const trigger = await screen.findByRole('button', { name: 'Más opciones de Química' });
      fireEvent.click(trigger);
      fireEvent.click(screen.getByRole('menuitem', { name: 'Compartir sala' }));
      const dialog = screen.getByRole('dialog', { name: 'Comparte tu sala' });
      expect(within(dialog).getByText('room-2')).toBeInTheDocument();
      expect(within(dialog).getByRole('link', { name: 'Entrar a la sala' })).toHaveAttribute('href', '/salas/room-2');
      fireEvent.click(within(dialog).getByRole('button', { name: 'Copiar ID' }));
      await waitFor(() => expect(within(dialog).getByRole('status')).toHaveTextContent(outcome === 'success' ? 'ID copiado.' : 'No pudimos copiar el ID'));
      expect(writeText).toHaveBeenCalledWith('room-2');
      fireEvent.click(within(dialog).getByRole('button', { name: 'Volver a mis salas' }));
      expect(trigger).toHaveFocus();
    } finally { Reflect.deleteProperty(navigator, 'clipboard'); }
  });

  it('mantiene el diálogo y permite reintentar tras un error sin solicitudes duplicadas', async () => {
    listRooms.mockResolvedValue([{ id: 'room-1', name: 'Física', ownerId: 'u1' }]);
    deleteRoom.mockRejectedValueOnce(new Error('sin conexión'));
    let finish!: () => void;
    deleteRoom.mockImplementationOnce(() => new Promise<void>(resolve => { finish = resolve; }));
    render(<MemoryRouter><DashboardPage /></MemoryRouter>);
    fireEvent.click(await screen.findByRole('button', { name: 'Más opciones de Física' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Eliminar sala' }));
    fireEvent.click(screen.getByRole('button', { name: 'Eliminar sala' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('No pudimos eliminar la sala');
    const retry = screen.getByRole('button', { name: 'Eliminar sala' });
    fireEvent.click(retry); fireEvent.click(retry);
    expect(deleteRoom).toHaveBeenCalledTimes(2);
    expect(screen.getByRole('button', { name: 'Cancelar' })).toBeDisabled();
    finish();
    await waitFor(() => expect(screen.queryByRole('heading', { name: 'Física' })).not.toBeInTheDocument());
    expect(screen.getByRole('button', { name: '＋ Crear sala' })).toHaveFocus();
  });

  it('renders rooms and completes create, delete and join flows', async () => {
    listRooms.mockResolvedValue([{ id: 'room-1', name: 'Física', ownerId: 'u1' }]);
    createRoom.mockResolvedValue({ id: 'room-2', name: 'Cálculo', ownerId: 'u1' });
    updateRoom.mockResolvedValue({ id: 'room-1', name: 'Física avanzada', ownerId: 'u1' });
    deleteRoom.mockResolvedValue({});
    joinRoom.mockResolvedValue({ id: 'room-3', name: 'Química', ownerId: 'u2' });
    render(<MemoryRouter><DashboardPage /></MemoryRouter>);
    expect(await screen.findByRole('heading', { name: 'Física' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Más opciones de Física' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Eliminar sala' }));
    fireEvent.click(screen.getByRole('button', { name: 'Eliminar sala' }));
    await waitFor(() => expect(screen.queryByRole('heading', { name: 'Física' })).not.toBeInTheDocument());

    fireEvent.click(screen.getByRole('button', { name: '＋ Crear sala' }));
    fireEvent.change(screen.getByLabelText('Nombre de la sala'), { target: { value: 'Cálculo' } });
    fireEvent.click(screen.getByRole('button', { name: 'Crear sala' }));
    expect(createRoom).toHaveBeenCalledWith({ name: 'Cálculo' }, expect.any(AbortSignal));
    await screen.findByRole('heading', { name: 'Sala creada correctamente' });
    fireEvent.click(screen.getByRole('button', { name: 'Ir a mis salas' }));

    fireEvent.click(screen.getByRole('button', { name: '＋ Unirse a sala' }));
    fireEvent.change(screen.getByLabelText('ID de la sala'), { target: { value: 'room-3' } });
    fireEvent.click(screen.getByRole('button', { name: 'Unirse a la sala' }));
    await waitFor(() => expect(joinRoom).toHaveBeenCalledWith('room-3'));
  });

  it('keeps the confirmed room when a list started before POST resolves', async () => {
    let finish!: (value: unknown) => void;
    listRooms.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
    createRoom.mockResolvedValueOnce({ id: 'new-room', name: 'Nueva', ownerId: 'u1' });
    render(<MemoryRouter><DashboardPage /></MemoryRouter>);
    expect(screen.getByRole('status')).toHaveTextContent('Estamos obteniendo tus salas');
    fireEvent.click(screen.getByRole('button', { name: '＋ Crear sala' }));
    fireEvent.change(screen.getByLabelText('Nombre de la sala'), { target: { value: 'Nueva' } });
    fireEvent.click(screen.getByRole('button', { name: 'Crear sala' }));
    await screen.findByRole('heading', { name: 'Sala creada correctamente' });
    fireEvent.click(screen.getByRole('button', { name: 'Ir a mis salas' }));
    await act(async () => finish([]));
    expect(screen.getByRole('heading', { name: 'Nueva' })).toBeVisible();
  });

  it('warns about an incomplete list without hiding the confirmed room', async () => {
    let fail!: (error: Error) => void;
    const confirmed = { id: 'new-room', name: 'Nueva', ownerId: 'u1' };
    listRooms.mockReturnValueOnce(new Promise((_, reject) => { fail = reject; }))
      .mockResolvedValueOnce([confirmed, { id: 'old', name: 'Anterior', ownerId: 'u1' }]);
    createRoom.mockResolvedValueOnce(confirmed);
    render(<MemoryRouter><DashboardPage /></MemoryRouter>);
    fireEvent.click(screen.getByRole('button', { name: '＋ Crear sala' }));
    fireEvent.change(screen.getByLabelText('Nombre de la sala'), { target: { value: 'Nueva' } });
    fireEvent.click(screen.getByRole('button', { name: 'Crear sala' }));
    await screen.findByRole('heading', { name: 'Sala creada correctamente' });
    fireEvent.click(screen.getByRole('button', { name: 'Ir a mis salas' }));
    await act(async () => fail(new Error('offline')));
    expect(screen.getByRole('heading', { name: 'Nueva' })).toBeVisible();
    expect(screen.getByText(/No pudimos actualizar el listado completo/)).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Reintentar' }));
    expect(await screen.findByRole('heading', { name: 'Anterior' })).toBeVisible();
    expect(screen.getByRole('heading', { name: 'Nueva' })).toBeVisible();
    expect(screen.queryByText(/No pudimos actualizar el listado completo/)).not.toBeInTheDocument();
    expect(listRooms).toHaveBeenCalledTimes(2);
  });

  it('conserva el aviso cuando el listado falla antes de crear y recupera el orden de la API', async () => {
    const confirmed = { id: 'new-room', name: 'Nueva', ownerId: 'u1' };
    listRooms.mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce([
      confirmed, { id: 'old', name: 'Anterior', ownerId: 'u1' },
    ]);
    createRoom.mockResolvedValueOnce(confirmed);
    render(<MemoryRouter><DashboardPage /></MemoryRouter>);
    await screen.findByRole('heading', { name: 'No pudimos cargar tus salas' });
    fireEvent.click(screen.getByRole('button', { name: '＋ Crear sala' }));
    fireEvent.change(screen.getByLabelText('Nombre de la sala'), { target: { value: 'Nueva' } });
    fireEvent.click(screen.getByRole('button', { name: 'Crear sala' }));
    await screen.findByRole('heading', { name: 'Sala creada correctamente' });
    fireEvent.click(screen.getByRole('button', { name: 'Ir a mis salas' }));
    expect(screen.getByRole('heading', { name: 'Nueva' })).toBeVisible();
    expect(screen.getByText(/No pudimos actualizar el listado completo/)).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Reintentar' }));
    await screen.findByRole('heading', { name: 'Anterior' });
    expect(screen.getAllByRole('heading', { level: 3 }).map(heading => heading.textContent)).toEqual(['Nueva', 'Anterior']);
    expect(screen.queryByText(/No pudimos actualizar el listado completo/)).not.toBeInTheDocument();
  });

  it('renders own rooms in API order and ignores an old account response', async () => {
    let finish!: (value: unknown) => void;
    auth.user = { id: 'u1' };
    listRooms.mockReturnValueOnce(new Promise(resolve => { finish = resolve; })).mockResolvedValueOnce([
      { id: 'new', name: 'Reciente', ownerId: 'u2' }, { id: 'old', name: 'Anterior', ownerId: 'u2' },
      { id: 'other', name: 'Ajena', ownerId: 'u3' },
    ]);
    const page = <MemoryRouter><DashboardPage /></MemoryRouter>;
    const view = render(page);
    auth.user = { id: 'u2' };
    view.rerender(<MemoryRouter><DashboardPage /></MemoryRouter>);
    await screen.findByRole('heading', { name: 'Reciente' });
    await act(async () => finish([{ id: 'legacy', name: 'Sesión anterior', ownerId: 'u1' }]));
    expect(screen.getAllByRole('heading', { level: 3 }).map(element => element.textContent)).toEqual(['Reciente', 'Anterior']);
  });

  it('shows API errors and retries successfully', async () => {
    listRooms.mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce([{ id: 'room-1', name: 'Sala', ownerId: 'u1' }]);
    render(<MemoryRouter><DashboardPage /></MemoryRouter>);
    fireEvent.click(await screen.findByRole('button', { name: 'Reintentar' }));
    expect(await screen.findByRole('heading', { name: 'Sala' })).toBeInTheDocument();
  });

  it('valida ID vacío e inválido en el modal de ingreso sin enviar petición HTTP y conserva el foco', async () => {
    render(<MemoryRouter><DashboardPage /></MemoryRouter>);
    await screen.findByRole('heading', { name: 'No tienes salas' });

    const trigger = screen.getByRole('button', { name: '＋ Unirse a sala' });
    fireEvent.click(trigger);

    const dialog = screen.getByRole('dialog', { name: 'Unirse a sala' });
    const input = screen.getByLabelText('ID de la sala');
    const submit = screen.getByRole('button', { name: 'Unirse a la sala' });
    expect(input).toHaveFocus();

    fireEvent.click(submit);
    expect(screen.getByRole('alert')).toHaveTextContent('Ingresa el código de la Sala para continuar');
    expect(input).toHaveAttribute('aria-invalid', 'true');
    expect(input).toHaveAttribute('aria-describedby', 'manage-room-error');
    expect(input).toHaveFocus();
    expect(dialog).toHaveClass('room-management-dialog-join-error');

    fireEvent.change(input, { target: { value: 'nested/room' } });
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(dialog).not.toHaveClass('room-management-dialog-join-error');

    fireEvent.click(submit);
    expect(screen.getByRole('alert')).toHaveTextContent('El código ingresado no tiene un formato válido');
    expect(input).toHaveAttribute('aria-invalid', 'true');
    expect(input).toHaveFocus();
    expect(dialog).toHaveClass('room-management-dialog-join-error');
    expect(joinRoom).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Cancelar' }));
    expect(screen.queryByRole('dialog', { name: 'Unirse a sala' })).not.toBeInTheDocument();
    expect(trigger).toHaveFocus();
  });

  it('anuncia ROOM_NOT_FOUND en el modal de ingreso y mantiene el diálogo abierto', async () => {
    joinRoom.mockRejectedValueOnce(
      new ApiError(404, { success: false, code: 'ROOM_NOT_FOUND', message: 'La sala no existe.' }),
    );
    render(<MemoryRouter><DashboardPage /></MemoryRouter>);
    await screen.findByRole('heading', { name: 'No tienes salas' });

    fireEvent.click(screen.getByRole('button', { name: '＋ Unirse a sala' }));
    fireEvent.change(screen.getByLabelText('ID de la sala'), { target: { value: 'NO-EXISTE' } });
    fireEvent.click(screen.getByRole('button', { name: 'Unirse a la sala' }));

    expect(await screen.findByRole('alert')).toHaveTextContent('La sala no existe.');
    expect(await screen.findByRole('dialog', { name: 'No pudimos entrar a la sala' })).toBeInTheDocument();
  });

  it('muestra carga, evita envíos duplicados y navega usando room.id devuelto por el backend', async () => {
    let resolveJoin!: (value: { id: string; name: string; ownerId: string }) => void;
    joinRoom.mockImplementation(() => new Promise(resolve => { resolveJoin = resolve; }));
    render(<MemoryRouter initialEntries={['/dashboard']}><LocationProbe /><DashboardPage /></MemoryRouter>);
    await screen.findByRole('heading', { name: 'No tienes salas' });

    fireEvent.click(screen.getByRole('button', { name: '＋ Unirse a sala' }));
    const dialog = screen.getByRole('dialog', { name: 'Unirse a sala' });
    const input = screen.getByLabelText('ID de la sala');
    const submit = screen.getByRole('button', { name: 'Unirse a la sala' });
    const cancel = screen.getByRole('button', { name: 'Cancelar' });

    fireEvent.change(input, { target: { value: '  alias-sala  ' } });
    fireEvent.click(submit);
    fireEvent.click(submit);

    expect(joinRoom).toHaveBeenCalledTimes(1);
    expect(joinRoom).toHaveBeenCalledWith('alias-sala');
    expect(dialog).toHaveAttribute('aria-busy', 'true');
    expect(screen.getByRole('status')).toHaveTextContent('Uniéndote a la sala…');
    expect(input).toBeDisabled();
    expect(submit).toBeDisabled();
    expect(cancel).toBeDisabled();

    fireEvent(dialog, new Event('cancel', { cancelable: true }));
    expect(screen.getByRole('dialog', { name: 'Unirse a sala' })).toBeInTheDocument();

    resolveJoin({ id: 'canonical room/id', name: 'Cálculo II', ownerId: 'u2' });
    await waitFor(() =>
      expect(screen.getByTestId('location')).toHaveTextContent('/salas/canonical%20room%2Fid'),
    );
    expect(screen.queryByRole('dialog', { name: 'Unirse a sala' })).not.toBeInTheDocument();
  });

  it('muestra última actividad y conectados en tiempo real alineados con Figma sin etiquetas privadas', async () => {
    const nowMs = Date.parse('2026-11-24T20:00:00.000Z');
    const nowSpy = vi.spyOn(Date, 'now').mockReturnValue(nowMs);
    const oldActivity = '2026-11-01T15:30:00.000Z';
    const expectedOldDate = new Intl.DateTimeFormat('es-CO', { day: 'numeric', month: 'short' }).format(
      Date.parse(oldActivity),
    );
    try {
      listRooms.mockResolvedValue([
        {
          id: 'CALC-8F2K',
          name: 'Cálculo II · Grupo A',
          ownerId: 'u1',
          createdAt: '2026-11-01T15:30:00.000Z',
          lastActivityAt: '2026-11-24T19:50:00.000Z',
          participants: 4,
          connected: 3,
        },
        {
          id: 'FIS-1A2B',
          name: 'Física I',
          ownerId: 'u1',
          createdAt: '2026-11-24T19:59:45.000Z',
          participants: 1,
          connected: 1,
        },
        {
          id: 'QUI-9Z8Y',
          name: 'Química',
          ownerId: 'u1',
          lastActivityAt: oldActivity,
          participants: 2,
          connected: 0,
        },
      ]);

      render(<MemoryRouter><DashboardPage /></MemoryRouter>);

      expect(await screen.findByRole('heading', { name: 'Cálculo II · Grupo A' })).toBeInTheDocument();
      expect(screen.getByText('Última actividad hace 10 min')).toBeInTheDocument();
      expect(screen.getByText('Última actividad hace un momento')).toBeInTheDocument();
      expect(screen.getByText(`Última actividad · ${expectedOldDate}`)).toBeInTheDocument();
      expect(screen.getByText('4 participantes')).toBeInTheDocument();
      expect(screen.getByText('1 participante')).toBeInTheDocument();
      expect(screen.getByText('3 personas conectadas ahora')).toBeInTheDocument();
      expect(screen.getByText('1 persona conectada ahora')).toBeInTheDocument();
      expect(screen.getByText('Sin personas conectadas ahora')).toBeInTheDocument();
      expect(screen.queryByText(/Privada/i)).not.toBeInTheDocument();
    } finally {
      nowSpy.mockRestore();
    }
  });

  it('actualiza conectados por polling silencioso solo cuando la pestaña está visible y tolera fallos en segundo plano', async () => {
    vi.useFakeTimers();
    const baseRoom = {
      id: 'CALC-8F2K',
      name: 'Cálculo II',
      ownerId: 'u1',
      createdAt: '2026-11-24T19:50:00.000Z',
      lastActivityAt: '2026-11-24T19:50:00.000Z',
      participants: 3,
      connected: 0,
    };
    listRooms
      .mockResolvedValueOnce([baseRoom])
      .mockResolvedValueOnce([{ ...baseRoom, connected: 2 }])
      .mockRejectedValueOnce(new Error('transient offline'));

    try {
      render(<MemoryRouter><DashboardPage /></MemoryRouter>);
      await act(async () => { await Promise.resolve(); });
      expect(screen.getByText('Sin personas conectadas ahora')).toBeInTheDocument();
      expect(listRooms).toHaveBeenCalledTimes(1);

      await act(async () => { await vi.advanceTimersByTimeAsync(10_000); });
      expect(listRooms).toHaveBeenCalledTimes(2);
      expect(screen.getByText('2 personas conectadas ahora')).toBeInTheDocument();

      // Background poll failure must not wipe out visible cards.
      await act(async () => { await vi.advanceTimersByTimeAsync(10_000); });
      expect(listRooms).toHaveBeenCalledTimes(3);
      expect(screen.getByText('2 personas conectadas ahora')).toBeInTheDocument();
      expect(screen.queryByRole('heading', { name: 'No pudimos cargar tus salas' })).not.toBeInTheDocument();

      // Hidden tabs skip polling ticks.
      Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' });
      await act(async () => { await vi.advanceTimersByTimeAsync(20_000); });
      expect(listRooms).toHaveBeenCalledTimes(3);
    } finally {
      Reflect.deleteProperty(document, 'visibilityState');
      vi.useRealTimers();
    }
  });

  it('revalida una sola vez al recuperar foco o visibilidad y descarta sondeos obsoletos tras eliminar', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-11-24T20:00:00.000Z'));
    let resolveStalePoll!: (rooms: unknown[]) => void;
    const initialRoom = {
      id: 'room-1',
      name: 'Física',
      ownerId: 'u1',
      createdAt: '2026-11-24T19:50:00.000Z',
      lastActivityAt: '2026-11-24T19:50:00.000Z',
      participants: 4,
      connected: 1,
    };
    listRooms
      .mockResolvedValueOnce([initialRoom])
      .mockResolvedValueOnce([{ ...initialRoom, connected: 3 }])
      .mockImplementationOnce(() => new Promise(resolve => { resolveStalePoll = resolve; }));
    deleteRoom.mockResolvedValueOnce({});

    try {
      render(<MemoryRouter><DashboardPage /></MemoryRouter>);
      await act(async () => { await Promise.resolve(); });
      expect(screen.getByText('1 persona conectada ahora')).toBeInTheDocument();

      // Back-to-back visibilitychange + focus after 2s triggers only a single revalidation.
      await act(async () => { await vi.advanceTimersByTimeAsync(2_000); });
      Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' });
      await act(async () => {
        document.dispatchEvent(new Event('visibilitychange'));
        window.dispatchEvent(new Event('focus'));
        await Promise.resolve();
      });
      expect(listRooms).toHaveBeenCalledTimes(2);
      expect(screen.getByText('3 personas conectadas ahora')).toBeInTheDocument();

      // Advance to next poll while deleting; stale response resolving afterward must not restore deleted room.
      await act(async () => { await vi.advanceTimersByTimeAsync(10_000); });
      expect(listRooms).toHaveBeenCalledTimes(3);

      fireEvent.click(screen.getByRole('button', { name: 'Más opciones de Física' }));
      fireEvent.click(screen.getByRole('menuitem', { name: 'Eliminar sala' }));
      await act(async () => {
        fireEvent.click(screen.getByRole('button', { name: 'Eliminar sala' }));
        await Promise.resolve();
      });
      expect(screen.queryByRole('heading', { name: 'Física' })).not.toBeInTheDocument();

      await act(async () => {
        resolveStalePoll([{ ...initialRoom, connected: 4 }]);
        await Promise.resolve();
      });
      expect(screen.queryByRole('heading', { name: 'Física' })).not.toBeInTheDocument();
    } finally {
      Reflect.deleteProperty(document, 'visibilityState');
      vi.useRealTimers();
    }
  });
});
