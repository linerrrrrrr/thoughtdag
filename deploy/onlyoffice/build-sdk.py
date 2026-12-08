#!/usr/bin/env python3
"""Build the pinned upstream Word SDK and retain its corresponding source."""

import argparse
import gzip
import hashlib
import io
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tarfile


UPSTREAM_URL = "https://github.com/ONLYOFFICE/sdkjs.git"
UPSTREAM_COMMIT = "3679e0375a758d7dc59d31337a45461be3525ed8"
UPSTREAM_TAG = "v10.0.0.169"
BASE_IMAGE = (
    "onlyoffice/documentserver:10.0.0.1@sha256:"
    "ca17889f10b11141cc6441836aebdd2835cf3e1b49681b2fd6e155c94b7850b3"
)
RECIPE_DIR = Path(__file__).resolve().parent
PATCH = RECIPE_DIR / "patches" / "math-autocorrect-cursor.patch"
BUNDLES = ("sdk-all-min.js", "sdk-all.js")
RECIPE_FILES = (
    "Dockerfile", "build-sdk.py", "README.md", ".dockerignore",
    "compose.yaml", "healthcheck.sh", "patches/math-autocorrect-cursor.patch",
)
VERSION_ENV = {
    "PRODUCT_VERSION": "10.0.0",
    "BUILD_NUMBER": "169",
    "COMPANY_NAME": "onlyoffice",
    "APP_COPYRIGHT": "Copyright (C) Ascensio System SIA 2009-2026. All rights reserved",
    "PUBLISHER_URL": "https://www.onlyoffice.com/",
    "PYTHONDONTWRITEBYTECODE": "1",
}


def run(arguments, cwd=None, capture=False, env=None):
    result = subprocess.run(
        arguments, cwd=cwd, check=True, env=env,
        stdout=subprocess.PIPE if capture else None,
    )
    return result.stdout if capture else None


def digest(path):
    with Path(path).open("rb") as source:
        return hashlib.file_digest(source, "sha256").hexdigest()


def write_json(path, value):
    Path(path).write_text(json.dumps(value, indent=2, sort_keys=True) + "\n", encoding="utf-8")


def gzip_file(source, target):
    # Match both plain and precompressed URLs; never leave the base image's .gz.
    with Path(source).open("rb") as source_file, Path(target).open("wb") as target_file:
        with gzip.GzipFile(filename="", fileobj=target_file, mode="wb", mtime=0) as compressed:
            shutil.copyfileobj(source_file, compressed)


def normalized(info):
    info.uid = info.gid = 0
    info.uname = info.gname = ""
    info.mtime = 0
    return info


def add_bytes(archive, name, value):
    info = normalized(tarfile.TarInfo(name))
    info.mode = 0o644
    info.size = len(value)
    archive.addfile(info, io.BytesIO(value))


def source_archive(target, checkout, tracked_files, provenance):
    """Include the complete patched tracked tree, license, patch and build recipe."""
    with Path(target).open("wb") as output:
        with gzip.GzipFile(filename="", fileobj=output, mode="wb", mtime=0) as compressed:
            with tarfile.open(fileobj=compressed, mode="w|") as archive:
                for name in sorted(tracked_files):
                    archive.add(checkout / name, arcname="sdkjs/" + name, recursive=False, filter=normalized)
                for name in RECIPE_FILES:
                    archive.add(RECIPE_DIR / name, arcname="thoughtdag-layer/" + name, recursive=False, filter=normalized)
                add_bytes(archive, "PROVENANCE.json", (json.dumps(provenance, indent=2, sort_keys=True) + "\n").encode())
                add_bytes(archive, "REBUILD.txt", (
                    "The sdkjs directory already contains the applied source patch.\n"
                    "Its LICENSE and all tracked upstream source files are included.\n"
                    "Rebuild the two Word bundles with Python 3.11 or newer:\n\n"
                    "  cd sdkjs\n"
                    "  PRODUCT_VERSION=10.0.0 BUILD_NUMBER=169 COMPANY_NAME=onlyoffice \\\n"
                    "    APP_COPYRIGHT='Copyright (C) Ascensio System SIA 2009-2026. All rights reserved' \\\n"
                    "    PUBLISHER_URL=https://www.onlyoffice.com/ python3 build/build.py --product word\n\n"
                    "Output: deploy/sdkjs/word/sdk-all-min.js and sdk-all.js.\n"
                    "The official build concatenates sources; it does not minify them.\n"
                    "thoughtdag-layer contains the patch, Dockerfile and build recipe.\n"
                    "The Docker build fetches and verifies the original pinned commit,\n"
                    "applies that patch once, then rebuilds and recompresses both files.\n"
                    "The unchanged Document Server base image is identified in PROVENANCE.json.\n"
                ).encode())


