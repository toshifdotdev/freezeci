import { createConnection } from 'node:net';

export function send(message: unknown): Promise<string> {
  return new Promise((resolve, reject) => {
    const client = createConnection(process.env.FZ_SOCKET!);
    client.setTimeout(140000, () => client.destroy(Error('host timeout')));
    let out = '';
    client.once('connect', () => client.write(JSON.stringify(message) + '\n'));
    client.on('data', (chunk: Buffer) => {
      out += chunk.toString();
      if (out.length > 4096) client.destroy(Error('invalid reply'));
    });
    client.once('end', () =>
      out.startsWith('ok:') ? resolve(out.slice(3)) : reject(Error('boundary unavailable')),
    );
    client.once('error', reject);
  });
}
