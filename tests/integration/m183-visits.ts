// One excluded warm-up, then 30 measured overview navigations per real
// installed profile. Pair once, preserve the authenticated tab, and require
// a new round trip and a new DOM observation for every slot.
import assert from 'node:assert/strict';
import type { Page } from '@playwright/test';

type Profile = 'checkout' | 'reservation';
export async function warmVisits(page: Page, profile: Profile) {
  const origin = new URL(page.url()).origin;
  const active = page.getByRole('button', { name: 'Refresh overview', exact: true });
  const series = { roundtrip: [] as number[], useful: [] as number[] };
  let highWater = 0;
  // The installed loader forbids preloads. This is a conservative client
  // round-trip check, not an independent server-side or database span.
  let completed = 0;
  try {
    for (let i = 0; i <= 30; i++) {
      // Two fresh search reads spend two nonces. Reserve revocation, and
      // never repeat a posted request. Dwell is outside the intent interval.
      await page.waitForResponse(
        (r) => r.url() === origin + '/local/v1/capabilities' && r.status() === 200,
      );
      const result = await page.evaluateHandle(
        (project) => {
          const old = document.querySelector('.host');
          const trigger = document.querySelector<HTMLButtonElement>('.host-check button');
          if (!old || !trigger || trigger.disabled) throw Error('Overview is not ready');
          const before = document.querySelector('.recent .attempt-row');
          let resolve: (elapsed: number) => void;
          const value = new Promise<number>((done) => {
            resolve = done;
          });
          let frame = 0,
            consecutive = 0;
          const timeout = setTimeout(() => {
            trigger.removeEventListener('click', begin, true);
            cancelAnimationFrame(frame);
            resolve(-1);
          }, 10000);
          function begin(event: Event) {
            if (!event.isTrusted) return;
            trigger!.removeEventListener('click', begin, true);
            performance.clearMarks('visit-start');
            performance.clearMarks('visit-useful');
            performance.mark('visit-start', { startTime: event.timeStamp });
            function measure() {
              const next = document.querySelector<HTMLButtonElement>('.recent .attempt-row');
              const stamp = document.querySelector('.host-check time');
              const ready = document.querySelector<HTMLButtonElement>('.host-check button');
              const projectName = document.querySelector('.recent .selected-project strong');
              const availability = next?.querySelector('.attempt-evidence');
              const correct =
                !document.hidden &&
                !old!.isConnected &&
                before &&
                !before.isConnected &&
                location.pathname === '/overview/' &&
                stamp?.getClientRects().length &&
                stamp.parentElement?.textContent?.includes('Checked') &&
                projectName?.getClientRects().length &&
                projectName.textContent === project &&
                document.querySelector('.host [data-ready=true]')?.getClientRects().length &&
                ready &&
                !ready.disabled &&
                next &&
                !next.disabled &&
                next.getClientRects().length &&
                next.querySelector('.attempt-current [data-result=failed]')?.getClientRects()
                  .length &&
                next.querySelector('.attempt-current')?.textContent?.includes('#1 Original') &&
                next.textContent?.includes('#2 Retry') &&
                next.querySelector('[data-result=passed]')?.getClientRects().length &&
                availability?.getClientRects().length &&
                /\b[1-9]\d* saved\b/.test(availability.textContent ?? '');
              consecutive = correct ? consecutive + 1 : 0;
              if (consecutive < 2) {
                frame = requestAnimationFrame(measure);
                return;
              }
              clearTimeout(timeout);
              const end = performance.mark('visit-useful');
              resolve(Math.ceil(end.startTime - event.timeStamp));
            }
            frame = requestAnimationFrame(measure);
          }
          trigger.addEventListener('click', begin, true);
          return { value };
        },
        profile === 'checkout' ? 'Checkout' : 'Reservation',
      );
      let deadline: ReturnType<typeof setTimeout> | undefined;
      try {
        const measure = async () => {
          const [response] = await Promise.all([
            page.waitForResponse(
              (r) => r.url() === origin + '/local/v1/overview' && r.request().method() === 'GET',
              { timeout: 10000 },
            ),
            active.click({ timeout: 10000 }),
          ]);
          assert.equal(response.status(), 200);
          assert(!(await response.finished()));
          const bytes = (await response.body()).length;
          assert(bytes > 0 && bytes <= 32768);
          const elapsed = await result.evaluate((meter) => meter.value);
          const timing = response.request().timing();
          const trip = Math.ceil(timing.responseEnd - timing.requestStart);
          assert(
            elapsed > 0 &&
              elapsed <= 10000 &&
              timing.requestStart >= 0 &&
              trip > 0 &&
              trip <= 10000,
          );
          return { trip, elapsed, bytes };
        };
        const { trip, elapsed, bytes } = await Promise.race([
          measure(),
          new Promise<never>((_, reject) => {
            deadline = setTimeout(() => reject(Error('Visit exceeded 10 s')), 10000);
          }),
        ]);
        if (i) {
          highWater = Math.max(bytes, highWater);
          series.roundtrip.push(trip);
          series.useful.push(elapsed);
          completed++;
        }
      } finally {
        clearTimeout(deadline);
        await result.dispose();
      }
    }
  } catch (error) {
    console.log('M183 visits', profile, 'incomplete', completed);
    throw error;
  }
  for (const [key, values] of Object.entries(series)) {
    assert.equal(values.length, 30);
    const sorted = [...values].sort((a, b) => a - b);
    const cap = key === 'roundtrip' ? 250 : 2000;
    const misses = values.filter((v) => v > cap).length;
    const median = (sorted[14]! + sorted[15]!) / 2;
    console.log(
      'M183 visits',
      profile,
      key,
      values.length,
      sorted[0],
      median,
      sorted[28],
      sorted[29],
      misses,
      highWater,
    );
    assert((key === 'roundtrip' ? sorted[28]! : sorted[29]!) <= cap);
  }
}
