import { displayRoomId, roomPath, roomRouteState } from '../utils/roomId';
import { useContext, useEffect, useLayoutEffect, useRef, useState, type FormEvent } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { useOptionalAuth } from '../auth/AuthContext';
import { JoinRoomForm } from '../components/JoinRoomForm';
import { RoomManagementDialog } from '../components/RoomManagementDialog';
import { createRoomListCache, RoomListCacheContext, sameRooms } from './roomListCache';
import { useRoomOperation } from './roomCreationState';
import { CopyRoomId, RoomCreation } from './RoomCreation';
import { PageTitle } from '../components/PageTitle';
import { ProgressIndicator } from '../components/ProgressIndicator';
import { api, type Room } from '../services/api';
import { roomError } from '../utils/roomError';

type RoomPreview = Room & { accent: string };

type DashboardStatus = 'loading' | 'success' | 'error' | 'empty';
type RoomDialogState = { kind: 'create' } | { kind: 'join' } | { kind: 'edit'; room: RoomPreview } | { kind: 'delete'; room: RoomPreview } | null;

const accents = ['#2857c5', '#0f766e', '#7c3aed'];
const ROOMS_POLL_INTERVAL_MS = 10_000;
const ROOMS_REVALIDATE_GAP_MS = 1_500;
function toPreview(room: Room, index: number): RoomPreview { return { ...room, accent: accents[index % accents.length] }; }

function formatRoomActivity(room: Pick<Room, 'lastActivityAt' | 'createdAt'>): string | null {
  const value = room.lastActivityAt ?? room.createdAt;
  if (!value) return null;
  const timestamp = Date.parse(value);
  if (!Number.isFinite(timestamp)) return null;
  const elapsedMs = Math.max(0, Date.now() - timestamp);
  const minutes = Math.floor(elapsedMs / 60_000);
  if (minutes < 1) return 'Última actividad hace un momento';
  if (minutes < 60) return `Última actividad hace ${minutes} min`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `Última actividad hace ${hours} h`;
  const days = Math.floor(hours / 24);
  if (days < 7) return days === 1 ? 'Última actividad hace 1 día' : `Última actividad hace ${days} días`;
  return `Última actividad · ${new Intl.DateTimeFormat('es-CO', { day: 'numeric', month: 'short' }).format(timestamp)}`;
}

function RoomCardSkeleton({ accent }: { accent: string }) {
  return <article className="room-card-skeleton min-h-[220px] max-md:min-h-0 overflow-hidden rounded-[18px] max-md:rounded-[15px] border border-border-strong bg-[linear-gradient(to_bottom,var(--room-accent)_0_5px,#111827_5px)] max-md:bg-none max-md:bg-surface max-md:[&:nth-child(n+3)]:hidden" style={{ '--room-accent': accent } as React.CSSProperties} aria-hidden="true">
    <div className="h-[5px] w-full max-md:hidden" />
    <div className="flex min-h-[215px] flex-col px-[23px] py-[29px] max-md:min-h-[147px] max-md:gap-4 max-md:p-[19px]">
      <span className="skeleton-block skeleton-shimmer h-[18px] w-[48%] rounded-[6px] max-md:h-3" />
      <span className="skeleton-block skeleton-shimmer mt-[22px] h-3 w-[35%] rounded-[5px] max-md:mt-0 max-md:w-[80%]" />
      <span className="skeleton-block skeleton-shimmer mt-[22px] h-[9px] w-[22%] max-md:mt-0 max-md:h-3 max-md:w-[40%]" />
      <span className="skeleton-block skeleton-shimmer mt-[22px] h-[10px] w-[28%] max-md:mt-0 max-md:h-3 max-md:w-[55%]" />
      <span className="mt-7 flex items-center gap-2 max-md:hidden"><span className="h-2 w-2 rounded bg-[#1e4d46]" /><span className="skeleton-block skeleton-shimmer h-[10px] w-[30%]" /></span>
      <span className="skeleton-block skeleton-shimmer mt-auto ml-auto h-[10px] w-[15%] rounded-[5px] max-md:hidden" />
    </div>
  </article>;
}

