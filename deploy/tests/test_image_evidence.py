"""Exercise the offline OCI evidence verifier with content-addressed fixtures."""

import hashlib
import io
import json
from pathlib import Path
import subprocess
import sys
import tarfile
import tempfile
from typing import Any
import unittest

TOOL = Path(__file__).resolve().parents[1] / "tools" / "image_evidence.py"
REVISION = "a" * 40
PLATFORM = "linux/amd64"
INDEX = "application/vnd.oci.image.index.v1+json"
MANIFEST = "application/vnd.oci.image.manifest.v1+json"
SPDX = "https://spdx.dev/Document"
SLSA = "https://slsa.dev/provenance/v0.2"


def encoded(value):
    return json.dumps(value).encode()


def fixture(archive, fault=None):
    entries = {"oci-layout": encoded({"imageLayoutVersion": "1.0.0"})}

    def blob(data, media_type, **fields) -> dict[str, Any]:
        digest = hashlib.sha256(data).hexdigest()
        entries[f"blobs/sha256/{digest}"] = data
        return dict(mediaType=media_type, digest=f"sha256:{digest}", size=len(data), **fields)

    config = blob(encoded({
        "architecture": "amd64", "os": "linux",
        "config": {} if fault == "missing revision" else {"Labels": {"org.opencontainers.image.revision": REVISION}},
    }), "application/vnd.oci.image.config.v1+json")
    layer = blob(b"image payload", "application/vnd.oci.image.layer.v1.tar+gzip")
    image = blob(encoded({"schemaVersion": 2, "config": config, "layers": [layer]}), MANIFEST,
                 platform={"architecture": "amd64", "os": "linux"})
    subject = {k: image[k] for k in ("digest", "mediaType", "size")}
    context = hashlib.sha256(b"build input").hexdigest()
    source = {"uri": "http://buildkit-session/example", "digest": {"sha256": context}}
    args = {"build-arg:PASSGEN_REVISION": REVISION, "build-arg:PASSGEN_BASE_PATH": "/passgen"}
    spdx = {"spdxVersion": "SPDX-2.3", "SPDXID": "SPDXRef-DOCUMENT",
            "packages": [{"name": "github.com/ra1phdd/passgen"}]}
    provenance = {
        "buildType": "https://mobyproject.org/buildkit@v1", "materials": [source],
        "invocation": {"configSource": dict(source, entryPoint="Dockerfile"),
                       "parameters": {"args": args}},
    }
    if fault == "wrong invocation":
        args["build-arg:PASSGEN_BASE_PATH"] = "/wrong"
    if fault == "empty SBOM":
        spdx["packages"] = []
    if fault == "wrong SBOM":
        spdx["packages"] = [{"name": "not-passgen"}]
    if fault == "wrong context material":
        provenance["materials"] = [dict(source, digest={"sha256": "0" * 64})]

    def statement(kind, predicate):
        digest = subject["digest"][7:] if fault != "wrong subject" else "b" * 64
        return blob(encoded({"_type": "https://in-toto.io/Statement/v1",
                             "predicateType": kind, "predicate": predicate,
                             "subject": [{"name": "example", "digest": {"sha256": digest}}]}),
                    "application/vnd.in-toto+json", annotations={"in-toto.io/predicate-type": kind})

    layers = [statement(SPDX, spdx), statement(SLSA, provenance)]
    if fault == "missing provenance":
        layers.pop()
    attached = blob(encoded({"schemaVersion": 2,
                             "artifactType": "application/vnd.docker.attestation.manifest.v1+json",
                             "subject": subject, "layers": layers,
                             "config": blob(b"{}", "application/vnd.oci.empty.v1+json")}), MANIFEST,
                    annotations={"vnd.docker.reference.type": "attestation-manifest",
                                 "vnd.docker.reference.digest": image["digest"]})
    index = blob(encoded({"schemaVersion": 2, "manifests": [image, attached]}), INDEX,
                 annotations={"io.containerd.image.name": "docker.io/library/passgen-evidence:test"})
    entries["index.json"] = encoded({"schemaVersion": 2, "manifests": [index]})
    if fault == "corrupt layer":
        entries[f"blobs/{layer['digest'].replace(':', '/')}"] = b"wrong payload"

    with tarfile.open(archive, "w") as tar:
        for name, data in entries.items():
            info = tarfile.TarInfo(name)
            info.size = len(data)
            tar.addfile(info, io.BytesIO(data))
    return index["digest"], image["digest"]


