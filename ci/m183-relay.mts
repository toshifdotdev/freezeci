// The outer process only relays TLS to the public registry.
import { connect, createServer } from 'node:net';

createServer((client) => {
  const upstream = connect(443, 'registry.npmjs.org');
  const stop = () => {
    client.destroy();
    upstream.destroy();
  };
  client.on('error', stop).on('close', stop);
  upstream.on('error', stop).on('close', stop);
  client.pipe(upstream).pipe(client);
}).listen('registry.sock');
