"""Sign and verify Passgen OCI evidence offline with PEM RSA keys (2048+ bits).

The detached binary signature is RSASSA-PKCS1-v1_5 with SHA-256. Its message is
b"passgen-oci-evidence/v1\n", then the verified receipt as sorted compact ASCII
JSON (ensure_ascii=True), then a newline. No archive or evidence file is changed.
"""

import argparse
import json
from pathlib import Path
import re
import subprocess
import sys
import tempfile

from image_evidence import DIGEST, METADATA_LIMIT, REVISION


def rsa_signature_size(path, *, public):
    # RSA's modulus is public; do not ask OpenSSL to print the key itself.
    mode = ["-pubin"] if public else ["-passin", "pass:"]
    result = subprocess.run(["openssl", "rsa", "-in", str(path.absolute()), "-noout", "-modulus", *mode],
                            stdin=subprocess.DEVNULL, capture_output=True, timeout=15)
    modulus = re.fullmatch(rb"Modulus=([0-9A-Fa-f]+)\s*", result.stdout)
    if result.returncode != 0 or modulus is None:
        kind = "public" if public else "unencrypted private"
        raise ValueError(f"expected a PEM RSA {kind} key")
    bits = int(modulus[1], 16).bit_length()
    if bits < 2048:
        raise ValueError("RSA keys must be at least 2048 bits")
    return (bits + 7) // 8


def unique_json_object(pairs):
    value = dict(pairs)
    if len(value) != len(pairs):
        raise ValueError("duplicate JSON key")
    return value


def read_sidecars(directory):
    # The unsigned verifier compares parsed values. Reject ambiguous sidecars
    # rather than signing a value another JSON implementation might read differently.
    receipt = None
    for name in ("evidence.json", "sbom.spdx.json", "provenance.intoto.json"):
        with (directory / name).open("rb") as stream:
            raw = stream.read(METADATA_LIMIT + 1)
        if len(raw) > METADATA_LIMIT:
            raise ValueError(f"{name} is too large")
        try:
            value = json.loads(raw.decode("utf-8"), object_pairs_hook=unique_json_object)
        except (ValueError, RecursionError) as error:
            raise ValueError(f"invalid {name}: {error}") from error
        if name == "evidence.json":
            receipt = value
    return receipt


def verified_receipt(options):
    sidecar_receipt = read_sidecars(options.directory)
    verifier = Path(__file__).with_name("image_evidence.py")
    args = [sys.executable, "-B", str(verifier), "verify", str(options.directory.absolute()),
            "--revision", options.revision, "--platform", options.platform,
            "--prefix=" + options.prefix, "--index-digest", options.index_digest]
    if options.context is not None:
        args += ["--context", str(options.context.absolute())]
    result = subprocess.run(args, stdin=subprocess.DEVNULL, capture_output=True)
    if result.returncode != 0:
        diagnostic = result.stderr.decode(errors="replace").strip()
        raise ValueError(f"OCI evidence verification failed: {diagnostic}")
    receipt = json.loads(result.stdout)
    if sidecar_receipt != receipt:
        raise ValueError("evidence.json does not match the verified OCI receipt")
    return receipt


def message(receipt):
    canonical = json.dumps(receipt, sort_keys=True, separators=(",", ":"), ensure_ascii=True)
    return b"passgen-oci-evidence/v1\n" + canonical.encode("ascii") + b"\n"


def openssl_digest(args, payload):
    return subprocess.run(["openssl", "dgst", "-sha256", *args, "-sigopt", "rsa_padding_mode:pkcs1"],
                          input=payload, capture_output=True, timeout=15)


def sign(options, receipt):
    size = rsa_signature_size(options.private_key, public=False)
    result = openssl_digest(["-sign", str(options.private_key.absolute()), "-passin", "pass:"], message(receipt))
    if result.returncode != 0 or len(result.stdout) != size:
        raise ValueError("OpenSSL signing failed; expected an unencrypted PEM RSA private key")
    with options.signature.open("xb") as output:
        output.write(result.stdout)


def verify(options, receipt):
    size = rsa_signature_size(options.public_key, public=True)
    with options.signature.open("rb") as stream:
        signature = stream.read(size + 1)
    if len(signature) != size:
        raise ValueError("OpenSSL signature verification failed: invalid signature length")
    # dgst can ignore trailing bytes; verify the exact bytes whose length was checked.
    with tempfile.TemporaryDirectory() as directory:
        snapshot = Path(directory) / "signature"
        snapshot.write_bytes(signature)
        result = openssl_digest(["-verify", str(options.public_key.absolute()),
                                 "-signature", str(snapshot)], message(receipt))
    if result.returncode != 0:
        raise ValueError("OpenSSL signature verification failed; expected the independently trusted PEM RSA public key")
    print(json.dumps(receipt, sort_keys=True))


def main():
    parser = argparse.ArgumentParser(description=__doc__, allow_abbrev=False,
                                     formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = parser.add_subparsers(dest="command", required=True)
    signing = sub.add_parser("sign", help="write a new detached signature", allow_abbrev=False)
    signing.add_argument("--private-key", type=Path, required=True, help="unencrypted PEM RSA private key (2048+ bits)")
    checking = sub.add_parser("verify", help="check OCI evidence and its detached signature", allow_abbrev=False)
    checking.add_argument("--public-key", type=Path, required=True,
                          help="independently trusted PEM RSA public key (2048+ bits)")
    for mode in (signing, checking):
        mode.add_argument("directory", type=Path, help="OCI evidence directory")
        mode.add_argument("--signature", required=True, type=Path, help="path to the detached binary signature")
        mode.add_argument("--revision", required=True, help="expected full Git revision (optional -dirty suffix)")
        mode.add_argument("--platform", required=True, choices=("linux/amd64", "linux/arm64"))
        mode.add_argument("--prefix", default="", help="expected application base path (empty for root)")
        mode.add_argument("--index-digest", required=True, help="independently expected OCI index SHA-256 digest")
        mode.add_argument("--context", type=Path, help="also verify the original stdin tar build context")
    options = parser.parse_args()
    if not DIGEST.fullmatch(options.index_digest):
        parser.error("--index-digest must be 'sha256:' followed by 64 lowercase hex characters")
    if not REVISION.fullmatch(options.revision):
        parser.error("--revision must be a full lowercase SHA-1 Git revision (optional -dirty suffix)")
    try:
        operation = sign if options.command == "sign" else verify
        operation(options, verified_receipt(options))
    except (OSError, ValueError, subprocess.TimeoutExpired) as error:
        diagnostic = str(error).encode("unicode_escape").decode("ascii")
        parser.exit(1, f"image evidence signature: {diagnostic}\n")


if __name__ == "__main__":
    main()
