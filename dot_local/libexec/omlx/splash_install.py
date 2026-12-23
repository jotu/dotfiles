"""Install a reviewed Splash archive without executing its installer or launcher."""

import argparse
import ctypes
import hashlib
import json
import os
from pathlib import Path, PurePosixPath
import platform
import re
import shlex
import shutil
import subprocess
import sys
import tarfile
import tempfile
import urllib.request


def validate_pin(pin):
    if not isinstance(pin, dict) or not re.fullmatch(r"\d+\.\d+\.\d+(?:-m1)?", str(pin.get("version", ""))):
        raise ValueError("Invalid Splash version pin")
    work = pin["version"].endswith("-m1")
    if pin.get("repository") != ("paperniuk/splash" if work else "incoai/splash") or pin.get("bounded_prefill") is not work:
        raise ValueError("Splash source or prefill policy does not match the profile")
    if pin.get("archive") != f"splash-{pin['version']}-arm64-macos26.tar.gz":
        raise ValueError("Unexpected Splash archive name")
    for key, length in (("commit", 40), ("sha256", 64)):
        if not re.fullmatch(rf"[0-9a-f]{{{length}}}", str(pin.get(key, ""))):
            raise ValueError(f"Invalid Splash {key} pin")


def check_platform(pin):
    if platform.system() != "Darwin" or platform.machine() != "arm64":
        raise ValueError("Splash requires Apple Silicon macOS")
    version = tuple(int(part) for part in platform.mac_ver()[0].split(".")[:2])
    if version < (26, 4):
        raise ValueError("Splash requires macOS 26.4 or newer")
    if not pin["bounded_prefill"]:
        brand = subprocess.check_output(
            ["/usr/sbin/sysctl", "-n", "machdep.cpu.brand_string"], text=True
        ).strip()
        if not brand.startswith("Apple M") or brand.split()[1] in ("M1", "M2"):
            raise ValueError("Official Splash requires M3 or newer; use the work M1 pin on M1/M2")


def download(url, destination):
    # Public release assets need neither inherited proxy credentials nor tokens.
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
    with opener.open(url, timeout=60) as response, destination.open("wb") as output:
        shutil.copyfileobj(response, output)


def digest(file):
    with file.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def wrapper(pin):
    prefill = ""
    if pin["bounded_prefill"]:
        prefill = """if [ "${1:-}" = serve ]; then
  shift
  set -- serve "$@" --offline --language-only --max-context 8192 --max-concurrent-requests 1 --queue-size 1 --prefill-mode bounded --prefill-bound-ms 2000 --prefill-bound-scope command
fi
"""
    return """#!/bin/sh
set -eu
runtime=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
export PYTHONDONTWRITEBYTECODE=1 PYTHONNOUSERSITE=1
""" + prefill + 'exec "$runtime/python/bin/python3" -s -u "$runtime/install/launcher.py" "$@"\n'


def verify_runtime(directory, pin):
    release = json.loads((directory / "release.json").read_text())
    if release.get("version") != pin["version"] or release.get("commit") != pin["commit"] or release.get("clean") is not True:
        raise ValueError("Splash release metadata does not match the reviewed pin")
    for name in ("python/bin/python3", "install/launcher.py", "engine/splash"):
        if not (directory / name).is_file():
            raise ValueError(f"Splash archive is missing {name}")
    if not os.access(directory / "python/bin/python3", os.X_OK):
        raise ValueError("Bundled Splash interpreter is not executable")


def extract(archive, staging, root):
    with tarfile.open(archive, "r:gz") as bundle:
        members = bundle.getmembers()
        for member in members:
            path = PurePosixPath(member.name)
            if path.is_absolute() or ".." in path.parts or not path.parts or path.parts[0] != root:
                raise ValueError("Splash archive has an unexpected path")
            if not (member.isfile() or member.isdir() or member.issym() or member.islnk()):
                raise ValueError("Splash archive has a special file")
            if (member.issym() or member.islnk()) and PurePosixPath(member.linkname).is_absolute():
                raise ValueError("Splash archive has an absolute link")
        runtime_root = (staging / root).resolve()

        def confined(member, destination):
            member = tarfile.data_filter(member, destination)
            path = Path(destination, member.name)
            paths = [path]
            if member.issym():
                paths.append(path.parent / member.linkname)
            elif member.islnk():
                paths.append(Path(destination, member.linkname))
            if any(not entry.resolve().is_relative_to(runtime_root) for entry in paths):
                raise ValueError("Splash archive path or link points outside its runtime")
            return member

        # Check again as links appear, including forward references and chains.
        bundle.extractall(staging, members=members, filter=confined)
        # Later entries can change the resolution of an earlier forward link.
        for path in runtime_root.rglob("*"):
            if path.is_symlink() and not path.resolve().is_relative_to(runtime_root):
                raise ValueError("Splash archive link points outside its runtime")


