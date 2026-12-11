import { describe, expect, it } from 'vitest';
import { presentationGridColumns } from './presentationLayout';

describe('presentationGridColumns', () => {
  it('keeps a single screen and narrow stages in one column', () => {
    expect(presentationGridColumns(1, 1200, 700)).toBe(1);
    expect(presentationGridColumns(6, 320, 600)).toBe(1);
  });

  it('places two screens side by side when the stage has room', () => {
    expect(presentationGridColumns(2, 1000, 600)).toBe(2);
    expect(presentationGridColumns(2, 500, 600)).toBe(1);
  });

  it('adapts to the available height as well as participant count', () => {
    expect(presentationGridColumns(3, 1000, 600)).toBe(2);
    expect(presentationGridColumns(6, 1000, 600)).toBe(3);
    expect(presentationGridColumns(3, 800, 900)).toBe(1);
  });
});
