import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { ProgressIndicator } from './ProgressIndicator';

describe('ProgressIndicator', () => {
  it('exposes unknown progress without inventing a percentage', () => {
    render(<ProgressIndicator label="Conectando" />);
    const progress = screen.getByRole('progressbar', { name: 'Conectando' });

    expect(progress).not.toHaveAttribute('aria-valuenow');
    expect(progress).not.toHaveAttribute('aria-valuemin');
    expect(progress).toHaveAttribute('aria-valuetext', 'En curso');
  });

  it('reports real progress and clamps it to the accessible range', () => {
    render(<ProgressIndicator label="Carga real" progress={37} />);
    const progress = screen.getByRole('progressbar', { name: 'Carga real' });

    expect(progress).toHaveAttribute('aria-valuemin', '0');
    expect(progress).toHaveAttribute('aria-valuemax', '100');
    expect(progress).toHaveAttribute('aria-valuenow', '37');
    expect(progress).toHaveAttribute('aria-valuetext', '37%');
    expect(progress.style.getPropertyValue('--progress-value')).toBe('0.37');
  });
});
