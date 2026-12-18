import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from '../../../services/api';
import type { RoomParticipantView } from '../presentation/RoomParticipant';
import type { MediaTracks } from '../../../realtime/mediaTypes';

export type RoomParticipant = RoomParticipantView & { mediaStateKnown?: boolean; profileNameKnown?: boolean };
export type ParticipantMediaState = { microphone?: boolean; camera?: boolean; sharing?: boolean };
type ParticipantProfiles = Record<string, string | null | undefined>;

function updateParticipant(
  current: RoomParticipant[],
  participantId: string,
  update: (participant: RoomParticipant) => RoomParticipant,
) {
  const index = current.findIndex(participant => participant.id === participantId);
  if (index < 0) return current;
  const participant = current[index];
  const updated = update(participant);
  if (updated === participant) return current;
  const next = current.slice();
  next[index] = updated;
  return next;
}

function initials(value: string) {
  return value.split(/\s+/).map(part => part[0]).join('').slice(0, 2).toUpperCase() || 'US';
}

function participantIdentity(participantId: string, currentUserId: string | undefined, currentUserName: string | undefined, authorName?: string | null) {
  const active = participantId === currentUserId;
  const resolvedName = typeof authorName === 'string' ? authorName.trim() : '';
  const name = active ? `${currentUserName ?? 'Tú'} · Tú` : resolvedName || 'Participante';
  const participantInitials = active ? initials(currentUserName ?? 'Tú') : resolvedName ? initials(resolvedName) : 'US';
  return { active, name, initials: participantInitials, profileNameKnown: active || Boolean(resolvedName) };
}

