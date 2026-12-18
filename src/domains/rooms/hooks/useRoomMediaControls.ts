import { useCallback, useEffect, useRef, useState } from 'react';
import type { MediaKind } from '../../../realtime/mediaTypes';
import type { RoomAvDialogKind } from '../model/roomAvDialog';
import { mediaCaptureErrorMessage, mediaErrorName } from '../../../utils/mediaCaptureError';

export type RoomMediaControlSession = {
  toggle(kind: MediaKind): Promise<void>;
  retryConnections?(): number;
  retry?(): Promise<boolean>;
  readonly canRetry?: boolean;
  adoptLocalTracks?(tracks: Partial<Record<MediaKind, MediaStreamTrack>>): void | Promise<void>;
};

type MediaNotice = { kind: 'capture' | 'connection'; text: string; retryPreparation?: boolean } | null;

type Options = {
  provider: 'legacy' | 'metered-peer';
  isConnected(): boolean;
  currentSession(): RoomMediaControlSession | null;
  isDeviceActive?(kind: 'microphone' | 'camera'): boolean;
  retryPreparation?(): void;
  setNotice(notice: MediaNotice): void;
  setDialog(update: (current: RoomAvDialogKind | null) => RoomAvDialogKind | null): void;
  setChoice(choice: 'media'): void;
  onMeteredRetryStart(): void;
  onMeteredRetryFinish(session: RoomMediaControlSession, retried: boolean): void;
  onLegacyRetry(count: number): void;
};

function isPermissionError(error: unknown) {
  return ['NotAllowedError', 'PermissionDeniedError'].includes(mediaErrorName(error));
}

const PERMISSION_WAIT_MS = 30_000;

async function probeDevice(kind: 'microphone' | 'camera', isCurrent: () => boolean) {
  // A previously granted permission does not need to turn on hardware at all.
  // Safari and some mobile browsers do not support querying these permissions.
  let permission: PermissionStatus | null = null;
  try {
    if (navigator.permissions?.query) permission = await navigator.permissions.query({ name: kind as PermissionName });
  } catch {
    // Unsupported permission descriptor: use the temporary permission probe.
  }
  if (!isCurrent() || permission?.state === 'granted') return;
  if (permission?.state === 'denied') throw new DOMException('Permission denied', 'NotAllowedError');
  if (!navigator.mediaDevices?.getUserMedia) throw new DOMException('Media unavailable', 'NotSupportedError');
  const stream = await navigator.mediaDevices.getUserMedia({ audio: kind === 'microphone', video: kind === 'camera' });
  // Permission is not publication. Stop even a late result after cancellation
  // and never pass the temporary stream to the realtime provider.
  for (const track of stream.getTracks()) track.stop();
}