def promote(source, destination):
    """Atomically refuse an existing destination, including an empty directory."""
    libc = ctypes.CDLL(None, use_errno=True)
    if sys.platform == "darwin":
        rename = libc.renamex_np
        rename.argtypes = [ctypes.c_char_p, ctypes.c_char_p, ctypes.c_uint]
        args = (os.fsencode(source), os.fsencode(destination), 0x4)  # RENAME_EXCL
    elif sys.platform.startswith("linux") and hasattr(libc, "renameat2"):
        rename = libc.renameat2
        rename.argtypes = [ctypes.c_int, ctypes.c_char_p, ctypes.c_int, ctypes.c_char_p, ctypes.c_uint]
        args = (-100, os.fsencode(source), -100, os.fsencode(destination), 1)  # AT_FDCWD, RENAME_NOREPLACE
    else:
        raise OSError("Atomic no-replace promotion is unavailable on this platform")
    rename.restype = ctypes.c_int
    if rename(*args) != 0:
        error = ctypes.get_errno()
        raise OSError(error, os.strerror(error), str(destination))


def install(pin, runtimes, fetch=download):
    """Leave existing installations untouched; promote only a verified fresh tree."""
    validate_pin(pin)
    root = pin["archive"].removesuffix(".tar.gz")
    destination = runtimes / root
    receipt = {key: pin[key] for key in ("version", "repository", "commit", "archive", "sha256", "bounded_prefill")}
    runtimes.mkdir(parents=True, exist_ok=True)
    lock = runtimes / f".{root}.install-lock"
    try:
        lock.mkdir()
    except FileExistsError:
        raise ValueError(f"Another installation may be running; inspect {lock} before retrying") from None
    try:
        if destination.exists() or destination.is_symlink():
            try:
                verify_runtime(destination, pin)
                if json.loads((destination / "omlx-install.json").read_text()) != receipt or (destination / "omlx-splash").read_text() != wrapper(pin):
                    raise ValueError()
            except (OSError, ValueError):
                raise ValueError(f"Existing runtime is unrecognized or modified; leave it untouched: {destination}") from None
            return destination / "omlx-splash"
        with tempfile.TemporaryDirectory(prefix=f".{root}.", dir=runtimes) as temporary:
            staging = Path(temporary)
            archive = staging / "runtime.tar.gz"
            url = f"https://github.com/{pin['repository']}/releases/download/{pin['version']}/{pin['archive']}"
            fetch(url, archive)
            if digest(archive) != pin["sha256"]:
                raise ValueError("Splash archive SHA-256 mismatch; nothing installed")
            extract(archive, staging, root)
            runtime = staging / root
            verify_runtime(runtime, pin)
            for name in ("omlx-install.json", "omlx-splash"):
                if (runtime / name).exists() or (runtime / name).is_symlink():
                    raise ValueError(f"Archive unexpectedly contains reserved file {name}")
            (runtime / "omlx-install.json").write_text(json.dumps(receipt, indent=2) + "\n")
            launcher = runtime / "omlx-splash"
            launcher.write_text(wrapper(pin))
            launcher.chmod(0o700)
            # An unrelated writer can appear despite our cooperative installation lock.
            promote(runtime, destination)
        return destination / "omlx-splash"
    finally:
        lock.rmdir()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("pin", type=Path, help="Rendered, reviewed runtime pin JSON")
    args = parser.parse_args()
    if sys.version_info < (3, 12):
        parser.error("Python 3.12 or newer is required for safe tar extraction")
    try:
        pin = json.loads(args.pin.read_text())
        validate_pin(pin)
        check_platform(pin)
        launcher = install(pin, Path.home() / ".local/share/omlx/runtimes")
    except (OSError, ValueError, tarfile.TarError) as error:
        parser.exit(1, f"ERROR: {error}\n")
    print(f"Pinned Splash launcher: {shlex.quote(str(launcher))}")
    print("No installer, launcher, model download, or inference was run.")


if __name__ == "__main__":
    main()