class EvidenceTests(unittest.TestCase):
    def test_build_rejects_context_with_extended_headers_before_invoking_docker(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp)
            context = path / "context.tar"
            with tarfile.open(context, "w", format=tarfile.PAX_FORMAT) as tar:
                dockerfile = tarfile.TarInfo("Dockerfile")
                contents = b"FROM scratch\n"
                dockerfile.size = len(contents)
                dockerfile.mtime = 1.5
                tar.addfile(dockerfile, io.BytesIO(contents))
            output = path / "output"
            result = subprocess.run(
                [sys.executable, "-B", str(TOOL), "build", str(output), "--platform", PLATFORM,
                 "--worktree-context", str(context)],
                check=False, capture_output=True, text=True, timeout=15,
            )
            self.assertNotEqual(result.returncode, 0)
            self.assertIn("plain USTAR", result.stderr)
            self.assertFalse(output.exists())

    def run_verify(self, directory, *extra):
        return subprocess.run(
            [sys.executable, "-B", str(TOOL), "verify", str(directory),
             "--revision", REVISION, "--platform", PLATFORM, "--prefix", "/passgen", *extra],
            check=False, capture_output=True, text=True, timeout=10,
        )

    def test_extract_and_check_evidence_offline(self):
        with tempfile.TemporaryDirectory() as tmp:
            directory = Path(tmp)
            index, image = fixture(directory / "image.oci.tar")
            context = directory / "context.tar"
            context.write_bytes(b"build input")
            extracted = self.run_verify(directory, "--extract", "--context", str(context))
            self.assertEqual(extracted.returncode, 0, extracted.stderr)
            result = json.loads((directory / "evidence.json").read_text())
            self.assertEqual(result["indexDigest"], index)
            self.assertEqual(result["manifestDigest"], image)
            self.assertEqual(result["contextSha256"], hashlib.sha256(context.read_bytes()).hexdigest())
            self.assertEqual(result["archiveSha256"],
                             hashlib.sha256((directory / "image.oci.tar").read_bytes()).hexdigest())
            self.assertEqual(json.loads((directory / "sbom.spdx.json").read_text())["spdxVersion"],
                             "SPDX-2.3")
            self.assertEqual(json.loads((directory / "provenance.intoto.json").read_text())["predicateType"],
                             SLSA)
            checked = self.run_verify(directory, "--index-digest", index)
            self.assertEqual(checked.returncode, 0, checked.stderr)

    def test_rejects_broken_graph_or_attestation(self):
        faults = {"corrupt layer": "OCI blob digest mismatch", "missing provenance": "required attestations",
                  "missing revision": "OCI config revision label is missing",
                  "wrong subject": "subject digest does not match", "wrong invocation": "build arguments",
                  "empty SBOM": "non-empty SPDX", "wrong SBOM": "Passgen package",
                  "wrong context material": "build context material"}
        for fault, message in faults.items():
            with self.subTest(fault=fault), tempfile.TemporaryDirectory() as tmp:
                directory = Path(tmp)
                fixture(directory / "image.oci.tar", fault)
                result = self.run_verify(directory, "--extract")
                self.assertNotEqual(result.returncode, 0, result.stdout)
                self.assertIn(message, result.stderr)
                self.assertFalse((directory / "evidence.json").exists())

    def test_rejects_mismatched_detached_evidence_or_external_expectation(self):
        with tempfile.TemporaryDirectory() as tmp:
            directory = Path(tmp)
            fixture(directory / "image.oci.tar")
            result = self.run_verify(directory, "--extract")
            self.assertEqual(result.returncode, 0, result.stderr)
            context = directory / "context.tar"
            context.write_bytes(b"different build input")
            result = self.run_verify(directory, "--context", str(context))
            self.assertNotEqual(result.returncode, 0)
            self.assertIn("build context SHA-256 mismatch", result.stderr)
            result = self.run_verify(directory, "--index-digest", f"sha256:{'0' * 64}")
            self.assertNotEqual(result.returncode, 0)
            self.assertIn("expected OCI index digest", result.stderr)
            (directory / "sbom.spdx.json").write_text("{}\n")
            result = self.run_verify(directory)
            self.assertNotEqual(result.returncode, 0)
            self.assertIn("sbom.spdx.json does not match", result.stderr)
