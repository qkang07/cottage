import { describe, expect, it } from 'vitest';
import { presentationRenderReview, presentationReviewRequired } from './presentationReview';
import type { InspectPresentationResult } from './presentationOoxml';

const inspected: InspectPresentationResult = {
  slideWidth: 13.333, slideHeight: 7.5, warnings: [],
  slides: [1, 2, 3].map(index => ({ index, id: `slide-${index}`, texts: [`Slide ${index}`], background: 'FFFFFF', elements: [{
    id: `shape-${index}`, shapeId: String(index), name: 'Title', type: 'text', editable: true,
    x: 1, y: 0.5, w: 10, h: 1, texts: [`Slide ${index}`],
  }] })),
};

describe('PPT visual review handoff', () => {
  it('requests a render after writing instead of claiming visual acceptance', () => {
    const handoff = presentationReviewRequired('decks/launch.pptx');
    expect(handoff.visualReview).toBe('required');
    expect(handoff.review.args).toMatchObject({ path: 'decks/launch.pptx', outputDir: 'decks/launch-review', startPage: 1 });
  });

  it('maps a later batch to the original slide indices and actual element IDs', () => {
    const review = presentationRenderReview(inspected, [{ page: 3, path: 'qa/page-3.png' }], 3, 'all-slides-no-notes', false);
    expect(review.status).toBe('needs-visual-inspection');
    expect(review.slides[0]).toMatchObject({ slideIndex: 3, imagePath: 'qa/page-3.png', elements: [{ elementId: 'shape-3' }] });
  });

  it.each([
    { count: 2, mode: 'all-slides-no-notes', changed: false },
    { count: 3, mode: undefined, changed: false },
    { count: 3, mode: 'all-slides-no-notes', changed: true },
  ])('blocks unreliable mapping: $count / $mode / $changed', ({ count, mode, changed }) => {
    const review = presentationRenderReview(inspected, [{ page: 1, path: 'qa/page-1.png' }], count, mode, changed);
    expect(review.status).toBe('blocked');
    expect(review.mappingValid).toBe(false);
    expect(review.slides).toEqual([]);
    expect(review.blockers.length).toBeGreaterThan(0);
  });
});
