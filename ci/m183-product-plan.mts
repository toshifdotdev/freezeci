// Zero requests the resting view. Subsequent digits identify one reviewed
// gesture per surface. No coordinates, names or URLs originate in a request.
import assert from 'node:assert/strict';

export const surfaces = [
  'check',
  'pair',
  'activity',
  'overview',
  'commands',
  'appearance',
  'gallery',
] as const;
export type Surface = (typeof surfaces)[number];
const sizes = [
  [1440, 900],
  [768, 960],
  [390, 844],
  [320, 640],
] as const;
export function productPlan(scene: string) {
  assert.match(scene, /^review-(?:0000000|[12]{7})$/);
  return surfaces.flatMap((surface, i) => {
    const action = Number(scene[7 + i]);
    return sizes.flatMap(([width, height]) =>
      (['dark', 'light'] as const).map((colorScheme) => ({
        surface,
        action,
        width,
        height,
        colorScheme,
        name: surface + '-' + width + '-' + colorScheme + '-' + action + '.png',
      })),
    );
  });
}
