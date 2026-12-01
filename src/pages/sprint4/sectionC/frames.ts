import type { FrameNode } from './frameTypes';

export const sectionCStates = [
  { id: '01', title: '1 participante (Solo tú)', computador: '570-686', celular: '570-749' },
  { id: '02', title: '2 participantes (2 columnas)', computador: '570-793', celular: '570-864' },
  { id: '03', title: '3 participantes (2 arriba y 1 centrado)', computador: '570-920', celular: '570-1004' },
  { id: '04', title: '4 participantes (Estados mixtos)', computador: '570-1073', celular: '570-1170' },
  { id: '05', title: '4 participantes (Panel lateral abierto)', computador: '570-1252', celular: '570-1421' },
  { id: '06', title: '6 participantes (Cuadrícula 3 × 2)', computador: '570-1520', celular: '570-1643' },
  { id: '07', title: 'Más de 6 participantes (Paginación)', computador: '570-1751', celular: '570-1887' },
  { id: '08', title: 'Entrada de un participante', computador: '570-1977', celular: '570-2077' },
  { id: '09', title: 'Salida de un participante', computador: '570-2162', celular: '570-2249' },
  { id: '10', title: 'Reconexión de video de un participante', computador: '570-2321', celular: '570-2423' },
] as const;

export type SectionCState = (typeof sectionCStates)[number];
export type Device = 'computador' | 'celular';
export const devices = {
  computador: { label: 'Computador', width: 1440, height: 900 },
  celular: { label: 'Celular', width: 390, height: 844 },
} as const;

export const sectionCPath = '/sprint-4/seccion-c';
export const figmaFile = 'https://www.figma.com/design/WHh4b0fAkGJeuUR4IBsvlc/TeamSpeak-UX-UI-Flow';

const models = import.meta.glob<{ default: FrameNode }>('./frames/*.json', { eager: true });

export function frameFor(device: Device, id: SectionCState['id']) {
  return models[`./frames/${device}-${id}.json`].default;
}

export function frameUrl(id: string, device?: Device) {
  return `${sectionCPath}/${id}${device ? `?vista=${device}` : ''}`;
}
