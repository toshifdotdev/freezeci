#!/usr/bin/env node
import { command } from './commands.js';
let disconnected = false,
  wrapper = false;
for (const stream of [process.stdout, process.stderr])
  stream.on('error', () => {
    disconnected = true;
    if (!wrapper) process.exitCode = 5;
  });
const result = await command(process.argv.slice(2));
wrapper = 'wrapper' in result && result.wrapper === true;
if (result.stdout) process.stdout.write(result.stdout + '\n');
if (result.stderr) process.stderr.write(result.stderr + '\n');
process.exitCode = disconnected && !wrapper ? 5 : result.exit;
