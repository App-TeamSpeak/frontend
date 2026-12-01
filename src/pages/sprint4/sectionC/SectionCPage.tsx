import { useEffect, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { FrameView, getAnnouncement } from './FrameView';
import type { FrameAction } from './frameTypes';
import { devices, figmaFile, frameFor, frameUrl, sectionCPath, sectionCStates, type Device } from './frames';
import { secondPage } from './pagination';

const flows = {
  grid: ['01', '02', '03', '04', '06', '07'],
  presence: ['03', '08', '05', '09', '10'],
};

function Catalog() {
  return (
    <main className="mx-auto min-h-dvh max-w-5xl px-5 py-10 text-text">
      <h1>Sección C · Entorno de sala</h1>
      <p className="mt-2 text-muted">US-09 · Selecciona una vista o recorre los estados con las flechas del teclado. Pulsa Escape para volver a este índice.</p>
      <nav className="my-6 flex flex-wrap gap-3" aria-label="Recorridos de la sección F">
        <Link className="rounded-lg bg-primary px-4 py-3" to={`${frameUrl('01')}?recorrido=grid`}>Cuadrícula dinámica</Link>
        <Link className="rounded-lg bg-primary px-4 py-3" to={`${frameUrl('03')}?recorrido=presence`}>Eventos y estados de sala</Link>
      </nav>
      <ol className="grid gap-3 sm:grid-cols-2">
        {sectionCStates.map(state => (
          <li key={state.id} className="rounded-xl border border-border bg-surface p-4">
            <h2 className="text-base">{state.title}</h2>
            <div className="mt-3 flex flex-wrap gap-4 text-link">
              <Link to={frameUrl(state.id, 'computador')}>Computador</Link>
              <Link to={frameUrl(state.id, 'celular')}>Celular</Link>
              <a className="text-muted underline" href={`${figmaFile}?node-id=${state.computador}`}>Figma computador</a>
              <a className="text-muted underline" href={`${figmaFile}?node-id=${state.celular}`}>Figma celular</a>
            </div>
          </li>
        ))}
      </ol>
    </main>
  );
}

function useDevice(override: string | null): Device {
  const [mobile, setMobile] = useState(() => window.matchMedia('(max-width: 767px)').matches);
  useEffect(() => {
    const query = window.matchMedia('(max-width: 767px)');
    function update() { setMobile(query.matches); }
    query.addEventListener('change', update);
    return () => query.removeEventListener('change', update);
  }, []);
  return override === 'celular' || override === 'computador' ? override : mobile ? 'celular' : 'computador';
}

export function Component() {
  const { estado } = useParams();
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const device = useDevice(params.get('vista'));
  const [overflowState, setOverflowState] = useState<string | null>(null);
  const overflow = estado !== undefined && overflowState === estado;
  const state = sectionCStates.find(item => item.id === estado);
  const flow = params.get('recorrido');
  const order = flow === 'grid' || flow === 'presence' ? flows[flow] : sectionCStates.map(item => item.id);

  function goTo(id: string, panelOrigin?: string) {
    const query = new URLSearchParams(params);
    if (panelOrigin) query.set('volver', panelOrigin);
    else query.delete('volver');
    setOverflowState(null);
    void navigate({ pathname: frameUrl(id), search: query.toString() });
  }

  function handleAction(action: FrameAction) {
    if (action === 'exit') { void navigate(sectionCPath); return; }
    if (action === 'more') { setOverflowState(estado ?? null); return; }
    if (action === 'previousPage') { setOverflowState(null); return; }
    if (estado === '05') goTo(params.get('volver') ?? '04');
    else goTo('05', estado);
  }

  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      if (!estado || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
      if (event.target instanceof HTMLElement && /INPUT|TEXTAREA|SELECT/.test(event.target.tagName)) return;
      if (event.key === 'Escape') {
        if (overflow) setOverflowState(null);
        else void navigate(sectionCPath);
        return;
      }
      if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
      const sequence = flow === 'grid' || flow === 'presence' ? flows[flow] : sectionCStates.map(item => item.id);
      const index = sequence.findIndex(id => id === estado);
      const target = index < 0 ? undefined : sequence[index + (event.key === 'ArrowRight' ? 1 : -1)];
      if (target) {
        event.preventDefault();
        setOverflowState(null);
        void navigate({ pathname: frameUrl(target), search: params.toString() });
      }
    }
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [estado, flow, navigate, overflow, params]);

  if (!state) return <Catalog />;

  const frame = frameFor(device, state.id);
  const index = order.findIndex(id => id === state.id);
  const pageTwo = overflow && device === 'computador';
  return (
    <main className="min-h-dvh bg-canvas text-text" aria-label={`${devices[device].label} · ${state.title}`}>
      <nav aria-label="Navegación de la réplica" className="sr-only focus-within:not-sr-only focus-within:fixed focus-within:top-3 focus-within:left-3 focus-within:z-30 focus-within:flex focus-within:gap-3 focus-within:rounded-lg focus-within:bg-surface focus-within:p-3">
        <Link to={sectionCPath}>Índice de vistas</Link>
        {index > 0 && <Link to={frameUrl(order[index - 1], device)}>Vista anterior</Link>}
        {index >= 0 && index + 1 < order.length && <Link to={frameUrl(order[index + 1], device)}>Vista siguiente</Link>}
        <Link to={frameUrl(state.id, device === 'celular' ? 'computador' : 'celular')}>Cambiar dispositivo</Link>
      </nav>
      <p className="sr-only" role="status" aria-live="polite" aria-atomic="true">{getAnnouncement(frame)}</p>
      <FrameView frame={pageTwo ? secondPage(frame) : frame} device={device} frameId={state[device]} panelOpen={state.id === '05'} lastPage={pageTwo} onAction={handleAction} />
      {overflow && device === 'celular' && (
        <section className="fixed inset-x-4 bottom-20 z-20 rounded-xl border border-border bg-surface p-4" aria-label="Participantes adicionales">
          <div className="flex items-center justify-between">
            <h2 className="text-base">5 participantes adicionales</h2>
            <button className="min-h-11 rounded-lg px-3 text-link" type="button" onClick={() => setOverflowState(null)}>Cerrar</button>
          </div>
          <ul className="grid gap-2 pt-2">
            {['Sofía Morales', 'Diego Rojas', 'Participante 7', 'Participante 8', 'Participante 9'].map(name => <li key={name}>{name}</li>)}
          </ul>
        </section>
      )}
    </main>
  );
}
