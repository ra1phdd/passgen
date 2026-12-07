"""Build/verify local OCI evidence; no registry, signing, or GitHub writes.

Build requires Buildx OCI export, Docker's containerd image store and Python 3.
Verify is offline and checks integrity/binding, not signer or builder identity.
"""

import argparse
import hashlib
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import tarfile
import tempfile
from uuid import uuid4

ROOT = Path(__file__).resolve().parents[2]
INDEX = "application/vnd.oci.image.index.v1+json"
MANIFEST = "application/vnd.oci.image.manifest.v1+json"
ATTESTATION = "application/vnd.docker.attestation.manifest.v1+json"
SPDX = "https://spdx.dev/Document"
SLSA = "https://slsa.dev/provenance/v0.2"
DIGEST = re.compile(r"sha256:[0-9a-f]{64}")
REVISION = re.compile(r"[0-9a-f]{40}(?:-dirty)?")
METADATA_LIMIT = 32 * 1024 * 1024
SCANNER = ("docker.io/docker/buildkit-syft-scanner:stable-1"
           "@sha256:a190379321cf51fba8c284a1834555b55e7bf58d577d574db23370461defc430")
BUILD_PATHS = ("Dockerfile", ".dockerignore", "go.mod", "go.sum", "cmd", "internal", "web/index.html",
               "web/package.json", "web/package-lock.json", "web/vite.config.ts", "web/tsconfig.json",
               "web/public", "web/src")


def require(condition, message):
    if not condition:
        raise ValueError(message)


def sha256(stream):
    digest = hashlib.sha256()
    for chunk in iter(lambda: stream.read(1024 * 1024), b""):
        digest.update(chunk)
    return digest.hexdigest()


def file_sha256(path):
    with path.open("rb") as stream:
        return sha256(stream)


class OCIArchive:
    """Read only regular files in BuildKit's OCI layout; never extract a tar member."""

    def __init__(self, tar):
        self.tar = tar
        self.files = {}
        self.read = set()
        for member in tar:
            if member.isdir() and member.name in ("blobs", "blobs/sha256"):
                continue
            require(member.isfile() and member.name not in self.files,
                    "unexpected or duplicate OCI archive entry")
            self.files[member.name] = member

    def open(self, name):
        self.read.add(name)
        stream = self.tar.extractfile(self.files[name])
        if stream is None:
            raise ValueError("missing OCI file contents")
        return stream

    def document(self, name):
        require(self.files[name].size <= METADATA_LIMIT, "OCI metadata too large")
        with self.open(name) as stream:
            return json.load(stream)

    def blob(self, descriptor, media_type=None):
        digest = descriptor["digest"]
        require(DIGEST.fullmatch(digest), "invalid OCI descriptor digest")
        name = f"blobs/sha256/{digest[7:]}"
        with self.open(name) as stream:
            actual = sha256(stream)
        require(actual == digest[7:] and self.files[name].size == descriptor["size"],
                f"OCI blob digest mismatch or invalid size: {digest}")
        if media_type is not None:
            require(descriptor["mediaType"] == media_type, "unexpected OCI descriptor media type")
            return self.document(name)
        return None


def check_statements(archive, reference, image):
    # https://docs.docker.com/build/metadata/attestations/attestation-storage/
    annotations = reference["annotations"]
    require(annotations.get("vnd.docker.reference.type") == "attestation-manifest" and
            annotations.get("vnd.docker.reference.digest") == image["digest"],
            "attestation manifest does not reference the OCI platform manifest")
    attached = archive.blob(reference, MANIFEST)
    archive.blob(attached["config"])
    require(attached.get("artifactType") == ATTESTATION and all(
        attached["subject"].get(key) == image[key] for key in ("digest", "mediaType", "size")
    ), "attestation manifest subject does not match the platform descriptor")

    statements = {}
    for descriptor in attached["layers"]:
        value = archive.blob(descriptor, "application/vnd.in-toto+json")
        kind = value["predicateType"]
        require(value["_type"] in ("https://in-toto.io/Statement/v0.1", "https://in-toto.io/Statement/v1") and
                descriptor["annotations"].get("in-toto.io/predicate-type") == kind and
                kind not in statements, "invalid or duplicate in-toto predicate")
        targets = value["subject"]
        require(len(targets) == 1 and targets[0]["digest"].get("sha256") == image["digest"][7:],
                "in-toto subject digest does not match the platform manifest")
        statements[kind] = value
    require(set(statements) == {SPDX, SLSA}, "missing or unexpected required attestations (SPDX and SLSA)")
    return statements