def build_word(checkout):
    run(
        [sys.executable, "build/build.py", "--product", "word"],
        cwd=checkout, env={**os.environ, **VERSION_ENV},
    )
    directory = checkout / "deploy" / "sdkjs" / "word"
    for name in BUNDLES:
        if not (directory / name).is_file() or (directory / name).stat().st_size == 0:
            raise RuntimeError("Upstream build did not produce " + name)
    return directory


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--work-dir", type=Path, required=True)
    parser.add_argument("--output-dir", type=Path, required=True)
    args = parser.parse_args()
    checkout = args.work_dir.resolve()
    output = args.output_dir.resolve()
    if not PATCH.is_file():
        raise RuntimeError("Missing the reviewed source patch: " + str(PATCH))
    # Refuse to clean or reuse a caller's checkout or previous output.
    checkout.mkdir(parents=True, exist_ok=False)
    output.mkdir(parents=True, exist_ok=False)

    run(["git", "init", "--quiet"], cwd=checkout)
    run(["git", "remote", "add", "origin", UPSTREAM_URL], cwd=checkout)
    run(["git", "fetch", "--depth", "1", "origin", UPSTREAM_COMMIT], cwd=checkout)
    run(["git", "checkout", "--quiet", "--detach", "FETCH_HEAD"], cwd=checkout)
    revision = run(["git", "rev-parse", "HEAD"], cwd=checkout, capture=True).decode().strip()
    if revision != UPSTREAM_COMMIT:
        raise RuntimeError("Fetched SDK revision does not match the pinned commit")

    baseline = build_word(checkout)
    baseline_hashes = {name: digest(baseline / name) for name in BUNDLES}
    run(["git", "apply", "--check", "--index", str(PATCH)], cwd=checkout)
    run(["git", "apply", "--index", str(PATCH)], cwd=checkout)
    changed = run(["git", "diff", "--cached", "--name-only", "-z"], cwd=checkout, capture=True)
    changed = [name.decode() for name in changed.split(b"\0") if name]
    if not changed:
        raise RuntimeError("The patch must change upstream source files")
    tree = run(["git", "write-tree"], cwd=checkout, capture=True).decode().strip()

    built = build_word(checkout)
    destination = output / "word"
    destination.mkdir()
    artifacts = {}
    for name in BUNDLES:
        target = destination / name
        shutil.copyfile(built / name, target)
        gzip_file(target, destination / (name + ".gz"))
        artifacts[name] = {"sha256": digest(target), "bytes": target.stat().st_size}
        artifacts[name + ".gz"] = {"sha256": digest(destination / (name + ".gz"))}
    if all(artifacts[name]["sha256"] == baseline_hashes[name] for name in BUNDLES):
        raise RuntimeError("The source patch did not change either generated Word bundle")

    provenance = {
        "schemaVersion": 1,
        "modification": "ThoughtDAG math autocorrection at the document caret",
        "upstream": {"repository": UPSTREAM_URL, "tag": UPSTREAM_TAG, "commit": UPSTREAM_COMMIT},
        "baseImage": BASE_IMAGE,
        "patchedTree": tree,
        "patch": {"path": "patches/math-autocorrect-cursor.patch", "sha256": digest(PATCH), "files": changed},
        "build": {
            "command": "python3 build/build.py --product word",
            "environment": VERSION_ENV,
            "python": sys.version.split()[0],
            "git": run(["git", "--version"], capture=True).decode().strip(),
            "recipeSha256": {name: digest(RECIPE_DIR / name) for name in RECIPE_FILES},
        },
        "unpatchedBundleSha256": baseline_hashes,
        "artifacts": artifacts,
    }
    tracked = run(["git", "ls-files", "-z"], cwd=checkout, capture=True)
    tracked = [name.decode() for name in tracked.split(b"\0") if name]
    archive = destination / "thoughtdag-sdkjs-source.tar.gz"
    source_archive(archive, checkout, tracked, provenance)
    provenance["correspondingSource"] = {"file": archive.name, "sha256": digest(archive), "bytes": archive.stat().st_size}
    shutil.copyfile(checkout / "LICENSE", destination / "thoughtdag-sdkjs-LICENSE.txt")
    write_json(destination / "thoughtdag-sdkjs-provenance.json", provenance)
    print(json.dumps({"upstream": revision, "patchedTree": tree, "artifacts": artifacts, "source": provenance["correspondingSource"]}, indent=2))


if __name__ == "__main__":
    main()
