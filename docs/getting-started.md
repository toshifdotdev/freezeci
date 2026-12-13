# Set up one disposable test project

Use the compiled FreezeCI CLI on a prepared Linux AMD64 host. Start inside a trusted project or workspace on local disk. No account, network, Docker, application service, database or signing key is needed for preview. The following examples use `freezeci` for the compiled executable. From a built source checkout set `cli="$PWD/apps/cli/dist/main.js"` before changing directories and use `node "$cli"` instead. No registry installation is available.

## Try an unfamiliar project

The fixture `tests/config/reservation` represents a small TypeScript inventory service with a PostgreSQL container and a Playwright dependency. Your test alias is `hold-item`. The fixture contains only static declarations. Do not install or start it.

From the built toolkit root on Linux, enter the fixture explicitly.

```sh
cli="$PWD/apps/cli/dist/main.js"
cd tests/config/reservation
node "$cli" doctor
node "$cli" init --apply
```

1. Run `freezeci doctor`. Check the selected project and service names. A missing Docker launcher or signer blocks future live work only. No application is started.
2. Run `freezeci init --apply` and enter `hold-item` once. Alternatively pass `--selector hold-item`. A separate read-only `freezeci init` preview is optional. Verify independently that the test exists and the data is disposable and synthetic.
3. The apply command always displays the proposed change first. Check the file, services and exclusions. Copy the recovery ID. Type `yes` only if the entire displayed change is correct. Enter or Ctrl+C cancels before the write.
4. Run `freezeci config validate` and `freezeci config explain`. The file records intent. No test, attachment, enrollment or restore is authorized.

For checkout use `tests/config/checkout` and `checkout-confirms`. To inspect one workspace application add `--root apps/east` on each command. Use `--config freezeci.team.yaml` to select that file directly inside the chosen package. All paths are relative to where you started. No parent or nested repository search.

## Safety and recovery

Only the selected FreezeCI YAML can change in the project. The private journal in `~/.freezeci-setup/<ID>` must be outside the workspace on the same local filesystem. It can retain full old and proposed configuration contents. Use public alias names only. Keep this directory private. No automatic cleanup or expiry of backups.

After interruption, preview `freezeci config recover ID`. To undo a completed change preview `freezeci config rollback ID`. Include the original `--root` and `--config`. Review the current and prior hashes. Repeat with `--apply` to restore the original or remove a new file. Both commands roll back, never resume a write. An unchanged result needs no action. After a conflict preserve your edits and the journal. Inspect both privately and reconcile manually. If there is no complete intent, verify the target before discarding incomplete staging. Remove only your own matching journal directory after verifying the result and when you no longer need recovery.

For unattended inspection use `freezeci init --selector hold-item --dry-run --json`. No unattended write is supported. See the [configuration reference](configuration.md) for compatibility, permissions, limits and optional editor support.
