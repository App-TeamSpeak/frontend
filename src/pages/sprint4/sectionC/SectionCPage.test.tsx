import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Component } from './SectionCPage';
import { frameFor, sectionCStates } from './frames';

beforeEach(() => {
  vi.stubGlobal('matchMedia', vi.fn(() => ({
    matches: false,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  })));
  vi.stubGlobal('ResizeObserver', class {
    observe() {}
    disconnect() {}
  });
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(1440);
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

function openSection(path = '') {
  render(
    <MemoryRouter initialEntries={[`/sprint-4/seccion-c${path}`]}>
      <Routes><Route path="/sprint-4/seccion-c/:estado?" element={<Component />} /></Routes>
    </MemoryRouter>,
  );
}

describe('réplica de la Sección C', () => {
  it('ofrece los dos frames de cada estado desde el índice', () => {
    openSection();
    const catalog = screen.getByRole('list');
    expect(within(catalog).getAllByRole('listitem')).toHaveLength(10);
    expect(within(catalog).getAllByRole('link', { name: 'Computador' })).toHaveLength(10);
    expect(within(catalog).getAllByRole('link', { name: 'Celular' })).toHaveLength(10);
    for (const state of sectionCStates) {
      expect(frameFor('computador', state.id).children?.length).toBeGreaterThan(1);
      expect(frameFor('celular', state.id).children?.length).toBeGreaterThan(1);
    }
  });

  it('reproduce el recorrido y mantiene el origen al abrir y cerrar el panel', () => {
    openSection('/03?vista=celular&recorrido=presence');
    fireEvent.keyDown(window, { key: 'ArrowRight' });
    expect(screen.getByRole('status')).toHaveTextContent('Mateo Gómez se unió');
    const panel = () => screen.getAllByRole('button', { name: 'Panel de participantes y chat' })[0];
    fireEvent.click(panel());
    expect(panel()).toHaveAttribute('aria-expanded', 'true');
    const input = screen.getByRole('textbox', { name: 'Mensaje para la sala' });
    const form = input.closest('form')!;
    fireEvent.change(input, { target: { value: 'Un mensaje de prueba' } });
    fireEvent.submit(form);
    expect(screen.getByRole('log')).toHaveTextContent('Un mensaje de prueba');
    fireEvent.click(panel());
    expect(panel()).toHaveAttribute('aria-expanded', 'false');
    expect(screen.getByRole('status')).toHaveTextContent('Mateo Gómez se unió');
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.getByRole('heading', { name: 'Sección C · Entorno de sala' })).toBeVisible();
  });

  it('pagina en computador y permite regresar a la primera página', () => {
    openSection('/07?vista=computador');
    expect(screen.getByRole('button', { name: 'Página anterior' })).toHaveAttribute('aria-disabled', 'true');
    fireEvent.click(screen.getByRole('button', { name: 'Ver más participantes' }));
    expect(screen.getAllByRole('article')).toHaveLength(3);
    expect(screen.getByRole('article', { name: 'Participante 9' })).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Página anterior' }));
    expect(screen.getAllByRole('article')).toHaveLength(6);
  });

  it('muestra el listado adicional en celular y lo cierra al pulsar Escape', () => {
    openSection('/07?vista=celular');
    fireEvent.click(screen.getByRole('button', { name: 'Ver más participantes' }));
    expect(screen.getByRole('region', { name: 'Participantes adicionales' })).toHaveTextContent('Sofía Morales');
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByRole('region', { name: 'Participantes adicionales' })).not.toBeInTheDocument();
  });
});
