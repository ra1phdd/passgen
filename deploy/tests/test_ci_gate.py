"""Exercise the shared Make gate offline at its subprocess boundaries."""

import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import unittest


ROOT = Path(__file__).resolve().parents[2]
REVISION = "a" * 40

# Stub tools, not Make: exercise its real target ordering and error propagation.
TOOL = """
import json, os, sys
from pathlib import Path

name = Path(sys.argv[0]).name
args = sys.argv[1:]
with open(os.environ['TRACE'], 'a', encoding='utf-8') as trace:
    print(json.dumps([name, *args]), file=trace)
if [name, *args] == json.loads(os.environ['FAIL']):
    sys.exit(1)
if (name, args) == ('go', ['env', 'GOVERSION']):
    print(os.environ['TEST_GO_VERSION'])
elif (name, args) == ('node', ['--version']):
    print('v' + os.environ['TEST_NODE_VERSION'])
elif (name, args) == ('golangci-lint', ['version', '--short']):
    print(os.environ['TEST_LINT_VERSION'].removeprefix('v'))
elif name == 'git' and args[0] == 'status':
    print(os.environ['TEST_STATUS'], end='')
elif name == 'git' and args == ['rev-parse', '--verify', 'HEAD']:
    print(os.environ['TEST_REVISION'])
"""


class CIGateTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        for name in ("Makefile", "go.mod"):
            shutil.copyfile(ROOT / name, self.root / name)
        (self.root / "web").mkdir()
        bin_dir = self.root / "bin"
        bin_dir.mkdir()
        for name in ("git", "go", "node", "npm", "golangci-lint", "python3"):
            tool = bin_dir / name
            tool.write_text(f"#!{sys.executable}\n{TOOL}", encoding="utf-8")
            tool.chmod(0o755)
        self.trace = self.root / "trace.jsonl"
        self.trace.touch()
        self.env = {key: value for key, value in os.environ.items() if key not in {
            "MAKEFLAGS", "MFLAGS", "MAKELEVEL", "MAKEOVERRIDES", "GNUMAKEFLAGS",
            "MAKEFILES", "EVIDENCE_CONTEXT", "EVIDENCE_DIR", "EVIDENCE_PLATFORM",
        }}
        self.env.update(PATH=f"{bin_dir}{os.pathsep}{os.environ['PATH']}",
                        TRACE=str(self.trace), FAIL="[]", TEST_STATUS="", TEST_REVISION=REVISION,
                        EVIDENCE_DIR=str(self.root / "evidence with spaces"))

    def command(self, *args):
        return subprocess.run(["make", "--no-print-directory", *args], cwd=self.root, env=self.env,
                              capture_output=True, text=True, timeout=30)

    def invocations(self):
        return [json.loads(line) for line in self.trace.read_text(encoding="utf-8").splitlines()] if self.trace.exists() else []

    def load_pinned_versions(self):
        result = self.command("-s", "ci-tool-versions")
        self.assertEqual(result.returncode, 0, result.stderr)
        pins = dict(line.split("=", 1) for line in result.stdout.splitlines())
        go = next(line.split()[1] for line in (self.root / "go.mod").read_text().splitlines()
                  if line.startswith("go "))
        self.env.update(TEST_GO_VERSION=f"go{go}", TEST_NODE_VERSION=pins["node"],
                        TEST_LINT_VERSION=pins["golangci-lint"])

    def expected_smoke(self, mount, prefix, *extra):
        return ["python3", "-B", "deploy/tools/image_evidence.py", "build",
                str(Path(self.env["EVIDENCE_DIR"]) / mount), "--platform", "linux/amd64",
                "--prefix", prefix, *extra]

    def test_check_runs_code_and_both_image_mounts(self):
        self.load_pinned_versions()
        result = self.command("check")
        self.assertEqual(result.returncode, 0, result.stderr)
        commands = self.invocations()
        self.assertEqual(commands[-2:], [self.expected_smoke("root", "", "--revision", REVISION),
                                         self.expected_smoke("subpath", "/passgen", "--revision", REVISION)])
        for command in (["golangci-lint", "config", "verify"], ["golangci-lint", "run"],
                        ["go", "test", "-race", "./..."],
                        ["go", "test", "-race", "-tags=integration", "./..."],
                        ["npm", "ci", "--ignore-scripts", "--no-audit"], ["npm", "audit", "--audit-level=high"],
                        ["npm", "test"], ["npm", "run", "typecheck"],
                        ["npm", "run", "build"], ["go", "vet", "./..."],
                        ["python3", "-B", "-m", "unittest", "discover", "-s", "deploy/tests"]):
            self.assertIn(command, commands[:-2])
        self.assertLess(commands.index(["npm", "ci", "--ignore-scripts", "--no-audit"]),
                        commands.index(["npm", "audit", "--audit-level=high"]))
        self.assertLess(commands.index(["npm", "audit", "--audit-level=high"]), commands.index(["npm", "test"]))

    def test_dependency_audit_failure_blocks_image_gate(self):
        self.load_pinned_versions()
        self.env["FAIL"] = json.dumps(["npm", "audit", "--audit-level=high"])
        self.assertNotEqual(self.command("check").returncode, 0)
        self.assertIn(["npm", "audit", "--audit-level=high"], self.invocations())
        self.assertFalse(any("deploy/tools/image_evidence.py" in command for command in self.invocations()))

    def test_code_failure_blocks_image_gate(self):
        self.load_pinned_versions()
        self.env["FAIL"] = json.dumps(["npm", "test"])
        result = self.command("check")
        self.assertNotEqual(result.returncode, 0)
        self.assertIn(["npm", "test"], self.invocations())
        self.assertFalse(any("deploy/tools/image_evidence.py" in command for command in self.invocations()))

    def test_wrong_version_blocks_checks(self):
        for variable in ("TEST_GO_VERSION", "TEST_NODE_VERSION", "TEST_LINT_VERSION"):
            with self.subTest(tool=variable):
                self.load_pinned_versions()
                self.trace.unlink(missing_ok=True)
                self.env[variable] = "0.0.0"
                result = self.command("check-code")
                self.assertNotEqual(result.returncode, 0)
                self.assertIn("0.0.0", result.stderr)
                self.assertNotIn(["golangci-lint", "run"], self.invocations())

    def test_dirty_checkout_cannot_silently_smoke_head(self):
        self.env["TEST_STATUS"] = " M Dockerfile\n"
        result = self.command("check-image")
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("EVIDENCE_CONTEXT", result.stderr)
        self.assertFalse(any("deploy/tools/image_evidence.py" in command for command in self.invocations()))

        context = self.root / "reviewed context.tar"
        context.touch()
        self.env["EVIDENCE_CONTEXT"] = str(context)
        result = self.command("check-image")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(self.invocations()[-2:], [
            self.expected_smoke("root", "", "--worktree-context", str(context)),
            self.expected_smoke("subpath", "/passgen", "--worktree-context", str(context)),
        ])

    def test_image_failure_fails_the_gate(self):
        for mount, prefix in (("root", ""), ("subpath", "/passgen")):
            with self.subTest(mount=mount):
                self.trace.unlink(missing_ok=True)
                failed = self.expected_smoke(mount, prefix, "--revision", REVISION)
                self.env["FAIL"] = json.dumps(failed)
                result = self.command("check-image")
                self.assertNotEqual(result.returncode, 0)
                self.assertEqual(self.invocations()[-1], failed)

    def test_workflow_uses_shared_gates_and_only_opt_in_artifact_uploads(self):
        workflow = (ROOT / ".github/workflows/checks.yml").read_text(encoding="utf-8")
        self.assertIn("\n        run: make check-code\n", workflow)
        self.assertIn("\n        run: make check-image\n", workflow)
        self.assertIn("\n    needs: verify\n", workflow)
        self.assertIn("\npermissions:\n  contents: read\n", workflow)
        self.assertNotIn("pull_request_target:", workflow)
        uploads = workflow.split("- uses: actions/upload-artifact@")[1:]
        self.assertEqual(len(uploads), 2)
        for upload in uploads:
            self.assertIn("\n        if: github.event_name == 'push' && vars.PASSGEN_UPLOAD_OCI_EVIDENCE == 'true'\n",
                          upload)

    def test_trusted_attestation_is_separate_and_opt_in_on_main(self):
        build, attest = (ROOT / ".github/workflows/checks.yml").read_text(encoding="utf-8").split("\n  attest:\n")
        self.assertNotIn("id-token: write", build)
        self.assertIn("needs: image", attest)
        self.assertIn("github.event_name == 'push'", attest)
        self.assertIn("github.ref == 'refs/heads/main'", attest)
        self.assertIn("vars.PASSGEN_ATTEST_OCI_EVIDENCE == 'true'", attest)
        self.assertIn("vars.PASSGEN_UPLOAD_OCI_EVIDENCE == 'true'", attest)
        self.assertIn("id-token: write", attest)
        self.assertIn("attestations: write", attest)
        self.assertRegex(attest, r"actions/attest@[a-f0-9]{40}")
        self.assertIn("/image.oci.tar", attest)
        self.assertNotIn("push-to-registry: true", attest)
