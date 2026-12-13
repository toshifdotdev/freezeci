/** Single approved S3 experiment. No SDK default credentials or configurable URLs. */
import { strict as assert } from 'node:assert';
import { spawnSync } from 'node:child_process';
import { mkdirSync, unlinkSync, existsSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { receipt } from './m0b-bundle.ts';
import { checkCiphertext } from './m0b-transport.ts';

const repo = 'toshifdotdev/freezeci',
  region = 'eu-central-1',
  experiment = '010062bc5679';
const prefix = 'freezeci-m0c1-' + experiment,
  key = 'runs/' + experiment + '/original.age';
const env = process.env,
  tmp = env.RUNNER_TEMP!,
  job = env.GITHUB_JOB!,
  account = env.FZ_ACCOUNT!;
const bucket = prefix + '-' + account + '-' + region + '-an';
const role =
  prefix +
  '-' +
  ({ producer: 'put', receiver: 'get', denied: 'deny' } as Record<string, string>)[job];
const args = ['--bucket', bucket, '--expected-bucket-owner', account];
const target = [...args, '--key', key];
const audience = 'sts.amazonaws.com',
  sts = 'https://sts.' + region + '.amazonaws.com/';
let stage = 'identity';
const mark = (event: string, details: Record<string, number | string | boolean> = {}) =>
  console.log('M0C ' + event + ' ' + JSON.stringify(details));
async function token() {
  const url = new URL(env.ACTIONS_ID_TOKEN_REQUEST_URL!);
  assert(url.protocol === 'https:' && url.hostname.endsWith('.actions.githubusercontent.com'));
  url.searchParams.set('audience', audience);
  const response = await fetch(url, {
    headers: { Authorization: 'Bearer ' + env.ACTIONS_ID_TOKEN_REQUEST_TOKEN },
    redirect: 'error',
    signal: AbortSignal.timeout(15000),
  });
  assert(response.ok);
  const { value } = (await response.json()) as { value: string };
  const claims = JSON.parse(Buffer.from(value.split('.')[1]!, 'base64url').toString());
  const expected = {
    iss: 'https://token.actions.githubusercontent.com',
    aud: audience,
    repository: repo,
    repository_id: '1494777878',
    repository_owner_id: '222249489',
    actor_id: '222249489',
    ref: 'refs/heads/main',
    event_name: 'workflow_dispatch',
    run_attempt: '1',
    run_id: env.GITHUB_RUN_ID,
    sha: env.FREEZECI_APPROVED_SHA,
    workflow_ref: repo + '/.github/workflows/m0c1.yml@refs/heads/main',
    workflow_sha: env.FREEZECI_APPROVED_SHA,
    runner_environment: 'github-hosted',
  };
  for (const [name, v] of Object.entries(expected)) {
    stage = 'claim ' + name;
    assert(v && claims[name] === v);
  }
  stage = 'subject';
  const suffix = job === 'check' ? ':ref:refs/heads/main' : ':environment:m0c1-' + job;
  const immutable = claims.sub === 'repo:toshifdotdev@222249489/freezeci@1494777878' + suffix;
  assert(immutable || claims.sub === 'repo:' + repo + suffix);
  if (job === 'check') mark('subject', { immutable });
  else assert(claims.environment === 'm0c1-' + job);
  return value;
}
async function assume(revoking = false) {
  const jwt = await token();
  stage = 'web identity exchange';
  const session = 'fz-' + job + '-' + env.GITHUB_RUN_ID;
  const res = await fetch(sts, {
    method: 'POST',
    redirect: 'error',
    signal: AbortSignal.timeout(15000),
    body: new URLSearchParams({
      Action: 'AssumeRoleWithWebIdentity',
      Version: '2011-06-15',
      DurationSeconds: '900',
      RoleArn: 'arn:aws:iam::' + account + ':role/' + role,
      RoleSessionName: session,
      WebIdentityToken: jwt,
    }),
  });
  const xml = await res.text();
  if (revoking && res.status === 403 && xml.includes('<Code>AccessDenied</Code>')) return null;
  assert(res.ok);
  function field(name: string) {
    const data = new RegExp('<' + name + '>([^<]+)</' + name + '>').exec(xml)?.[1];
    assert(data && !data.includes('&'));
    return data;
  }
  const credentials = {
    AWS_ACCESS_KEY_ID: field('AccessKeyId'),
    AWS_SECRET_ACCESS_KEY: field('SecretAccessKey'),
    AWS_SESSION_TOKEN: field('SessionToken'),
  };
  const arn = 'arn:aws:sts::' + account + ':assumed-role/' + role + '/' + session;
  assert.equal(field('Arn'), arn);
  const command = (service: string, operation: string, params: string[], expect = 'ok') => {
    const r = spawnSync(
      '/usr/local/bin/aws',
      ['--no-cli-pager', '--region', region, '--output', 'json', service, operation, ...params],
      {
        env: {
          ...credentials,
          PATH: '/usr/local/bin:/usr/bin:/bin',
          HOME: tmp,
          AWS_CONFIG_FILE: '/dev/null',
          AWS_SHARED_CREDENTIALS_FILE: '/dev/null',
          AWS_EC2_METADATA_DISABLED: 'true',
          AWS_MAX_ATTEMPTS: '1',
        },
        encoding: 'utf8',
        timeout: 60000,
        maxBuffer: 65536,
      },
    );
    if (r.status === 0) {
      assert(expect === 'ok' || expect === 'transition');
      return JSON.parse(r.stdout || '{}') as Record<string, unknown>;
    }
    const code = r.stderr?.match(/An error occurred \((\w+)\) when calling the \w+ operation/)?.[1];
    assert(
      r.status === 254 &&
        code &&
        (expect === 'transition' ? code === 'AccessDenied' : code === expect),
    );
    return null;
  };
  stage = 'caller';
  const identity = command('sts', 'get-caller-identity', []);
  assert(identity?.Account === account && identity.Arn === arn);
  return (op: string, params: string[], expect?: string) => command('s3api', op, params, expect);
}
async function run() {
  assert(
    env.GITHUB_RUN_ATTEMPT === '1' &&
      env.GITHUB_SHA === env.FREEZECI_APPROVED_SHA &&
      tmp?.startsWith('/'),
  );
  if (job === 'check') {
    await token();
    return;
  }
  assert(/^\d{12}$/.test(account) && ['producer', 'receiver', 'denied'].includes(job));
  const record = receipt.parse(JSON.parse(env.RECEIPT!));
  const s3 = await assume();
  assert(s3);
  mark('authenticated', { job });
  const scratch = join(tmp, 'probe.age');
  const probe = (expect = 'ok') => {
    assert(!existsSync(scratch));
    const r = s3('get-object', [...target, '--range', 'bytes=0-0', scratch], expect);
    if (!r) {
      assert(!existsSync(scratch));
      return false;
    }
    assert(statSync(scratch).size === 1 && r.ContentRange === 'bytes 0-0/' + record.size);
    unlinkSync(scratch);
    return true;
  };
  const checksum = Buffer.from(record.ciphertext, 'hex').toString('base64');
  if (job === 'producer') {
    stage = 'outgoing integrity';
    const file = join(tmp, 'outgoing', record.capture + '.age');
    await checkCiphertext(file, record);
    const tags = new URLSearchParams({
      Project: 'FreezeCI',
      Milestone: 'M0-C1',
      Purpose: 'TemporaryValidation',
      ManagedBy: 'FreezeCIExperiment',
      ExperimentId: experiment,
      Temporary: 'true',
    });
    const put = [
      ...target,
      '--body',
      file,
      '--if-none-match',
      '*',
      '--server-side-encryption',
      'AES256',
      '--checksum-sha256',
      checksum,
      '--tagging',
      tags.toString(),
    ];
    stage = 'create';
    const start = Date.now();
    const response = s3('put-object', put);
    assert(response?.ChecksumSHA256 === checksum && response.ServerSideEncryption === 'AES256');
    mark('created', { ms: Date.now() - start, bytes: record.size, digest: record.ciphertext });
    stage = 'duplicate';
    s3('put-object', put, 'PreconditionFailed');
    stage = 'producer read';
    probe('AccessDenied');
    mark('producer', { overwrite: 'PreconditionFailed', read: 'AccessDenied' });
    return;
  }
  if (process.argv[2] === 'revoke') {
    assert(job === 'receiver');
    stage = 'pre-revocation';
    const start = Date.now();
    assert(probe());
    const allowed = Date.now();
    stage = 'active revocation';
    while (probe('transition')) {
      assert(Date.now() - start < 300000);
      await delay(2500);
    }
    const denied = Date.now();
    stage = 'trust revocation';
    while (await assume(true)) {
      assert(Date.now() - start < 360000);
      await delay(5000);
    }
    stage = 'persistent denial';
    probe('AccessDenied');
    mark('revoked', {
      allowed,
      denied,
      trustDenied: Date.now(),
      active: 'AccessDenied',
      fresh: 'AccessDenied',
    });
    return;
  }
  stage = 'list';
  s3(
    'list-objects-v2',
    [...args, '--prefix', key, '--max-keys', '1', '--no-paginate'],
    'AccessDenied',
  );
  stage = 'delete';
  // A deliberately nonmatching validator also prevents deletion on a misconfigured role.
  s3(
    'delete-object',
    [...target, '--if-match', '"00000000000000000000000000000000"'],
    'AccessDenied',
  );
  mark('restricted', { list: 'AccessDenied', delete: 'AccessDenied' });
  if (job === 'denied') {
    stage = 'unauthorized read';
    probe('AccessDenied');
    stage = 'unauthorized metadata';
    s3('head-object', target, '403');
    stage = 'anonymous';
    const anonymous = await fetch('https://' + bucket + '.s3.' + region + '.amazonaws.com/' + key, {
      headers: { Range: 'bytes=0-0' },
      redirect: 'error',
      signal: AbortSignal.timeout(15000),
    });
    assert(
      anonymous.status === 403 && (await anonymous.text()).includes('<Code>AccessDenied</Code>'),
    );
    mark('denied', { authenticated: 'AccessDenied', head: 403, anonymous: 403 });
    return;
  }
  stage = 'download';
  const dir = join(tmp, 'incoming');
  mkdirSync(dir, { mode: 0o700 });
  const file = join(dir, record.capture + '.age');
  const start = Date.now();
  const response = s3('get-object', [...target, '--checksum-mode', 'ENABLED', file]);
  assert(
    response?.ChecksumSHA256 === checksum &&
      response.ContentLength === record.size &&
      response.ServerSideEncryption === 'AES256',
  );
  await checkCiphertext(file, record);
  mark('download', { ms: Date.now() - start, bytes: record.size, digest: record.ciphertext });
}
try {
  await run();
} catch {
  console.error('M0C stopped at ' + stage);
  process.exitCode = 1;
}
