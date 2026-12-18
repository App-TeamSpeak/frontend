import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { RoomOptionsDisclosure } from './RoomOptionsDisclosure';

afterEach(cleanup);

describe('RoomOptionsDisclosure', () => {
  it('cierra con Escape y devuelve el foco al control', async () => {
    render(<RoomOptionsDisclosure><label>Volumen<input type="range" /></label></RoomOptionsDisclosure>);
    const summary = screen.getByLabelText('Opciones de sala');
    const details = summary.closest('details')!;
    fireEvent.click(summary);
    fireEvent(details, new Event('toggle'));
    await waitFor(() => expect(details.open).toBe(true));
    screen.getByRole('slider').focus();
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(details.open).toBe(false);
    expect(summary).toHaveFocus();
  });

  it('cierra al pulsar fuera del panel', async () => {
    render(<RoomOptionsDisclosure><input aria-label="Volumen" /></RoomOptionsDisclosure>);
    const summary = screen.getByLabelText('Opciones de sala');
    const details = summary.closest('details')!;
    fireEvent.click(summary);
    fireEvent(details, new Event('toggle'));
    await waitFor(() => expect(details.open).toBe(true));
    fireEvent.pointerDown(document.body);
    expect(details.open).toBe(false);
  });
});