def check_provenance(predicate, options):
    require(predicate.get("buildType") == "https://mobyproject.org/buildkit@v1",
            "expected BuildKit provenance")
    invocation = predicate["invocation"]
    args = invocation["parameters"]["args"]
    require(args.get("build-arg:PASSGEN_REVISION") == options.revision and
            args.get("build-arg:PASSGEN_BASE_PATH") == options.prefix,
            "provenance build arguments do not match expected revision and base path")
    source = invocation["configSource"]
    digest = source["digest"]["sha256"]
    require(source.get("entryPoint") == "Dockerfile" and source["uri"].startswith("http://buildkit-session/") and
            DIGEST.fullmatch(f"sha256:{digest}") and any(
                material.get("uri") == source["uri"] and material.get("digest") == source["digest"]
                for material in predicate["materials"]
            ), "missing or inconsistent build context material")
    if options.context is not None:
        require(file_sha256(options.context) == digest, "build context SHA-256 mismatch")
    return digest


def inspect_oci(archive, options):
    require(archive.document("oci-layout")["imageLayoutVersion"] == "1.0.0", "invalid OCI layout version")
    layout = archive.document("index.json")
    require(len(layout["manifests"]) == 1, "expected one OCI index descriptor in the archive")
    index, = layout["manifests"]
    if options.index_digest is not None:
        require(index["digest"] == options.index_digest, "expected OCI index digest does not match")
    descriptors = archive.blob(index, INDEX)["manifests"]
    os_name, arch = options.platform.split("/")
    images = [d for d in descriptors if d.get("platform", {}).get("os") == os_name and
              d["platform"].get("architecture") == arch]
    require(len(images) == 1 and len(descriptors) == 2,
            "expected exactly one platform manifest and one attestation manifest")
    image, = images
    manifest = archive.blob(image, MANIFEST)
    config = archive.blob(manifest["config"], "application/vnd.oci.image.config.v1+json")
    require((config["os"], config["architecture"]) == (os_name, arch), "OCI config platform does not match")
    labels = config.get("config", {}).get("Labels") or {}
    require(labels.get("org.opencontainers.image.revision") == options.revision,
            "OCI config revision label is missing or does not match")
    require(manifest["layers"], "image manifest has no layers")
    for layer in manifest["layers"]:
        archive.blob(layer)

    reference, = [d for d in descriptors if d is not image]
    statements = check_statements(archive, reference, image)
    sbom = statements[SPDX]["predicate"]
    require(sbom.get("spdxVersion", "").startswith("SPDX-2.") and sbom.get("SPDXID") == "SPDXRef-DOCUMENT" and
            isinstance(sbom.get("packages"), list) and sbom["packages"], "expected a non-empty SPDX inventory")
    require(any(package.get("name") == "github.com/ra1phdd/passgen" for package in sbom["packages"]),
            "Passgen package is missing from the SPDX inventory")
    context_digest = check_provenance(statements[SLSA]["predicate"], options)
    require(set(archive.files) == archive.read, "OCI archive contains unreferenced files")
    image_name = index["annotations"]["io.containerd.image.name"]
    require(re.fullmatch(r"docker\.io/library/passgen-evidence:[0-9a-z-]+", image_name),
            "unexpected local image name")
    return {
        "indexDigest": index["digest"], "manifestDigest": image["digest"],
        "configDigest": manifest["config"]["digest"], "attestationDigest": reference["digest"],
        "contextSha256": context_digest, "platform": options.platform, "revision": options.revision,
        "basePath": options.prefix, "localImage": image_name.removeprefix("docker.io/library/"),
    }, {"sbom.spdx.json": sbom, "provenance.intoto.json": statements[SLSA]}


def verify(options, *, extract=False):
    path = options.directory / "image.oci.tar"
    with path.open("rb") as stream:
        archive_digest = sha256(stream)
        stream.seek(0)
        with tarfile.open(fileobj=stream, mode="r:") as tar:
            result, documents = inspect_oci(OCIArchive(tar), options)
    result["archiveSha256"] = archive_digest
    documents["evidence.json"] = result
    for name, value in documents.items():
        sidecar = options.directory / name
        if extract:
            with sidecar.open("x", encoding="utf-8") as stream:
                stream.write(json.dumps(value, indent=2, sort_keys=True) + "\n")
        else:
            require(json.loads(sidecar.read_text(encoding="utf-8")) == value,
                    f"{name} does not match the OCI archive")
    print(json.dumps(result, sort_keys=True), flush=True)
    return result


