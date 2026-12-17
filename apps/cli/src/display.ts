import { Envelope, inventoryCommands, type Response, type Notice } from '@freezeci/contracts/v1';
import type { Input } from './interface.js';
export const guide = `FreezeCI    Local investigations

Start        init [--sample]   doctor   prepare   status
Configure    config show | validate | explain | diff | migrate | rollback | recover | schema
Enroll       storage init   trust list | inspect | backup | verify-backup | recover
Record       capture run | ci run --profile checkout|reservation --revision SHA
Investigate  list   inspect ID   verify ID   compare LEFT RIGHT
Restore      restore ID [--mode full|database] [--idle-minutes N]
Manage       env list | inspect | stop | resume | watch | idle-stop | promote | remove | recover
Investigate  env duplicate | compare | reset | resources | reconcile
Checkpoint   checkpoint create | list | show | verify | compare | branch | restore | remove
Database     db schema | rows | query | history | edit | reconcile
Application  app inspect | files | logs | preview | interact | prepare | replace
Experiment   rerun | rerun compare   finding record | list   trace status
Monitor      operation list | show | watch | recover | cancel | apply
Exchange     exchange init | identity | trust | revoke | export | report | adopt
Lifecycle    storage health | retention | dependencies | sweep | recover
Maintain     storage usage | check | operations | limits | reconcile | rebuild | migrate
Protect      trust rotate-signing | rotate-encryption | rewrap | revoke
Retain       pin ID   unpin ID   cleanup --capture ID
Automate     automation enroll | list | revoke
Tools        schema preview FILE   version   completion bash|zsh|fish|powershell

Changes default to preview. Add --apply for owner review.
Run freezeci help restore for an example. Press Ctrl+C to cancel.
Global       --json or --events   --non-interactive   --verbose   --offline
             --no-color   --color   --ascii   --request-id UUID
Library      --home PATH   --provider secret-service|headless|protected-file
Project      --root DIR   --config FILE   --profile NAME`;
export function help(topic: string) {
  if (!topic) return guide;
  const verbs = inventoryCommands.filter((k) => k === topic || k.startsWith(topic + ' '));
  const extra: Record<string, string> = {
    'exchange trust': 'PROJECT --role producer|exporter --fingerprint SHA256',
    'exchange revoke': 'PROJECT --role producer|exporter --fingerprint SHA256',
    'exchange export':
      'CAPTURE --mode full|database-only --recipient AGE_PUBLIC_KEY --file name.freezeci',
    'exchange report':
      'CAPTURE --kind diagnostic|table|log --recipient AGE_PUBLIC_KEY --file name.freezeci',
    'exchange adopt':
      'name.freezeci    Preview authenticated input. Add --apply to adopt without execution.',
    'storage sweep': 'CAPTURE    Review one expired and unprotected capture.',
    'storage recover': 'OPERATION    Review ownership before discarding interrupted staging.',
    'storage dependencies': 'CAPTURE    Review pins, copies, checkpoints and shared files.',
    'env reset':
      'ID [--source original|CHECKPOINT] [--loss safety|discard]\nDefault safety saves your current data first. Cancel to keep the current volume.',
    'env reconcile':
      'Use an exact ID from freezeci env resources. Remove only inactive owned resources.',
    'db edit':
      'ID --change update --before 2400 --after 2500\nID --change insert --key 3 --after 40\nID --change delete --key 3 --before 40 --confirm delete-one\nApprove one exact row. For an uncertain result use db reconcile ID.',
    restore:
      'freezeci restore ID --mode database --dry-run\nOmit ID in a terminal to choose. Full is the default. No automatic fallback.\n' +
      warning,
    list: '--profile NAME   --limit 1..50   --cursor TOKEN',
    inspect: 'ID   --section overview|components|timing|trust   --metadata-only',
    operation:
      'watch ID [--cursor TOKEN] [--follow]   recover ID [--apply]\napply --apply --plan-file FILE --approve-plan SHA\nAutomation adds --grant ID --profile NAME --request-id ID --non-interactive and protected descriptor 5.',
    automation:
      'enroll --apply --plan-file FILE   revoke ID --apply\nRequires owner review. One exact signed capture or restore per grant.',
    storage: 'init [--apply]   limits CAPACITY MINIMUM_FREE DAYS [WARNING CRITICAL]',
    checkpoint: 'create ID --label NAME   compare ID --other ID   branch ID   remove ID',
    db: 'schema ID   rows ID --table orders   query ID --table orders --filter status --equals pending\nedit ID --change update --before 2400 --after 2500   reconcile ID',
    app: 'preview ID   interact ID   prepare ID   replace ID --build ID',
    rerun: 'ID --from captured|clean   compare ID --run ID   Chromium headless only',
    finding: 'record ID --observation LABEL --hypothesis LABEL --experiment ID --review open',
    env: 'Use a working ID. Omit it to choose in a terminal.\n' + warning,
    capture: 'run --profile checkout|reservation --revision SHA [--shard NAME] [--retries 0..6]',
    ci: 'run --profile checkout|reservation --revision SHA   Reviewed GitHub workflow only.',
  };
  return [
    'FreezeCI    ' + topic,
    '',
    ...verbs.map((v) => '  freezeci ' + v),
    '',
    extra[topic] ?? extra[topic.split(' ')[0]!] ?? guide,
    '',
    'Preview first. Use --apply for a fresh review.',
  ].join('\n');
}
export const warning =
  'Plaintext PostgreSQL volume. Use protected private host storage.\nStop keeps the volume. Remove permanently erases the working copy.';
