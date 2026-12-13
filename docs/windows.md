# Windows controller rehearsal

**Historical local setup.** The [owner's CI policy](../ci/README.md) places integration and all time-consuming checks on GitHub Actions. Keep local checks quick. The following commands document the earlier controlled Windows rehearsal and are available for separately authorized diagnosis.

The target handoff uses Linux AMD64. Windows can control a local Docker Desktop daemon running Linux AMD64 containers for a separate rehearsal. Do not use Docker's internal WSL distribution as a second machine.

## Use the installed tools in this workspace

Open a fresh PowerShell terminal as the owner of the private evidence. From the directory containing `PROJECT-STATUS.md`, set up this session only. The paths assume the local dependency cache created for the December 13 rehearsal is still present. No profile change or global package install is required.

```powershell
$tools = (Resolve-Path -LiteralPath '.\.m0-tools').ProviderPath
$node = Join-Path $tools 'node_modules\node-win-x64\bin'
$pnpm = Join-Path $tools 'node_modules\.bin'
$env:Path = "$node;$pnpm;$env:Path"
$env:PLAYWRIGHT_BROWSERS_PATH = Join-Path $tools 'browsers'
$env:PNPM_HOME = Join-Path $tools 'pnpm'
$env:npm_config_store_dir = Join-Path $tools 'store'
$env:TEMP = Join-Path $tools 'tmp'
$env:TMP = $env:TEMP
Set-Location -LiteralPath '.\freezeci'
node --version
pnpm.cmd --version
pnpm.cmd m0 doctor
```

Expect Node 22.23.2 and pnpm 10.34.10. The toolkit depends only on the documented prerequisites. An independent recipient must install those separately. Never share the cache, private keys, Docker data or the whole source workspace as evidence.

## Rehearse and verify

Use `pnpm.cmd` for the [toolkit commands](../README.md) in PowerShell. To repeat from the populated package cache, first run `pnpm.cmd install --offline --frozen-lockfile`. Use `$id` for the capture UUID and `$copy` for the returned Compose project name. The following sequence uses the current private home and its local signing identity.

```powershell
pnpm.cmd check
pnpm.cmd m0 prepare --approve
pnpm.cmd m0 capture --approve
```

Read the two separate outcomes. Verify that the first failure is signed, its marker was seen before cleanup, the retry passed and the source was removed. For an existing capture, use the ID in the local run summary. Inspection needs no running source. Run `pnpm.cmd m0 inspect $id`, then review `pnpm.cmd m0 restore $id --dry-run` before approving a new copy. Keep approval local to each invocation. Use `pnpm.cmd m0 cleanup $copy --dry-run` to review the target, then `pnpm.cmd m0 cleanup $copy --approve` to remove only that environment.

## Host limits

- Keep free disk space on both the Windows system volume and the evidence volume. The browser, Docker Desktop, paging and the toolkit may use different disks. Run one suite at a time, on an otherwise idle machine. Do not use global Docker cleanup to manufacture an empty cache.
- Use a private local NTFS directory. The tool can set restricted access when it creates a new home. It refuses a broadly accessible existing home. If a different Windows account cannot inspect the local rehearsal, use the approved handoff path and independent key verification. Do not relax access on the producer directory.
- If a Docker operation exceeds its budget, retain the report. Inspect the exact signed environment receipt before scoped cleanup. A failed setup provides no test measurement. A failed trial cannot count as a successful pair.
- Keep browser prerequisites and the two pinned public images cached to run without a provider. Use the approved GitHub Actions dispatch for integration and benchmark runs.
