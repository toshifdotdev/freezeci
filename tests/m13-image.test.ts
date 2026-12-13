import { expect, it } from 'vitest';
import { header } from '../packages/storage-local/dist/capture/archive.js';
function tar(name: string, size: string) {
  const b = Buffer.alloc(512);
  b.write(name);
  b.write('0000444', 100);
  b.write('0001750', 108);
  b.write('0001750', 116);
  b.write(size, 124);
  b.write('0', 156);
  b.fill(32, 148, 156);
  b.write(
    b
      .reduce((n, v) => n + v, 0)
      .toString(8)
      .padStart(6, '0') + '\0 ',
    148,
  );
  return b;
}
it('accepts exact tar fields and rejects ambiguous names and partially valid sizes', () => {
  expect(header(tar('app.cjs', '00000000001')).name).toBe('app.cjs');
  for (const name of ['app.cjs ', 'äpp.cjs', 'app.cjs\0junk'])
    expect(() => header(tar(name, '00000000001'))).toThrow('archive');
  expect(() => header(tar('app.cjs', '0000000001z'))).toThrow('archive');
});
