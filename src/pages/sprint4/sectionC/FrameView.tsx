import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { devices, type Device } from './frames';
import type { FrameAction, FrameNode } from './frameTypes';

const assetPath = '/assets/figma/sprint-4-c/';
const actionLabels: Record<FrameAction, string> = {
  panel: 'Panel de participantes y chat',
  exit: 'Salir',
  more: 'Ver más participantes',
  previousPage: 'Página anterior',
};

type NodeProps = {
  node: FrameNode;
  onAction: (action: FrameAction) => void;
  panelOpen: boolean;
  lastPage: boolean;
  chat: {
    messages: string[];
    send: (message: string) => void;
  };
};

function Layer({ node, ...controls }: NodeProps): ReactNode {
  const { chat, onAction, panelOpen, lastPage } = controls;
  if (node.asset) return <img alt="" className={node.classes} src={assetPath + node.asset} draggable={false} />;
  if (node.chat === 'input') {
    return <input className={`${node.classes} min-w-0 flex-1 placeholder:text-muted placeholder:opacity-100`} name="message" aria-label="Mensaje para la sala" placeholder={node.text} maxLength={2000} autoComplete="off" />;
  }
  if (node.heading) return <h1 className={node.classes}>{node.text}</h1>;
  if (node.text !== undefined) return <p className={node.classes}>{node.text}</p>;

  const children = node.children?.map((child, index) => (
    <Layer key={index} node={child} {...controls} />
  ));
  if (node.chat === 'form') {
    return (
      <form className={node.classes} onSubmit={event => {
        event.preventDefault();
        const form = event.currentTarget;
        const message = String(new FormData(form).get('message') ?? '').trim();
        if (message) { chat.send(message); form.reset(); }
      }}>
        {children}
      </form>
    );
  }
  if (node.chat === 'send') return <button className={node.classes} type="submit" aria-label="Enviar mensaje">{children}</button>;
  if (node.chat === 'history') {
    return (
      <div className={`${node.classes} max-h-64 overflow-y-auto`} aria-label="Mensajes de la sala" role="log">
        {children}
        {chat.messages.map((message, index) => (
          <div className="w-full pl-[42px] text-[13px] break-words text-muted" key={index}>
            <p className="font-heading text-xs font-semibold text-text">Ana Martínez · Tú</p>
            <p>{message}</p>
          </div>
        ))}
      </div>
    );
  }
  if (node.action) {
    const action = node.action;
    const unavailable = action === 'previousPage' ? !lastPage : action === 'more' && lastPage;
    return (
      <button
        type="button"
        className={`${node.classes} text-left focus-visible:z-20`}
        aria-label={actionLabels[action]}
        aria-expanded={action === 'panel' ? panelOpen : undefined}
        aria-disabled={unavailable || undefined}
        onClick={() => { if (!unavailable) onAction(action); }}
      >
        {children}
      </button>
    );
  }
  if (node.tile) return <article aria-label={node.tile} className={node.classes}>{children}</article>;
  if (node.status) {
    const status = node.children?.map((indicator, index) => {
      const enabled = indicator.classes.includes('bg-avatar-green');
      return index === 0 ? (enabled ? 'Micrófono activo' : 'Micrófono apagado') : (enabled ? 'Cámara activa' : 'Cámara apagada');
    }).join(', ');
    return <div className={node.classes} role="img" aria-label={status}>{children}</div>;
  }
  return <div className={node.classes}>{children}</div>;
}

export function getAnnouncement(node: FrameNode): string | undefined {
  if (node.announcement) return node.text;
  for (const child of node.children ?? []) {
    const message = getAnnouncement(child);
    if (message) return message;
  }
}

type FrameViewProps = Omit<NodeProps, 'node' | 'chat'> & {
  frame: FrameNode;
  device: Device;
  frameId: string;
};

export function FrameView({ frame, device, frameId, ...controls }: FrameViewProps) {
  const container = useRef<HTMLDivElement>(null);
  const [messages, setMessages] = useState<string[]>([]);
  const { width, height } = devices[device];
  const [availableWidth, setAvailableWidth] = useState<number>(width);

  useLayoutEffect(() => {
    const element = container.current;
    if (!element) return;
    const update = () => setAvailableWidth(element.clientWidth);
    update();
    const observer = new ResizeObserver(update);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  const scale = Math.min(1, availableWidth / width);
  return (
    <div ref={container} className="mx-auto w-full min-w-0" style={{ maxWidth: width, height: height * scale }}>
      <div className="origin-top-left overflow-hidden" style={{ width, height, transform: `scale(${scale})` }} data-figma-frame={frameId}>
        <Layer node={frame} {...controls} chat={{ messages, send: message => setMessages(previous => [...previous, message]) }} />
      </div>
    </div>
  );
}
