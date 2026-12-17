import { parseDocument } from 'yaml';
import { Alias, SetupError, yamlData, type Authoring } from './parse.js';

export interface Discovery {
  read(root: string, file: string): Promise<string | null>;
  children(root: string): Promise<string[]>;
}
export function validRoot(path: string) {
  return (
    path === '.' ||
    (path.split('/').length <= 6 &&
      path.split('/').every((x) => Alias.safeParse(x).success && x !== 'node-modules'))
  );
}
type Metadata = {
  name?: unknown;
  workspaces?: unknown;
  dependencies?: unknown;
  devDependencies?: unknown;
};
function metadata(text: string | null): Metadata {
  if (text === null) return {};
  try {
    const value: unknown = JSON.parse(text);
    if (
      !value ||
      typeof value !== 'object' ||
      Array.isArray(value) ||
      parseDocument(text, { prettyErrors: false, uniqueKeys: true }).errors.length
    )
      throw new Error();
    return value as Metadata;
  } catch {
    throw new SetupError('invalid-workspace');
  }
}
function list(value: unknown): string[] {
  if (
    !Array.isArray(value) ||
    value.length > 16 ||
    value.some(
      (x) =>
        typeof x !== 'string' ||
        !validRoot(x.endsWith('/*') ? x.slice(0, -2) : x) ||
        x.startsWith('.'),
    )
  )
    throw new SetupError('invalid-workspace');
  return [...new Set<string>(value)].sort();
}
async function roots(io: Discovery, top: Metadata) {
  const ws = top.workspaces;
  const npm =
    ws === undefined
      ? null
      : list(Array.isArray(ws) ? ws : (ws as { packages?: unknown } | null)?.packages);
  const f = await io.read('.', 'pnpm-workspace.yaml');
  const pnpm = f === null ? null : list((yamlData(f).value as { packages?: unknown })?.packages);
  if (npm && pnpm && JSON.stringify(npm) !== JSON.stringify(pnpm))
    throw new SetupError('invalid-workspace');
  const result = new Set<string>(['.']);
  for (const path of npm ?? pnpm ?? []) {
    if (path.endsWith('/*')) {
      const base = path.slice(0, -2);
      for (const child of await io.children(base)) result.add(base + '/' + child);
    } else result.add(path);
    if (result.size > 32) throw new SetupError('too-large');
  }
  return [...result].sort();
}
function services(text: string | null) {
  if (!text) return null;
  const config = yamlData(text).value as { services?: unknown };
  const data = config.services;
  if (!data || typeof data !== 'object') return null;
  const db: string[] = [],
    app: string[] = [];
  for (const [key, spec] of Object.entries(data)) {
    if (!Alias.safeParse(key).success || !spec || typeof spec !== 'object') continue;
    const image = spec.image;
    if (typeof image === 'string' && /^postgres:17(?:\.\d+)?(?:-alpine)?$/.test(image))
      db.push(key);
    else if (
      spec.build === '.' ||
      (typeof image === 'string' && /^local\/[a-z0-9-]+:[a-z0-9.-]+$/.test(image))
    )
      app.push(key);
  }
  return db.length === 1 && app.length === 1 ? { database: db[0]!, application: app[0]! } : null;
}
async function inspect(io: Discovery, root: string, pkg: Metadata) {
  const name = Alias.safeParse(pkg.name);
  const has = (k: string) =>
    [pkg.dependencies, pkg.devDependencies].some(
      (d) =>
        d &&
        typeof d === 'object' &&
        Object.hasOwn(d, k) &&
        typeof (d as Record<string, unknown>)[k] === 'string',
    );
  const playwright = has('@playwright/test'),
    pg = has('pg');
  const configs = [];
  for (const file of ['compose.yaml', 'compose.yml', 'docker-compose.yaml', 'docker-compose.yml']) {
    const text = await io.read(root, file);
    if (text !== null) configs.push(text);
  }
  const pair = configs.length === 1 ? services(configs[0]!) : null;
  return {
    root,
    project: name.success ? name.data : null,
    playwright,
    pg,
    typescript: has('typescript'),
    pair,
    supported: !!(playwright && pg && pair && name.success),
  };
}
// Terminal-pinned review must not enumerate the parent workspace or siblings.
export async function discoverSelected(io: Discovery, root: string) {
  if (!validRoot(root)) throw new SetupError('invalid-workspace');
  return inspect(io, root, metadata(await io.read(root, 'package.json')));
}
export async function discoverProject(io: Discovery, explicit?: string) {
  if (explicit && !validRoot(explicit)) throw new SetupError('invalid-workspace');
  const top = metadata(await io.read('.', 'package.json'));
  const paths = await roots(io, top);
  const candidates = [];
  for (const path of explicit ? [explicit] : paths) {
    const pkg = path === '.' ? top : metadata(await io.read(path, 'package.json'));
    if (!explicit && path === '.' && paths.length > 1 && !pkg.name) continue;
    candidates.push(await inspect(io, path, pkg));
  }
  const eligible = candidates.filter((c) => c.supported);
  if (!explicit && (eligible.length > 1 || (!eligible.length && candidates.length > 1)))
    throw new SetupError(
      'ambiguous-project',
      '',
      undefined,
      (eligible.length ? eligible : candidates).map((c) => c.root),
    );
  const project = eligible[0] ?? candidates[0];
  if (!project) throw new SetupError('unsupported-project');
  return { ...project, workspace: paths.length > 1 };
}
export function suggestion(
  p: Awaited<ReturnType<typeof discoverProject>>,
  selector: string,
  profile?: string,
): Authoring {
  if (!p.supported || !p.project || !p.pair) throw new SetupError('unsupported-project');
  return {
    schema: 'freezeci.config/1',
    project: p.project,
    profile: profile ?? p.project.slice(0, 27) + '-pg17',
    capture: { project: 'chromium', selector },
    data: {
      service: p.pair.database,
      schemaProfile: p.project.slice(0, 29) + '-v1',
      credentialRef: 'test-db-reader',
    },
    application: { service: p.pair.application, imageProfile: 'reviewed-build' },
  };
}
