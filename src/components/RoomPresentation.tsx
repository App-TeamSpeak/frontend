import { useId, useState } from 'react';
import { ParticipantAvatar, ParticipantIndicators, participantBorder } from './RoomParticipantGrid';
import { RoomMediaPlayer } from './RoomMediaPlayer';

export type Participant = { id?: string; name: string; initials: string; microphone: 'on' | 'off'; camera: 'on' | 'off'; active?: boolean; sharing?: boolean; cameraTrack?: MediaStreamTrack; avatarUrl?: string | null; reconnecting?: boolean; recentlyJoined?: boolean; speaking?: boolean };

export function PictureInPictureStrip({ participants }: { participants: Participant[] }) {
  const visible = participants.slice(0, 4);
  const hidden = participants.slice(visible.length);
  const [showAll, setShowAll] = useState(false);

  return (
    <aside className="relative flex h-full min-h-0 min-w-0 flex-col rounded-xl border border-border bg-surface p-2.5 max-md:h-auto max-md:border-0 max-md:bg-transparent max-md:p-0" aria-label="Participantes de la presentación">
      <div className="grid min-h-0 grid-cols-1 content-start items-start gap-2 max-md:grid-cols-2">
        {visible.map((participant, index) => (
          <article
            key={participant.id ?? participant.name}
            aria-label={`Miniatura de ${participant.name}`}
            data-speaking={participant.speaking || undefined}
            className={`relative flex h-auto aspect-[1.85/1] min-h-24 min-w-0 flex-col items-center justify-between gap-1 rounded-xl border bg-subtle p-2 max-md:aspect-auto max-md:h-[156px] ${participantBorder(participant)}`}
          >
            {participant.cameraTrack && <RoomMediaPlayer track={participant.cameraTrack} muted label={`Cámara de ${participant.name}`} className="absolute inset-0 size-full rounded-[inherit] object-cover" />}
            {participant.sharing && <span className="absolute top-2 left-2 rounded-lg bg-secondary px-2 py-0.5 text-[10px] text-success">Presentando</span>}
            {!participant.cameraTrack && <div className="absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2"><ParticipantAvatar participant={participant} index={index} compact /></div>}
            <div className="relative mt-auto flex w-full min-w-0 items-end justify-between gap-1.5">
              <p className="min-w-0 truncate text-xs font-semibold">{participant.name}</p>
              <ParticipantIndicators participant={participant} />
            </div>
          </article>
        ))}
      </div>
      {hidden.length > 0 && (
        <div className="relative mt-2">
          <button
            type="button"
            className="mx-auto flex min-h-8 items-center justify-center rounded-full border border-border-strong bg-subtle px-3 text-xs font-semibold text-text hover:border-link focus-visible:outline-2 focus-visible:outline-focus-ring"
            aria-expanded={showAll}
            aria-controls="presentation-overflow-participants"
            aria-label={`Ver ${hidden.length} ${hidden.length === 1 ? 'participante adicional' : 'participantes adicionales'}`}
            onClick={() => setShowAll(open => !open)}
          >
            +{hidden.length}
            <span className="ml-1 hidden max-md:inline">{' participantes'}</span>
          </button>
          {showAll && (
            <div id="presentation-overflow-participants" role="dialog" aria-label="Participantes adicionales" className="absolute right-0 bottom-full z-20 mb-2 max-h-64 w-full min-w-56 overflow-y-auto rounded-xl border border-border bg-surface p-2 shadow-xl">
              <ul className="grid gap-1">
                {hidden.map((participant, index) => (
                  <li key={participant.id ?? participant.name} className="flex min-w-0 items-center gap-2 rounded-lg bg-subtle p-2">
                    <ParticipantAvatar participant={participant} index={visible.length + index} compact />
                    <span className="min-w-0 flex-1 truncate text-xs font-semibold">{participant.name}</span>
                    <ParticipantIndicators participant={participant} />
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>
      )}
    </aside>
  );
}

type RoomPresentationProps = {
  presenter: Participant;
  participants: Participant[];
  screenTrack?: MediaStreamTrack;
  panelOpen?: boolean;
  showParticipants?: boolean;
};

export function RoomPresentation({ presenter, participants, screenTrack, panelOpen = false, showParticipants = true }: RoomPresentationProps) {
  const titleId = useId();
  const presenterIndex = participants.findIndex(participant => participant.id === presenter.id);
  const thumbnails = presenterIndex < 4
    ? participants
    : [...participants.slice(0, 3), presenter, ...participants.slice(3).filter(participant => participant.id !== presenter.id)];

  return (
    <div className={showParticipants ? 'mt-4 grid min-w-0 items-stretch gap-x-4 gap-y-2 sm:grid-cols-[minmax(0,1fr)_262px] max-md:grid-cols-1' : 'grid min-w-0 items-stretch gap-y-2'}>
      <h3 id={titleId} className="col-start-1 row-start-1 mb-0 text-sm font-semibold max-md:hidden">
          {presenter.active ? 'Estás compartiendo tu pantalla' : `Presentación de ${presenter.name}`}
      </h3>
      {showParticipants && <h3 className={`col-start-2 row-start-1 mb-0 text-sm text-muted max-md:col-start-1 max-md:row-start-2 ${panelOpen ? 'max-md:hidden' : ''}`}>
        Participantes en sesión ({participants.length})
      </h3>}
      <section className="col-start-1 row-start-2 min-w-0 max-md:row-start-1" aria-labelledby={titleId}>
        <div className="relative grid aspect-video max-h-[calc(100dvh-340px)] min-h-36 place-items-center overflow-hidden rounded-xl border border-border bg-surface px-4 text-center max-md:aspect-[8/5] max-md:max-h-none">
          {screenTrack ? <RoomMediaPlayer track={screenTrack} muted label={`Pantalla de ${presenter.name}`} className="absolute inset-0 size-full object-contain" /> : <div className="flex flex-col items-center gap-2">
            <img className="size-6" src="/assets/figma/share.svg" alt="" />
            <p role="status" className="text-sm text-muted">Vista previa de pantalla no disponible</p>
          </div>}
        </div>
      </section>
      {showParticipants && <div className={`col-start-2 row-start-2 min-h-0 max-md:col-start-1 max-md:row-start-3 ${panelOpen ? 'max-md:hidden' : ''}`}>
        <PictureInPictureStrip participants={thumbnails} />
      </div>}
    </div>
  );
}