function RoomLoadError({ onRetry, message }: { onRetry: () => void; message: string }) {
  return <article className="mx-auto mt-[78px] mb-[42px] flex min-h-[380px] w-[min(600px,100%)] flex-col items-center justify-start rounded-[18px] border border-border bg-surface px-8 pt-[76px] pb-8 text-center max-md:my-8 max-md:min-h-0 max-md:w-full max-md:border-0 max-md:bg-transparent max-md:p-0 max-md:text-start">
    <div className="flex flex-col items-center max-md:min-h-[128px] max-md:w-full max-md:items-start max-md:rounded-xl max-md:border max-md:border-error-strong max-md:bg-danger-surface max-md:px-[17px] max-md:py-4" role="alert">
      <div className="relative h-16 w-16 shrink-0 max-md:hidden" aria-hidden="true">
        <img className="block h-16 w-16" src="/assets/figma/error-state.svg" alt="" />
        <span className="absolute inset-0 grid place-items-center font-['Inter_Variable',sans-serif] text-[30px] leading-none font-semibold text-error">!</span>
      </div>
      <h3 className="mt-6 font-['Inter_Variable',sans-serif] text-2xl leading-[30px] font-semibold text-text max-md:mt-0 max-md:text-base max-md:leading-[22px] max-md:text-error">No pudimos cargar tus salas</h3>
      <p className="mt-[14px] max-w-[504px] text-[15px] leading-[21px] text-muted max-md:mt-[10px] max-md:text-sm">{message}</p>
    </div>
    <button className="mt-9 min-h-[48px] w-[168px] rounded-lg border border-link bg-primary px-5 font-['Inter_Variable',sans-serif] text-sm font-semibold text-text cursor-pointer transition-[background-color,border-color,color,transform] duration-[120ms] ease-out motion-reduce:transition-none hover:not-disabled:bg-primary-hover active:not-disabled:translate-y-px motion-reduce:active:not-disabled:translate-y-0 max-md:mt-[23px] max-md:w-full" type="button" onClick={onRetry}>Reintentar</button>
  </article>;
}

function EmptyRoomsState({ onCreate }: { onCreate: () => void }) {
  return <article className="mx-auto my-[75px] flex min-h-[350px] w-[min(780px,100%)] flex-col items-center justify-start rounded-[24px] border border-border bg-surface px-6 pt-[33px] pb-8 text-center shadow-[var(--shadow-room-card)] max-md:mt-8 max-md:mb-5 max-md:items-stretch max-md:px-[29px] max-md:pt-[26px] max-md:pb-[31px] max-md:text-start">
    <div className="grid h-[84px] w-[84px] shrink-0 place-items-center rounded-[24px] bg-surface-soft max-md:h-[70px] max-md:w-[70px] max-md:self-center" aria-hidden="true"><img className="block h-9 w-9" src="/assets/figma/add-room.svg" alt="" /></div>
    <h3 className="mt-[26px] font-['Inter_Variable',sans-serif] text-[26px] leading-[31px] font-semibold text-text max-md:mt-[35px]">No tienes salas</h3>
    <p className="mt-[13px] text-[15px] leading-[18px] text-muted max-md:mt-4 max-md:max-w-full max-md:text-sm max-md:leading-5">Cuando crees una sala, aparecerá aquí.</p>
    <button className="mt-10 inline-flex min-h-[52px] w-[360px] items-center justify-center rounded-[10px] border border-link bg-primary px-5 font-['Inter_Variable',sans-serif] text-sm font-semibold text-text cursor-pointer transition-[background-color,border-color,color,transform] duration-[120ms] ease-out motion-reduce:transition-none hover:not-disabled:bg-primary-hover active:not-disabled:translate-y-px motion-reduce:active:not-disabled:translate-y-0 max-md:mt-8 max-md:min-h-[46px] max-md:w-full" type="button" onClick={onCreate}>Crear mi primera sala</button>
  </article>;
}

