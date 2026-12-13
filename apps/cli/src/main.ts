#!/usr/bin/env node
import { command } from './commands.js';
const result = await command(process.argv.slice(2));
if (result.stdout) process.stdout.write(result.stdout + '\n');
if (result.stderr) process.stderr.write(result.stderr + '\n');
process.exitCode = result.exit;
