import { describe, expect, it } from 'vitest';
import { computeGalleryGridLayout } from './galleryLayout';

const viewports = [
  { name: '1440x900 desktop', width: 1344, height: 620, mobile: false },
  { name: '1366x768 desktop', width: 1270, height: 500, mobile: false },
  { name: '1024x768 tablet', width: 930, height: 500, mobile: false },
  { name: '800x600 compact', width: 710, height: 340, mobile: false },
  { name: '800x360 landscape', width: 710, height: 180, mobile: false },
  { name: '390x844 mobile', width: 358, height: 580, mobile: true },
  { name: '320x640 narrow mobile', width: 288, height: 420, mobile: true },
];

const participantCounts = [1, 2, 3, 4, 5, 6, 8, 12, 20];

describe('computeGalleryGridLayout', () => {
  it('never shrinks cards below readable minimum height across counts and viewports', () => {
    for (const viewport of viewports) {
      const minHeight = viewport.mobile ? 96 : 120;
      for (const count of participantCounts) {
        const layout = computeGalleryGridLayout(count, viewport.width, viewport.height, { mobile: viewport.mobile });
        expect(layout.columns).toBeGreaterThanOrEqual(1);
        expect(layout.rows).toBe(Math.ceil(count / layout.columns));
        expect(layout.cardHeight).toBeGreaterThanOrEqual(minHeight);
        expect(layout.columns * layout.rows).toBeGreaterThanOrEqual(count);
      }
    }
  });

  it('fits moderate participant counts without scrolling on desktop', () => {
    const five = computeGalleryGridLayout(5, 1344, 620);
    expect(five.scrollable).toBe(false);
    expect(five.columns).toBe(3);
    expect(five.rows).toBe(2);

    const eight = computeGalleryGridLayout(8, 1344, 620);
    expect(eight.scrollable).toBe(false);
    expect(eight.columns).toBeGreaterThanOrEqual(3);
    expect(eight.columns * eight.rows).toBeGreaterThanOrEqual(8);

    const twelve = computeGalleryGridLayout(12, 1344, 620);
    expect(twelve.scrollable).toBe(false);
    expect(twelve.columns).toBe(4);
    expect(twelve.rows).toBe(3);
  });

  it('enables vertical scrolling with bounded minimum card height for 20 participants in constrained stages', () => {
    const narrowChatOpen = computeGalleryGridLayout(20, 880, 520);
    expect(narrowChatOpen.scrollable).toBe(true);
    expect(narrowChatOpen.columns).toBeGreaterThanOrEqual(3);
    expect(narrowChatOpen.cardHeight).toBeGreaterThanOrEqual(120);

    const mobileTwenty = computeGalleryGridLayout(20, 358, 560, { mobile: true });
    expect(mobileTwenty.scrollable).toBe(true);
    expect(mobileTwenty.columns).toBe(2);
    expect(mobileTwenty.rows).toBe(10);
    expect(mobileTwenty.cardHeight).toBeGreaterThanOrEqual(96);
  });

  it('handles empty counts and unmeasured zero dimensions safely', () => {
    expect(computeGalleryGridLayout(0, 1200, 700)).toEqual({
      columns: 1,
      rows: 1,
      cardHeight: 120,
      scrollable: false,
    });
    expect(computeGalleryGridLayout(0, 360, 500, { mobile: true })).toEqual({
      columns: 1,
      rows: 1,
      cardHeight: 96,
      scrollable: false,
    });
    expect(computeGalleryGridLayout(5, 0, 0)).toEqual({
      columns: 3,
      rows: 2,
      cardHeight: 120,
      scrollable: true,
    });
    expect(computeGalleryGridLayout(2, 0, 400, { mobile: true })).toEqual({
      columns: 2,
      rows: 1,
      cardHeight: 96,
      scrollable: false,
    });
  });
});
