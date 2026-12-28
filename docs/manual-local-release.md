# SDLC and manual local release

Develop on a branch and open a PR against `main`. Keep application changes consistent with the existing framework and feature boundaries. Evidence should include the tests that cover the affected behavior and, for UI changes, a checked user flow on desktop and mobile where applicable. Review CI and diffs before merge. The repository owner approves the exact PR revision for merge. An approval to merge is **not** approval to release.

## Build and test

Use the normal Docker Compose startup and test instructions in the [README](../README.md). Existing GitHub Actions run builds and tests for pull requests and pushes to `main`. The release scripts do not run from ordinary CI.

## Release only on explicit request

1. After an approved merge, verify that the build and tests passed for the exact `main` SHA.
2. With the owner's separate approval of that SHA, the repository owner may manually dispatch **Prepare approved local release**, choosing `main` and entering its full SHA. It verifies main CI and archives the exact source with its commit marker. This does **not** start Docker services, publish a container, or deploy anywhere.
3. On the machine approved for the release, use a checkout with the same project/volume settings if upgrading. Back up persistent data before replacing an existing stack. With Bash, Git, and Docker Compose installed, run:

   ```sh
   git fetch origin main
   git switch main
   git pull --ff-only origin main
   # Copy the exact owner-approved SHA from the release (full 40 characters).
   APPROVED_SHA='<approved main commit SHA>'
   bash scripts/deploy-local.sh --plan "$APPROVED_SHA"
   # Run only when the owner has explicitly requested deployment:
   bash scripts/deploy-local.sh --apply "$APPROVED_SHA"
   ```

The plan and apply both verify that the approved commit is still the live main on the GitHub origin, so they require GitHub access. The plan checks the local Docker endpoint and resolved Compose file without starting services. Apply builds and starts the same local-only Compose project and lists service status. It does not erase volumes or use a hosting provider. Check the README's local endpoints after startup. Do not use this workflow for an internet-facing deployment. GitHub-hosted CI cannot reach your local Docker host; it prepares the release, and the explicit apply command is the deployment step.

To roll back, first check database compatibility and restore a verified backup if required. Stop the affected services without deleting volumes, then rebuild an explicitly approved previous checkout following the relevant README instructions. The release guard normally accepts only the current `origin/main`; use a reviewed revert on `main` for repeatable release rollback.
