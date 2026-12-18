import { describe, expect, it } from 'vitest';
import { participantGridLayout } from './participantGridLayout';

describe('participantGridLayout', () => {
  it('centres one square within both available dimensions', () => {
    expect(participantGridLayout(1, 1200, 260, 'grandes')).toEqual({ columns: 1, tile: 260 });
  });

  it('fits equal tiles in a narrow stage', () => {
    const layout = participantGridLayout(4, 360, 400, 'grandes');
    expect(layout).toEqual({ columns: 2, tile: 174 });
  });

  it('limits size according to the selected camera size', () => {
    expect(participantGridLayout(1, 1000, 800, 'compactas').tile).toBe(180);
    expect(participantGridLayout(1, 1000, 800, 'medianas').tile).toBe(340);
    expect(participantGridLayout(1, 1000, 800, 'grandes').tile).toBe(500);
  });

  it('uses scrollable readable tiles in a short stage', () => {
    expect(participantGridLayout(4, 320, 60, 'medianas')).toEqual({ columns: 2, tile: 112 });
    expect(participantGridLayout(1, 90, 50, 'grandes')).toEqual({ columns: 1, tile: 90 });
  });
  it('handles an unmeasured stage', () => {
    expect(participantGridLayout(4, 0, -48, 'medianas').tile).toBe(0);
  });
});