type Row = Record<string, unknown>;
const row = (v: unknown): Row => (v && typeof v === 'object' ? (v as Row) : {});
const list = (v: unknown) => (Array.isArray(v) ? v.map(row) : []);
const value = (v: unknown) =>
  v === null || v === undefined ? 'none' : typeof v === 'object' ? JSON.stringify(v) : String(v);
function childExit(v: unknown) {
  const result = row(v);
  if (result.kind === 'exit') return String(result.code);
  if (result.kind === 'signal') return 'signal ' + String(result.signal);
  return 'unavailable';
}
export function size(v: unknown) {
  if (typeof v !== 'number' || !Number.isFinite(v) || v < 0) return 'unknown';
  if (v < 1024) return v + ' B';
  if (v < 1048576) return (v / 1024).toFixed(1) + ' KiB';
  return (v / 1048576).toFixed(1) + ' MiB';
}
function fields(v: Row) {
  return Object.entries(v).map(([k, x]) => k.padEnd(15) + ' ' + value(x));
}
export function review(p: Envelope) {
  const d = p.details;
  const labels = [
    'Review    ' + p.action.command,
    'Request   ' + p.id,
    'Project   ' + p.project,
    'Scope     ' + p.scope,
    'Expires   ' + new Date(p.expires).toISOString(),
    'Plan      ' + p.digest,
  ];
  if (p.action.command === 'exchange export' || p.action.command === 'exchange report') {
    labels.push(
      'Included        ' +
        (Array.isArray(d.included)
          ? list(d.included)
              .map((x) => x.role + ' (' + size(x.size) + ')')
              .join(', ')
          : value(d.format)),
      'Excluded        ' + (d.excluded as string[]).join(', '),
      'Private synthetic data. Offline copies cannot be recalled.',
    );
  }
  if (p.action.command === 'cleanup' || p.action.command === 'storage sweep') {
    const cleanup = row(row(d.details).cleanup);
    labels.push(
      'Logical bytes   ' + value(cleanup.logical),
      'Estimated reclaimable bytes   ' + value(cleanup.reclaimable),
      'Eligible by age   ' + value(cleanup.eligible),
      'Retained shared objects   ' +
        list(cleanup.objects).filter((x) => list(x.other).length).length,
    );
  }
  if (d.schema === 'freezeci.environment-plan/1')
    labels.push(
      '',
      'Investigation   ' + d.investigation,
      'Capture         ' + d.capture,
      'Environment     ' + d.copy + '   generation ' + d.generation,
      'Mode            ' + d.mode,
      'Authentication  ' + d.authenticated,
      'Services        ' + value(d.services),
      'Peak disk       ' + size(d.peakBytes),
      'Network         ' + d.network + ' / no published ports',
      'Effect          ' +
        (d.effect === 'destroy-exact-working-generation'
          ? 'Permanently remove only this generation and its working data.'
          : d.effect === 'preserve-volume-and-stop'
            ? 'Stop this generation and retain all working data.'
            : d.effect === 'persist-until-explicit-removal'
              ? 'Keep this volume until you remove it.'
              : 'Apply the selected action to this generation only.'),
      'Recovery        ' +
        (d.compensation === 'stop-exact-generation-on-failed-revalidation-preserve-volume'
          ? 'Stop on failed verification. Keep your existing data.'
          : 'Review resource ownership before cleaning up unfinished work.'),
      '',
      warning,
    );
  if (d.schema === 'freezeci.study-plan/1') {
    labels.push('', String(d.effects), warning);
    if (d.edit) {
      const edit = row(d.edit);
      labels.push(
        'Field           ' + edit.table + '.' + edit.field,
        'Row             ' + edit.row,
        'Current         ' + value(edit.current),
        'Proposed        ' + value(edit.proposed),
        'Expected rows   ' + edit.expectedRows,
        value(edit.restrictions),
        value(edit.rollback),
      );
    }
  }
  if ('revision' in p.action)
    labels.push(
      'Run the approved synthetic test and remove disposable services.',
      'Local daemon and pinned images required. No external publication.',
    );
  if (p.action.command === 'cleanup' || p.action.command === 'storage sweep')
    labels.push('Permanent deletion of original evidence. Confirm the exact capture.');
  return [
    ...labels,
    '',
    'Exact approval scope',
    ...fields(
      p.action.command === 'exchange report' &&
        (p.action.kind === 'support' || p.action.kind === 'field')
        ? { ...p.action, proof: 'withheld' }
        : p.action,
    ).map((x) => x.replace(/^recipient +/, 'Recipient key   ')),
    ...fields(d).map((x) => x.replace(/^recipient +/, 'Recipient hash  ')),
    'Owner           ' + p.principal,
    'Library         ' + p.library,
    'Authority       ' + p.head + ' epoch ' + p.epoch,
    'Machine         ' + p.machine,
  ].join('\n');
}
export function display(input: Input, destination: NodeJS.WriteStream = process.stdout) {
  const ascii = input.has('ascii') || process.env.TERM === 'dumb';
  const width = Math.min(
    120,
    Math.max(24, destination.columns || Number(process.env.COLUMNS) || 90),
  );
  const color =
    !input.has('no-color') &&
    (input.has('color') ||
      (destination.isTTY && process.env.NO_COLOR === undefined && process.env.TERM !== 'dumb'));
  function render(raw: string, kind = '36') {
    let lines = raw.replace(/[^\P{Cc}\n]|[\p{Cf}\p{Zl}\p{Zp}]/gu, '?');
    if (ascii)
      lines = lines.replace(/[^ -~\n]/gu, (x) => '\\u{' + x.codePointAt(0)!.toString(16) + '}');
    const out: string[] = [];
    for (let line of lines.split('\n')) {
      if (
        line.includes('freezeci ') &&
        input.has('home') &&
        /^[a-zA-Z0-9_./-]+$/.test(input.v('home'))
      )
        line = line.replaceAll('freezeci ', 'freezeci --home ' + input.v('home') + ' ');
      if (line.includes('freezeci ') && input.has('provider'))
        line = line.replaceAll('freezeci ', 'freezeci --provider ' + input.v('provider') + ' ');
      if (
        line.includes('freezeci ') &&
        !line.startsWith('Run ') &&
        line.includes('-') &&
        /[a-f0-9]{8}-/.test(line)
      ) {
        out.push(line);
        continue;
      }
      while (line.length > width) {
        const index = line.lastIndexOf(' ', width);
        const at = index > 0 ? index : line.indexOf(' ', width);
        if (at < 1) break;
        out.push(line.slice(0, at));
        line = line.slice(at).trimStart();
      }
      out.push(line);
    }
    if (color && out[0]) out[0] = '\x1b[1;' + kind + 'm' + out[0] + '\x1b[0m';
    return out.join('\n');
  }
  function progress(n: Notice, prior?: Notice) {
    const stage: Record<Notice['stage'], string> = {
      planning: 'Prepare plan',
      approval: 'Review approval',
      tools: 'Start PostgreSQL and check tools',
      inventory: 'Validate database contents before import',
      'original-again': 'Recheck original evidence',
      readiness: 'Check service readiness',
      isolation: 'Verify isolation',
      'read-only-state': 'Verify preserved database state',
      'resume-db': 'Resume PostgreSQL',
      'resume-app': 'Resume application',
      stop: 'Stop services',
      removal: 'Remove owned working resources',
      'safe-stop': 'Stop services and retain volume',
      snapshot: 'Seal checkpoint',
      switch: 'Switch active generation',
      retire: 'Remove inactive generation',
      editing: 'Reserve mutation revision',
      witness: 'Confirm database commit',
      browser: 'Start isolated Chromium',
      rerun: 'Prepare disposable experiment',
      comparison: 'Compare stable records',
      commit: 'Record outcome',
      finished: 'Finished',
      authentication: 'Authenticate evidence',
      decryption: 'Decrypt verified components',
      encrypt: 'Encrypt approved local file',
      'stage-evidence': 'Stage encrypted evidence without execution',
      archive: 'Prepare application image when required',
      import: 'Import PostgreSQL snapshot',
      facts: 'Check committed facts',
      schema: 'Verify schema',
      application: 'Start application',
      smoke: 'Check readiness',
      'isolation-before': 'Verify private network',
      'isolation-after': 'Recheck isolation',
      authorized: 'Authorized',
      database: 'Allocate private database storage',
      capture: 'Run synthetic profile',
    };
    const duration =
      prior?.stream === n.stream && n.sequence === prior.sequence + 1
        ? '   Previous stage ' +
          stage[prior.stage] +
          ' took ' +
          (n.elapsedMs - prior.elapsedMs) +
          ' ms'
        : '';
    return render(
      (ascii ? '-> ' : '› ') + stage[n.stage] + '    Elapsed ' + n.elapsedMs + ' ms' + duration,
    );
  }
  function result(r: Response) {
    const d = row(r.data);
    const lines = [r.command + '    ' + r.status.toUpperCase()];
    if (r.problem) {
      const e = r.problem;
      const payload = row(d.payload);
      if (d.schema === 'freezeci.study/1') {
        lines.push('Target          ' + d.target);
        if (payload.classification)
          lines.push(
            'Result          ' + value(payload.classification),
            'Child exit      ' + (payload.exit ? value(payload.exit) : 'unavailable'),
          );
        if (payload.active)
          lines.push('Active generation    ' + value(row(payload.active).generation));
        if (payload.residuals) lines.push('Awaiting cleanup     ' + list(payload.residuals).length);
        if (payload.recovery === 'db reconcile')
          lines.push(
            'Do not repeat the edit. Check its outcome with freezeci db reconcile ' + d.target,
          );
        if (payload.recovery === 'env reconcile')
          lines.push('Check remaining resources with freezeci env resources');
      }
      return render(
        [
          ...lines,
          e.code + ' / ' + e.reason,
          e.why,
          ...(d.child ? ['Test outcome   ' + value(d.child)] : []),
          ...(d.copy
            ? [
                'Working copy   ' + d.copy + '   generation ' + d.generation + '   ' + d.phase,
                warning,
              ]
            : []),
          'Changes    ' + e.changed + '    Original    ' + e.original,
          'Recovery   ' + (e.recovery ? 'review required' : 'no action recorded'),
          'Request    ' + r.requestId,
          ...(row(d.payload).safety ? ['Safety checkpoint    ' + row(d.payload).safety] : []),
          '',
          'Next    ' + e.next,
          ...(input.has('home') && !/^[a-zA-Z0-9_./-]+$/.test(input.v('home'))
            ? ['Keep the original --home setting when running these commands.']
            : []),
          ...(e.recovery
            ? ['Inspect before retrying.  freezeci operation recover ' + r.requestId]
            : []),
        ].join('\n'),
        '33',
      );
    }
    if (typeof r.data === 'string') return r.command === 'completion' ? r.data : render(r.data);
    if (Envelope.safeParse(r.data).success)
      return render(
        review(Envelope.parse(r.data)) + '\n\nPreview only. No changes. Add --apply to review.',
      );
    if (d.schema === 'freezeci.study/1') {
      const item = row(d.payload);
      lines.push('Target          ' + d.target);
      if (item.classification) {
        lines.push(
          'Result          ' + value(item.classification),
          'Starting state  ' + value(item.startedFrom ?? item.view),
          'Child exit      ' + childExit(item.exit),
          'Evidence        Original preserved',
          'Next    freezeci operation show ' + r.requestId,
        );
      } else if (item.kind === 'finding') {
        lines.push(
          'Finding         ' + item.id,
          'Generation      ' + item.generation,
          ...fields(row(item.fields)),
          'Next    freezeci finding list ' + d.target,
        );
      } else if (item.copy && item.phase)
        lines.push(
          'Working copy    ' + item.copy,
          'Generation      ' + item.generation,
          'Revision        ' + item.revision,
          'State           ' + item.phase,
          warning,
          ...(item.safety ? ['Safety checkpoint   ' + item.safety] : []),
          'Next    freezeci env inspect ' + item.copy,
        );
      else if (item.mutation)
        lines.push(
          'Transaction     ' + item.outcome,
          'Rows affected   ' + item.affected,
          'Revision        ' + item.revision,
          'Verification    Refresh required',
          'Next    freezeci env inspect ' + d.target,
        );
      else if (item.label)
        lines.push(
          'Checkpoint      ' + item.id,
          'Label           ' + item.label,
          'Database        ' + size(item.bytes) + ' encrypted',
          'Signature       Verified',
          ...(item.application ? ['Application     ' + item.application] : []),
          'Next    freezeci checkpoint show ' + item.id,
        );
      else if (item.items) {
        lines.push(
          'Table           ' + item.table,
          'Rows            ' + item.total,
          ...list(item.items).map((x) => value(x.record) + '    ' + value(x.values)),
        );
        if (item.next) lines.push('More    --cursor ' + item.next);
      } else lines.push(...fields(item));
    } else if ('items' in d) {
      lines.push(String(d.total) + ' records', '');
      if (r.command === 'list') lines.push('Project        Outcome     Attempt   Integrity');
      for (const x of list(d.items)) {
        if (r.command === 'list')
          lines.push(
            value(x.project).padEnd(15) +
              value(x.status).padEnd(12) +
              value(x.attempt).padEnd(10) +
              x.integrity,
            '  ' + x.id + '   ' + x.test + (x.pinned ? '   pinned' : ''),
          );
        else if (r.command === 'checkpoint list')
          lines.push(value(x.label) + '   ' + size(x.bytes), '  ' + x.id);
        else if (r.command === 'env resources')
          lines.push(
            value(x.role) +
              '   generation ' +
              x.generation +
              '    ' +
              x.phase +
              '   ' +
              size(x.bytes),
            '  ' + x.copy + '  ' + x.ownership,
            'Next    freezeci ' + x.next + ' ' + x.copy,
          );
        else if (x.copy)
          lines.push(x.phase + '   ' + x.mode + '   generation ' + x.generation, '  ' + x.copy);
        else lines.push(x.command + '   ' + x.status, '  ' + x.id);
      }
      if (d.next) lines.push('More    --cursor ' + d.next);
      if (r.command === 'env list')
        lines.push('Last receipts only. Use env inspect ID --apply for live checks.', warning);
      if (r.command === 'list')
        lines.push('', 'Next    ' + (d.total ? 'freezeci inspect ID' : 'freezeci help capture'));
    } else if (r.command === 'inspect' && !d.section) {
      lines.push(
        '',
        d.project + ' / ' + d.test,
        '',
        'Investigation   ' + d.investigation,
        'Capture         ' + d.id,
        'Observed        ' +
          d.status +
          '   attempt ' +
          d.attempt +
          '   ' +
          (d.observation === 'unknown' ? 'assertion unavailable' : value(d.observation)),
        'Cause           ' + d.cause,
      );
      for (const x of list(d.retries))
        lines.push('Related         attempt ' + x.attempt + '   ' + x.outcome + '   ' + x.id);
      lines.push(
        'Captured        ' + d.created + '   ' + d.origin + '   ordering ' + d.timing,
        'Evidence        ' + d.capture + '   ' + size(d.bytes),
        ...(d.adoption
          ? ['Local selection ' + d.availability, 'Adopted         ' + d.adopted]
          : []),
        'Integrity       ' + d.integrity + '   signed manifest and available components',
        'Restore         ' +
          (d.eligible === 'preview-full-or-database'
            ? 'Full or database only'
            : d.eligible === 'preview-database-only'
              ? 'Database only'
              : d.eligible),
        '',
      );
      for (const x of list(d.components))
        lines.push(
          value(x.role).padEnd(16) +
            x.state +
            '   ' +
            (typeof x.bytes === 'number' ? size(x.bytes) : value(x.reason)),
        );
      lines.push(
        '',
        'Next    freezeci ' +
          (d.eligible === 'blocked' ? 'verify ' : 'restore ') +
          d.id +
          (d.eligible === 'preview-database-only' ? ' --mode database' : ''),
      );
    } else if (d.schema === 'freezeci.environment/1') {
      lines.push(
        'Working copy   ' + d.copy + '   generation ' + d.generation,
        'Mode           ' + d.mode + ' / ' + d.phase,
        d.phase === 'removed'
          ? 'Removed        Working volume permanently deleted'
          : d.phase === 'stopped'
            ? 'Stopped        Data retained on the private volume'
            : 'Ready          ' + d.ready,
        'Checks         ' +
          list(d.checks).filter((x) => x.status === 'pass').length +
          ' passed, ' +
          list(d.checks).filter((x) => x.status === 'skipped').length +
          ' skipped',
        'Operation      ' + r.requestId,
      );
      if (d.persistent)
        lines.push(
          warning,
          '',
          'Next    freezeci env ' + (d.phase === 'running' ? 'inspect ' : 'resume ') + d.copy,
        );
      else lines.push('Original encrypted evidence retained.');
    } else if (r.command === 'storage usage')
      lines.push(
        'Capacity     ' + size(d.capacity) + '   ' + d.warning,
        'Library      ' + size(d.totalLibrary),
        'Logical      ' + size(d.logical),
        'Evidence     ' + size(d.physical),
        'Deduplication   ' + size(d.deduplicationSavings),
        'Checkpoints  ' + size(d.checkpoints),
        'Reserved     ' + size(d.reserved),
        'Available    ' + size(d.available),
        'Quarantined  ' + size(d.quarantined),
        'Working volumes are separate.',
        'Next    freezeci storage check',
      );
    else if ('attempts' in d)
      lines.push(
        'Test outcome   ' + value(d.child),
        ...list(d.attempts).map((x) => x.id + '  ' + x.status + '   ' + x.capture),
        'Next    freezeci list',
      );
    else if (r.command === 'operation show' || r.command === 'operation watch') {
      lines.push(
        'Operation    ' + value(d.id ?? list(d.events)[0]?.operation),
        'State        ' + value(d.status ?? (d.terminal ? 'finished' : 'snapshot')),
      );
      for (const n of list(d.events))
        lines.push(value(n.sequence).padStart(3) + '   ' + n.stage + '   ' + n.elapsedMs + ' ms');
      if (d.cursor) lines.push('Resume     --cursor ' + d.cursor);
      if (d.status === 'pending' || d.status === 'outcome-unknown')
        lines.push(
          'No confirmed terminal receipt. Never repeat automatically.',
          'Next    freezeci operation recover ' + d.id,
        );
    } else if (r.command === 'storage init') {
      lines.push(
        'Home        ' + value(d.home ?? input.v('home') ?? '~/.freezeci'),
        'Provider    ' + d.provider,
        'Encrypted   ' + d.encrypted,
        'Next    ' + (d.initialized ? 'freezeci trust list' : 'freezeci storage init --apply'),
      );
    } else if (d.human) lines.push(value(d.human));
    else lines.push(...fields(d));
    if (input.has('verbose')) lines.push('', 'Details', ...fields(d));
    return render(lines.join('\n'), '32');
  }
  return { render, result, progress };
}
