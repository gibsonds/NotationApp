# Temporary npm security repair: AWS CDK 2.278.0

This private project temporarily consumes an archive assembled from the **exact previously locked official** aws-cdk-lib 2.278.0 tarball, preserving its AWS CDK code and all other entries. It replaces only three bundled dependency directories with their official npm release contents: minimatch 11.0.31, @isaacs/nonrecursive-glob-match 1.1.14, and brace-expansion 5.1.6.

Normal npm overrides leave bundled packages untouched; an isolated clean install demonstrated that an override still installed vulnerable minimatch 11.0.22 in AWS CDK 2.280.1. Downgrading to official 2.277.0 also left a moderate minimatch vulnerability. This repair actually replaces the package contents, retains all upstream licenses, and lets the unmodified npm audit and CI gates inspect the actual dependency graph. It does not suppress any advisory, skip any test, or alter the CDK deployment configuration.

Verify the checked-in archive against the exact integrity-pinned official npm tarballs, without extracting or running the upstream packages:

    python3 scripts/repack-cdk-vendor.py

Optionally build a fresh candidate in a temporary directory with `--output <path>`. The verifier compares all member names, data digests, types, modes, sizes and link targets, excluding only the three intentionally substituted directories; it validates those directories against the official replacement archives instead. The npm lockfile also pins the checked-in archive's SRI, so clean installs fail on unexpected byte changes.

Remove this temporary archive and change the dependency back to an official pinned aws-cdk-lib release once a genuinely patched bundled version is available and the complete application/infra audit and tests pass. No AWS credentials or deployment are needed to verify the archive.
