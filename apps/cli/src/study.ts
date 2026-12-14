import { Study } from '@freezeci/contracts/v1';
import { invalid, type Input } from './interface.js';
export function studyRequest(i: Input, target: string) {
  const { cmd, v, number, has } = i;
  const arg = (k: string) => (has(k) ? v(k) : invalid());
  const common = { command: cmd, target };
  let details: object = {};
  switch (cmd) {
    case 'db rows':
    case 'db query':
      if (has('filter') !== has('equals')) invalid();
      details = {
        query: {
          table: arg('table'),
          direction: v('sort') ?? 'asc',
          limit: number('limit', 10),
          ...(has('cursor') ? { cursor: v('cursor') } : {}),
          ...(has('filter') ? { filter: { field: v('filter'), equals: v('equals') } } : {}),
        },
      };
      break;
    case 'db edit': {
      const kind = arg('change');
      if (
        (kind === 'update' && (has('key') || has('confirm'))) ||
        (kind === 'insert' && (has('before') || has('confirm'))) ||
        (kind === 'delete' && has('after'))
      )
        invalid();
      details = {
        edit: {
          kind,
          ...(has('key') ? { key: number('key', 0) } : {}),
          ...(has('before') ? { before: number('before', 0) } : {}),
          ...(has('after') ? { [kind === 'insert' ? 'value' : 'after']: number('after', 0) } : {}),
          ...(has('confirm') ? { confirm: v('confirm') } : {}),
        },
      };
      break;
    }
    case 'checkpoint create':
      details = { label: arg('label') };
      break;
    case 'env reset':
      details = { source: v('source') ?? 'original', loss: v('loss') ?? 'safety' };
      break;
    case 'env compare':
    case 'checkpoint compare':
      details = { other: arg('other') };
      break;
    case 'app preview':
    case 'app interact':
      details = { browser: v('browser') ?? 'chromium' };
      break;
    case 'app replace':
      details = { build: arg('build') };
      break;
    case 'rerun':
      details = { from: arg('from'), browser: v('browser') ?? 'chromium' };
      break;
    case 'rerun compare':
      details = { run: arg('run') };
      break;
    case 'finding record':
      details = {
        observation: arg('observation'),
        hypothesis: arg('hypothesis'),
        experiment: arg('experiment'),
        counterevidence: v('counterevidence') ?? null,
        review: arg('review'),
      };
      break;
  }
  return Study.parse({ ...common, ...details });
}
