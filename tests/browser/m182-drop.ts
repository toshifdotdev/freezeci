import assert from 'node:assert/strict';
import { expect, type Page, type Request, type Response } from '@playwright/test';
import { dto } from '@freezeci/contracts/local-web/v1/protected';

// Let Chromium send the original signed POST, with all browser metadata.
// Pause after the real server accepts it but before the tab reads the reply.
// No second fetch, synthetic response or new server capability.
export async function dropAccepted(page: Page, origin: string, operation: string) {
  assert(/^http:\/\/127\.0\.0\.1:[1-9][0-9]{0,4}$/.test(origin));
  assert(page.url() === origin + '/');
  const url = origin + '/local/v1/operations';
  const cdp = await page.context().newCDPSession(page);
  let posts = 0,
    accepted = 0,
    dropped = 0,
    failures = 0,
    reads = 0,
    invalid = false;
  let stage = 0;
  const pending: Promise<void>[] = [];
  const post = (req: Request) => req.method() === 'POST' && req.url() === url;
  const sent = (req: Request) => {
    if (post(req)) posts++;
  };
  const failed = (req: Request) => {
    if (post(req) && req.failure()?.errorText === 'net::ERR_FAILED') failures++;
  };
  const read = (response: Response) => {
    if (
      response.request().method() === 'GET' &&
      response.url() === url + '/' + operation &&
      response.status() === 200
    ) {
      if (!accepted) invalid = true;
      reads++;
    }
  };
  page.on('request', sent);
  page.on('requestfailed', failed);
  page.on('response', read);
  cdp.on('Fetch.requestPaused', (event) => {
    const { requestId, request } = event;
    async function intercept() {
      if (request.method === 'GET' && request.url === url) {
        await cdp.send('Fetch.continueRequest', { requestId });
        return;
      }
      try {
        assert(request.method === 'POST' && request.url === url && accepted === 0);
        stage = 1;
        assert.equal(event.responseStatusCode, 202);
        stage = 2;
        const size = Number(
          event.responseHeaders?.find(
            (h: { name: string }) => h.name.toLowerCase() === 'content-length',
          )?.value,
        );
        assert(Number.isSafeInteger(size) && size > 0 && size <= 65536);
        stage = 3;
        const response = await cdp.send('Fetch.getResponseBody', { requestId });
        const bytes = Buffer.from(response.body, response.base64Encoded ? 'base64' : 'utf8');
        assert.equal(bytes.length, size);
        stage = 4;
        const status = dto.Status.parse(JSON.parse(bytes.toString('utf8')));
        assert(
          status.operation === operation &&
            status.state === 'queued' &&
            status.action === 'pin' &&
            status.receipt === null &&
            status.cancellable,
        );
        accepted++;
        stage = 5;
      } finally {
        await cdp.send('Fetch.failRequest', { requestId, errorReason: 'Failed' });
        dropped++;
        if (accepted) stage = 6;
      }
    }
    pending.push(
      intercept().catch(() => {
        invalid = true;
      }),
    );
  });
  try {
    await cdp.send('Fetch.enable', { patterns: [{ urlPattern: url, requestStage: 'Response' }] });
    await page.getByRole('button', { name: 'Submit approved pin', exact: true }).click();
    await expect(page.getByRole('status')).toContainText(
      'Reply interrupted. Showing the retained local record.',
    );
    const panel = page.getByLabel('Selected operation');
    await expect(panel).toContainText(operation);
    await expect(panel).toContainText('Queued');
    await expect(
      page.getByRole('button', { name: 'Review cancellation', exact: true }),
    ).toBeEnabled();
  } finally {
    try {
      await Promise.all(pending);
      await cdp.send('Fetch.disable');
    } finally {
      console.log('M182 phase drop-' + stage);
      page.off('request', sent);
      page.off('requestfailed', failed);
      page.off('response', read);
      await cdp.detach();
    }
  }
  assert.equal(invalid, false);
  assert.equal(posts, 1);
  assert.equal(accepted, 1);
  assert.equal(dropped, 1);
  assert.equal(failures, 1);
  assert.equal(reads, 1);
  console.log('M182 lost post 1 accepted 1 dropped 1 read 1');
}
