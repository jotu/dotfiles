"""Exercise the offline entry point with tiny synthetic task inventories."""

import importlib.util
import io
import json
import os
from pathlib import Path
import shlex
import subprocess
import sys
import tempfile
import unittest
from unittest import mock
from contextlib import redirect_stderr

SPEC = importlib.util.spec_from_file_location("offline_suite", Path(__file__).with_name("run-offline-suite.py"))
suite = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(suite)


def command(code):
    return shlex.join([sys.executable, "-B", "-I", "-S", "-c", code])


class OfflineSuiteTests(unittest.TestCase):
    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory()
        self.addCleanup(self.temporary.cleanup)
        self.root = Path(self.temporary.name)
        self.output = io.StringIO()
        self.hooks = mock.patch.object(suite, "hook_status", return_value="missing")
        self.hooks.start()
        self.addCleanup(self.hooks.stop)

    def inventory(self, runs, depends=None, extra=""):
        names = list(runs) if depends is None else depends
        text = "[tasks.test]\ndepends = " + json.dumps(names) + "\n"
        for name, run in runs.items():
            text += "\n[tasks." + json.dumps(name) + "]\nrun = " + json.dumps(run) + "\n"
        (self.root / "mise.toml").write_text(text + extra)

    def run_suite(self, **kwargs):
        return suite.run_suite(self.root, stream=self.output, **kwargs)

    def fake_sdk(self):
        sdk = self.root / "sdk"
        (sdk / "dist").mkdir(parents=True)
        (sdk / "examples/extensions/subagent").mkdir(parents=True)
        (sdk / "package.json").write_text(json.dumps({"name": "@earendil-works/pi-coding-agent", "version": "1.2.3"}))
        (sdk / "dist/cli.js").write_text("throw new Error('SDK must not run during validation');")
        return sdk

    def test_inventory_order_and_array_commands_come_from_mise(self):
        calls = self.root / "calls"
        emit = lambda value: command(f"from pathlib import Path; p=Path({str(calls)!r}); p.open('a').write({value!r})")
        self.inventory({"second": emit("c"), "first": [emit("a"), emit("b")]}, ["first", "second"])
        self.assertEqual(self.run_suite(), 0)
        self.assertEqual(calls.read_text(), "abc")
        self.assertIn("2 task groups passed", self.output.getvalue())
        self.assertIn("pre-push hook: missing", self.output.getvalue())

    def test_task_environment_is_private_and_drops_inherited_credentials_and_hooks(self):
        result = self.root / "environment.json"
        keys = ["HOME", "TMPDIR", "CI", "USER", "GIT_CEILING_DIRECTORIES", "HF_TOKEN", "NODE_OPTIONS", "BASH_ENV", "XDG_CONFIG_HOME", "MISE_AUTO_INSTALL", "MISE_NO_AUTO_INSTALL", "MISE_OFFLINE", "PI_SUBAGENT_TEST_SDK"]
        self.inventory({"env": command(f"import json,os; from pathlib import Path; Path({str(result)!r}).write_text(json.dumps({{k:os.environ.get(k) for k in {keys!r}}}))")})
        with mock.patch.dict(os.environ, {"HF_TOKEN": "fixture", "NODE_OPTIONS": "fixture", "BASH_ENV": "fixture", "XDG_CONFIG_HOME": "fixture", "PI_SUBAGENT_TEST_SDK": "fixture"}):
            self.assertEqual(self.run_suite(), 0)
        env = json.loads(result.read_text())
        self.assertEqual(env["CI"], "1")
        self.assertEqual(env["USER"], "fixture")
        self.assertEqual(env["MISE_AUTO_INSTALL"], "0")
        self.assertEqual(env["MISE_NO_AUTO_INSTALL"], "1")
        self.assertEqual(env["MISE_OFFLINE"], "1")
        for key in ["HF_TOKEN", "NODE_OPTIONS", "BASH_ENV", "XDG_CONFIG_HOME", "PI_SUBAGENT_TEST_SDK"]:
            self.assertIsNone(env[key], key)
        self.assertNotEqual(env["HOME"], os.environ.get("HOME"))
        self.assertFalse(Path(env["HOME"]).exists(), "temporary state must disappear after success")
        self.assertEqual(Path(env["TMPDIR"]).parent, Path(env["GIT_CEILING_DIRECTORIES"]))

    def test_sdk_requires_explicit_opt_in_and_reports_its_version(self):
        result = self.root / "sdk-path"
        self.inventory({"sdk": command(f"import os; from pathlib import Path; Path({str(result)!r}).write_text(os.environ.get('PI_SUBAGENT_TEST_SDK',''))")})
        sdk = self.fake_sdk()
        self.assertEqual(self.run_suite(sdk=sdk), 0)
        self.assertEqual(result.read_text(), str(sdk.resolve()))
        self.assertIn("SDK: 1.2.3", self.output.getvalue())

    def test_invalid_sdk_stops_before_tasks(self):
        marker = self.root / "executed"
        self.inventory({"marker": command(f"from pathlib import Path; Path({str(marker)!r}).touch()")})
        with self.assertRaises((ValueError, OSError)):
            self.run_suite(sdk=self.root / "absent-sdk")
        self.assertFalse(marker.exists())

    def test_wrong_package_name_is_not_an_sdk(self):
        sdk = self.fake_sdk()
        (sdk / "package.json").write_text('{"name":"other","version":"1.2.3"}')
        self.inventory({"noop": "true"})
        with self.assertRaisesRegex(ValueError, "SDK"):
            self.run_suite(sdk=sdk)

    def test_skip_counts_are_visible_without_dumping_success_output(self):
        self.inventory({"skip": command("print('fixture output'); print('# skipped 2')")})
        log = io.StringIO()
        self.assertEqual(self.run_suite(log=log), 0)
        self.assertIn("2 skipped", self.output.getvalue())
        self.assertIn("SDK: not requested", self.output.getvalue())
        self.assertNotIn("fixture output", self.output.getvalue())
        self.assertIn("fixture output", log.getvalue())

    def test_shell_skip_notices_are_visible_and_counted(self):
        notices = ["SKIP: zsh is unavailable", "NOTICE: zsh not found; skipping zsh -n validation of rendered shell files."]
        self.inventory({"skip": command(f"print({chr(10).join(notices)!r})")})
        self.assertEqual(self.run_suite(), 0)
        for notice in notices:
            self.assertIn(notice, self.output.getvalue())
        self.assertIn("2 skipped", self.output.getvalue())

    def test_failure_preserves_exit_code_prints_output_and_stops_the_suite(self):
        marker = self.root / "unexpected"
        self.inventory({"bad": command("print('fixture cause'); raise SystemExit(7)"), "later": command(f"from pathlib import Path; Path({str(marker)!r}).touch()")})
        self.assertEqual(self.run_suite(), 7)
        self.assertFalse(marker.exists())
        self.assertIn("fixture cause", self.output.getvalue())
        self.assertNotIn("task groups passed", self.output.getvalue())

    def test_failure_removes_private_home(self):
        result = self.root / "home-path"
        self.inventory({"fail": command(f"import os; from pathlib import Path; Path({str(result)!r}).write_text(os.environ['HOME']); raise SystemExit(1)")})
        self.assertEqual(self.run_suite(), 1)
        self.assertFalse(Path(result.read_text()).exists())

    def test_git_discovery_cannot_escape_nested_temporary_state(self):
        subprocess.run(["git", "init", "-q", str(self.root)], check=True)
        result = self.root / "git-results.json"
        code = f"""import json,os,subprocess
from pathlib import Path
root=Path(os.environ['TMPDIR'])
outside=subprocess.run(['git','rev-parse','--is-inside-work-tree'],cwd=root,capture_output=True)
inside=root/'own'; inside.mkdir()
subprocess.run(['git','init','-q',str(inside)],check=True)
owned=subprocess.run(['git','rev-parse','--is-inside-work-tree'],cwd=inside,capture_output=True)
Path({str(result)!r}).write_text(json.dumps([outside.returncode,owned.returncode]))
"""
        self.inventory({"git": command(code)})
        with mock.patch.object(suite.tempfile, "tempdir", str(self.root)):
            self.assertEqual(self.run_suite(), 0)
        outside, owned = json.loads(result.read_text())
        self.assertNotEqual(outside, 0)
        self.assertEqual(owned, 0)

    def test_missing_duplicate_or_empty_dependencies_fail_before_execution(self):
        for dependencies in [["missing"], ["noop", "noop"], []]:
            with self.subTest(dependencies=dependencies):
                self.inventory({"noop": "true"}, dependencies)
                with self.assertRaises(ValueError):
                    self.run_suite()

    def test_unsupported_mise_execution_features_fail_instead_of_being_ignored(self):
        for extra in ['\nenv = { TEST = "fixture" }\n', '\ndepends = ["other"]\n']:
            with self.subTest(extra=extra):
                self.inventory({"noop": "true"}, extra=extra)
                with self.assertRaisesRegex(ValueError, "unsupported"):
                    self.run_suite()
        self.inventory({"noop": "true"}, extra='\n[env]\nTEST = "fixture"\n')
        with self.assertRaisesRegex(ValueError, "unsupported"):
            self.run_suite()

    def test_invalid_or_templated_commands_are_rejected(self):
        for run in [[], "", ["true", 1], "{{exec(command='fixture')}}"]:
            with self.subTest(run=run):
                self.inventory({"noop": run})
                with self.assertRaises(ValueError):
                    self.run_suite()

    def test_hook_status_honors_repository_hook_paths_without_running_hooks(self):
        self.hooks.stop()
        subprocess.run(["git", "init", "-q", str(self.root)], check=True)
        hooks = self.root / "custom-hooks"
        hooks.mkdir()
        subprocess.run(["git", "-C", str(self.root), "config", "core.hooksPath", str(hooks)], check=True)
        marker = self.root / "hook-ran"
        hook = hooks / "pre-push"
        hook.write_text(f"#!/bin/sh\ntouch {shlex.quote(str(marker))}\n")
        self.assertEqual(suite.hook_status(self.root), "missing or not executable")
        hook.chmod(0o700)
        self.assertEqual(suite.hook_status(self.root), "executable")
        self.assertFalse(marker.exists())

    def test_cli_refuses_to_overwrite_an_existing_log(self):
        log = self.root / "existing.log"
        log.write_text("keep")
        with redirect_stderr(io.StringIO()):
            self.assertNotEqual(suite.main(["--log", str(log)]), 0)
        self.assertEqual(log.read_text(), "keep")


if __name__ == "__main__":
    unittest.main()
