#!/usr/bin/env python3
"""Offline installer checks: synthetic archives only, no installed runtime execution."""

import copy
import importlib.util
import io
import json
from pathlib import Path
import shutil
import subprocess
import tarfile
import tempfile
import tomllib
import unittest
from unittest.mock import patch

REPO = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location("splash_install", REPO / "dot_local/libexec/omlx/splash_install.py")
installer = importlib.util.module_from_spec(spec)
spec.loader.exec_module(installer)
PINS = json.loads((REPO / ".chezmoitemplates/omlx-splash.json").read_text())


class InstallerTests(unittest.TestCase):
    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory()
        self.addCleanup(self.temporary.cleanup)
        self.base = Path(self.temporary.name)
        self.pin = copy.deepcopy(PINS["work"])
        self.root = self.pin["archive"].removesuffix(".tar.gz")
        self.archive = self.base / "fixture.tar.gz"
        self.runtimes = self.base / "runtimes"
        self.calls = []

    def archive_with(self, extra=None, release=None, omit=None, extras=()):
        release = release or {"version": self.pin["version"], "commit": self.pin["commit"], "clean": True}
        # The fake interpreter records arguments; it never invokes Python or Splash.
        files = {
            "release.json": json.dumps(release),
            "python/bin/python3": '#!/bin/sh\nprintf "<%s>\\n" "$@"\n',
            "install/launcher.py": "synthetic launcher, never executed\n",
            "engine/splash": "synthetic engine, never executed\n",
        }
        with tarfile.open(self.archive, "w:gz") as bundle:
            for name, content in files.items():
                if name == omit:
                    continue
                info = tarfile.TarInfo(f"{self.root}/{name}")
                encoded = content.encode()
                info.size = len(encoded)
                info.mode = 0o755 if name == "python/bin/python3" else 0o644
                bundle.addfile(info, io.BytesIO(encoded))
            for entry in [*extras, *([extra] if extra else [])]:
                bundle.addfile(*entry)
        self.pin["sha256"] = installer.digest(self.archive)

    def fetch(self, url, destination):
        self.calls.append(url)
        shutil.copyfile(self.archive, destination)

    def install(self):
        return installer.install(self.pin, self.runtimes, self.fetch)

    def assert_rejected(self, message):
        with self.assertRaisesRegex((ValueError, tarfile.TarError), message):
            self.install()
        self.assertFalse((self.runtimes / self.root).exists())
        self.assertEqual(list(self.runtimes.iterdir()), [])

    def test_malformed_pins_fail_before_creating_installation_paths(self):
        for key, value in (("version", "../../outside"), ("repository", "other/source"), ("bounded_prefill", False), ("sha256", "not-a-hash"), ("commit", "main"), ("archive", "other.tar.gz")):
            with self.subTest(key=key):
                pin = copy.deepcopy(self.pin)
                pin[key] = value
                with self.assertRaises(ValueError):
                    installer.install(pin, self.runtimes, self.fetch)
                self.assertFalse(self.runtimes.exists())
                self.assertEqual(self.calls, [])

    def test_exact_pins_and_platform_checks(self):
        self.assertEqual(PINS["work"]["version"], "1.9.1-m1")
        self.assertEqual(PINS["work"]["sha256"], "9d12028bcb455cd5c3fda364be2c904c10576499db23e9bd368026b5da3b1289")
        self.assertEqual(PINS["home"]["version"], "1.9.1")
        self.assertEqual(PINS["home"]["sha256"], "67166819ab453bf2ffa222d77ff50bfbe1e08e7b7c54a100a3606fe1c158df94")
        with patch.object(installer.platform, "system", return_value="Linux"):
            with self.assertRaisesRegex(ValueError, "Apple Silicon"):
                installer.check_platform(self.pin)
        with patch.object(installer.platform, "system", return_value="Darwin"), patch.object(installer.platform, "machine", return_value="arm64"), patch.object(installer.platform, "mac_ver", return_value=("26.3.1", (), "")):
            with self.assertRaisesRegex(ValueError, "26.4"):
                installer.check_platform(self.pin)
        with patch.object(installer.platform, "system", return_value="Darwin"), patch.object(installer.platform, "machine", return_value="arm64"), patch.object(installer.platform, "mac_ver", return_value=("27.3.1", (), "")), patch.object(installer.subprocess, "check_output", return_value="Apple M1 Pro\n"):
            installer.check_platform(self.pin)
            with self.assertRaisesRegex(ValueError, "M3 or newer"):
                installer.check_platform(PINS["home"])

    def test_install_idempotence_and_argument_preservation(self):
        self.archive_with()
        launcher = self.install()
        self.assertEqual(launcher.stat().st_mode & 0o777, 0o700)
        expected = f"https://github.com/{self.pin['repository']}/releases/download/{self.pin['version']}/{self.pin['archive']}"
        self.assertEqual(self.calls, [expected])
        self.assertEqual(self.install(), launcher)
        self.assertEqual(len(self.calls), 1)
        result = subprocess.check_output([launcher, "serve", "--draft-model", "a path with spaces"], text=True)
        args = result.splitlines()
        self.assertEqual(args[:4], ["<-s>", "<-u>", f"<{launcher.parent}/install/launcher.py>", "<serve>"])
        self.assertEqual(args[4:], ["<--draft-model>", "<a path with spaces>", "<--offline>", "<--language-only>", "<--max-context>", "<8192>", "<--max-concurrent-requests>", "<1>", "<--queue-size>", "<1>", "<--prefill-mode>", "<bounded>", "<--prefill-bound-ms>", "<2000>", "<--prefill-bound-scope>", "<command>"])
        version = subprocess.check_output([launcher, "--version"], text=True)
        self.assertNotIn("prefill", version)
        self.assertEqual(version.splitlines()[-1], "<--version>")

    def test_work_policy_follows_conflicting_caller_options(self):
        self.archive_with()
        launcher = self.install()
        result = subprocess.check_output([launcher, "serve", "--max-context", "65536", "--max-concurrent-requests", "4", "--queue-size", "8", "--prefill-bound-ms", "500"], text=True)
        args = result.splitlines()
        for flag, value in (("--max-context", "8192"), ("--max-concurrent-requests", "1"), ("--queue-size", "1"), ("--prefill-bound-ms", "2000")):
            index = max(i for i, arg in enumerate(args) if arg == f"<{flag}>")
            self.assertEqual(args[index + 1], f"<{value}>")
        self.assertIn("<--language-only>", args)

    def test_official_launcher_receives_no_m1_options(self):
        self.pin = copy.deepcopy(PINS["home"])
        self.root = self.pin["archive"].removesuffix(".tar.gz")
        self.archive_with()
        launcher = self.install()
        result = subprocess.check_output([launcher, "serve", "--offline"], text=True)
        self.assertEqual(result.splitlines()[-2:], ["<serve>", "<--offline>"])
        for option in ("prefill", "language-only", "max-context", "max-concurrent-requests", "queue-size"):
            self.assertNotIn(option, result)

    def test_valid_relative_links_are_retained(self):
        link = tarfile.TarInfo(f"{self.root}/interpreter")
        link.type, link.linkname = tarfile.SYMTYPE, "python/bin/python3"
        self.archive_with(extra=(link,))
        launcher = self.install()
        self.assertTrue((launcher.parent / "interpreter").is_symlink())
        self.assertEqual((launcher.parent / "interpreter").resolve(), (launcher.parent / "python/bin/python3").resolve())

    def test_digest_checked_before_extraction(self):
        self.archive_with()
        self.pin["sha256"] = "0" * 64
        with patch.object(installer, "extract", side_effect=AssertionError("must not extract")):
            self.assert_rejected("SHA-256 mismatch")

    def test_metadata_and_required_files(self):
        self.archive_with(release={"version": "wrong", "commit": self.pin["commit"], "clean": True})
        self.assert_rejected("metadata")
        self.archive_with(omit="engine/splash")
        self.assert_rejected("missing engine/splash")

    def test_paths_and_links_cannot_escape_runtime(self):
        for name in ("../escaped", "/absolute", f"{self.root}/../escaped", "other-root/file"):
            with self.subTest(name=name):
                self.archive_with(extra=(tarfile.TarInfo(name), io.BytesIO()))
                self.assert_rejected("unexpected path")
        for kind in (tarfile.SYMTYPE, tarfile.LNKTYPE):
            for target in ("/etc/passwd", "../../escaped", "../runtime.tar.gz"):
                with self.subTest(kind=kind, target=target):
                    link = tarfile.TarInfo(f"{self.root}/link")
                    link.type, link.linkname = kind, target
                    self.archive_with(extra=(link,))
                    self.assert_rejected("link|outside")
        fifo = tarfile.TarInfo(f"{self.root}/pipe")
        fifo.type = tarfile.FIFOTYPE
        self.archive_with(extra=(fifo,))
        self.assert_rejected("special file")

    def test_link_chains_and_forward_references_cannot_escape(self):
        def link(name, target):
            info = tarfile.TarInfo(f"{self.root}/{name}")
            info.type, info.linkname = tarfile.SYMTYPE, target
            return (info,)

        for entries in (
            [link("alias", "."), link("escape", "alias/../runtime.tar.gz")],
            [link("escape", "alias/../runtime.tar.gz"), link("alias", ".")],
            [link("escape", "alias/../runtime.tar.gz"), link("alias", "other"), link("other", ".")],
        ):
            with self.subTest(entries=[entry[0].name for entry in entries]):
                self.archive_with(extras=entries)
                try:
                    launcher = self.install()
                except (ValueError, tarfile.TarError):
                    self.assertEqual(list(self.runtimes.iterdir()), [])
                else:
                    # Newer Python filters can normalize the link into a safe
                    # target; older filters must stop the escaping chain.
                    root = launcher.parent.resolve()
                    for entry in root.rglob("*"):
                        self.assertTrue(entry.resolve().is_relative_to(root))
                    shutil.rmtree(launcher.parent)

    def test_existing_destination_and_lock_never_overwritten(self):
        destination = self.runtimes / self.root
        destination.mkdir(parents=True)
        keep = destination / "keep"
        keep.write_text("unrelated")
        with self.assertRaisesRegex(ValueError, "leave it untouched"):
            self.install()
        self.assertEqual(keep.read_text(), "unrelated")
        self.assertEqual(self.calls, [])
        lock = self.runtimes / f".{self.root}.install-lock"
        lock.mkdir()
        with self.assertRaisesRegex(ValueError, "Another installation"):
            self.install()
        self.assertTrue(lock.is_dir())

    def test_destination_created_during_promotion_is_not_replaced(self):
        self.archive_with()
        original_promote = installer.promote
        destination = self.runtimes / self.root
        inode = None

        def competing_writer(source, target):
            nonlocal inode
            target.mkdir()
            inode = target.stat().st_ino
            original_promote(source, target)

        with patch.object(installer, "promote", side_effect=competing_writer):
            with self.assertRaises(FileExistsError):
                self.install()
        self.assertEqual(destination.stat().st_ino, inode)
        self.assertEqual(list(destination.iterdir()), [])
        self.assertEqual(list(self.runtimes.iterdir()), [destination])

    def test_modified_managed_wrapper_not_replaced(self):
        self.archive_with()
        launcher = self.install()
        launcher.write_text("local edits\n")
        with self.assertRaisesRegex(ValueError, "modified"):
            self.install()
        self.assertEqual(launcher.read_text(), "local edits\n")
        self.assertEqual(len(self.calls), 1)

    def test_network_failure_leaves_no_promoted_runtime(self):
        def fail(url, destination):
            destination.write_text("partial")
            raise OSError("synthetic network failure")
        with self.assertRaisesRegex(OSError, "synthetic network failure"):
            installer.install(self.pin, self.runtimes, fail)
        self.assertEqual(list(self.runtimes.iterdir()), [])