def build_and_smoke(options, context):
    # Docker's stdin tar context is included by SHA-256 in BuildKit provenance.
    # https://docs.docker.com/build/concepts/context/#local-tarballs
    # https://docs.docker.com/build/metadata/attestations/slsa-provenance/#max
    tag = f"passgen-evidence:local-{uuid4().hex}"
    archive_path = options.directory / "image.oci.tar"
    with context.open("rb") as stream:
        subprocess.run([
            "docker", "buildx", "build", "--platform", options.platform,
            "--output", f"type=oci,name={tag},dest={archive_path}",
            "--attest", f"type=sbom,generator={SCANNER}",
            "--attest", "type=provenance,mode=max,version=v0.2",
            "--build-arg", f"PASSGEN_REVISION={options.revision}",
            "--build-arg", f"PASSGEN_BASE_PATH={options.prefix}", "-",
        ], cwd=options.directory, stdin=stream, env={**os.environ, "BUILDX_GIT_INFO": "false"}, check=True)
    options.context = context
    result = verify(options, extract=True)
    require(result["localImage"] == tag, "OCI archive does not carry the generated local image name")
    # Load the same bytes rather than build again. Pin smoke to the loaded index, not a mutable tag.
    # https://docs.docker.com/reference/cli/docker/image/load/
    try:
        subprocess.run(["docker", "image", "load", "--input", str(archive_path)], check=True)
        immutable = f"{tag}@{result['indexDigest']}"
        loaded = json.loads(subprocess.check_output([
            "docker", "image", "inspect", "--format", "{{json .}}", immutable,
        ], text=True))
        require(loaded.get("Descriptor", {}).get("digest") == result["indexDigest"] and
                f"{loaded['Os']}/{loaded['Architecture']}" == options.platform and
                loaded["Config"]["Labels"].get("org.opencontainers.image.revision") == options.revision,
                "Docker did not load the verified OCI index and platform")
        subprocess.run([sys.executable, "-B", str(ROOT / "deploy/tests/smoke_image.py"), immutable,
                        "--prefix", options.prefix], check=True)
    finally:
        subprocess.run(["docker", "image", "rm", tag], stdout=subprocess.DEVNULL, check=False)
    print(f"OCI evidence and smoke passed: {options.directory}", flush=True)


def validate_context(context):
    # Buildx can interpret a stdin tar starting with a PAX header as Dockerfile text.
    with context.open("rb") as stream:
        header = stream.read(512)
        require(header[257:265] == b"ustar\x0000" and header[156:157] not in (b"x", b"g"),
                "build context must be a plain USTAR archive")
        stream.seek(0)
        with tarfile.open(fileobj=stream, mode="r:") as tar:
            for entry in tar:
                require(not entry.pax_headers, "build context must be a plain USTAR archive")
            require(tar.getmember("Dockerfile").isfile(), "Dockerfile is missing from the build context")


def build(options):
    revision = options.revision or subprocess.check_output(
        ["git", "rev-parse", "HEAD"], cwd=ROOT, text=True).strip()
    require(re.fullmatch(r"[0-9a-f]{40}", revision), "expected a full SHA-1 Git revision")
    options.directory = options.directory.resolve()
    require(not any(c in str(options.directory) for c in ',"\r\n'), "invalid OCI export directory")
    options.index_digest = None
    with tempfile.TemporaryDirectory() as tmp:
        if options.worktree_context is not None:
            require(options.revision is None, "a worktree snapshot cannot claim a Git revision")
            context = options.worktree_context.resolve(strict=True)
            require(context.is_file(), "worktree context must be a tar file")
            options.revision = f"{revision}-dirty"
        else:
            options.revision = revision
            context = Path(tmp) / "context.tar"
            # https://git-scm.com/docs/git-archive — use the committed tree rather than
            # the commit object to avoid the global Git/PAX header. The revision is
            # bound separately in the image label and verified provenance.
            subprocess.run(["git", "archive", "--format=tar", f"--output={context}", f"{revision}^{{tree}}", "--", *BUILD_PATHS],
                           cwd=ROOT, check=True)
        validate_context(context)
        options.directory.mkdir(parents=True, exist_ok=False)
        build_and_smoke(options, context)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    sub = parser.add_subparsers(dest="command", required=True)
    check = sub.add_parser("verify", help="verify the exported OCI archive and its evidence offline")
    check.add_argument("--extract", action="store_true", help="write verified sidecars (without replacing files)")
    check.add_argument("--index-digest", help="independently trusted OCI index digest")
    check.add_argument("--context", type=Path, help="verify the original stdin tar build context")
    package = sub.add_parser("build", help="export and smoke-test a local OCI image with its evidence")
    package.add_argument("--worktree-context", type=Path,
                         help="explicitly reviewed tar snapshot for local testing, labelled <HEAD>-dirty")
    for mode in (package, check):
        mode.add_argument("directory", type=Path, help="evidence directory (must be new for build)")
        mode.add_argument("--revision", required=mode is check, help="full Git revision (build defaults to HEAD)")
        mode.add_argument("--platform", required=True, choices=("linux/amd64", "linux/arm64"))
        mode.add_argument("--prefix", default="", help="application base path (empty for root)")
    options = parser.parse_args()
    try:
        if options.command == "build":
            build(options)
        else:
            require(REVISION.fullmatch(options.revision), "expected a full SHA-1 Git revision (optional -dirty suffix)")
            verify(options, extract=options.extract)
    except (OSError, ValueError, TypeError, KeyError, AttributeError, IndexError, tarfile.TarError,
            subprocess.CalledProcessError) as error:
        parser.exit(1, f"image evidence: {error}\n")


if __name__ == "__main__":
    main()
