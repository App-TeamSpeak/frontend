import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from '../../../services/api';
import type { RoomParticipantView } from '../presentation/RoomParticipant';
import type { MediaTracks } from '../../../realtime/mediaTypes';

export type RoomParticipant = RoomParticipantView & { mediaStateKnown?: boolean };
export type ParticipantMediaState = { microphone?: boolean; camera?: boolean; sharing?: boolean };
type ParticipantProfiles = Record<string, string | null | undefined>;

function initials(value: string) {
  return value.split(/\s+/).map(part => part[0]).join('').slice(0, 2).toUpperCase() || 'US';
}

function participantIdentity(participantId: string, currentUserId: string | undefined, currentUserName: string | undefined, authorName?: string | null) {
  const active = participantId === currentUserId;
  const resolvedName = typeof authorName === 'string' ? authorName.trim() : '';
  const name = active ? `${currentUserName ?? 'Tú'} · Tú` : resolvedName || `Usuario ${participantId.slice(0, 6)}`;
  const participantInitials = active ? initials(currentUserName ?? 'Tú') : resolvedName ? initials(resolvedName) : 'US';
  return { active, name, initials: participantInitials };
}

export function useRoomParticipants(roomId: string, currentUserId?: string, currentUserName?: string) {
  const [participants, setParticipants] = useState<RoomParticipant[]>([]);
  const [announcement, setAnnouncement] = useState<{ kind: 'join' | 'leave'; text: string } | null>(null);
  const joinHighlights = useRef(new Map<string, ReturnType<typeof setTimeout>>());
  const profileRequest = useRef(0);
  const profileRetry = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const sessionGeneration = useRef(0);

  const clear = useCallback(() => {
    sessionGeneration.current++;
    profileRequest.current++;
    clearTimeout(profileRetry.current);
    profileRetry.current = undefined;
    for (const timer of joinHighlights.current.values()) clearTimeout(timer);
    joinHighlights.current.clear();
    setParticipants([]);
    setAnnouncement(null);
  }, []);

  const cancelProfileRefresh = useCallback(() => {
    profileRequest.current++;
    clearTimeout(profileRetry.current);
    profileRetry.current = undefined;
  }, []);

  useEffect(() => () => {
    sessionGeneration.current++;
    profileRequest.current++;
    clearTimeout(profileRetry.current);
    for (const timer of joinHighlights.current.values()) clearTimeout(timer);
  }, []);

  const add = useCallback((participantId: string, authorName?: string | null, avatarUrl?: string | null, announce = false) => {
    const identity = participantIdentity(participantId, currentUserId, currentUserName, authorName);
    const highlight = announce && !identity.active;
    if (highlight) {
      clearTimeout(joinHighlights.current.get(participantId));
      joinHighlights.current.set(participantId, setTimeout(() => {
        joinHighlights.current.delete(participantId);
        setParticipants(current => current.map(item => item.id === participantId ? { ...item, recentlyJoined: false } : item));
      }, 3000));
    }
    setParticipants(current => {
      const existing = current.some(item => item.id === participantId);
      if (existing) return typeof avatarUrl === 'string'
        ? current.map(item => item.id === participantId ? { ...item, avatarUrl } : item)
        : current;
      const next = [...current, { id: participantId, name: identity.name, initials: identity.initials, microphone: 'off' as const, camera: 'off' as const, active: identity.active, recentlyJoined: highlight, avatarUrl: avatarUrl ?? undefined }];
      if (highlight) setAnnouncement({ kind: 'join', text: `${identity.name} se unió a la sala. ${next.length} participantes.` });
      return next;
    });
  }, [currentUserId, currentUserName]);

  const reconcile = useCallback((ids: string[], names: ParticipantProfiles, avatars: ParticipantProfiles, media: Record<string, ParticipantMediaState>) => {
    const nameFor = (id: string) => names[id];
    setParticipants(current => {
      const existing = new Map(current.map(participant => [participant.id, participant]));
      return ids.map(id => {
        const participant = existing.get(id);
        const identity = participantIdentity(id, currentUserId, currentUserName, nameFor(id));
        if (!participant) {
          const state = media[id];
          return {
            id,
            name: identity.name,
            initials: identity.initials,
            microphone: state?.microphone ? 'on' as const : 'off' as const,
            camera: state?.camera ? 'on' as const : 'off' as const,
            sharing: state?.sharing,
            mediaStateKnown: Boolean(state),
            active: identity.active,
            avatarUrl: avatars[id] ?? undefined,
          };
        }
        const state = media[id];
        return {
          ...participant,
          avatarUrl: typeof avatars[id] === 'string' ? avatars[id] : participant.avatarUrl,
          ...(state && !participant.active ? {
            microphone: state.microphone ? 'on' as const : 'off' as const,
            camera: state.camera ? 'on' as const : 'off' as const,
            sharing: Boolean(state.sharing),
            mediaStateKnown: true,
          } : {}),
        };
      });
    });
  }, [currentUserId, currentUserName]);

  const remove = useCallback((participantId: string) => {
    clearTimeout(joinHighlights.current.get(participantId));
    joinHighlights.current.delete(participantId);
    setParticipants(current => {
      const participant = current.find(item => item.id === participantId);
      const next = current.filter(item => item.id !== participantId);
      if (participant) setAnnouncement({ kind: 'leave', text: `${participant.name} salió de la sala. ${next.length} participantes.` });
      return next;
    });
  }, []);

  const applyMediaState = useCallback((userId: string | undefined, state: ParticipantMediaState) => {
    if (!userId) return;
    setParticipants(current => current.map(item => item.id === userId ? {
      ...item,
      microphone: state.microphone ? 'on' : 'off',
      camera: state.camera ? 'on' : 'off',
      mediaStateKnown: true,
    } : item));
  }, []);

  const applyScreenState = useCallback((userId: string, sharing: boolean) => {
    setParticipants(current => current.map(item => item.id === userId ? { ...item, sharing } : item));
  }, []);

  const applyRemoteTracks = useCallback((userId: string, tracks: MediaTracks) => {
    setParticipants(current => current.map(item => item.id !== userId ? item : {
      ...item,
      microphone: tracks.microphone ? 'on' : 'off',
      camera: tracks.camera ? 'on' : 'off',
      sharing: Boolean(tracks.screen),
      mediaStateKnown: true,
    }));
  }, []);

  const refreshProfiles = useCallback((expectedParticipants: string[], retry = 0) => {
    clearTimeout(profileRetry.current);
    profileRetry.current = undefined;
    const requestId = ++profileRequest.current;
    const generation = sessionGeneration.current;
    void api.listRoomParticipants(roomId).then(profiles => {
      if (generation !== sessionGeneration.current || requestId !== profileRequest.current) return;
      const byUid = new Map(profiles.map(profile => [profile.uid, profile]));
      setParticipants(current => current.map(participant => {
        const profile = participant.id ? byUid.get(participant.id) : undefined;
        if (!profile) return participant;
        return {
          ...participant,
          name: participant.active ? participant.name : profile.name,
          initials: participant.active ? participant.initials : initials(profile.name),
          avatarUrl: profile.avatarUrl,
        };
      }));
      if (retry === 0 && expectedParticipants.some(uid => !byUid.has(uid))) {
        profileRetry.current = setTimeout(() => refreshProfiles(expectedParticipants, 1), 300);
      }
    }).catch(() => undefined);
  }, [roomId]);

  useEffect(() => {
    if (!announcement) return;
    const timer = window.setTimeout(() => setAnnouncement(null), 4000);
    return () => window.clearTimeout(timer);
  }, [announcement]);

  return { participants, announcement, add, reconcile, remove, clear, cancelProfileRefresh,
    applyMediaState, applyScreenState, applyRemoteTracks, refreshProfiles };
}
