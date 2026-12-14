import type { Wire } from '@freezeci/contracts/local-web/v1/protected';
import { accepts, decode } from '@freezeci/contracts/local-web/v1/codec';
import { descriptor } from '../dist/descriptor.js';

export class Gap extends Error {}
export const reconnect = [500, 1000, 2000] as const;
export function jitter(ms: number) {
  return Math.floor(ms * (0.9 + Math.random() * 0.2));
}

// This wire format has exactly one data line per event and LF separators.
// Count bytes before decoding, including an incomplete UTF-8 code point.
export function frames(operation: string, after: number, emit: (frame: Wire['Frame']) => void) {
  const buf = new Uint8Array(8192);
  let used = 0,
    count = 0,
    total = 0,
    sequence = after,
    done = false;
  const utf8 = new TextDecoder('utf-8', { fatal: true });
  return {
    push(chunk: Uint8Array) {
      let live = false;
      for (const byte of chunk) {
        if (used === buf.length || done) throw new Gap();
        buf[used++] = byte;
        if (byte !== 10 || used < 2 || buf[used - 2] !== 10) continue;
        const packet = buf.subarray(0, used);
        used = 0;
        live = true;
        if (utf8.decode(packet) === ': live\n\n') continue;
        if (
          ++count > 128 ||
          (total += packet.byteLength) > 262144 ||
          utf8.decode(packet.subarray(0, 6)) !== 'data: '
        )
          throw new Gap();
        const value = decode(packet.subarray(6, -2), 8192);
        if (!accepts(descriptor.schemas.Frame, value)) throw new Gap();
        const frame = value as Wire['Frame'];
        if (
          frame.operation !== operation ||
          frame.stream !== operation ||
          frame.terminal !== (frame.stage === 'finished') ||
          frame.receiptId !== (frame.terminal ? operation : null)
        )
          throw new Gap();
        if (frame.sequence <= sequence) continue;
        if (frame.sequence !== sequence + 1) throw new Gap();
        sequence = frame.sequence;
        done = frame.terminal;
        emit(frame);
      }
      return live;
    },
    finish() {
      if (used) throw new Gap();
      return done;
    },
  };
}

export async function consume(
  stream: ReadableStream<Uint8Array>,
  operation: string,
  after: number,
  emit: (frame: Wire['Frame']) => void,
  signal: AbortSignal,
) {
  const reader = stream.getReader();
  const close = () => {
    void reader.cancel().catch(() => {});
  };
  signal.addEventListener('abort', close, { once: true });
  const parser = frames(operation, after, emit);
  let expired = false;
  const stall = () => {
    expired = true;
    close();
  };
  let deadline = setTimeout(stall, 15000);
  try {
    for (;;) {
      signal.throwIfAborted();
      const result = await reader.read();
      signal.throwIfAborted();
      if (expired) throw new Gap();
      if (result.done) return parser.finish();
      if (!parser.push(result.value)) continue;
      clearTimeout(deadline);
      deadline = setTimeout(stall, 15000);
    }
  } finally {
    clearTimeout(deadline);
    signal.removeEventListener('abort', close);
    close();
    reader.releaseLock();
  }
}
