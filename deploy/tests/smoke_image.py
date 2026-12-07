"""Smoke-test a prebuilt local image without project credentials or existing data."""

import argparse
import re
import subprocess
import time
import urllib.error
import urllib.request
import uuid


def docker(*args):
    result = subprocess.run(["docker", *args], check=True, capture_output=True,
                            text=True, timeout=40)
    return result.stdout.strip()


def remove_container(name):
    docker("rm", "-f", name)


def start(image, prefix, name, volume):
    docker("run", "--pull=never", "-d", "--name", name, "--read-only", "--tmpfs", "/tmp",
           "--security-opt", "no-new-privileges", "-p", "127.0.0.1::8080",
           "--mount", f"type=volume,source={volume},target=/var/lib/passgen",
           "-e", "PASSGEN_ALLOW_EPHEMERAL_SECRETS=true",
           "-e", "PASSGEN_BACKEND_ADDR=127.0.0.1:8090",
           "-e", "PASSGEN_BACKEND_PROXY_URL=http://127.0.0.1:8090",
           "-e", "PASSGEN_FRONTEND_ADDR=0.0.0.0:8080",
           "-e", "PASSGEN_DATABASE_PATH=/var/lib/passgen/passgen.db",
           "-e", f"PASSGEN_BASE_PATH={prefix}", image)
    origin = "http://" + docker("port", name, "8080/tcp")
    for _ in range(45):
        try:
            with urllib.request.urlopen(origin + prefix + "/api/ready", timeout=1) as response:
                if response.status == 200 and response.headers["Cache-Control"] == "no-store":
                    return origin
        except (OSError, urllib.error.URLError):
            pass
        time.sleep(0.2)
    raise RuntimeError("The container did not become ready")


def verify(image, prefix):
    name = "passgen-smoke-" + uuid.uuid4().hex[:12]
    volume = name + "-data"
    docker("volume", "create", volume)
    try:
        origin = start(image, prefix, name, volume)
        with urllib.request.urlopen(origin + prefix + "/api/health", timeout=5) as response:
            if response.status != 200:
                raise RuntimeError("Invalid liveness response")
        with urllib.request.urlopen(origin + prefix + "/", timeout=5) as response:
            html = response.read().decode()
        wasm = re.search(r'<meta name="opaque-wasm" content="([^"\n]+)"', html)
        if not wasm or not wasm[1].startswith(prefix + "/assets/opaque-"):
            raise RuntimeError("HTML does not reference the expected versioned WASM")
        with urllib.request.urlopen(origin + wasm[1], timeout=5) as response:
            if response.headers.get_content_type() != "application/wasm" or response.read(4) != b"\x00asm":
                raise RuntimeError("The asset is not served as WebAssembly")
        docker("stop", "--timeout", "15", name)
        if docker("inspect", "--format", "{{.State.ExitCode}}", name) != "0":
            raise RuntimeError("The application failed to stop gracefully")
        remove_container(name)
        origin = start(image, prefix, name, volume)
        with urllib.request.urlopen(origin + prefix + "/api/setup/status", timeout=5) as response:
            if response.status != 200:
                raise RuntimeError("The application could not read setup status after restarting")
        print(f"{prefix or '/'}: liveness, readiness, HTML/WASM, graceful shutdown, and restart on the same volume passed")
    finally:
        subprocess.run(["docker", "rm", "-f", name], capture_output=True, timeout=35, check=False)
        docker("volume", "rm", volume)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("image", help="locally built Passgen image")
    parser.add_argument("--prefix", default="", help="base path configured in this image")
    options = parser.parse_args()
    verify(options.image, options.prefix)
