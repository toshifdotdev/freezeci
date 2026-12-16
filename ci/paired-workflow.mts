// Test drivers only. Neither workflow can establish a CI capture origin.
export function pairedWorkflow(ref: string | undefined) {
  return (
    ref === 'toshifdotdev/freezeci/.github/workflows/m1-8-2.yml@refs/heads/main' ||
    ref === 'toshifdotdev/freezeci/.github/workflows/m1-8-3.yml@refs/heads/main'
  );
}
