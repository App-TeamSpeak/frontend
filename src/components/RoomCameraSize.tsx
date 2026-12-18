export type CameraSize = 'compactas' | 'medianas' | 'grandes';

export function RoomCameraSize({ value, onChange }: { value: CameraSize; onChange(value: CameraSize): void }) {
  return <label className="room-camera-select">
    <span>Cámaras</span>
    <select aria-label="Tamaño de cámaras" value={value} onChange={event => onChange(event.target.value as CameraSize)}>
      <option value="compactas">Compactas</option>
      <option value="medianas">Medianas</option>
      <option value="grandes">Grandes</option>
    </select>
  </label>;
}