function JoinRoomDialog({ onClose, onJoined }: { onClose: () => void; onJoined: (room: Room) => void }) {
  const modal = useRef<HTMLDialogElement>(null);
  const busyRef = useRef(false);
  const [invalid, setInvalid] = useState(false);
  const [busy, setBusy] = useState(false);
  const [joinError, setJoinError] = useState(false);

  useLayoutEffect(() => {
    const element = modal.current;
    if (element && !element.open) {
      if (typeof element.showModal === 'function') element.showModal();
      else element.open = true;
    }
  }, []);

  function close() {
    if (typeof modal.current?.close === 'function') modal.current.close();
    onClose();
  }

  function handleBusyChange(nextBusy: boolean) {
    busyRef.current = nextBusy;
    setBusy(nextBusy);
  }

  function cancel(event: FormEvent<HTMLDialogElement>) {
    event.preventDefault();
    if (!busyRef.current) close();
  }

  return (
    <dialog
      ref={modal}
      onCancel={cancel}
      className={`room-form-dialog sprint6-join-dialog fixed inset-0 m-auto max-w-[calc(100%-32px)] max-h-[calc(100dvh-32px)] overflow-auto [overflow-wrap:anywhere] w-[min(500px,100%)] min-h-[370px] rounded-[20px] border border-border bg-surface px-8 pt-7 pb-5 text-text shadow-[0_24px_64px_var(--dialog-shadow)] backdrop:bg-overlay max-md:w-[min(358px,calc(100%-32px))] max-md:min-h-[min(360px,calc(100dvh-32px))] max-md:rounded-[19px] max-md:px-[23px] max-md:pt-[26px] max-md:pb-6 [&_h2]:text-[26px] [&_h2]:leading-8 max-md:[&_h2]:text-[25px] max-md:[&_h2]:leading-[30px] max-md:[&:has(.room-management-status)]:min-h-[min(416px,calc(100dvh-32px))] max-md:[&:has(.room-management-status)_.room-management-dialog-join-helper]:hidden${invalid ? ' room-management-dialog-join-error' : ''}`}
      role="dialog"
      aria-modal="true"
      aria-labelledby={joinError ? "manage-room-error-title" : "manage-room-title"}
      aria-describedby={joinError ? undefined : "manage-room-description"}
      aria-busy={busy}
    >
      <h2 id="manage-room-title">Unirse a sala</h2>
      <p className="mt-3 text-[15px] leading-[21px] text-muted" id="manage-room-description">
        Escribe el ID que te compartió tu grupo.
      </p>
      <JoinRoomForm
        inputId="manage-room-input"
        errorId="manage-room-error"
        autoFocus
        onInvalidChange={setInvalid}
        onBusyChange={handleBusyChange}
        onErrorChange={setJoinError}
        cancelAction={
          <button
            className="inline-flex h-12 min-h-[48px] w-[130px] items-center justify-center gap-3 rounded-[10px] border border-border-strong bg-surface px-4 py-3 font-['Inter_Variable',sans-serif] text-sm font-semibold text-link-strong cursor-pointer transition-[background-color,border-color,color,transform] duration-[120ms] ease-out motion-reduce:transition-none hover:not-disabled:bg-subtle active:not-disabled:translate-y-px motion-reduce:active:not-disabled:translate-y-0 disabled:cursor-default disabled:opacity-60! max-md:h-auto max-md:min-h-[46px] max-md:w-auto max-md:min-w-0 max-md:flex-1 max-md:rounded-[9px] max-md:px-2 max-md:text-center max-md:whitespace-normal"
            type="button"
            disabled={busy}
            onClick={close}
          >
            Cancelar
          </button>
        }
        onJoined={room => {
          if (typeof modal.current?.close === 'function') modal.current.close();
          onJoined(room);
        }}
      />
    </dialog>
  );
}

