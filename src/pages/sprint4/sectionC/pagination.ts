import type { FrameNode } from './frameTypes';

const remainingNames = ['Participante 7', 'Participante 8', 'Participante 9'];

// La segunda página reutiliza los tres primeros espacios de C-07.
export function secondPage(frame: FrameNode): FrameNode {
  let tileIndex = 0;
  function replace(node: FrameNode): FrameNode[] {
    if (node.tile) {
      const name = remainingNames[tileIndex++];
      return name ? [{ ...node, tile: name, children: node.children?.flatMap(child => {
        if (child.text === undefined) {
          return child.status ? [child] : [{
            classes: 'absolute top-1/2 left-1/2 grid size-16 -translate-x-1/2 -translate-y-1/2 place-items-center rounded-full bg-avatar-blue font-heading text-xl text-link',
            text: name.slice(-1),
          }];
        }
        return [{ ...child, text: name }];
      }) }] : [];
    }
    if (node.text === '1 / 2 · +3') return [{ ...node, text: '2 / 2' }];
    if (node.text === '+3') return [];
    return [{ ...node, children: node.children?.flatMap(replace) }];
  }
  return replace(frame)[0];
}
