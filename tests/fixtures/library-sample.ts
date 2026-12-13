import { readFileSync } from 'node:fs';
import { randomUUID, createHash } from 'node:crypto';
import { chunks, type Publication } from '@freezeci/storage-local';
import { Manifest } from '@freezeci/contracts/v1';

export function sample(seed = 'one', size = 131079) {
  const m = Manifest.parse(JSON.parse(readFileSync('docs/examples/capture.json', 'utf8')));
  const id = (n: number) =>
    createHash('sha256')
      .update(seed + ':' + n)
      .digest('hex')
      .slice(0, 8) +
    '-1234-4000-8000-00000000000' +
    n;
  Object.assign(m.attempt, { investigationId: id(1), captureId: id(2), executionId: id(3) });
  const parts: Record<string, Publication['parts'][string]> = {};
  for (const [i, c] of m.components.entries()) {
    c.id = id(i + 4);
    if (c.result.state !== 'saved') continue;
    const bytes = c.role === 'image' ? Buffer.alloc(size, 93) : Buffer.from('fixture-only-canary');
    c.result.bytes = bytes.length;
    c.result.sha256 = createHash('sha256').update(bytes).digest('hex');
    parts[c.id] = chunks(bytes);
  }
  const manifest = Buffer.from(JSON.stringify(m));
  return {
    input: { action: 'publish' as const, manifest, fixture: true, requestId: randomUUID() },
    parts,
    id: m.attempt.captureId,
  };
}
