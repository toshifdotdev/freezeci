# Capture a reviewed synthetic sample

Use this workspace to investigate a real browser assertion against a disposable application and PostgreSQL 17. The two enrolled **samples** are the entire qualified project set. Enrollment for ordinary customer projects is deferred until a later restoration check. Use [separate restore operations](restore.md) for the approved samples. The SDK option `omitImage: true` requests a distinct signed partial with an explicit database-only recipe. Missing or damaged included components never qualify for that exception.

## What runs

| Project                                              | First submitted state                                           | Retry                                   | Independent evidence check                                                                     |
| ---------------------------------------------------- | --------------------------------------------------------------- | --------------------------------------- | ---------------------------------------------------------------------------------------------- |
| [checkout](../examples/checkout/freezeci.yaml)       | Successful payment, two deliveries, order still pending         | Fresh order confirmed with one delivery | Separate orders, payments and deliveries with the same attempt marker                          |
| [reservation](../examples/reservation/freezeci.yaml) | Ten units seeded, two held, stale availability of ten displayed | Fresh hold displays eight available     | SKU 77, eight remaining, two held and adjustment minus two joined by the reservation reference |

Both sample policies explicitly enable a successful comparison. The default policy skips it. A passing retry never replaces the first failure. These examples illustrate state discrepancies. The adapter does not diagnose their cause.

## Approval and setup

Choose an owner-reviewed, clean Linux AMD64 checkout, a trusted toolchain and an isolated **local** Docker Engine with containerd image store, Compose and BuildKit. The operator must trust the account, checked-out source and SQL, installed dependencies, browser and daemon. Do not run a contribution or untrusted profile with this authority. The controlled environment uses Node 22.23.2, pnpm 10.34.10, Playwright 1.66.0, PostgreSQL 17.11 and the exact AMD64 base digests in the [manual workflow](../.github/workflows/m1-3.yml).

Use a frozen workspace installation and build. Install the selected Chromium headless shell. Preload the pinned Node and PostgreSQL images from the workflow. Follow the [library guide](library.md) to initialize a private home outside the checkout and configure protected key custody. Keep the library, project cache, credentials and any working directory separate. The desktop example assumes an unlocked Secret Service.

```sh
REVISION=$(git rev-parse HEAD)
FZ_HOME="$HOME/.local/share/freezeci-private"
node apps/cli/dist/main.js capture checkout "$REVISION" "$FZ_HOME" secret-service 1
node apps/cli/dist/main.js capture checkout "$REVISION" "$FZ_HOME" secret-service 1 --apply
node apps/cli/dist/main.js storage check --home "$FZ_HOME" --provider secret-service
```

Use `reservation` in place of `checkout` for the second project. Select a reviewed revision independently before approving. The first command previews the request. The applying command displays the exact permissions and requires a terminal. Never paste an unlocking input into the prompt. If library access is unavailable, only the separately reviewed test-only scope can run. It cannot publish evidence. Application tests create and remove isolated resources even in the comparison baseline. The CLI returns the child exit when observed and exposes a separate capture result. A workflow needs its own acceptance assertion to require complete evidence.

The `ci` selector accepts the reviewed GitHub Actions context only. The manual workflow uses the trusted SDK host with a checked-out full revision, guarded repository and actor, one job on a fresh public runner and a disposable private home. Its keys, databases, browser data, image archives and signed records stay on that runner. The job emits sanitized status codes, size and timing counters only. No artifact transport or automatic telemetry.

## TypeScript SDK

```ts
import { previewCapture, captureSample } from '@freezeci/local';

const request = {
  mode: 'local' as const,
  project: 'reservation',
  revision: approvedCommit,
  home: privateLibrary,
  provider: 'secret-service' as const,
  retries: 1,
  shard: 'single',
  enabled: true,
};
const preview = await previewCapture(request);
const result = await captureSample(request, reviewExactPermissions);
```

`reviewExactPermissions` is a trusted callback. It must verify the full reviewed request and return true only on approval. The host rechecks the selected inputs and consumes the challenge. A new producer identity and per-attempt receipt bind the application profile, library, signer, policy, worker, execution and retry. The M1.4 generated-fixture API stays separate. Profile selection uses the reviewed project directory, strict YAML, JSON schema recipe and TypeScript application under `examples/<project>`. The JSON recipe includes privileged synthetic SQL. Reviewing the source and permitted effects is mandatory.

## Playwright boundary

