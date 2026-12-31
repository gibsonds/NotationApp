#!/usr/bin/env python3
"""Reproduce or independently verify the temporary, audited CDK bundle.

The upstream AWS package itself is unchanged outside three bundled npm
dependency directories. Every input tarball is pinned by registry integrity.
No install scripts or package executables run while repacking.
"""
import argparse
import base64
import copy
import gzip
import hashlib
import json
import subprocess
import tarfile
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
VENDOR = ROOT / "infra/vendor/aws-cdk-lib-2.278.0-patched.tgz"
INPUTS = {
    "aws-cdk-lib@2.278.0": ("aws-cdk-lib-2.278.0.tgz", "E5OfaAeWGpZk9TWUodhsNLLCPzM8ObydK5BewEgfOGwYt6UA+8po/+SyLLuFr4DoSjw17vMZg9eCNP6nlymNJg=="),
    "minimatch@11.0.31": ("minimatch-11.0.31.tgz", "0VVQGntbs5RFfnaw6ANgBB/l2Vxwxah4TK+yhXnTkpSpnQiBksd+msHqiZj3qhn3iTwZpFWTXZPfnOQCMTtcfA=="),
    "@isaacs/nonrecursive-glob-match@1.1.14": ("isaacs-nonrecursive-glob-match-1.1.14.tgz", "eqjzNmPw1AyLqUOgS+CPLPCYk05vmZ1yXZeUg+Mv0Fg2YTCtPWVT87/Mf9Ybmhdvp4MSpUQofsme45w6pj+p9Q=="),
    "brace-expansion@5.1.6": ("brace-expansion-5.1.6.tgz", "5lEFQ+l0ycwynRkc7f9Cny32Pe2tmBvE2G7qtlXR+bFo270j9N0v5pUDuJQDzbzFPwVjEEijs70FMeAnv4bsSw=="),
}
REPLACEMENTS = {
    "package/node_modules/minimatch": "minimatch@11.0.31",
    "package/node_modules/@isaacs/nonrecursive-glob-match": "@isaacs/nonrecursive-glob-match@1.1.14",
    "package/node_modules/brace-expansion": "brace-expansion@5.1.6",
}


def digest(file, algorithm):
    with file.open("rb") as f:
        return hashlib.file_digest(f, algorithm).digest()


def fetch(tmp):
    paths = {}
    for spec, (filename, expected) in INPUTS.items():
        out = subprocess.check_output(
            ["npm", "pack", "--ignore-scripts", "--json", "--registry=https://registry.npmjs.org", spec], cwd=tmp, text=True
        )
        result = json.loads(out)[0]
        path = tmp / filename
        actual = base64.b64encode(digest(path, "sha512")).decode()
        if result["filename"] != filename or actual != expected or result["integrity"] != "sha512-" + expected:
            raise RuntimeError("SRI verification failed for " + spec)
        paths[spec] = path
    return paths


def replaced(name):
    return any(name == prefix or name.startswith(prefix + "/") for prefix in REPLACEMENTS)


def build(paths, target):
    with target.open("wb") as f, gzip.GzipFile(filename="", fileobj=f, mode="wb", mtime=0, compresslevel=6) as gz, tarfile.open(fileobj=gz, mode="w|") as out:
        with tarfile.open(paths["aws-cdk-lib@2.278.0"], "r:gz") as original:
            for member in original:
                if not replaced(member.name):
                    out.addfile(member, original.extractfile(member) if member.isfile() else None)
        for prefix, spec in sorted(REPLACEMENTS.items()):
            with tarfile.open(paths[spec], "r:gz") as archive:
                for member in archive:
                    if not member.name.startswith("package/") or not (member.isfile() or member.isdir()):
                        raise RuntimeError("Unexpected dependency tar member: " + member.name)
                    translated = copy.copy(member)
                    translated.name = prefix + "/" + member.name.removeprefix("package/")
                    out.addfile(translated, archive.extractfile(member) if member.isfile() else None)


def members(path, prefix=None, omit_replaced=False):
    result = {}
    with tarfile.open(path, "r:gz") as archive:
        for member in archive:
            if omit_replaced and replaced(member.name):
                continue
            name = member.name
            if prefix:
                if not name.startswith("package/"):
                    raise RuntimeError("Unexpected dependency tar member: " + name)
                name = prefix + "/" + name.removeprefix("package/")
            if name in result:
                raise RuntimeError("Duplicate archive entry: " + name)
            checksum = hashlib.file_digest(archive.extractfile(member), "sha256").hexdigest() if member.isfile() else None
            result[name] = (member.type, member.mode, member.linkname, member.size, checksum)
    return result


def verify(paths, target):
    expected = members(paths["aws-cdk-lib@2.278.0"], omit_replaced=True)
    for prefix, spec in REPLACEMENTS.items():
        expected.update(members(paths[spec], prefix=prefix))
    actual = members(target)
    if expected != actual:
        missing = expected.keys() - actual.keys()
        extra = actual.keys() - expected.keys()
        changed = [k for k in expected.keys() & actual.keys() if expected[k] != actual[k]]
        raise RuntimeError(f"Unexpected vendor differences: missing {len(missing)}, extra {len(extra)}, changed {len(changed)}")
    print(f"Verified {len(actual)} archive members against four pinned official packages.")
    print("Vendor SRI: sha512-" + base64.b64encode(digest(target, "sha512")).decode())


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output", type=Path, help="Build a fresh candidate at this path; default verifies the checked-in artifact")
    args = parser.parse_args()
    with tempfile.TemporaryDirectory(prefix="cdk-vendor-verify-") as temp:
        paths = fetch(Path(temp))
        target = args.output.resolve() if args.output else VENDOR
        if args.output:
            # Do not overwrite an existing artifact unintentionally.
            if target.exists():
                raise SystemExit("Output already exists: " + str(target))
            build(paths, target)
        verify(paths, target)
