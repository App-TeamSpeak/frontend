import type { CameraSize } from './RoomCameraSize';

const tileLimits: Record<CameraSize, number> = {
  compactas: 180,
  medianas: 340,
  grandes: 500,
};

export function participantGridLayout(count: number, width: number, height: number, cameraSize: CameraSize) {
  const gap = 12;
  const total = Math.max(1, count);
  let best = { columns: 1, tile: 0 };
  for (let columns = 1; columns <= Math.min(total, 3); columns++) {
    const rows = Math.ceil(total / columns);
    const tile = Math.min(
      tileLimits[cameraSize],
      (width - gap * (columns - 1)) / columns,
      (height - gap * (rows - 1)) / rows,
    );
    if (tile > best.tile) best = { columns, tile };
  }
  return { ...best, tile: Math.max(0, Math.floor(best.tile)) };
}