export function useRoomParticipants(roomId: string, currentUserId?: string, currentUserName?: string) {
  const [participants, setParticipants] = useState<RoomParticipant[]>([]);
  const participantsRef = useRef(participants);
  const [announcement, setAnnouncement] = useState<{ kind: 'join' | 'leave'; text: string } | null>(null);
  const joinHighlights = useRef(new Map<string, ReturnType<typeof setTimeout>>());
  const profileRequest = useRef(0);
  const profileRetry = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const sessionGeneration = useRef(0);

  const updateParticipants = useCallback((update: (current: RoomParticipant[]) => RoomParticipant[]) => {
    const current = participantsRef.current;
    const next = update(current);
    if (next === current) return;
    participantsRef.current = next;
    setParticipants(next);
  }, []);

  const clear = useCallback(() => {
    sessionGeneration.current++;
    profileRequest.current++;
    clearTimeout(profileRetry.current);
    profileRetry.current = undefined;
    for (const timer of joinHighlights.current.values()) clearTimeout(timer);
    joinHighlights.current.clear();
    updateParticipants(current => current.length ? [] : current);
    setAnnouncement(null);
  }, [updateParticipants]);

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
        updateParticipants(current => updateParticipant(current, participantId, item => item.recentlyJoined
          ? { ...item, recentlyJoined: false }
          : item));
      }, 3000));
    }
    updateParticipants(current => {
      const existingIndex = current.findIndex(item => item.id === participantId);
      if (existingIndex >= 0) {
        return updateParticipant(current, participantId, participant => {
          const nextIdentity = identity.profileNameKnown ? identity : participant;
          const nextAvatar = typeof avatarUrl === 'string' ? avatarUrl : participant.avatarUrl;
          if (participant.name === nextIdentity.name && participant.initials === nextIdentity.initials
            && participant.profileNameKnown === nextIdentity.profileNameKnown && participant.avatarUrl === nextAvatar) return participant;
          return { ...participant, name: nextIdentity.name, initials: nextIdentity.initials,
            profileNameKnown: nextIdentity.profileNameKnown, avatarUrl: nextAvatar };
        });
      }
      const next = [...current, { id: participantId, name: identity.name, initials: identity.initials, profileNameKnown: identity.profileNameKnown, microphone: 'off' as const, camera: 'off' as const, mediaStateKnown: identity.active, active: identity.active, recentlyJoined: highlight, avatarUrl: avatarUrl ?? undefined }];
      if (highlight) setAnnouncement({ kind: 'join', text: `${identity.name} se unió a la sala. ${next.length} participantes.` });
      return next;
    });
  }, [currentUserId, currentUserName, updateParticipants]);

  const reconcile = useCallback((ids: string[], names: ParticipantProfiles, avatars: ParticipantProfiles, media: Record<string, ParticipantMediaState>, announceChanges = false) => {
    const nameFor = (id: string) => names[id];
    const currentIds = new Set(participantsRef.current.map(participant => participant.id).filter((id): id is string => Boolean(id)));
    const nextIds = new Set(ids);
    const joinedId = announceChanges ? ids.find(id => !currentIds.has(id) && id !== currentUserId) : undefined;
    const leftParticipant = announceChanges
      ? participantsRef.current.find(participant => participant.id && !nextIds.has(participant.id) && !participant.active)
      : undefined;
    updateParticipants(current => {
      const existing = new Map(current.map(participant => [participant.id, participant]));
      let next: RoomParticipant[] | undefined = current.length === ids.length ? undefined : [];
      for (let index = 0; index < ids.length; index++) {
        const id = ids[index]!;
        const participant = existing.get(id);
        if (!participant) {
          next ??= current.slice(0, index);
          const state = media[id];
          const identity = participantIdentity(id, currentUserId, currentUserName, nameFor(id));
          next.push({
            id,
            name: identity.name,
            initials: identity.initials,
            profileNameKnown: identity.profileNameKnown,
            microphone: state?.microphone ? 'on' as const : 'off' as const,
            camera: state?.camera ? 'on' as const : 'off' as const,
            sharing: state?.sharing,
            mediaStateKnown: typeof state?.microphone === 'boolean' && typeof state?.camera === 'boolean',
            active: id === currentUserId,
            avatarUrl: avatars[id] ?? undefined,
          });
          continue;
        }
        const state = media[id];
        const microphone = state && !participant.active ? state.microphone ? 'on' as const : 'off' as const : participant.microphone;
        const camera = state && !participant.active ? state.camera ? 'on' as const : 'off' as const : participant.camera;
        const sharing = state && !participant.active ? Boolean(state.sharing) : participant.sharing;
        const mediaStateKnown = state && !participant.active
          ? typeof state.microphone === 'boolean' && typeof state.camera === 'boolean'
          : participant.mediaStateKnown;
        const avatarUrl = typeof avatars[id] === 'string' ? avatars[id] : participant.avatarUrl;
        const identity = participantIdentity(id, currentUserId, currentUserName, nameFor(id));
        const nextIdentity = identity.profileNameKnown ? identity : participant;
        const updated = participant.name === nextIdentity.name
          && participant.initials === nextIdentity.initials
          && participant.profileNameKnown === nextIdentity.profileNameKnown
          && participant.avatarUrl === avatarUrl
          && participant.microphone === microphone
          && participant.camera === camera
          && participant.sharing === sharing
          && participant.mediaStateKnown === mediaStateKnown
          ? participant
          : { ...participant, name: nextIdentity.name, initials: nextIdentity.initials, profileNameKnown: nextIdentity.profileNameKnown, avatarUrl, microphone, camera, sharing, mediaStateKnown };
        if (current[index] !== updated) next ??= current.slice(0, index);
        next?.push(updated);
      }
      return next ?? current;
    });
    if (joinedId) {
      const participant = participantsRef.current.find(item => item.id === joinedId);
      const identity = participant ?? participantIdentity(joinedId, currentUserId, currentUserName, nameFor(joinedId));
      setAnnouncement({ kind: 'join', text: `${identity.name} se unió a la sala. ${participantsRef.current.length} participantes.` });
    } else if (leftParticipant) {
      setAnnouncement({ kind: 'leave', text: `${leftParticipant.name} salió de la sala. ${participantsRef.current.length} participantes.` });
    }
  }, [currentUserId, currentUserName, updateParticipants]);

  const remove = useCallback((participantId: string) => {
    clearTimeout(joinHighlights.current.get(participantId));
    joinHighlights.current.delete(participantId);
    updateParticipants(current => {
      const index = current.findIndex(item => item.id === participantId);
      if (index < 0) return current;
      const participant = current[index]!;
      const next = current.slice();
      next.splice(index, 1);
      setAnnouncement({ kind: 'leave', text: `${participant.name} salió de la sala. ${next.length} participantes.` });
      return next;
    });
  }, [updateParticipants]);

  const applyMediaState = useCallback((userId: string | undefined, state: ParticipantMediaState) => {
    if (!userId) return;
    updateParticipants(current => updateParticipant(current, userId, item => {
      const microphone = state.microphone === undefined ? item.microphone : state.microphone ? 'on' : 'off';
      const camera = state.camera === undefined ? item.camera : state.camera ? 'on' : 'off';
      const mediaStateKnown = item.mediaStateKnown || (typeof state.microphone === 'boolean' && typeof state.camera === 'boolean');
      return item.microphone === microphone && item.camera === camera && item.mediaStateKnown === mediaStateKnown
        ? item
        : { ...item, microphone, camera, mediaStateKnown };
    }));
  }, [updateParticipants]);

  const applyScreenState = useCallback((userId: string, sharing: boolean) => {
    updateParticipants(current => updateParticipant(current, userId, item => item.sharing === sharing ? item : { ...item, sharing }));
  }, [updateParticipants]);

  const applyRemoteTracks = useCallback((userId: string, tracks: MediaTracks) => {
    if (!tracks.screen) return;
    updateParticipants(current => updateParticipant(current, userId, item => {
      return item.sharing
        ? item
        : { ...item, sharing: true };
    }));
  }, [updateParticipants]);

  const refreshProfiles = useCallback((expectedParticipants: string[], retry = 0) => {
    clearTimeout(profileRetry.current);
    profileRetry.current = undefined;
    const requestId = ++profileRequest.current;
    const generation = sessionGeneration.current;
    const retryMissing = () => {
      if (generation !== sessionGeneration.current || requestId !== profileRequest.current || retry >= 3) return;
      if (expectedParticipants.some(uid => participantsRef.current.some(p => p.id === uid && !p.profileNameKnown))) {
        profileRetry.current = setTimeout(() => refreshProfiles(expectedParticipants, retry + 1), 400 * (retry + 1));
      }
    };
    void api.listRoomParticipants(roomId).then(profiles => {
      if (generation !== sessionGeneration.current || requestId !== profileRequest.current) return;
      const byUid = new Map(profiles.map(profile => [profile.uid, profile]));
      updateParticipants(current => {
        let next: RoomParticipant[] | undefined;
        for (let index = 0; index < current.length; index++) {
          const participant = current[index]!;
          const profile = participant.id ? byUid.get(participant.id) : undefined;
          if (!profile) {
            next?.push(participant);
            continue;
          }
          const profileName = profile.name?.trim();
          const resolved = !participant.profileNameKnown && Boolean(profileName);
          const name = resolved ? profileName! : participant.name;
          const profileInitials = resolved ? initials(name) : participant.initials;
          const profileNameKnown = participant.profileNameKnown || resolved;
          if (participant.name === name && participant.initials === profileInitials && participant.profileNameKnown === profileNameKnown && participant.avatarUrl === profile.avatarUrl) {
            next?.push(participant);
            continue;
          }
          next ??= current.slice(0, index);
          next.push({ ...participant, name, initials: profileInitials, profileNameKnown, avatarUrl: profile.avatarUrl });
        }
        return next ?? current;
      });
      retryMissing();
    }).catch(retryMissing);
  }, [roomId, updateParticipants]);

  useEffect(() => {
    if (!announcement) return;
    const timer = window.setTimeout(() => setAnnouncement(null), 4000);
    return () => window.clearTimeout(timer);
  }, [announcement]);

  return { participants, announcement, add, reconcile, remove, clear, cancelProfileRefresh,
    applyMediaState, applyScreenState, applyRemoteTracks, refreshProfiles };
}
