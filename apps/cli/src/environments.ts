import { createInterface } from 'node:readline/promises';
import { ContractError } from '@freezeci/contracts/v1';
import { environments, type Experiment, type Approval } from '@freezeci/local';

export const environmentHelp = `
  restore CAPTURE full|database-only HOME PROVIDER [--idle-minutes N] [--apply]
  environment status HOME PROVIDER
  environment inspect|stop|resume|remove|recover|promote|idle-stop|watch COPY GENERATION HOME PROVIDER [--apply]
  Preview first. Applying requires an interactive terminal. Status shows historical receipts only.`;
export async function environmentCommand(args: string[], json: boolean, signal: AbortSignal) {
  const invalid = (): never => {
    throw new ContractError('invalid-contract');
  };
  const command = [...args];
  const apply = command.at(-1) === '--apply';
  if (apply) command.pop();
  const idle = command.indexOf('--idle-minutes');
  let idleMinutes = 0;
  if (idle !== -1) {
    if (
      idle !== 5 ||
      command.length !== 7 ||
      command[0] !== 'restore' ||
      !/^\d{1,4}$/.test(command[6]!)
    )
      return invalid();
    idleMinutes = Number(command.pop());
    command.pop();
  }
  const provider = command.pop(),
    home = command.pop();
  if (
    !home ||
    !provider ||
    !(provider === 'secret-service' || provider === 'headless' || provider === 'protected-file')
  )
    return invalid();
  if (apply && (json || !process.stdin.isTTY || !process.stderr.isTTY))
    throw new ContractError('unavailable-operation');
  const api = environments({ home, provider });
  function show(value: { result: string | null }) {
    const exit =
      value.result === 'complete' || value.result === 'status' || value.result === 'preview'
        ? 0
        : value.result === 'cancelled'
          ? 130
          : 4;
    return { exit, stdout: JSON.stringify(value, null, json ? undefined : 2), stderr: '' };
  }
  const review: Approval = async (plan) => {
    const rl = createInterface({ input: process.stdin, output: process.stderr });
    try {
      return (
        (await rl.question(
          JSON.stringify(plan, null, 2) +
            '\nType the exact action and copy ID separated by one space to confirm. ',
          { signal },
        )) ===
        plan.action + ' ' + plan.copy
      );
    } finally {
      rl.close();
    }
  };
  try {
    if (command[0] === 'environment' && command[1] === 'status' && command.length === 2 && !apply)
      return show(await api.status());
    let input: Experiment;
    if (
      command[0] === 'restore' &&
      command.length === 3 &&
      (command[2] === 'full' || command[2] === 'database-only')
    )
      input = { action: 'restore', mode: command[2], capture: command[1]!, idleMinutes };
    else {
      const [, action, copy, g] = command;
      if (
        command[0] !== 'environment' ||
        command.length !== 4 ||
        !copy ||
        !g ||
        !/^[1-9]\d{0,6}$/.test(g)
      )
        return invalid();
      if (action === 'watch' && apply)
        return show(await api.watch(copy, Number(g), review, signal));
      if (
        action !== 'inspect' &&
        action !== 'stop' &&
        action !== 'resume' &&
        action !== 'promote' &&
        action !== 'idle-stop' &&
        action !== 'recover' &&
        action !== 'remove'
      )
        return invalid();
      input = { action, copy, generation: Number(g) };
    }
    const result = await api.preview(input);
    return !apply || result.result !== 'preview'
      ? show(result)
      : show(await api.apply(result.plan, review, signal));
  } finally {
    api.close();
  }
}