class ProfileRenderingTests(unittest.TestCase):
    def test_rendered_profile_and_task(self):
        for profile in ("work", "home"):
            with self.subTest(profile=profile):
                data = json.loads((REPO / "tests/fixtures/chezmoi-data.json").read_text())
                data["chezmoi"] = {"os": "darwin", "arch": "arm64", "sourceDir": str(REPO)}
                data["work"]["enable"] = profile == "work"

                def render(file):
                    return subprocess.check_output([
                        "chezmoi", "--config", "/dev/null", "--config-format", "toml", "execute-template",
                        "--source", str(REPO), "--override-data", json.dumps(data), "--file", str(REPO / file),
                    ], text=True)

                self.assertEqual(json.loads(render("dot_local/share/omlx/private_splash-pin.json.tmpl")), PINS[profile])
                tasks = tomllib.loads(render("dot_config/mise/conf.d/00-tasks-omlx.toml.tmpl"))["tasks"]
                task = tasks["omlx:splash:install"]["run"]
                self.assertIn('python3 -I -S "$HOME/.local/libexec/omlx/splash_install.py" "$HOME/.local/share/omlx/splash-pin.json"', task)
                self.assertNotIn("latest", task)
                self.assertNotIn("splash:install", tasks["omlx:start"]["run"])
                self.assertNotIn("splash:install", tasks["omlx:model:install"]["run"])
                self.assertNotIn("omlx:splash:install", tasks["omlx:start"].get("depends", []))


if __name__ == "__main__":
    unittest.main()
