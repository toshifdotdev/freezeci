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
export const discovery = [
  'setup',
  'history',
  'detail',
  'evidence',
  'restore',
  'config',
  'checkpoint',
] as const;
export const tools = [
  'copies',
  'workbench',
  'database',
  'logs',
  'runner',
  'storage',
  'diagnostic',
  'settings',
] as const;
export type Surface =
  (typeof surfaces)[number] | (typeof discovery)[number] | (typeof tools)[number];
const sizes = [
  [1440, 900],
  [768, 960],
  [390, 844],
  [320, 640],
] as const;
export function productPlan(scene: string) {
  const match = /^(review|discover|tools)-(0{7,8}|[12]{7,8})$/.exec(scene);
  assert(match);
  const group: readonly Surface[] =
    match[1] === 'review' ? surfaces : match[1] === 'discover' ? discovery : tools;
  assert.equal(match[2]!.length, group.length);
  return group.flatMap((surface, i) => {
    const action = Number(match[2]![i]);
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