function RoomOptionsMenu({ room, onClose, onEdit, onDelete }: { room: RoomPreview; onClose: () => void; onEdit: () => void; onDelete: () => void }) {
  const modal = useRef<HTMLDialogElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const [sharing, setSharing] = useState(false);
  useLayoutEffect(() => {
    const element = modal.current;
    if (element && !element.open) {
      if (typeof element.showModal === 'function') element.showModal();
      else element.open = true;
    }
  }, []);
  useLayoutEffect(() => { if (sharing) heading.current?.focus(); }, [sharing]);
  return <dialog ref={modal} className="sprint6-room-options-dialog" id={`room-menu-${room.id}`} aria-labelledby="sprint6-options-title" onCancel={event => { event.preventDefault(); onClose(); }} onClick={event => { if (event.target !== event.currentTarget) return; const bounds = event.currentTarget.getBoundingClientRect(); if (event.clientX < bounds.left || event.clientX > bounds.right || event.clientY < bounds.top || event.clientY > bounds.bottom) onClose(); }}>
    <h2 id="sprint6-options-title" ref={heading} tabIndex={-1}>{sharing ? 'Comparte tu sala' : 'Opciones de sala'}</h2>
    <p>{sharing ? 'Envía este ID a tu grupo para que se una.' : <>Administra {room.name}.</>}</p>
    {sharing ? <><CopyRoomId id={displayRoomId(room)} share /><Link className="sprint6-share-enter" to={roomPath(room)} state={roomRouteState(room)}>Entrar a la sala</Link><button className="sprint6-share-close" type="button" onClick={onClose}>Volver a mis salas</button></> : <div className="sprint6-room-options-actions" role="menu" onKeyDown={event => {
      if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
      const items = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="menuitem"]'));
      const index = items.indexOf(document.activeElement as HTMLButtonElement);
      const next = event.key === 'Home' ? 0 : event.key === 'End' ? items.length - 1 : event.key === 'ArrowDown' ? (index + 1) % items.length : (index - 1 + items.length) % items.length;
      event.preventDefault(); items[next]?.focus();
    }}>
      <button type="button" role="menuitem" onClick={() => setSharing(true)}>Compartir sala</button>
      <button type="button" role="menuitem" onClick={onEdit}>Editar sala</button>
      <button type="button" role="menuitem" className="sprint6-room-option-danger" onClick={onDelete}>Eliminar sala</button>
      <button type="button" role="menuitem" onClick={onClose}>Cancelar</button>
    </div>}
  </dialog>;
}

function RoomCard({ room, index, animate, openMenu, onToggleMenu, onEdit, onDelete, menuButtonRef }: { room: RoomPreview; index: number; animate: boolean; openMenu: boolean; onToggleMenu: () => void; onEdit: () => void; onDelete: () => void; menuButtonRef: (button: HTMLButtonElement | null) => void }) {
  const activityLabel = formatRoomActivity(room);
  const connectedCount = typeof room.connected === 'number' && Number.isFinite(room.connected)
    ? Math.max(0, Math.trunc(room.connected))
    : undefined;
  return <article className={animate ? 'room-card room-card-enter sprint6-room-card' : 'room-card sprint6-room-card'} style={{ '--room-card-index': Math.min(index, 3) } as React.CSSProperties}>
    <h3>{room.name}</h3>
    <div className="sprint6-room-meta">
      {room.participants !== undefined && <p>{room.participants} {room.participants === 1 ? 'participante' : 'participantes'}</p>}
      {activityLabel && <p>{activityLabel}</p>}
      {connectedCount !== undefined && <p>{connectedCount > 0 ? `${connectedCount} ${connectedCount === 1 ? 'persona conectada ahora' : 'personas conectadas ahora'}` : 'Sin personas conectadas ahora'}</p>}
    </div>
    <CopyRoomId id={displayRoomId(room)} compact card />
    <div className="sprint6-room-actions">
      <Link className="sprint6-room-enter" to={roomPath(room)} state={roomRouteState(room)}>Entrar</Link>
      <div className="sprint6-room-menu" data-room-menu>
        <button ref={menuButtonRef} className="sprint6-room-options" type="button" aria-label={`Más opciones de ${room.name}`} id={`room-options-${room.id}`} aria-haspopup="dialog" aria-expanded={openMenu} aria-controls={`room-menu-${room.id}`} onClick={onToggleMenu}>Opciones</button>
        {openMenu && <RoomOptionsMenu room={room} onClose={() => { onToggleMenu(); document.getElementById(`room-options-${room.id}`)?.focus(); }} onEdit={onEdit} onDelete={onDelete} />}
      </div>
    </div>
  </article>;
}

export function DashboardPage() {
  const uid = useOptionalAuth()?.user?.id;
  const cache = useContext(RoomListCacheContext);
  return <OwnRoomsDashboard key={`${uid ?? ''}:${cache?.id ?? ''}`} uid={uid} />;
}

