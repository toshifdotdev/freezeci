# Local TypeScript SDK

[Controlled exchange](exchange.md) · [Study plans, recovery and examples](workspaces.md)

The private `@freezeci/sdk` package is a trusted **Node** boundary. In the toolkit workspace use the pinned Node and pnpm versions. Build the workspace before importing. The offline consumer gate packs the workspace, installs the exact tarballs with local overrides and checks strict declarations and runtime exports outside the checkout. No registration, background process, cloud connection or published package is needed. Use `@freezeci/contracts/browser` alone for browser data. Never load the SDK into an untrusted workspace extension, webview or browser.

```ts
import { openLocal, unwrap, FreezeError, type Notice } from '@freezeci/sdk';

const client = openLocal(); // ~/.freezeci and Linux Secret Service
try {
  const supported = client.capabilities().map((item) => item.command);
  const page = unwrap(await client.investigations.list({ limit: 10 }));
  const next = page.next
    ? unwrap(await client.investigations.list({ limit: 10, cursor: page.next }))
    : null;
  // Preview an explicitly selected ID. No prompt or implicit authorization.
  const id = process.argv[2];
  if (id && supported.includes('restore')) {
    const report = unwrap(await client.investigations.overview(id));
    const events: Notice[] = [];
    const plan = unwrap(
      await client.restores.plan(report.id, 'database-only', 0, {
        onEvent: (event) => {
          events.push(event);
        },
      }),
    );
    // Pass this entire envelope to an independent owner review, never just its digest.
    void plan;
  }
  void next;
} catch (error) {
  if (!(error instanceof FreezeError)) throw error;
  console.error(error.issue.code, error.issue.reason, error.issue.next);
} finally {
  client.close();
}
```

## Exported surface

`openLocal({ home?, provider? })` is synchronous. `home` is an absolute private library outside any checkout. Keep the default Secret Service for repeated calls. Protected descriptor providers require fresh owner handles. Creating the client performs no discovery or enrollment. `close()` cancels outstanding work cooperatively and fences new operations. Always inspect the receipt before assuming cleanup.

| Client member  | Methods                                                                                                                      |
| -------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| projects       | init, config, doctor, prepare, status, recover                                                                               |
| captures       | plan({project, revision, ci?, retries?, shard?}), execute                                                                    |
| investigations | list, overview(id), section(id, name), verify(id), compare(left, right), pin(id), unpin(id)                                  |
| restores       | plan(id, mode, idleMinutes, call), execute                                                                                   |
| environments   | list, plan({command, target, generation}), execute                                                                           |
| operations     | plan(change), execute(envelope, execution), show(id, call, cursor), list, watch(id, options), cancel(id, owner), recover(id) |
| storage        | initialize, usage, check, reservations                                                                                       |
| trust          | list, inspect(fingerprint), verifyBackup(id), recover(backupId, owner)                                                       |
| automation     | list, enroll(plan, owner), revoke(id, owner)                                                                                 |

Use `operations.plan` for library limits, pin changes, cleanup, recovery and trust administration. `Change` and `Envelope` are exported types and runtime validators. Supported profiles are checkout and reservation. The SDK spelling is `database-only`. Full is the default. Stopped PostgreSQL volumes still contain plaintext and require protected storage. Remove is permanent. `env inspect` is a reviewed live operation. List results are historical.

## Policy and errors

An async operation returns a versioned `Response`. Check `ok`, `status`, `problem`, `requestId`, `data` and `exit` separately. `unwrap` raises `FreezeError` with the typed issue, request ID and exit. A failed test can have a successful capture receipt. `Call` accepts `requestId` (lowercase UUIDv4), `signal` and `onEvent`. Passing `confirm` to initialization or grant management requests a change. Use a trusted UI and verify the exact review before returning true. Leaving it out never approves. Do not use a constant approval callback in application code.

```ts
import { openLocal, type Decision, type Envelope, type Notice } from '@freezeci/sdk';
async function executeReviewed(
  plan: Envelope,
  decide: Decision,
  signal: AbortSignal,
  render: (event: Notice) => void,
) {
  const client = openLocal();
  try {
    return await client.operations.execute(plan, {
      requestId: plan.id,
      decide,
      signal,
      onEvent: render,
    });
  } finally {
    client.close();
  }
}
```

Capture IDs, working copy IDs and request IDs are lowercase UUIDv4 values. A pre-aborted signal with a valid request ID returns `FZ-INT`, `cancelled`, exit 130 before library access or target validation. Request ID and client settings are checked first. Cancellation during execution is cooperative. Both `pin` and `unpin` only return previews. Execute the plan separately. `operations.cancel` records a reviewed request, never a guarantee of rollback. Reusing an accepted ID returns a conflict. Inspect `operations.show(id)`. `operations.recover(id)` previews a separate plan when ownership and state permit it. Never resubmit an uncertain mutation automatically. See [automation](automation.md).

## Replay

```ts
import { openLocal, eventReader } from '@freezeci/sdk';
const client = openLocal();
try {
  const id = process.argv[2]!;
  const accept = eventReader(id);
  for await (const frame of client.operations.watch(id, { follow: false })) {
    if (frame.error) break;
    if (accept(frame.event)) {
      // Persist frame.cursor together with the accepted sequence after handling.
    }
  }
} finally {
  client.close();
}
```

Watch is a snapshot by default. Follow is bounded. Resume with `{cursor, follow: true}` and `eventReader(id, lastSequence)`. Treat each stream independently. The reader ignores identical redelivery within a stream and rejects gaps and conflicting sequences. Signed cursors expire after five minutes. Restart from a fresh snapshot after expiry. Local streamed previews and rejected calls use separate stream IDs. No subscription or observer failure grants a retry.

## Exchange and lifecycle

Use the same scope checks and decision callbacks as the terminal. The following example reads a private local file twice or more to recheck the review and final input. A trusted application supplies the interactive decision callback and displays all fields without truncation.

```ts
import { openLocal, unwrap, type Decision } from '@freezeci/sdk';

export async function receive(home: string, decide: Decision, signal: AbortSignal) {
  const client = openLocal({ home, provider: 'secret-service' });
  try {
    const request = { command: 'exchange adopt', file: 'snapshot.freezeci' } as const;
    const review = unwrap(await client.exchange.plan(request, { signal }));
    return await client.exchange.execute(review, { decide, signal });
  } finally {
    client.close();
  }
}
```

Use `exchange.identity()` for public material and `exchange.plan` for initialization, scoped trust, revocation, export, reports, adoption, sweep and transfer recovery. Use `storage.diagnostics()`, `storage.retention()`, `storage.dependencies(id)`, `storage.usage()` and `storage.check()` for inventory and verification. Existing `operations.plan` and `operations.execute` cover the same changes, explicit cleanup and storage limits. `operations.recover` proposes a recovery plan. Do not replay an uncertain command. Use a separately approved restore plan for execution.
