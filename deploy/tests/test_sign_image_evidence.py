"""Exercise detached image evidence signatures with real OCI fixtures and OpenSSL."""

import hashlib
import json
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import unittest

from test_image_evidence import PLATFORM, REVISION, TOOL as OCI_TOOL, fixture

TOOL = OCI_TOOL.with_name("sign_image_evidence.py")
OPENSSL = shutil.which("openssl") or ""


@unittest.skipUnless(OPENSSL, "OpenSSL CLI is required")
class SignatureTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        keys = tempfile.TemporaryDirectory()
        cls.addClassCleanup(keys.cleanup)
        cls.private_key, cls.public_key = cls.make_keypair(Path(keys.name), "release")

    @staticmethod
    def make_keypair(directory, name, bits=2048):
        private = directory / f"{name}.private.pem"
        public = directory / f"{name}.public.pem"
        subprocess.run([OPENSSL, "genpkey", "-algorithm", "RSA", "-pkeyopt", f"rsa_keygen_bits:{bits}",
                        "-out", str(private)], check=True, capture_output=True, timeout=15)
        subprocess.run([OPENSSL, "pkey", "-in", str(private), "-pubout", "-out", str(public)],
                       check=True, capture_output=True, timeout=10)
        return private, public

    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.scratch = Path(tmp.name)
        self.directory = self.scratch / "evidence"
        self.directory.mkdir()
        self.signature = self.scratch / "evidence.sig"
        self.index, _ = fixture(self.directory / "image.oci.tar")
        extracted = self.run_tool(OCI_TOOL, "verify", "--extract")
        self.assertEqual(extracted.returncode, 0, extracted.stderr)
        self.receipt = json.loads(extracted.stdout)

    def run_tool(self, tool, command, *args):
        return subprocess.run(
            [sys.executable, "-B", str(tool), command, str(self.directory), "--revision", REVISION,
             "--platform", PLATFORM, "--prefix", "/passgen", "--index-digest", self.index, *args],
            capture_output=True, text=True, timeout=10,
        )

    def sign(self, *args):
        return self.run_tool(TOOL, "sign", "--private-key", str(self.private_key),
                             "--signature", str(self.signature), *args)

    def verify(self, *args, public_key=None):
        return self.run_tool(TOOL, "verify", "--public-key", str(public_key or self.public_key),
                             "--signature", str(self.signature), *args)

    def test_sign_writes_detached_openssl_signature_over_canonical_oci_receipt(self):
        signed = self.sign()
        self.assertEqual(signed.returncode, 0, signed.stderr)
        self.assertEqual(signed.stdout, "")
        payload = b"passgen-oci-evidence/v1\n" + json.dumps(
            self.receipt, sort_keys=True, separators=(",", ":"), ensure_ascii=True,
        ).encode("ascii") + b"\n"
        openssl = subprocess.run([OPENSSL, "dgst", "-sha256", "-verify", str(self.public_key),
                                  "-signature", str(self.signature), "-sigopt", "rsa_padding_mode:pkcs1"],
                                 input=payload, capture_output=True, timeout=10)
        self.assertEqual(openssl.returncode, 0, openssl.stderr)
        self.assertEqual(openssl.stdout, b"Verified OK\n")

    def test_verify_requires_signature_under_the_independently_supplied_public_key(self):
        signed = self.sign()
        self.assertEqual(signed.returncode, 0, signed.stderr)
        verified = self.verify()
        self.assertEqual(verified.returncode, 0, verified.stderr)
        self.assertEqual(json.loads(verified.stdout), self.receipt)
        self.assertEqual(verified.stderr, "")

        _, wrong_key = self.make_keypair(self.scratch, "wrong")
        rejected = self.verify(public_key=wrong_key)
        self.assertEqual(rejected.returncode, 1, rejected.stderr)
        self.assertEqual(rejected.stdout, "")
        self.assertIn("signature verification failed", rejected.stderr)

    def test_verify_rejects_modified_signature_bytes(self):
        signed = self.sign()
        self.assertEqual(signed.returncode, 0, signed.stderr)
        original = self.signature.read_bytes()
        for signature in (bytes([original[0] ^ 1]) + original[1:], original[:-1], original + b"\x00", b""):
            with self.subTest(length=len(signature)):
                self.signature.write_bytes(signature)
                rejected = self.verify()
                self.assertEqual(rejected.returncode, 1, rejected.stderr)
                self.assertEqual(rejected.stdout, "")
                self.assertIn("signature verification failed", rejected.stderr)

    def test_sign_rejects_weak_rsa_key_without_writing_signature(self):
        private, _ = self.make_keypair(self.scratch, "weak", bits=1024)
        rejected = self.sign("--private-key", str(private))
        self.assertEqual(rejected.returncode, 1, rejected.stderr)
        self.assertEqual(rejected.stdout, "")
        self.assertIn("at least 2048 bits", rejected.stderr)
        self.assertFalse(self.signature.exists())

    def test_sign_and_verify_reject_an_ambiguous_evidence_receipt(self):
        signed = self.sign()
        self.assertEqual(signed.returncode, 0, signed.stderr)
        receipt_path = self.directory / "evidence.json"
        original = receipt_path.read_text(encoding="utf-8")
        receipt_path.write_text('{"indexDigest":"shadowed",' + original[1:], encoding="utf-8")

        rejected = self.verify()
        self.assertEqual(rejected.returncode, 1, rejected.stderr)
        self.assertEqual(rejected.stdout, "")
        self.assertIn("duplicate JSON key", rejected.stderr)

        self.signature.unlink()
        rejected = self.sign()
        self.assertEqual(rejected.returncode, 1, rejected.stderr)
        self.assertEqual(rejected.stdout, "")
        self.assertIn("duplicate JSON key", rejected.stderr)
        self.assertFalse(self.signature.exists())

    def test_verify_rejects_repacked_archive_even_with_the_same_oci_index(self):
        signed = self.sign()
        self.assertEqual(signed.returncode, 0, signed.stderr)
        archive = self.directory / "image.oci.tar"
        archive.write_bytes(archive.read_bytes() + b"\x00" * 512)
        receipt = dict(self.receipt, archiveSha256=hashlib.sha256(archive.read_bytes()).hexdigest())
        (self.directory / "evidence.json").write_text(json.dumps(receipt), encoding="utf-8")
        unsigned = self.run_tool(OCI_TOOL, "verify")
        self.assertEqual(unsigned.returncode, 0, unsigned.stderr)
        self.assertEqual(json.loads(unsigned.stdout), receipt)
        rejected = self.verify()
        self.assertEqual(rejected.returncode, 1, rejected.stderr)
        self.assertEqual(rejected.stdout, "")
        self.assertIn("signature verification failed", rejected.stderr)

    def test_verify_rejects_duplicate_keys_in_attestation_sidecars(self):
        signed = self.sign()
        self.assertEqual(signed.returncode, 0, signed.stderr)
        for name, duplicate in (("sbom.spdx.json", '"SPDXID":"shadowed"'),
                                ("provenance.intoto.json", '"predicateType":"shadowed"')):
            with self.subTest(sidecar=name):
                path = self.directory / name
                original = path.read_text(encoding="utf-8")
                path.write_text("{" + duplicate + "," + original[1:], encoding="utf-8")
                rejected = self.verify()
                self.assertEqual(rejected.returncode, 1, rejected.stderr)
                self.assertEqual(rejected.stdout, "")
                self.assertIn("duplicate JSON key", rejected.stderr)
                self.assertIn(name, rejected.stderr)
                path.write_text(original, encoding="utf-8")

    def test_neither_mode_can_skip_oci_verification(self):
        signed = self.sign()
        self.assertEqual(signed.returncode, 0, signed.stderr)
        (self.directory / "sbom.spdx.json").write_text("{}\n", encoding="utf-8")
        rejected = self.verify()
        self.assertEqual(rejected.returncode, 1, rejected.stderr)
        self.assertEqual(rejected.stdout, "")
        self.assertIn("sbom.spdx.json does not match", rejected.stderr)

        self.signature.unlink()
        rejected = self.sign()
        self.assertEqual(rejected.returncode, 1, rejected.stderr)
        self.assertEqual(rejected.stdout, "")
        self.assertIn("sbom.spdx.json does not match", rejected.stderr)
        self.assertFalse(self.signature.exists())

    def test_sign_never_overwrites_existing_signature_path(self):
        original = b"existing signature"
        self.signature.write_bytes(original)
        rejected = self.sign()
        self.assertEqual(rejected.returncode, 1, rejected.stderr)
        self.assertEqual(rejected.stdout, "")
        self.assertEqual(self.signature.read_bytes(), original)

    def test_verify_checks_caller_expectations(self):
        signed = self.sign()
        self.assertEqual(signed.returncode, 0, signed.stderr)
        for flag, value, message in (
            ("--index-digest", "sha256:" + "0" * 64, "expected OCI index digest"),
            ("--revision", "b" * 40, "OCI config revision"),
            ("--platform", "linux/arm64", "expected exactly one platform manifest"),
            ("--prefix", "/another-path", "provenance build arguments"),
        ):
            with self.subTest(flag=flag):
                rejected = self.verify(flag, value)
                self.assertEqual(rejected.returncode, 1, rejected.stderr)
                self.assertEqual(rejected.stdout, "")
                self.assertIn(message, rejected.stderr)