export function useRoomMediaControls({ provider, isConnected, currentSession, isDeviceActive, retryPreparation, setNotice, setDialog, setChoice,
  onMeteredRetryStart, onMeteredRetryFinish, onLegacyRetry }: Options) {
  const requestGeneration = useRef(0);
  const pending = useRef(false);
  const deadline = useRef(0);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const [blockedDevices, setBlockedDevices] = useState<Array<'camera' | 'microphone'>>([]);

  const cancelPendingCapture = useCallback(() => {
    requestGeneration.current += 1;
    pending.current = false;
    clearTimeout(timer.current);
    setBusy(false);
  }, []);

  const finishAbandonedRequest = useCallback(() => {
    if (!pending.current) return;
    cancelPendingCapture();
    setDialog(current => current === 'leave' ? current : null);
    setNotice({ kind: 'capture', text: 'La solicitud de permisos quedó pendiente. Puedes activar cada dispositivo desde los controles cuando quieras.' });
  }, [cancelPendingCapture, setDialog, setNotice]);

  useEffect(() => {
    const onVisibility = () => {
      if (document.visibilityState === 'visible' && Date.now() >= deadline.current) finishAbandonedRequest();
    };
    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('pageshow', onVisibility);
    return () => {
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('pageshow', onVisibility);
      requestGeneration.current++;
      pending.current = false;
      clearTimeout(timer.current);
    };
  }, [finishAbandonedRequest]);

  const requestDevices = useCallback(async () => {
    if (!isConnected() || pending.current) return;
    const session = currentSession();
    const request = ++requestGeneration.current;
    const devices = (['microphone', 'camera'] as const).filter(device => !isDeviceActive?.(device));
    pending.current = true;
    deadline.current = Date.now() + PERMISSION_WAIT_MS;
    setDialog(current => current ?? 'permission');
    setChoice('media');
    setBusy(true);
    setNotice(null);
    timer.current = setTimeout(finishAbandonedRequest, PERMISSION_WAIT_MS);
    const results = await Promise.allSettled(devices.map(device => probeDevice(device, () => requestGeneration.current === request)));
    if (requestGeneration.current !== request) return;
    clearTimeout(timer.current);
    pending.current = false;
    setBusy(false);
    if (session && currentSession() !== session) return;
    const denied = devices.filter((_, index) => {
      const result = results[index];
      return result.status === 'rejected' && isPermissionError(result.reason);
    });
    const captureErrors = results.flatMap((result, index) => {
      if (result.status !== 'rejected') return [];
      console.warn('[WebRTC] Fallo de permiso local', { operation: 'permission', mediaKind: devices[index], errorName: mediaErrorName(result.reason) });
      return isPermissionError(result.reason) ? [] : [mediaCaptureErrorMessage(devices[index], result.reason)];
    }).filter(Boolean);
    setBlockedDevices(current => [...current.filter(device => !devices.includes(device)), ...denied]);
    if (captureErrors.length) setNotice({ kind: 'capture', text: captureErrors.join(' ') });
    setDialog(() => denied.length === 2 ? 'guide' : null);
  }, [currentSession, finishAbandonedRequest, isConnected, isDeviceActive, setChoice, setDialog, setNotice]);

  const retryConnections = useCallback(() => {
    setNotice(null);
    const session = currentSession();
    if (provider === 'metered-peer') {
      if (!session?.retry) {
        if (retryPreparation) { retryPreparation(); return; }
        setNotice({ kind: 'connection', text: 'El audio y video se está preparando. Vuelve a intentarlo en unos segundos.' });
        return;
      }
      onMeteredRetryStart();
      void session.retry().then(retried => {
        if (currentSession() !== session) return;
        onMeteredRetryFinish(session, retried);
        if (retried) setNotice(null);
        else setNotice({ kind: 'connection', text: session.canRetry
          ? 'No se pudo recuperar audio y video. Puedes volver a intentarlo.'
          : 'Metered continúa intentando recuperar la conexión multimedia.' });
      });
      return;
    }
    if (!session && retryPreparation) { retryPreparation(); return; }
    const retried = session?.retryConnections?.() ?? 0;
    onLegacyRetry(retried);
  }, [currentSession, onLegacyRetry, onMeteredRetryFinish, onMeteredRetryStart, provider, retryPreparation, setNotice]);

  const toggle = useCallback(async (kind: MediaKind) => {
    const session = currentSession();
    if (!isConnected() || !session) return;
    setNotice(null);
    try {
      await session.toggle(kind);
      if (kind !== 'screen' && currentSession() === session) {
        setChoice('media');
        setBlockedDevices(current => current.filter(device => device !== kind));
      }
    } catch (error) {
      if (currentSession() !== session) return;
      console.warn('[WebRTC] Fallo de captura local', { operation: 'capture', mediaKind: kind, errorName: mediaErrorName(error) });
      if (kind !== 'screen' && isPermissionError(error)) {
        setBlockedDevices(current => current.includes(kind) ? current : [...current, kind]);
        setDialog(() => 'guide');
        return;
      }
      const text = mediaCaptureErrorMessage(kind, error);
      setNotice(text ? { kind: 'capture', text } : null);
    }
  }, [currentSession, isConnected, setChoice, setDialog, setNotice]);

  return { busy, blockedDevices, requestDevices, retryConnections, toggle, cancelPendingCapture };
}
