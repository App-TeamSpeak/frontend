import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { RoomCameraSize, type CameraSize } from './RoomCameraSize';

function ControlledPicker() {
  const [size, setSize] = useState<CameraSize>('medianas');
  return <><RoomCameraSize value={size} onChange={setSize} /><button type="button">Otro control</button></>;
}

afterEach(cleanup);

describe('RoomCameraSize', () => {
  it('reveals the inline sizes, shows the current choice and returns focus on selection', () => {
    render(<ControlledPicker />);
    const trigger = screen.getByRole('button', { name: 'Tamaño de cámaras: Medianas' });
    expect(trigger).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByRole('group', { name: 'Tamaños de cámara' })).not.toBeInTheDocument();
    fireEvent.click(trigger);
    const group = screen.getByRole('group', { name: 'Tamaños de cámara' });
    expect(trigger).toHaveAttribute('aria-controls', group.id);
    expect(within(group).getAllByRole('button')).toHaveLength(3);
    expect(within(group).getByRole('button', { name: 'Medianas' })).toHaveAttribute('aria-pressed', 'true');
    fireEvent.click(within(group).getByRole('button', { name: 'Grandes' }));
    expect(trigger).toHaveAccessibleName('Tamaño de cámaras: Grandes');
    expect(trigger).toHaveAttribute('aria-expanded', 'false');
    expect(trigger).toHaveFocus();
  });

  it('dismisses with Escape without applying a change, and when focus or pointer leaves', () => {
    const change = vi.fn();
    render(<><RoomCameraSize value="medianas" onChange={change} /><button type="button">Otro control</button></>);
    const trigger = screen.getByRole('button', { name: 'Tamaño de cámaras: Medianas' });
    const outside = screen.getByRole('button', { name: 'Otro control' });
    fireEvent.click(trigger);
    const compact = screen.getByRole('button', { name: /^Compactas$/ });
    fireEvent.pointerDown(compact);
    fireEvent.blur(trigger, { relatedTarget: compact });
    fireEvent.keyDown(compact, { key: 'Tab' });
    expect(trigger).toHaveAttribute('aria-expanded', 'true');
    compact.focus();
    fireEvent.keyDown(compact, { key: 'Escape' });
    expect(trigger).toHaveFocus();
    expect(trigger).toHaveAttribute('aria-expanded', 'false');
    fireEvent.click(trigger);
    fireEvent.pointerDown(outside);
    expect(trigger).toHaveAttribute('aria-expanded', 'false');
    fireEvent.click(trigger);
    fireEvent.blur(trigger, { relatedTarget: outside });
    expect(trigger).toHaveAttribute('aria-expanded', 'false');
    fireEvent.keyDown(trigger, { key: 'Escape' });
    fireEvent.click(trigger);
    fireEvent.click(trigger);
    expect(trigger).toHaveAttribute('aria-expanded', 'false');
    expect(change).not.toHaveBeenCalled();
  });

  it('closes on the already-selected size without calling onChange', () => {
    const change = vi.fn();
    render(<RoomCameraSize value="medianas" onChange={change} />);
    const trigger = screen.getByRole('button', { name: 'Tamaño de cámaras: Medianas' });
    fireEvent.click(trigger);
    fireEvent.click(screen.getByRole('button', { name: /^Medianas$/ }));
    expect(trigger).toHaveAttribute('aria-expanded', 'false');
    expect(change).not.toHaveBeenCalled();
  });
});
