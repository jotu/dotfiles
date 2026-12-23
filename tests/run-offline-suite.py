"""Run the repository's declared offline tasks without entering Mise.

Uses installed PATH binaries and an isolated child environment, not an OS sandbox.
Only --sdk opts into installed-SDK compatibility checks; no package is installed.
"""

import argparse
from contextlib import ExitStack
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import tempfile
import tomllib


def load_commands(root):
    """Support the current simple inventory; reject execution features we cannot honor."""
    config = tomllib.loads((root / "mise.toml").read_text())
    if set(config) - {"tools", "tasks"}:
        raise ValueError("unsupported Mise configuration outside tools/tasks")
    tasks = config.get("tasks", {})
    suite = tasks.get("test", {})
    if set(suite) - {"description", "depends"}:
        raise ValueError("unsupported fields in tasks.test")
    names = suite.get("depends")
    if not isinstance(names, list) or not names or not all(isinstance(name, str) for name in names):
        raise ValueError("tasks.test.depends must contain task names")
    if len(set(names)) != len(names):
        raise ValueError("tasks.test.depends contains duplicate task names")
    result = []
    for name in names:
        task = tasks.get(name)
        if not isinstance(task, dict):
            raise ValueError(f"missing task: {name}")
        if set(task) - {"description", "run"}:
            raise ValueError(f"unsupported execution fields in {name}")
        commands = task.get("run")
        if isinstance(commands, str):
            commands = [commands]
        if not isinstance(commands, list) or not commands or not all(
            isinstance(command, str) and command.strip() and "{{" not in command for command in commands
        ):
            raise ValueError(f"{name} requires nonempty, untemplated run commands")
        result.append((name, commands))
    return result


def reviewed_sdk(directory):
    directory = Path(directory).resolve(strict=True)
    metadata = json.loads((directory / "package.json").read_text())
    if metadata.get("name") != "@earendil-works/pi-coding-agent" or not isinstance(metadata.get("version"), str):
        raise ValueError("expected a reviewed Pi SDK package")
    if not (directory / "dist/cli.js").is_file() or not (directory / "examples/extensions/subagent").is_dir():
        raise ValueError("reviewed SDK lacks its CLI or bundled subagent source")
    return directory, metadata["version"]


def hook_status(root):
    """Read normal Git configuration to locate the hook; never execute it."""
    env = {key: os.environ[key] for key in ("PATH", "HOME", "XDG_CONFIG_HOME") if key in os.environ}
    try:
        result = subprocess.run(["git", "rev-parse", "--git-path", "hooks/pre-push"], cwd=root,
                                env=env, text=True, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL)
        if result.returncode:
            return "unknown (not a Git checkout)"
        hook = root / result.stdout.strip()
        return "executable" if hook.is_file() and os.access(hook, os.X_OK) else "missing or not executable"
    except OSError:
        return "unknown (Git unavailable)"


def run_suite(root, sdk=None, log=None, stream=None):
    root = Path(root).resolve()
    commands = load_commands(root)
    sdk, version = reviewed_sdk(sdk) if sdk is not None else (None, None)
    stream = sys.stdout if stream is None else stream

    def report(message):
        print(message, file=stream, flush=True)
        if log is not None:
            print(message, file=log, flush=True)

    report("Uses installed PATH tools; does not activate or install pinned versions.")
    report(f"pre-push hook: {hook_status(root)} (not run or installed by this command)")
    report(f"SDK: {version}" if sdk else "SDK: not requested; SDK-dependent checks may skip (opt in with --sdk).")
    skipped = 0
    with tempfile.TemporaryDirectory(prefix="chezmoi-offline-") as temporary:
        state = Path(temporary).resolve()
        home, tmp = state / "home", state / "tmp"
        home.mkdir(mode=0o700)
        tmp.mkdir(mode=0o700)
        env = {
            "HOME": str(home), "TMPDIR": str(tmp), "PATH": os.environ.get("PATH", os.defpath),
            "CI": "1", "USER": "fixture", "LOGNAME": "fixture", "LC_ALL": "C",
            "PYTHONDONTWRITEBYTECODE": "1", "PYTHONNOUSERSITE": "1", "GIT_CONFIG_NOSYSTEM": "1",
            "GIT_CEILING_DIRECTORIES": str(state), "MISE_OFFLINE": "1",
            "MISE_AUTO_INSTALL": "0", "MISE_NO_AUTO_INSTALL": "1",
        }
        if sdk:
            env["PI_SUBAGENT_TEST_SDK"] = str(sdk)
        for name, entries in commands:
            report(f"[run] {name}")
            group_skips = 0
            for entry in entries:
                if log is not None:
                    print(f"$ {entry}", file=log, flush=True)
                result = subprocess.run(["/bin/bash", "--noprofile", "--norc", "-c", entry], cwd=root,
                                        env=env, text=True, errors="replace", stdout=subprocess.PIPE,
                                        stderr=subprocess.STDOUT)
                if log is not None:
                    log.write(result.stdout)
                    log.flush()
                if result.returncode:
                    print(result.stdout, file=stream, end="", flush=True)
                    report(f"[fail] {name}: exit {result.returncode}")
                    return result.returncode if result.returncode > 0 else 128 - result.returncode
                group_skips += sum(int(count) for count in re.findall(r"^# skipped (\d+)\s*$", result.stdout, re.M))
                notices = re.findall(r"^(?:SKIP:.*|NOTICE:.*\bskipping\b.*)$", result.stdout, re.M | re.I)
                for notice in notices:
                    report(f"[skip] {name}: {notice}")
                group_skips += len(notices)
            skipped += group_skips
            report(f"[pass] {name}" + (f" ({group_skips} skipped)" if group_skips else ""))
    report(f"All {len(commands)} task groups passed; {skipped} skipped checks reported.")
    return 0


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--sdk", type=Path, help="explicitly reviewed installed Pi package; never downloaded")
    parser.add_argument("--log", type=Path, help="new file for complete output; existing files stay untouched")
    args = parser.parse_args(argv)
    try:
        with ExitStack() as stack:
            log = None
            if args.log is not None:
                fd = os.open(args.log, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
                log = stack.enter_context(os.fdopen(fd, "w"))
            return run_suite(Path(__file__).resolve().parent.parent, sdk=args.sdk, log=log)
    except (OSError, ValueError) as error:
        print(f"ERROR: {error}", file=sys.stderr)
        return 2


if __name__ == "__main__":
    raise SystemExit(main())
