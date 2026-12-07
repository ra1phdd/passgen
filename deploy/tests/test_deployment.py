"""Local defensive deployment checks; never read the checkout's deploy/.env."""

import ipaddress
import json
import os
from pathlib import Path
import subprocess
import tempfile
import unittest


ROOT = Path(__file__).resolve().parents[2]
DEPLOY = ROOT / "deploy"


def compose_model(env=None):
    variables = {name: value for name, value in os.environ.items()
                 if not name.startswith(("PASSGEN_", "VITE_", "COMPOSE_"))}
    variables.update(PASSGEN_DOMAIN="passgen.example.test",
                     PASSGEN_SECRETS_DIR="/unused/passgen-test-keys",
                     PASSGEN_OPAQUE_SERVER_MATERIAL="fixture-opaque-marker",
                     PASSGEN_TOTP_ENCRYPTION_KEY="fixture-totp-marker")
    variables.update(env or {})
    result = subprocess.run(
        ["docker", "compose", "--env-file", os.devnull, "-p", "passgen-config-test",
         "-f", str(DEPLOY / "docker-compose.yml"), "config", "--format", "json"],
        env=variables, capture_output=True, check=True, timeout=30,
    )
    return json.loads(result.stdout)


class DeploymentTests(unittest.TestCase):
    def test_sqlite_volume_gets_an_owned_seed_at_the_database_path(self):
        passgen = compose_model()["services"]["passgen"]
        storage = next(mount for mount in passgen["volumes"]
                       if mount["source"] == "passgen_data")
        self.assertEqual(storage["type"], "volume")
        self.assertFalse(storage.get("volume", {}).get("nocopy", False))
        self.assertEqual(passgen["environment"]["PASSGEN_DATABASE_PATH"],
                         storage["target"] + "/passgen.db")
        self.assertTrue(passgen["read_only"])
        dockerfile = (ROOT / "Dockerfile").read_text()
        release = dockerfile.split(" AS release\n", 1)[1]
        self.assertIn("USER 65532:65532\n", release)
        self.assertRegex(release, rf"(?m)^COPY\b[^\n]*--chown=65532:65532\b[^\n]* {storage['target']}/$")

    def test_api_proxy_trust_is_limited_to_nginx(self):
        services = compose_model({"PASSGEN_TRUSTED_PROXY_CIDRS": "0.0.0.0/0"})["services"]
        passgen, nginx = services["passgen"], services["nginx"]
        self.assertNotIn("ports", passgen)
        self.assertEqual(passgen["environment"]["PASSGEN_TRUSTED_PROXY_HEADERS"], "true")
        address = ipaddress.ip_address(nginx["networks"]["passgen"]["ipv4_address"])
        self.assertEqual(ipaddress.ip_network(passgen["environment"]["PASSGEN_TRUSTED_PROXY_CIDRS"]),
                         ipaddress.ip_network(f"{address}/32"))

    def test_nginx_routes_only_the_configured_api_mount_without_rewriting(self):
        for base in ("", "/item", "/nested/item.v2"):
            with self.subTest(base=base):
                nginx = compose_model({"PASSGEN_BASE_PATH": base})["services"]["nginx"]
                self.assertEqual(nginx.get("environment", {}).get("PASSGEN_BASE_PATH"), base,
                                 "Nginx must use the same configured mount as Go")
                # Execute the production renderer, omitting only the final daemon invocation.
                shell, options, script = nginx["entrypoint"]
                with tempfile.TemporaryDirectory() as tmp:
                    fragment = Path(tmp) / "api.conf"
                    # The rendered Compose model escapes literal dollars for YAML round-tripping.
                    script = script.replace("$$", "$").rsplit("\nexec ", 1)[0].replace(
                        "/var/run/passgen-api.conf", str(fragment))
                    subprocess.run([shell, options, script], env=nginx["environment"],
                                   check=True, capture_output=True, timeout=5)
                    routes = fragment.read_text()
                    exact = routes.split(f"location = {base}/api/vault/import {{\n", 1)[1].split("}", 1)[0]
                    self.assertIn("    client_max_body_size 32m;\n", exact)
                    self.assertIn("    proxy_http_version 1.1;\n", exact)
                    self.assertIn("    proxy_request_buffering off;\n", exact)
                    self.assertIn("    proxy_read_timeout 90s;\n", exact)
                    self.assertIn("    proxy_pass http://passgen_backend;\n", exact)
                    self.assertIn(f"location ^~ {base}/api/ {{\n    proxy_pass http://passgen_backend;\n}}", routes)
                    self.assertEqual(routes.count("proxy_request_buffering off;"), 1)
                config = (DEPLOY / "nginx.conf").read_text()
                self.assertIn("include /var/run/passgen-api.conf;", config)
                self.assertIn("server passgen:8090;", config)
                self.assertIn("proxy_set_header X-Forwarded-For $remote_addr;", config)
                self.assertIn("proxy_set_header X-Real-IP $remote_addr;", config)

    def test_compose_uses_read_only_secret_files_not_unsealed_values(self):
        model = compose_model()
        rendered = json.dumps(model)
        self.assertNotIn("fixture-opaque-marker", rendered, "OPAQUE material reached the model")
        self.assertNotIn("fixture-totp-marker", rendered, "TOTP key reached the model")
        services = model["services"]
        passgen = services["passgen"]
        for field in ("OPAQUE_SERVER_MATERIAL", "TOTP_ENCRYPTION_KEY"):
            name = field.lower()
            self.assertEqual(passgen["environment"]["PASSGEN_" + field], f"file:///run/secrets/{name}")
            self.assertIn(name, [item["source"] for item in passgen["secrets"]])
            self.assertEqual(model["secrets"][name]["file"], f"/unused/passgen-test-keys/{name}")
        self.assertNotIn("secrets", services["nginx"])

    def test_stack_health_observes_api_readiness_and_ui(self):
        nginx = compose_model({"PASSGEN_BASE_PATH": "/passgen"})["services"]["nginx"]
        shell, probe = nginx["healthcheck"]["test"]
        self.assertEqual(shell, "CMD-SHELL")
        self.assertIn("http://passgen:8090$${PASSGEN_BASE_PATH}/api/ready", probe)
        self.assertIn("http://passgen:8080$${PASSGEN_BASE_PATH}/", probe)

    def test_build_context_excludes_local_deploy_and_nested_credentials(self):
        excludes = set((ROOT / ".dockerignore").read_text().splitlines())
        self.assertTrue({"deploy/", "**/.env", "**/.env.*", "**/.security.*"} <= excludes)
        self.assertNotRegex((ROOT / "Dockerfile").read_text(), r"(?m)^COPY\s+\.\s+\.")

    def test_production_runbook_validates_compose_without_printing_the_model(self):
        for path in ("deploy/README.md", "docs/en/DEPLOYMENT.md", "docs/ru/DEPLOYMENT.md"):
            with self.subTest(path=path):
                guide = (ROOT / path).read_text()
                self.assertIn("docker compose config --quiet", guide)
                self.assertNotRegex(guide, r"docker compose config(?:`|\n)")

    def test_release_build_replaces_the_checked_in_opaque_pair_and_keeps_revision(self):
        dockerfile = (ROOT / "Dockerfile").read_text()
        self.assertRegex(dockerfile, r"GOOS=js GOARCH=wasm go build .* ./cmd/opaque-wasm")
        self.assertIn('$(go env GOROOT)/lib/wasm/wasm_exec.js', dockerfile)
        self.assertRegex(dockerfile, r"COPY --from=go-build /opaque/ ./public/\nRUN ")
        self.assertIn('VITE_COMMIT_SHA="$PASSGEN_REVISION"', dockerfile)
        self.assertIn('LABEL org.opencontainers.image.revision=$PASSGEN_REVISION', dockerfile)


    def test_standalone_recipes_keep_the_database_and_publish_only_frontend(self):
        for path in ("README.md", "README.ru.md"):
            with self.subTest(path=path):
                guide = (ROOT / path).read_text()
                self.assertIn("--publish 127.0.0.1:8080:8080", guide)
                self.assertIn("PASSGEN_BACKEND_ADDR=127.0.0.1:8090", guide)
                self.assertIn("PASSGEN_FRONTEND_ADDR=0.0.0.0:8080", guide)
                self.assertIn("PASSGEN_BACKEND_PROXY_URL=http://127.0.0.1:8090", guide)
                self.assertIn("PASSGEN_DATABASE_PATH=/var/lib/passgen/passgen.db", guide)
                self.assertIn("type=volume,source=passgen_standalone_data,target=/var/lib/passgen", guide)
                self.assertIn("PASSGEN_BASE_PATH=\"$base_path\"", guide)
                self.assertIn("PASSGEN_PUBLIC_ORIGIN=http://127.0.0.1:8080 ", guide)
                self.assertNotIn("your-domain.com/passgen", guide)


if __name__ == "__main__":
    unittest.main()
