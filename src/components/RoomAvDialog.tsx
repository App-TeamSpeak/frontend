import { useLayoutEffect, useRef } from 'react';
import type { RoomAvDialogKind } from '../domains/rooms/model/roomAvDialog';

export type { RoomAvDialogKind } from '../domains/rooms/model/roomAvDialog';

type Props = {
  kind: RoomAvDialogKind;
  roomName: string;
  busy?: boolean;
  confirmDisabled?: boolean;
  partial?: boolean;
  onCancel: () => void;
  onConfirm: () => void;
};

const assets = '/assets/figma/us12-';
const button = 'min-h-11 rounded-xl border px-4 py-2 text-sm font-semibold disabled:opacity-60';

export function RoomAvDialog({ kind, roomName, busy, confirmDisabled, partial, onCancel, onConfirm }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const cancel = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    const element = dialog.current;
    if (!element) return;
    const previous = document.activeElement;
    if (typeof element.showModal === 'function') element.showModal();
    else element.setAttribute('open', '');
    cancel.current?.focus();
    return () => {
      if (typeof element.close === 'function') element.close();
      else element.removeAttribute('open');
      if (previous instanceof HTMLElement && previous.isConnected) previous.focus();
    };
  }, []);

  const leaving = kind === 'leave';
  const guide = kind === 'guide';
  const title = leaving ? '¿Salir de la llamada?'
    : guide ? 'Habilita cámara y micrófono en tu navegador'
    : 'Permitir acceso a cámara y micrófono';
  const icon = leaving ? 'leave-room' : guide ? 'permission-lock' : 'permission-camera';

  return (
    <dialog
      ref={dialog}
      aria-labelledby="room-av-title"
      aria-describedby="room-av-description"
      aria-busy={busy || undefined}
      onCancel={event => { event.preventDefault(); onCancel(); }}
      className={`${leaving ? 'room-leave-dialog ' : ''}fixed inset-0 m-auto max-h-[calc(100dvh-32px)] w-[min(580px,calc(100%-32px))] overflow-auto rounded-[20px] border bg-surface px-8 py-7 text-text backdrop:bg-[#020617]/[.68] max-md:px-5 max-md:py-6 ${leaving ? 'border-danger-action-hover' : 'border-input-border'}`}
    >
      <h2 id="room-av-title" className="flex items-center gap-3 text-[19px] leading-tight">
        <img className="shrink-0" src={assets + icon + '.svg'} alt="" />{title}
      </h2>
      <p id="room-av-description" className="mt-4 text-sm leading-5 text-muted">
        {leaving ? 'Se apagarán tu cámara y micrófono y dejarás de compartir pantalla. Puedes volver cuando quieras.'
          : guide ? 'Puedes seguir usando el chat y habilitar los dispositivos desde los permisos de tu navegador.'
          : 'Autoriza los dispositivos en el aviso del navegador. Entrarás con la cámara y el micrófono apagados; tú decides cuándo activarlos.'}
      </p>
      {!leaving && <div className="mt-4 rounded-xl border border-border bg-[#161f30] p-4 text-[13px] text-text">
        {guide ? (
          <ol className="list-decimal space-y-2 pl-4">
            <li>Haz clic en el icono de candado o permisos junto a la dirección web.</li>
            <li>Cambia «Cámara» y «Micrófono» de Bloqueado a Permitir.</li>
            <li>Pulsa «Reintentar acceso» para comprobar los permisos sin transmitir.</li>
          </ol>
        ) : (
          <ul className="list-disc space-y-2 pl-4">
            <>
              <li>Al activarlos desde los controles, tu audio y video se compartirán dentro de «{roomName}».</li>
              <li>Permitir el acceso no enciende la cámara ni el micrófono.</li>
              <li>Si niegas el acceso, podrás permanecer en la sala usando el chat.</li>
            </>
          </ul>
        )}
      </div>}
      {!leaving && confirmDisabled && <p className="mt-4 text-sm text-muted" role="status">Preparando audio y video. Puedes seguir en la sala sin transmitir.</p>}
      <div className="mt-4 flex flex-wrap justify-end gap-3 max-sm:flex-col">
        <button ref={cancel} type="button" className={`${button} border-border bg-subtle`} onClick={onCancel}>
          {leaving ? 'Quedarme' : busy ? 'Continuar sin activar' : guide ? partial ? 'Volver a la sala' : 'Continuar solo con chat' : 'Entrar solo con chat'}
        </button>
        <button type="button" disabled={busy || (!leaving && confirmDisabled)} className={`${button} border-transparent ${leaving ? 'bg-danger-action' : 'bg-primary'}`} onClick={onConfirm}>
          {busy ? 'Solicitando acceso…' : leaving ? 'Salir' : guide ? 'Reintentar acceso' : 'Permitir cámara y micrófono'}
        </button>
      </div>
    </dialog>
  );
}
