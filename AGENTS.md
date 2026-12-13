# Working on FreezeCI M0

Read the [toolkit guide](README.md), [capture contract](docs/contract.md), [test protocol](docs/protocol.md) and [CI decision](ci/README.md) before changing behavior. Update the relevant specification and tests in the same change. Keep this public TypeScript workspace separate from private planning and proprietary services.

- The owner authorized M0 only. Stop for review before M1. No publication of packages, paid infrastructure, external evidence transfers or additional destinations without separate approval.
- Keep development lightweight on the owner's computer. Use focused offline checks locally. Run integration, browser, Docker, live fault, benchmark and other time-consuming tests on the standard public GitHub Actions runner through the reviewed manual workflow. Never move expensive tests back to the owner’s machine silently.
- The sole transfer exception is [M0-B.1](ci/m0b.md), one approved synthetic ciphertext between separately approved fresh jobs. Require a verified zero-cost budget, pinned keys, exact artifact deletion and secret retirement. No automatic retries, B.2 negative series, B.3 measurements, M0-C trial or M1 without further review.
- Use only the trusted synthetic fixture. Require explicit approval for execution. Never log credentials, viewer URLs, raw evidence or customer data. Keep secrets and generated files out of Git. The approved B.1 ciphertext is the only permitted artifact.
- Preserve a separate investigation for each failed attempt before cleanup. A retry cannot replace the original. Keep test results independent of capture errors. Separate completeness, availability, verified restoration and rerun status. Isolate each editable copy.
- Record the tested revision, run and workflow attempt, results, failures and omissions. Distinguish a same-runner rehearsal from a verified handoff after runner loss, an independent machine and a human comparison. Never infer time saved or repeatability from a passing job.
