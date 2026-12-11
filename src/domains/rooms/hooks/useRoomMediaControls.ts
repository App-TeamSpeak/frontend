import { useCallback, useRef, useState } from 'react';
import type { MediaKind } from '../../../realtime/mediaTypes';
import type { RoomAvDialogKind } from '../model/roomAvDialog';
import { mediaCaptureErrorMessage, mediaErrorName } from '../../../utils/mediaCaptureError';

export type RoomMediaControlSession = {
  enable(kind: MediaKind): Promise<void>;
  toggle(kind: MediaKind): Promise<void>;
  retryConnections?(): number;
  retry?(force?: boolean): Promise<boolean>;
  readonly canRetry?: boolean;
  adoptLocalTracks?(tracks: Partial<Record<MediaKind, MediaStreamTrack>>): void | Promise<void>;
};

type MediaNotice = { kind: 'capture' | 'connection'; text: string } | null;

type Options = {
  provider: 'legacy' | 'metered-peer';
  isConnected(): boolean;
  currentSession(): RoomMediaControlSession | null;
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

export function useRoomMediaControls({ provider, isConnected, currentSession, setNotice, setDialog, setChoice,
  onMeteredRetryStart, onMeteredRetryFinish, onLegacyRetry }: Options) {
  const requestGeneration = useRef(0);
  const [busy, setBusy] = useState(false);
  const [blockedDevices, setBlockedDevices] = useState<Array<'camera' | 'microphone'>>([]);

  const cancelPendingCapture = useCallback(() => {
    requestGeneration.current += 1;
    setBusy(false);
  }, []);

  const requestDevices = useCallback(async () => {
    const session = currentSession();
    if (!session || busy) return;
    const request = ++requestGeneration.current;
    const devices = ['microphone', 'camera'] as const;
    setDialog(current => current ?? 'permission');
    setChoice('media');
    setBusy(true);
    setNotice(null);
    const results = await Promise.allSettled(devices.map(device => session.enable(device)));
    if (requestGeneration.current !== request) return;
    if (currentSession() !== session) {
      setBusy(false);
      return;
    }
    const denied = devices.filter((_, index) => {
      const result = results[index];
      return result.status === 'rejected' && isPermissionError(result.reason);
    });
    const captureErrors = results.flatMap((result, index) => {
      if (result.status !== 'rejected') return [];
      console.warn('[WebRTC] Fallo de captura local', { operation: 'capture', mediaKind: devices[index], errorName: mediaErrorName(result.reason) });
      return isPermissionError(result.reason) ? [] : [mediaCaptureErrorMessage(devices[index], result.reason)];
    }).filter(Boolean);
    setBlockedDevices(denied);
    if (captureErrors.length) setNotice({ kind: 'capture', text: captureErrors.join(' ') });
    setBusy(false);
    setDialog(() => denied.length === 2 ? 'guide' : null);
  }, [busy, currentSession, setChoice, setDialog, setNotice]);

  const retryConnections = useCallback(() => {
    setNotice(null);
    const session = currentSession();
    if (provider === 'metered-peer') {
      if (!session?.retry) {
        setNotice({ kind: 'connection', text: 'El audio y video se está preparando. Vuelve a intentarlo en unos segundos.' });
        return;
      }
      onMeteredRetryStart();
      void session.retry(true).then(retried => {
        if (currentSession() !== session) return;
        onMeteredRetryFinish(session, retried);
        if (retried) setNotice(null);
        else setNotice({ kind: 'connection', text: session.canRetry
          ? 'No se pudo recuperar audio y video. Puedes volver a intentarlo.'
          : 'Metered continúa intentando recuperar la conexión multimedia.' });
      });
      return;
    }
    const retried = session?.retryConnections?.() ?? 0;
    onLegacyRetry(retried);
  }, [currentSession, onLegacyRetry, onMeteredRetryFinish, onMeteredRetryStart, provider, setNotice]);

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
