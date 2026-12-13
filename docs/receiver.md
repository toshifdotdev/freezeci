# Open one failed checkout

Use this guide without source-runner access. The fixture is synthetic. You need an authorized copy of one flat evidence directory and a producer public key whose fingerprint you confirmed through an independent trusted channel. A checksum inside the directory does not identify the producer. Stop if you cannot authenticate the source. PostgreSQL imports and application images can execute code.

## Prepare a separate machine

Use a clean Linux AMD64 machine, Node 22.23.2, pnpm 10.34.10, Docker Engine 28 or newer with a compatible image store and Compose 2.24 or newer. Give the daemon room for the pinned database, app image and two small disposable environments. The toolkit requires at least 240 MB of available workspace storage before restore. Allow additional space for dependencies, input files, copies and image expansion. No FreezeCI account is required.

Use the reviewed M0 toolkit, never scripts delivered inside the evidence folder. From its root run the following during prerequisite setup. The network is needed only to obtain dependencies and the public PostgreSQL image when they are absent. On Linux, keep the local library at mode 0700. A new directory inherits the tool's restricted creation mode. Do not pre-load the checkout image or copy caches from the original runner.

```sh
pnpm install --frozen-lockfile
pnpm build
docker pull --platform linux/amd64 postgres@sha256:18cfe3ef5e6815560c98237d6216d1e5119702fb0f3894c8785dd58b8bbe5d73
```

Keep a private directory, use restrictive local permissions and disconnect external networking for the offline check. Leave the Docker daemon running. Record host, versions, available storage and any pre-existing layers. For a timed blind investigation the evaluator records your start before opening the evidence.

## Check the handoff

In a shell, set `source_dir` to the absolute path of the approved evidence directory and `key` to the independently verified public key file. The CLI accepts paths on the local filesystem. Only reviewed synthetic artifacts belong in this experiment.

```sh
pnpm m0 inspect "$source_dir" --metadata-only
pnpm m0 inspect "$source_dir" --trust-key "$key"
pnpm m0 fetch "$source_dir" --trust-key "$key"
```

The first command displays untrusted metadata for recognized inputs. For an unsupported or invalid manifest it returns exit 2 and a bounded fingerprint preview. Do not approve its execution. The second checks the signature and sizes and hashes of the available components. The third creates a new local copy and reports a capture ID. Use that exact ID as `id`. If you already fetched it, inspect the existing ID. A second fetch cannot overwrite the first. A missing required payload promised in the signed record blocks the fetch before the receiver reserves the ID. A signed partial capture can still preserve the remaining components. Check the run, test, build, timing and trace status before continuing.

## Verify and inspect

```sh
pnpm m0 restore "$id" --trust-key "$key" --dry-run
pnpm m0 restore "$id" --trust-key "$key" --approve
```

The dry run checks the signature, component digests, timing and attempt eligibility. Runtime checks happen only after approval. Review the image digest and recipe before approval. Each approved request imports a signed dump into an empty disposable database. It checks the restored state and runs the matching application with external payments, jobs, migrations and callbacks disabled. Stop on a blocked or failed check. Record the request time, result, cache state and any assistance. A missing optional trace stays visible even when full application and database checks pass.

Set `copy` to the returned project name. Use a local interactive terminal to view the receipt. Open the temporary link in a private browser window on this machine. Do not share or log that URL. Press Ctrl+C to close the viewer. The application and its database continue to run.

```sh
pnpm m0 view "$copy" --approve
pnpm m0 observe "$copy" --approve
```

State the first useful finding, supporting records and what you would test next. Record your confidence, elapsed time and any interventions. A verified restore makes no claim about rerunning the test. Repeat restore to create an independent copy if required. Do not reuse the first project name.

## Close the investigation

The RAM-backed database is temporary. Stopping its container discards edits. Run the commands below for each project, checking the resource preview before removal. Cleanup leaves the application image cache, signed evidence, private keys and receipts on your machine. The machine owner controls retention and deletion. Deleting an upstream reference cannot remove a downloaded copy.

```sh
pnpm m0 cleanup "$copy" --dry-run
pnpm m0 cleanup "$copy" --approve
pnpm m0 inspect "$id" --trust-key "$key"
```

If your trial ends early, report the failed step and elapsed time. Do not change versions, substitute a newer build or use the author's working directory to obtain a pass.