See the [fixture](../playwright/live/fixture.ts), [spec](../playwright/live/sample.spec.ts), [reporter](../playwright/live/reporter.ts) and [configuration](../playwright/live/config.ts). The fixture requests a reservation before the test body. See the framework's [fixture order](https://playwright.dev/docs/test-fixtures#execution-order) and [reporter lifecycle](https://playwright.dev/docs/api/class-reporter). A private local socket connects Playwright to the owner host. A browser route uses a constrained bridge to the actual running application. There are no published host ports. Chromium sees the returned page and executes the assertion. A reporter cannot recover rows after their deletion.

```ts
import { expect } from '@playwright/test';
import { test } from './fixture.js';

test('hold-item', async ({ sample, page }) => {
  await page.route('https://sample.invalid/', async (route) => {
    await route.fulfill({ contentType: 'text/html', body: await sample.submit() });
  });
  await page.goto('https://sample.invalid/');
  expect(await page.locator('main').textContent()).toBe('available 8');
});
```

Use the owned teardown for the qualified samples. The SDK's reviewed `manualCleanup: true` option installs the [afterEach hook](../playwright/live/sample.spec.ts) and changes the bound policy to manual. For developer-controlled cleanup call `await sample.beforeCleanup()` in the owning teardown after the outcome is available and **before** destructive project cleanup. The call coordinates the profile's own cleanup and is single-use. Do not also truncate the same resources. This path deliberately signs the order as `manual` and the result as `partial`. The owned fixture's final call awaits the same promise. A missing or unauthorized manual call cannot establish full fidelity. Earlier deletion, transactions still open, reporter-only observations and unverified application builds cannot establish a complete capture.

The host observes the pre-cleanup status, checks a same-snapshot marker, passes an exported snapshot to [PostgreSQL 17 pg_dump](https://www.postgresql.org/docs/17/app-pgdump.html), streams its custom-format bytes through authenticated encryption and observes cleanup. The reporter supplies final status and expected status by attempt. No outcome is invented for missing reports. A measured snapshot reply is an upper bound on acquisition time. The exact MVCC instant is unknown. Only committed rows are eligible. Trace, screenshots, arbitrary logs and video are excluded. The current profile rejects unscreenable attachments.

## Interpreting the result

The `freezeci.capture-summary/1` result distinguishes the process exit or signal, attempt results, capture state, cleanup, disposal, component sizes, current availability, trust and retry relationships. The first failure can remain complete when the final child exits zero. Check the original and comparison separately. A successful child exit with a capture fault is still a successful test outcome. A workflow enforcing evidence health must inspect both.

For example, this abridged local output illustrates the two independent verdicts. The identifiers, times and component sizes are omitted.

```json
{
  "schema": "freezeci.capture-summary/1",
  "child": { "kind": "exit", "code": 0 },
  "attempts": [
    {
      "retry": 0,
      "status": "failed",
      "capture": "complete",
      "cleanup": "succeeded",
      "disposal": "verified"
    },
    {
      "retry": 1,
      "status": "passed",
      "capture": "complete",
      "cleanup": "succeeded",
      "disposal": "verified"
    }
  ],
  "storage": "private-local",
  "restore": "unavailable",
  "next": "inspect-original-and-retry-separately"
}
```

Inspect each `record` for investigation and capture IDs, comparison parent, signature, saved or excluded components and availability. A record with no verified image can retain its saved database as partial evidence. Check `issues`, `observations`, status and cleanup even when no record could be signed. A final child signal is reported by name with CLI exit 130. Unknown termination uses exit 4. `--json` is available for preview. Terminal approval and the structured result on stdout are separate.

Check `storage operations` and `storage check` after interruption. Review `storage reconcile` for abandoned reservations. Never re-run an unconfirmed mutation blindly. Unknown files stay quarantined. No broad Docker cleanup is performed. After a hard kill, inspect only the exact owned resource labels and use a disposable environment. Loss of an ephemeral runner can destroy its local evidence. The prepared image may remain in the isolated daemon's cache until runner disposal. No original requires rebuilding to represent its saved image.

## Qualification boundary

The operator needs a reviewable isolated schema, explicit initial data and witnesses, an immutable build recipe, a supported framework hook, a fresh service group per attempt and an independent check of committed rows. Changing project YAML alone cannot establish this. The SDK also permits explicitly reviewed synthetic response variants (`initialFailures` of 0, 1 or 2) and `omitComparison: true` for qualification. These settings change the workload or narrow capture. The reporter still decides the observed outcome.

The current sample supervisor serializes one selected test per home and uses a fresh per-attempt service group. Separate homes are required for concurrent lanes. General Playwright plugin support, customer database connections, independent external verification and production restoration remain outside this scope.
