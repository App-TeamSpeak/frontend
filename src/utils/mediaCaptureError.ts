import type { MediaKind } from '../realtime/mediaTypes';

export function mediaErrorName(error: unknown) {
  return error && typeof error === 'object' && 'name' in error && typeof error.name === 'string'
    ? error.name
    : error instanceof Error ? error.name : typeof error;
}

export function mediaCaptureErrorMessage(kind: MediaKind, error: unknown) {
  const name = mediaErrorName(error);
  if (name === 'AbortError' && kind === 'screen') return '';

  const target = kind === 'screen' ? 'la pantalla' : kind === 'camera' ? 'la cámara' : 'el micrófono';
  if (name === 'NotAllowedError' || name === 'PermissionDeniedError') {
    return `No se permitió acceder a ${target}. Revisa los permisos del navegador y vuelve a intentarlo.`;
  }
  if (name === 'NotFoundError') {
    return kind === 'screen'
      ? 'No encontramos una pantalla o ventana disponible para compartir.'
      : `No encontramos un dispositivo para ${target}.`;
  }
  if (name === 'NotReadableError' || name === 'TrackStartError') {
    if (kind === 'camera') return 'El navegador no pudo iniciar la cámara. Otra aplicación o navegador puede estar usando la misma cámara. Libérala o usa otra cámara o equipo y vuelve a intentarlo.';
    return `El navegador no pudo iniciar ${target}. Comprueba que otra aplicación no lo esté usando.`;
  }
  if (name === 'NotSupportedError') {
    return kind === 'screen'
      ? 'Este navegador no permite compartir la pantalla.'
      : `Este navegador no permite acceder a ${target}.`;
  }
  return kind === 'screen'
    ? 'No pudimos iniciar la captura de pantalla. Inténtalo de nuevo.'
    : `No pudimos acceder ${kind === 'microphone' ? 'al micrófono' : `a ${target}`}. Inténtalo de nuevo.`;
}
