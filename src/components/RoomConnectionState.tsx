import { Link } from 'react-router-dom';
import { ProgressIndicator } from './ProgressIndicator';

export type RoomConnectionPhase =
  | 'verifying-access'
  | 'connecting'
  | 'syncing-participants'
  | 'preparing-media'
  | 'reconnecting'
  | 'service-unavailable'
  | 'error'
  | 'media-unavailable';

type RoomConnectionStateProps = {
  phase: RoomConnectionPhase;
  detail?: string;
  preservedCode?: string;
  canRetry?: boolean;
  onRetry?: () => void;
  onCancel?: () => void;
  onContinueChat?: () => void;
  cancelHref?: string;
  variant?: 'page' | 'stage';
};

const phaseCopy: Record<RoomConnectionPhase, { title: string; detail: string; loading: boolean }> = {
  'verifying-access': {
    title: 'Verificando el acceso a la sala',
    detail: 'Validando tu acceso para unirte a la llamada.',
    loading: true,
  },
  connecting: {
    title: 'Conectando a la llamada',
    detail: 'Estableciendo conexión con la sala.',
    loading: true,
  },
  'syncing-participants': {
    title: 'Conectando a la llamada',
    detail: 'Confirmando tu ingreso y sincronizando participantes.',
    loading: true,
  },
  'preparing-media': {
    title: 'Conectando a la llamada',
    detail: 'Preparando audio y video para la sala.',
    loading: true,
  },
  reconnecting: {
    title: 'Reconectando a la llamada',
    detail: 'Sin conexión a internet. La llamada se reanudará automáticamente cuando regrese la red.',
    loading: true,
  },
  'service-unavailable': {
    title: 'Servicio temporalmente no disponible',
    detail: 'Intentamos recuperar la sesión automáticamente.',
    loading: true,
  },
  error: {
    title: 'No se pudo conectar con la llamada',
    detail: 'Inténtalo de nuevo en unos momentos.',
    loading: false,
  },
  'media-unavailable': {
    title: 'Llamada conectada',
    detail: 'Audio y video no están disponibles. Puedes continuar con el chat.',
    loading: false,
  },
};

const actionClass = 'inline-flex min-h-11 min-w-[7.5rem] items-center justify-center rounded-[10px] border border-border-strong bg-surface px-4 text-sm font-semibold text-link-strong transition-[background-color,color] duration-[var(--motion-fast)] ease-[var(--ease-standard)] hover:bg-subtle focus-visible:outline-[3px] focus-visible:outline-focus-ring focus-visible:outline-offset-2 motion-reduce:transition-none';

export function RoomConnectionState({
  phase,
  detail,
  preservedCode,
  canRetry = false,
  onRetry,
  onCancel,
  onContinueChat,
  cancelHref,
  variant = 'stage',
}: RoomConnectionStateProps) {
  const copy = phaseCopy[phase];
  const page = variant === 'page';
  const error = phase === 'error';
  const heading = page ? 'h1' : 'h2';
  const Heading = heading;

  return (
    <section
      className={page ? 'room-connection-screen room-connection-state' : 'room-connection-slot room-connection-state'}
      aria-labelledby="room-connection-title"
      data-connection-phase={phase}
    >
      <div className="room-connection-card">
        <div className="room-connection-mark" aria-hidden="true">
          <img src="/favicon-teamspeak.svg" width="48" height="48" alt="" />
        </div>
        <Heading id="room-connection-title" className="font-['Inter_Variable',sans-serif] text-xl leading-tight font-semibold text-text max-sm:text-lg">
          {copy.title}
        </Heading>
        <p className="max-w-[30rem] text-sm leading-relaxed text-muted" role={error ? 'alert' : 'status'} aria-live={error ? 'assertive' : 'polite'} aria-atomic="true">
          {detail ?? copy.detail}
        </p>
        {error && preservedCode && <p className="w-full max-w-[340px] rounded-[10px] border border-border bg-subtle px-3 py-3 text-sm font-semibold text-muted [overflow-wrap:anywhere]">ID conservado: {preservedCode}</p>}
        {copy.loading && (
          <ProgressIndicator label="Progreso de conexión" />
        )}
        <div className="flex flex-wrap items-center justify-center gap-3 pt-1">
          {phase === 'media-unavailable' && onContinueChat && (
            <button className={`${actionClass} border-link bg-primary text-text hover:bg-primary-hover`} type="button" onClick={onContinueChat}>
              Abrir chat
            </button>
          )}
          {(error || phase === 'reconnecting') && canRetry && onRetry && (
            <button className={`${actionClass} border-link bg-primary text-text hover:bg-primary-hover`} type="button" onClick={onRetry}>
              Reintentar
            </button>
          )}
          {onCancel && (
            <button className={actionClass} type="button" onClick={onCancel}>
              Cancelar ingreso
            </button>
          )}
          {cancelHref && (
            <Link className={actionClass} to={cancelHref}>
              Cancelar ingreso
            </Link>
          )}
        </div>
      </div>
    </section>
  );
}

type RoomConnectionBannerProps = {
  message: string;
  error?: boolean;
  canRetry?: boolean;
  onRetry?: () => void;
};

export function RoomConnectionBanner({ message, error = false, canRetry = false, onRetry }: RoomConnectionBannerProps) {
  return (
    <div className={`room-connection-banner ${error ? 'room-connection-banner--error' : ''}`}>
      <p className="m-0" role={error ? 'alert' : 'status'} aria-live={error ? 'assertive' : 'polite'}>{message}</p>
      {!error && <ProgressIndicator label="Restablecimiento de conexión audiovisual" size="compact" />}
      {canRetry && onRetry && (
        <button className={actionClass} type="button" onClick={onRetry}>
          Reintentar
        </button>
      )}
    </div>
  );
}
