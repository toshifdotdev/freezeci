import { decode } from '../restore/database.js';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type BuildRef } from '@freezeci/contracts/v1';
import { sha } from '../keys.js';
import { prepare, recipe } from '../capture/archive.js';
import { reviewTarget } from '../capture/profile.js';
import { docker } from '../capture/process.js';
import { demand, progress, type Work } from '../restore/types.js';
import { loaded, type Evidence } from '../restore/eligibility.js';
import { commit, origin, type Rows } from './checkpoints.js';
import { disposable, type Context } from './generations.js';
import { browser } from './browser.js';
export async function trusted(e: Evidence) {
  const revision = e.doc.attempt.origin.checkout;
  demand(revision && e.doc.build.state === 'verified', 'provenance');
  const source = await reviewTarget({
    project: e.doc.policy.project,
    revision,
    mode: 'local',
    shard: 'study',
    retries: 0,
  });
  demand(
    source.profileDigest === e.doc.profileDigest &&
      source.policy.capture.selector === e.approved.selector &&
      sha(source.source) === e.approved.source,
    'provenance',
  );
  return source;
}
export async function prepareBuild(c: Context, e: Evidence) {
  const source = await trusted(e);
  demand(e.doc.build.state === 'verified', 'provenance');
  const dir = mkdtempSync(join(tmpdir(), 'fz-offline-'));
  try {
    progress.getStore()?.('application');
    c.check();
    const image = await prepare(source, dir, e.doc.build.context);
    const build: BuildRef = {
      id: c.id,
      capture: e.c.id,
      source: e.approved.source,
      revision: source.target.revision,
      recipe: sha(recipe + 'retry-variant/1'),
      original: e.image,
      image: image.image,
      manifest: image.manifest,
      config: image.config,
      bundle: image.bundle,
      layers: image.layers,
    };
    demand(image.image !== e.image && (await loaded(build)), 'image');
    c.check();
    commit(c.s, { type: 'build', build });
    return build;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
export async function files(w: Work, e: Evidence) {
  demand(e.doc.build.state === 'verified', 'image');
  const expected = w.build?.bundle ?? e.doc.build.context;
  const digest = await docker([
    'exec',
    w.app,
    'node',
    '-e',
    "const fs=require('node:fs'),p='/app.cjs',s=fs.lstatSync(p);if(!s.isFile()||s.size>8388800)process.exit(1);process.stdout.write(require('node:crypto').createHash('sha256').update(fs.readFileSync(p)).digest('hex'))",
  ]);
  demand(digest === expected, 'image');
  return {
    file: '/app.cjs',
    digest,
    entry: 'node',
    access: 'digest-only',
    source: e.approved.source,
    scope: 'fixed reviewed application file',
  };
}
export async function experiment(c: Context, w: Work, e: Evidence, rows: Rows) {
  const a = c.action;
  demand(
    a.command === 'app preview' || a.command === 'app interact' || a.command === 'rerun',
    'mode',
  );
  demand(a.browser === 'chromium', 'unsupported');
  const enrollment = await trusted(e);
  if (a.command === 'app preview') {
    const result = await browser(c, w, e, enrollment, 'preview');
    demand(result.classification === 'passed', 'smoke');
    return { ...result, content: 'ready', permission: 'readiness-only' };
  }
  const clean = a.command === 'rerun' && a.from === 'clean';
  // The approved logical zero-state is defined by each pinned synthetic profile.
  const start = clean
    ? new Map<string, string[]>(
        Object.keys(e.approved.columns).map((name) => [
          name,
          name === 'inventory' ? ['77\t10'] : [],
        ]),
      )
    : a.command === 'rerun'
      ? await decode(w, e)
      : rows;
  if (clean) start.set('consistency_probe', ['1']);
  const seed = sha(JSON.stringify([...start]));
  const parent = origin(w, c.id);
  progress.getStore()?.('rerun');
  return disposable(
    c,
    { e, mode: 'full', build: w.build ?? null, rows: start, parent, dirty: true },
    async (tmp) => {
      const observed = await browser(
        c,
        tmp,
        e,
        enrollment,
        a.command === 'app interact' ? 'interact' : undefined,
      );
      const fields = {
        ...observed,
        startedFrom: clean ? 'clean' : a.command === 'rerun' ? 'captured' : 'current',
        sourceDirty: !!w.dirty,
        seed,
        parent,
        owner: c.id,
        initialEvidence: e.c.manifest,
        appChanged: !!w.build,
        mutableRevision: w.revision ?? 0,
        isolated: true,
        disposition: 'remove-after-observation',
      };
      commit(c.s, {
        type: 'note',
        note: {
          kind: 'experiment',
          id: c.id,
          copy: w.copy,
          capture: w.capture,
          generation: w.generation,
          revision: w.revision ?? 0,
          at: Date.now(),
          fields,
        },
      });

      return { ...fields, retained: false };
    },
  );
}
