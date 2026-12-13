#!/usr/bin/env node
import { command } from './commands.js';
let disconnected = false;
for (const stream of [process.stdout, process.stderr])
  stream.on('error', () => {
    disconnected = true;
    process.exitCode = 5;
  });
const result = await command(process.argv.slice(2));
if (result.stdout) process.stdout.write(result.stdout + '\n');
if (result.stderr) process.stderr.write(result.stderr + '\n');
process.exitCode = disconnected ? 5 : result.exit;
