import { participantBorder } from './RoomParticipantGrid';
import { RoomMediaPlayer } from './RoomMediaPlayer';

export type Participant = { id?: string; name: string; initials: string; microphone: 'on' | 'off'; camera: 'on' | 'off'; active?: boolean; sharing?: boolean; cameraTrack?: MediaStreamTrack; avatarUrl?: string | null; reconnecting?: boolean; recentlyJoined?: boolean; speaking?: boolean };

const avatarTones = [
  'bg-avatar-blue text-link',
  'bg-[#123b35] text-success',
  'bg-[#342b55] text-[#ddd6fe]',
  'bg-[#4b293c] text-error',
];

export function PictureInPictureStrip({ participants }: { participants: Participant[] }) {
  const visible = participants.slice(0, 4);
  const remaining = participants.length - visible.length;

  return (
    <section className="min-w-0" aria-label="Participantes de la presentación">
      <h3 className="mb-2 text-sm text-muted">Participantes en sesión ({participants.length})</h3>
      <div className="grid grid-cols-1 gap-2 max-sm:grid-cols-2">
        {visible.map((participant, index) => (
          <article
            key={participant.id ?? participant.name}
            aria-label={`Miniatura de ${participant.name}`}
            data-speaking={participant.speaking || undefined}
            className={`relative flex min-h-32 min-w-0 flex-col items-center justify-between gap-2 rounded-xl border bg-subtle p-2.5 max-sm:min-h-[156px] ${participantBorder(participant)}`}
          >
            {participant.cameraTrack && <RoomMediaPlayer track={participant.cameraTrack} muted label={`Cámara de ${participant.name}`} className="absolute inset-0 size-full rounded-[inherit] object-cover" />}
            {participant.sharing && <span className="absolute top-2 left-2 rounded-lg bg-secondary px-2 py-0.5 text-[10px] text-success">Presentando</span>}
            {!participant.cameraTrack && <span aria-hidden="true" className={`my-auto grid size-10 shrink-0 place-items-center rounded-full text-sm font-semibold ${avatarTones[index]}`}>
              {participant.initials}
            </span>}
            <div className="relative mt-auto flex w-full min-w-0 items-end justify-between gap-1.5">
              <p className="min-w-0 truncate text-xs font-semibold">{participant.name}</p>
              <div className="flex shrink-0 gap-1 [&_img]:size-4">
                <img src={`/assets/figma/mic-${participant.microphone}.svg`} alt={participant.microphone === 'on' ? 'Micrófono activo' : 'Micrófono silenciado'} />
                <img src={`/assets/figma/camera-${participant.camera}.svg`} alt={participant.camera === 'on' ? 'Cámara activa' : 'Cámara apagada'} />
              </div>
            </div>
          </article>
        ))}
      </div>
      {remaining > 0 && (
        <p className="mt-3 text-center text-xs text-muted" aria-label={`${remaining} participantes adicionales`}>
          +{remaining} {remaining === 1 ? 'participante' : 'participantes'}
        </p>
      )}
    </section>
  );
}

type RoomPresentationProps = {
  presenter: Participant;
  participants: Participant[];
  screenTrack?: MediaStreamTrack;
};

export function RoomPresentation({ presenter, participants, screenTrack }: RoomPresentationProps) {
  const presenterIndex = participants.findIndex(participant => participant.id === presenter.id);
  const thumbnails = presenterIndex < 4
    ? participants
    : [...participants.slice(0, 3), presenter, ...participants.slice(3).filter(participant => participant.id !== presenter.id)];

  return (
    <div className="mt-4 grid min-w-0 items-start gap-4 sm:grid-cols-[minmax(0,1fr)_minmax(148px,22%)]">
      <section className="min-w-0" aria-labelledby="room-presentation-title">
        <h3 id="room-presentation-title" className="mb-2 text-sm font-semibold">
          {presenter.active ? 'Estás compartiendo tu pantalla' : `Presentación de ${presenter.name}`}
        </h3>
        <div className="relative grid aspect-video min-h-36 place-items-center overflow-hidden rounded-xl border border-border bg-surface px-4 text-center">
          {screenTrack ? <RoomMediaPlayer track={screenTrack} muted label={`Pantalla de ${presenter.name}`} className="absolute inset-0 size-full object-contain" /> : <div className="flex flex-col items-center gap-2">
            <img className="size-6" src="/assets/figma/share.svg" alt="" />
            <p role="status" className="text-sm text-muted">Vista previa de pantalla no disponible</p>
          </div>}
        </div>
      </section>
      <PictureInPictureStrip participants={thumbnails} />
    </div>
  );
}