function OwnRoomsDashboard({ uid }: { uid?: string }) {
  const { state: navigationState } = useLocation();
  const exitedRoom = navigationState?.exitedRoom as { id?: unknown; name?: unknown } | undefined;
  const sharedCache = useContext(RoomListCacheContext);
  const [standaloneCache] = useState(createRoomListCache);
  const cache = sharedCache ?? standaloneCache;
  const [animateInitial] = useState(() => cache.rooms === null);
  const [openMenu, setOpenMenu] = useState<string | null>(null);
  const [roomList, setRoomList] = useState<RoomPreview[]>(() => (cache.rooms ?? cache.pendingCreated).map((room, index) => toPreview(room, index)));
  const roomsRef = useRef(roomList);
  const [managementDialog, setManagementDialog] = useState<RoomDialogState>(null);
  const menuButtonRefs = useRef<Record<string, HTMLButtonElement | null>>({});
  const dialogRoomId = useRef<string | null>(null);
  const previousMenu = useRef<string | null>(null);
  const joinTrigger = useRef<HTMLButtonElement>(null);
  const createTrigger = useRef<HTMLButtonElement>(null);
  const [status, setStatus] = useState<DashboardStatus>(() => cache.rooms === null ? (cache.pendingCreated.length ? 'success' : 'loading') : cache.rooms.length ? 'success' : 'empty');
  const [loadError, setLoadError] = useState('');
  const [partial, setPartial] = useState(() => cache.rooms === null && cache.pendingCreated.length > 0);
  const { state: creation, shared, operation } = useRoomOperation();
  const sequence = useRef(0);
  const mutationEpoch = useRef(0);
  const lastRefreshAt = useRef(cache.lastRefreshAt);
  const foregroundInFlight = useRef(false);
  const foregroundController = useRef<AbortController | null>(null);
  const silentController = useRef<AbortController | null>(null);
  const listFailed = useRef(partial);
  const createdDuringLoad = useRef(cache.pendingCreated);
  const active = useRef(false);
  useLayoutEffect(() => {
    if (previousMenu.current && !openMenu && !managementDialog) menuButtonRefs.current[previousMenu.current]?.focus();
    previousMenu.current = openMenu;
  }, [openMenu, managementDialog]);
  useEffect(() => {
    if (managementDialog && (managementDialog.kind === 'edit' || managementDialog.kind === 'delete')) dialogRoomId.current = managementDialog.room.id;
    else if (dialogRoomId.current) {
      const trigger = menuButtonRefs.current[dialogRoomId.current];
      if (trigger) trigger.focus();
      else createTrigger.current?.focus();
      dialogRoomId.current = null;
    }
  }, [managementDialog]);
  useEffect(() => {
    if (!openMenu && !managementDialog) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !managementDialog && openMenu) { menuButtonRefs.current[openMenu]?.focus(); setOpenMenu(null); }
    };
    const handlePointerDown = (event: PointerEvent) => {
      if (openMenu && event.target instanceof Element && !event.target.closest('[data-room-menu]')) setOpenMenu(null);
    };
    document.addEventListener('keydown', handleKeyDown);
    document.addEventListener('pointerdown', handlePointerDown);
    return () => {
      document.removeEventListener('keydown', handleKeyDown);
      document.removeEventListener('pointerdown', handlePointerDown);
    };
  }, [managementDialog, openMenu]);
  function updatePending(rooms: Room[]) {
    createdDuringLoad.current = rooms;
    cache.pendingCreated = rooms;
  }

  function updateVisibleRooms(rooms: Room[], complete = cache.rooms !== null) {
    const owned = uid ? rooms.filter(room => room.ownerId === uid) : rooms;
    if (complete) cache.rooms = owned;
    if (!sameRooms(roomsRef.current, owned)) {
      const previews = owned.map((room, index) => toPreview(room, index));
      roomsRef.current = previews;
      setRoomList(previews);
    }
    setStatus(owned.length ? 'success' : 'empty');
  }

  function acceptRooms(rooms: Room[], preservePending = false) {
    // Only merge creations when the request predates a successful POST.
    updatePending(preservePending ? createdDuringLoad.current.filter(created => !rooms.some(room => room.id === created.id)) : []);
    updateVisibleRooms([...createdDuringLoad.current, ...rooms], true);
    cache.lastRefreshAt = Date.now();
    lastRefreshAt.current = cache.lastRefreshAt;
  }
  async function loadRooms(silent = false) {
    if (silent) {
      if (document.visibilityState === 'hidden' || !navigator.onLine || foregroundInFlight.current || silentController.current) return;
      const controller = new AbortController();
      silentController.current = controller;
      lastRefreshAt.current = Date.now();
      const attempt = sequence.current;
      const epoch = mutationEpoch.current;
      try {
        const data = await api.listRooms(controller.signal);
        if (active.current && !controller.signal.aborted && attempt === sequence.current && epoch === mutationEpoch.current) {
          acceptRooms(data);
          listFailed.current = false;
          setPartial(false);
          lastRefreshAt.current = Date.now();
        }
      } catch {
        // Keep existing cards intact if a background refresh fails transiently.
      } finally {
        if (silentController.current === controller) silentController.current = null;
      }
      return;
    }

    silentController.current?.abort();
    silentController.current = null;
    const attempt = ++sequence.current;
    const epoch = ++mutationEpoch.current;
    foregroundController.current?.abort();
    const controller = new AbortController();
    foregroundController.current = controller;
    foregroundInFlight.current = true;
    lastRefreshAt.current = Date.now();
    if (!partial) setStatus('loading');
    try {
      const data = await api.listRooms(controller.signal);
      if (active.current && !controller.signal.aborted && attempt === sequence.current) {
        acceptRooms(data, epoch !== mutationEpoch.current);
        listFailed.current = false;
        setPartial(false);
        lastRefreshAt.current = Date.now();
      }
    } catch (error) {
      if (active.current && !controller.signal.aborted && attempt === sequence.current) {
        listFailed.current = true;
        if (createdDuringLoad.current.length || partial) { setPartial(true); return; }
        setLoadError(roomError(error, 'No fue posible obtener la lista de salas. Comprueba tu conexión e inténtalo de nuevo.'));
        setStatus('error');
      }
    } finally {
      if (foregroundController.current === controller) {
        foregroundController.current = null;
        foregroundInFlight.current = false;
      }
    }
  }
  useEffect(() => {
    active.current = true;
    if (cache.rooms === null) void loadRooms();
    else if (Date.now() - cache.lastRefreshAt >= ROOMS_REVALIDATE_GAP_MS) void loadRooms(true);
    return () => {
      active.current = false;
      sequence.current++;
      silentController.current?.abort();
      silentController.current = null;
      foregroundController.current?.abort();
      foregroundController.current = null;
      foregroundInFlight.current = false;
    };
  }, [uid, cache]);
  const pollEnabled = status === 'success' || status === 'empty';
  useEffect(() => {
    if (!pollEnabled) return;
    const revalidate = (respectGap: boolean) => {
      if (document.visibilityState === 'hidden') return;
      if (respectGap && Date.now() - lastRefreshAt.current < ROOMS_REVALIDATE_GAP_MS) return;
      void loadRooms(true);
    };
    const intervalId = window.setInterval(() => revalidate(false), ROOMS_POLL_INTERVAL_MS);
    const onVisibilityChange = () => {
      if (document.visibilityState === 'visible') revalidate(true);
    };
    const onFocus = () => revalidate(true);
    document.addEventListener('visibilitychange', onVisibilityChange);
    window.addEventListener('focus', onFocus);
    const onOnline = () => revalidate(false);
    window.addEventListener('online', onOnline);
    return () => {
      window.clearInterval(intervalId);
      document.removeEventListener('visibilitychange', onVisibilityChange);
      window.removeEventListener('focus', onFocus);
      window.removeEventListener('online', onOnline);
    };
  }, [pollEnabled, uid]);

  async function handleSaveRoom(name: string) {
    if (managementDialog?.kind !== 'edit') return;
    const updated = await api.updateRoom(managementDialog.room.id, { name });
    if (!active.current) return;
    mutationEpoch.current++;
    silentController.current?.abort();
    silentController.current = null;
    foregroundController.current?.abort();
    foregroundInFlight.current = false;
    updatePending(createdDuringLoad.current.map(room => room.id === updated.id ? updated : room));
    updateVisibleRooms(roomsRef.current.map(room => room.id === updated.id ? { ...room, ...updated } : room));
    setManagementDialog(null);
  }

  function handleCreateRoom(room: Room) {
    mutationEpoch.current++;
    silentController.current?.abort();
    silentController.current = null;
    updatePending([room, ...createdDuringLoad.current.filter(item => item.id !== room.id)]);
    if (listFailed.current) setPartial(true);
    updateVisibleRooms([room, ...roomsRef.current.filter(item => item.id !== room.id)]);
  }
  useEffect(() => {
    if (!shared || cache.lastCreation === creation) return;
    cache.lastCreation = creation;
    if (creation.phase === 'created') handleCreateRoom(creation.room);
    if (creation.phase === 'reviewed') {
      sequence.current++;
      mutationEpoch.current++;
      silentController.current?.abort();
      silentController.current = null;
      foregroundController.current?.abort();
      foregroundInFlight.current = false;
      acceptRooms(creation.rooms);
      listFailed.current = false;
      setPartial(false);
    }
  }, [creation, shared]);
  const navigate = useNavigate();
  function handleJoinRoom(room: Room) {
    if (!active.current) return;
    setManagementDialog(null);
    navigate(roomPath(room), { state: roomRouteState(room) });
  }

  async function handleDeleteRoom() {
    if (managementDialog?.kind !== 'delete') return;
    const { id } = managementDialog.room;
    await api.deleteRoom(id);
    if (!active.current) return;
    mutationEpoch.current++;
    silentController.current?.abort();
    silentController.current = null;
    foregroundController.current?.abort();
    foregroundInFlight.current = false;
    updatePending(createdDuringLoad.current.filter(room => room.id !== id));
    if (creation.phase === 'created' && creation.room.id === id) operation.set({ phase: 'idle' });
    updateVisibleRooms(roomsRef.current.filter(room => room.id !== id));
    setManagementDialog(null);
  }
  const loading = status === 'loading';
  const error = status === 'error';
  const actionBtnBase = "inline-flex min-h-[48px] items-center justify-center gap-3 rounded-[10px] border px-5 py-3 font-['Inter_Variable',sans-serif] text-sm font-semibold cursor-pointer transition-[background-color,border-color,color,transform] duration-[120ms] ease-out motion-reduce:transition-none focus-visible:outline-[3px] focus-visible:outline-focus-ring focus-visible:outline-offset-2 focus-visible:shadow-[0_0_0_2px_var(--focus-gap)] active:not-disabled:translate-y-px motion-reduce:active:not-disabled:translate-y-0 disabled:cursor-default disabled:border-dashed disabled:border-border-strong disabled:bg-surface disabled:text-muted disabled:opacity-100! max-md:min-w-0 max-md:min-h-[46px] max-md:px-2 max-md:rounded-[9px]";
  const roomsGridClass = 'sprint6-room-grid';
  return <section className="dashboard-page mx-auto max-w-[1136px] px-8 max-md:px-0">
    {typeof exitedRoom?.id === 'string' && typeof exitedRoom.name === 'string' && (
      <div className="mb-8 flex items-center justify-between gap-4 rounded-2xl border border-[#226f54] bg-[#102a27] px-5 py-4 max-sm:flex-wrap">
        <div className="flex items-center gap-3" role="status">
          <img src="/assets/figma/us12-left-room.svg" className="shrink-0" alt="" />
          <div>
            <p className="font-heading text-sm font-semibold text-success">Saliste de «{exitedRoom.name}» · Cámara y micrófono detenidos</p>
            <p className="mt-1 text-sm text-muted">Tu transmisión WebRTC finalizó y los demás participantes dejaron de verte y escucharte.</p>
          </div>
        </div>
        <Link className="flex min-h-11 shrink-0 items-center rounded-xl border border-border bg-subtle px-4 text-sm font-semibold" to={`/salas/${encodeURIComponent(exitedRoom.id)}`}>Volver a entrar</Link>
      </div>
    )}
    <div className="dashboard-page-header flex items-center justify-between gap-6 max-[1100px]:flex-col max-[1100px]:items-start max-md:gap-5">
      <div><PageTitle title="Tus salas de estudio" /><p className="mt-1.5 text-muted">Crea una sala o entra con el ID que te compartieron.</p></div>
      <div className="flex flex-wrap gap-3 max-md:grid max-md:w-full max-md:grid-cols-2">
        <button ref={createTrigger} className={`${actionBtnBase} min-w-[176px] border-link bg-primary text-text hover:not-disabled:bg-primary-hover active:not-disabled:bg-primary-hover active:not-disabled:shadow-[inset_0_0_0_1px_var(--link)]`} type="button" aria-label="＋ Crear sala" onClick={() => setManagementDialog({ kind: 'create' })}>Crear sala</button>
        <button ref={joinTrigger} aria-label="＋ Unirse a sala" className={`${actionBtnBase} border-border-strong bg-surface text-link-strong hover:not-disabled:bg-subtle active:not-disabled:bg-canvas active:not-disabled:border-link active:not-disabled:shadow-[inset_0_0_0_1px_var(--link)]`} type="button" onClick={() => setManagementDialog({ kind: 'join' })}>Unirse a sala</button>
      </div>
    </div>
    <section className="mt-7 md:mt-8" data-state={status} aria-labelledby="recent-rooms-title" aria-busy={loading}>
      <div className={`mb-5 flex items-center justify-between gap-4 ${(status === 'empty' || status === 'error') ? 'sr-only' : ''}`}><h2 className="text-[20px]" id="recent-rooms-title">Salas recientes</h2>{status === 'success' && roomList.length > 0 && <span className="rounded-full border border-border bg-surface-soft px-2.5 py-1 text-xs font-medium text-muted">{roomList.length} {roomList.length === 1 ? 'sala' : 'salas'}</span>}</div>
      {partial && <p className="mb-5 flex flex-wrap items-center justify-between gap-x-4 gap-y-3 rounded-xl border border-[#995360] bg-[#3a202b] px-4 py-3 text-sm leading-5 text-error [overflow-wrap:anywhere]" role="status">No pudimos actualizar el listado completo.{' '}
        <button className="inline-flex min-h-10 items-center justify-center rounded-[10px] border border-border-strong bg-surface px-4 py-2 font-['Inter_Variable',sans-serif] text-sm font-semibold text-link-strong hover:bg-subtle" type="button" onClick={() => void loadRooms()}>Reintentar</button>
      </p>}
      {loading ? <>
        <div className="mt-3 mb-4 grid gap-2" role="status" aria-live="polite" aria-busy="true"><span className="inline-flex min-h-7 w-[108px] items-center justify-start rounded-[14px] border border-primary-hover bg-[#172554] px-[9px] font-['Inter_Variable',sans-serif] text-xs font-medium text-link max-md:sr-only">CARGANDO</span><p className="mt-2 text-sm leading-5 text-muted">Estamos obteniendo tus salas. Esto puede tardar unos segundos.</p><ProgressIndicator label="Carga de salas" /></div>
        <div className="grid min-w-0 grid-cols-2 gap-6 max-md:grid-cols-1 max-md:gap-4">{['#2857c5', '#0f766e', '#7c3aed', '#7c3aed'].map((accent, index) => <RoomCardSkeleton key={`${accent}-${index}`} accent={accent} />)}</div>
      </> : error ? <RoomLoadError onRetry={() => void loadRooms()} message={loadError || 'No pudimos completar la operación.'} /> : status === 'empty' || roomList.length === 0 ? <EmptyRoomsState onCreate={() => setManagementDialog({ kind: 'create' })} /> : <div className={roomsGridClass} data-room-count={roomList.length}>{roomList.map((room, index) => <RoomCard key={room.id} room={room} index={index} animate={animateInitial} openMenu={openMenu === room.id} onToggleMenu={() => setOpenMenu(current => current === room.id ? null : room.id)} onEdit={() => { setOpenMenu(null); setManagementDialog({ kind: 'edit', room }); }} onDelete={() => { setOpenMenu(null); setManagementDialog({ kind: 'delete', room }); }} menuButtonRef={button => { menuButtonRefs.current[room.id] = button; }} />)}</div>}
    </section>
    <p className="mt-6 max-md:mt-5 flex items-center gap-2 text-xs text-muted"><img src="/assets/figma/status-dot.svg" alt="" /> Comparte el ID solo con las personas invitadas.</p>
    {managementDialog?.kind === 'create' && <RoomCreation dialog onClose={() => setManagementDialog(null)} onCreated={handleCreateRoom} onReviewed={rooms => { sequence.current++; acceptRooms(rooms); setPartial(false); }} />}
    {managementDialog?.kind === 'join' && <JoinRoomDialog onClose={() => {
      joinTrigger.current?.focus();
      setManagementDialog(null);
    }} onJoined={handleJoinRoom} />}
    {managementDialog && (managementDialog.kind === 'edit' || managementDialog.kind === 'delete') && <RoomManagementDialog sprint6Dashboard dialog={managementDialog} onClose={() => setManagementDialog(null)} onSave={handleSaveRoom} onDelete={handleDeleteRoom} />}
  </section>;
}
