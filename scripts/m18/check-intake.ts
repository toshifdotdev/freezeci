import { qualify } from './intake.ts';

if (process.env.RUNNER_ENVIRONMENT !== 'github-hosted') throw new Error('Hosted only');
console.log('M18 dependency inventory', qualify(process.env.FREEZECI_APPROVED_LOCK ?? ''));
