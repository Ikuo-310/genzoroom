"""Exercise publishing trust boundaries and the resolved user-facing Compose files."""

import json
import os
import re
import shutil
import subprocess
import sys
from pathlib import Path

import pytest

from storage import StorageInitializationError


ROOT = Path(__file__).resolve().parents[2]


@pytest.mark.parametrize("filename", ["deployment.md", "release-validation.md", "architecture.md"])
def test_distribution_docs_reference_defined_storage_error_codes(filename):
    content = (ROOT / "docs" / filename).read_text(encoding="utf-8")
    codes = re.findall(r"`(storage_[a-z_]+|unsupported_db_schema|persistence_unavailable)`", content)
    assert set(codes) <= StorageInitializationError.MESSAGES.keys()


@pytest.fixture
def bash():
    # Windows' system bash is a WSL launcher, not the Git Bash used for these scripts.
    candidate = Path("C:/Program Files/Git/bin/bash.exe") if os.name == "nt" else shutil.which("bash")
    if not candidate or not Path(candidate).is_file():
        pytest.skip("Bash is required for publishing-script regression checks")
    return str(candidate)


@pytest.fixture
def source_repo(tmp_path):
    repo = tmp_path / "source"
    repo.mkdir()

    def git(*args):
        result = subprocess.run(["git", "-c", "user.name=Distribution test", "-c",
                                 "user.email=distribution-test@example.invalid", *args],
                                cwd=repo, text=True, capture_output=True, check=True)
        return result.stdout.strip()

    git("init", "-b", "main")
    git("commit", "--allow-empty", "-m", "first main commit")
    first = git("rev-parse", "HEAD")
    git("commit", "--allow-empty", "-m", "current trusted automation")
    current = git("rev-parse", "HEAD")
    git("checkout", "-b", "feature", first)
    git("commit", "--allow-empty", "-m", "outside main")
    foreign = git("rev-parse", "HEAD")
    git("checkout", "main")
    git("tag", "v0.1.0", first)
    return repo, first, current, foreign, git


def prepare(bash, source_repo, tmp_path, **overrides):
    repo, first, _, _, _ = source_repo
    output = tmp_path / "outputs"
    output.write_text("")
    env = {**os.environ, "GITHUB_EVENT_NAME": "workflow_dispatch", "GITHUB_REF": "refs/heads/main",
           "REQUESTED_COMMIT": first, "GITHUB_SHA": first, "GITHUB_RUN_ID": "42",
           "GITHUB_RUN_ATTEMPT": "1", "GITHUB_OUTPUT": output.as_posix(), **overrides}
    result = subprocess.run([bash, (ROOT / "release/prepare-image.sh").as_posix()],
                            cwd=repo, env=env, text=True, capture_output=True)
    outputs = dict(line.split("=", 1) for line in output.read_text().splitlines())
    return result, outputs


def test_manual_build_uses_exact_main_commit_and_distinct_retry_tags(bash, source_repo, tmp_path):
    _, first, current, _, _ = source_repo
    result, outputs = prepare(bash, source_repo, tmp_path)
    assert result.returncode == 0, result.stderr
    assert outputs == {"commit": first, "automation_commit": current,
                       "image_tag": f"sha-{first}-run42-attempt1", "channel": "validation",
                       "version": "0.0.0-validation", "alpha_eligible": "false"}
    retry, retry_outputs = prepare(bash, source_repo, tmp_path, GITHUB_RUN_ATTEMPT="2")
    assert retry.returncode == 0, retry.stderr
    assert retry_outputs["image_tag"] == f"sha-{first}-run42-attempt2"
    assert retry_outputs["alpha_eligible"] == "false"


def test_only_the_current_main_validation_build_is_alpha_eligible(bash, source_repo, tmp_path):
    _, _, current, _, _ = source_repo
    result, outputs = prepare(bash, source_repo, tmp_path, REQUESTED_COMMIT=current)
    assert result.returncode == 0, result.stderr
    assert outputs["alpha_eligible"] == "true"


def test_stable_tag_uses_version_only(bash, source_repo, tmp_path):
    result, outputs = prepare(bash, source_repo, tmp_path, GITHUB_EVENT_NAME="push",
                              GITHUB_REF="refs/tags/v0.1.0")
    assert result.returncode == 0, result.stderr
    assert outputs["image_tag"] == "v0.1.0"
    assert outputs["channel"] == "stable" and outputs["version"] == "v0.1.0"
    assert outputs["alpha_eligible"] == "false"
    assert "latest" not in outputs.values()


@pytest.mark.parametrize("overrides,reason", [
    ({"REQUESTED_COMMIT": "main"}, "full 40-character"),
    ({"REQUESTED_COMMIT": "--help"}, "full 40-character"),
    ({"REQUESTED_COMMIT": "0" * 40}, "Commit was not found"),
    ({"GITHUB_REF": "refs/heads/feature"}, "Dispatch must use the main"),
    ({"GITHUB_EVENT_NAME": "pull_request"}, "Unsupported publishing event"),
    ({"GITHUB_EVENT_NAME": "push", "GITHUB_REF": "refs/tags/v0.1.0-rc.1"}, "Only stable"),
    ({"GITHUB_EVENT_NAME": "push", "GITHUB_REF": "refs/tags/v01.1.0"}, "Only stable"),
    ({"GITHUB_RUN_ATTEMPT": "1\ninjected=value"}, "Invalid run identity"),
])
def test_untrusted_or_ambiguous_publish_inputs_fail_without_outputs(
        bash, source_repo, tmp_path, overrides, reason):
    result, outputs = prepare(bash, source_repo, tmp_path, **overrides)
    assert result.returncode != 0
    assert reason in result.stderr
    assert outputs == {}


def test_commit_outside_main_is_rejected(bash, source_repo, tmp_path):
    _, _, _, foreign, _ = source_repo
    result, outputs = prepare(bash, source_repo, tmp_path, REQUESTED_COMMIT=foreign)
    assert result.returncode != 0
    assert "main history" in result.stderr
    assert outputs == {}


def test_tag_changed_since_event_is_rejected(bash, source_repo, tmp_path):
    _, _, current, _, _ = source_repo
    result, outputs = prepare(bash, source_repo, tmp_path, GITHUB_EVENT_NAME="push",
                              GITHUB_REF="refs/tags/v0.1.0", GITHUB_SHA=current)
    assert result.returncode != 0
    assert "triggering commit" in result.stderr
    assert outputs == {}


@pytest.mark.parametrize("filename", [
    "prepare-image.sh", "smoke-test.sh", "publish-stable-image.sh", "create-github-release.sh"
])
def test_publishing_scripts_have_valid_bash_syntax(bash, filename):
    subprocess.run([bash, "-n", (ROOT / "release" / filename).as_posix()], check=True)


def test_release_notes_extract_only_the_exact_version_section(tmp_path):
    changelog = tmp_path / "CHANGELOG.md"
    output = tmp_path / "notes.md"
    changelog.write_text("""# Changelog

## [Unreleased]

- Future work.

## [0.1.0] - 2026-10-10

### Added

- First release feature.

## [0.0.9]

- Previous release feature.
""", encoding="utf-8")
    result = subprocess.run([
        sys.executable, str(ROOT / "release/extract-release-notes.py"), "--changelog", str(changelog),
        "--tag", "v0.1.0", "--output", str(output)
    ], text=True, capture_output=True)
    assert result.returncode == 0, result.stderr
    notes = output.read_text(encoding="utf-8")
    assert "First release feature." in notes
    assert "Future work." not in notes and "Previous release feature." not in notes
    assert "ghcr.io/ikuo-310/genzoroom:v0.1.0" in notes
    assert "docs/deployment.md#install-the-ghcr-distribution-without-cloning-source" in notes


@pytest.mark.parametrize("section", ["missing", "empty", "duplicate"])
def test_release_notes_reject_missing_ambiguous_or_empty_version_sections(tmp_path, section):
    changelog = tmp_path / "CHANGELOG.md"
    output = tmp_path / "notes.md"
    contents = {
        "missing": "# Changelog\n\n## [Unreleased]\n\n- Work.\n",
        "empty": "# Changelog\n\n## [v0.1.0]\n\n## [Unreleased]\n",
        "duplicate": "# Changelog\n\n## [v0.1.0]\n\n- A.\n\n## [0.1.0]\n\n- B.\n",
    }[section]
    changelog.write_text(contents, encoding="utf-8")
    result = subprocess.run([
        sys.executable, str(ROOT / "release/extract-release-notes.py"), "--changelog", str(changelog),
        "--tag", "v0.1.0", "--output", str(output)
    ], text=True, capture_output=True)
    assert result.returncode != 0
    assert not output.exists()


@pytest.mark.parametrize("current,target,expected", [
    ("0.0.0-validation", "v0.1.0", "newer"),
    ("v0.1.0", "v0.2.0", "newer"),
    ("v0.2.0", "v0.2.0", "same"),
    ("v0.3.0", "v0.2.0", "older"),
    ("v1.99999999999999999999.0", "v2.0.0", "newer"),
])
def test_latest_release_comparison_is_semver_monotonic(current, target, expected):
    result = subprocess.run([
        sys.executable, str(ROOT / "release/compare-release-versions.py"), current, target
    ], text=True, capture_output=True)
    assert result.returncode == 0, result.stderr
    assert result.stdout.strip() == expected


def test_release_workflow_gates_stable_aliases_and_release_on_smoke_tested_image():
    workflow = (ROOT / ".github/workflows/publish-image.yml").read_text(encoding="utf-8")
    stable = workflow.index("- name: Publish immutable version and monotonic latest tags")
    alpha = workflow.index("- name: Publish alpha only for the latest main image")
    release_job = workflow.index("  release:\n")
    smoke = workflow.index("- name: Verify startup, storage and graceful shutdown before publishing")
    assert smoke < stable < alpha < release_job
    assert "if: needs.prepare.outputs.channel == 'validation'" in workflow
    assert "if: needs.prepare.outputs.channel == 'stable'" in workflow
    assert "if: needs.prepare.outputs.channel == 'stable'" in workflow[release_job:]
    assert "packages: write" in workflow[:release_job]
    release_permissions = workflow[release_job:].split("permissions:", 1)[1].split("steps:", 1)[0]
    assert "contents: write" in release_permissions and "packages: write" not in release_permissions
    assert "needs: [prepare, publish]" in workflow[release_job:]
    assert "GITHUB_TOKEN" in workflow[release_job:]
    assert "Require complete release notes for stable tags" in workflow
    assert "publish-stable-image.sh" in workflow
    assert "tags:\n      - 'v*.*.*'" in workflow
    assert "LATEST_REF: ghcr.io/ikuo-310/genzoroom:latest" in workflow


def test_stable_publish_preserves_fixed_tags_and_verifies_latest_digest():
    script = (ROOT / "release/publish-stable-image.sh").read_text(encoding="utf-8")
    assert "Refusing to reuse or overwrite immutable image tag" in script
    assert "reused_after_smoke" in script and "bash release/smoke-test.sh" in script
    assert "docker pull \"$IMAGE_REF\"" in script
    assert "docker push \"$LATEST_REF\"" in script
    assert "compare-release-versions.py" in script
    assert '[[ "$latest_digest" == "$fixed_digest" ]]' in script
    assert "retained_newer_release" in script
    assert "docker build " not in script


def test_github_release_retry_verifies_existing_release_without_overwriting_it():
    script = (ROOT / "release/create-github-release.sh").read_text(encoding="utf-8")
    assert "gh release view" in script
    assert "release_status=reused" in script
    assert "gh release create" in script and "--verify-tag" in script
    assert "--notes-file" in script
    assert "gh release edit" not in script and "gh release delete" not in script


def test_release_workflow_passes_matching_metadata_to_both_build_outputs():
    workflow = (ROOT / ".github/workflows/publish-image.yml").read_text()
    dockerfile = (ROOT / "Dockerfile.release").read_text()
    script = (ROOT / "release/prepare-image.sh").read_text()
    for value in ("GENZOROOM_CHANNEL", "GENZOROOM_VERSION", "GENZOROOM_COMMIT"):
        assert f"{value}=${{{{ env.{value} }}}}" in workflow
        assert value in dockerfile
    assert "version=$image_tag" in script and "channel=stable" in script
    assert "channel=validation" in script and "version=0.0.0-validation" in script
    assert "org.opencontainers.image.revision=${{ needs.prepare.outputs.commit }}" in workflow
    assert "org.opencontainers.image.version=${{ needs.prepare.outputs.version }}" in workflow


def test_alpha_alias_is_smoke_gated_serialized_and_reuses_the_tested_image():
    workflow = (ROOT / ".github/workflows/publish-image.yml").read_text()
    smoke = workflow.index("- name: Verify startup, storage and graceful shutdown before publishing")
    unique_push = workflow.index("- name: Publish the smoke-tested validation image")
    alpha_push = workflow.index("- name: Publish alpha only for the latest main image")
    assert smoke < unique_push < alpha_push
    assert "group: publish-${{ github.repository }}-${{ github.event_name }}" in workflow
    assert "cancel-in-progress: false" in workflow
    assert "alpha_eligible: ${{ steps.source.outputs.alpha_eligible }}" in workflow
    assert 'if [[ "$ALPHA_ELIGIBLE" != true ]]' in workflow
    assert "git fetch --quiet --no-tags origin main" in workflow
    assert 'if [[ "$latest_main" != "$EXPECTED_REVISION" ]]' in workflow
    assert 'docker image tag "$IMAGE_REF" "$ALPHA_REF"' in workflow
    assert 'docker push "$ALPHA_REF"' in workflow
    assert 'docker buildx imagetools inspect --raw "$IMAGE_REF"' in workflow
    assert 'docker buildx imagetools inspect --raw "$ALPHA_REF"' in workflow
    assert "Publish the smoke-tested validation image" in workflow
    assert "push: false" in workflow


def test_alpha_publish_run_block_has_valid_bash_syntax(bash, tmp_path):
    workflow = (ROOT / ".github/workflows/publish-image.yml").read_text()
    block = workflow.split("- name: Publish alpha only for the latest main image\n", 1)[1]
    run_block = block.split("        run: |\n", 1)[1].split("\n      - name:", 1)[0]
    script = "\n".join(line[10:] if line.startswith("          ") else line for line in run_block.splitlines()) + "\n"
    script_path = tmp_path / "publish-alpha.sh"
    script_path.write_text(script)
    subprocess.run([bash, "-n", str(script_path)], check=True)


def test_release_smoke_checks_frontend_backend_and_oci_build_identity():
    smoke = (ROOT / "release/smoke-test.sh").read_text()
    assert "-p 127.0.0.1::3190" in smoke
    assert 'GENZOROOM_ALLOWED_CIDRS=$gateway/32' in smoke
    assert 'client.getresponse().status == 403' in smoke
    assert 'docker port "$container" 3190/tcp' in smoke
    assert '"${GENZOROOM_CHANNEL:?Set GENZOROOM_CHANNEL}"' in smoke
    assert '"${GENZOROOM_VERSION:?Set GENZOROOM_VERSION}"' in smoke
    assert '"${GENZOROOM_COMMIT:?Set GENZOROOM_COMMIT}"' in smoke
    assert "from build_info import BUILD_INFO" in smoke
    assert "Path(\"/usr/share/nginx/html/assets\").glob(\"*.js\")" in smoke
    assert "org.opencontainers.image.version" in smoke


@pytest.fixture
def compose(tmp_path):
    docker = shutil.which("docker")
    if not docker:
        pytest.skip("Docker Compose CLI is required for interpolation checks; Engine is not needed")
    empty_env = tmp_path / "empty.env"
    empty_env.write_text("")

    def config(files, **overrides):
        env = {**os.environ,
               "GENZOROOM_ALLOWED_CIDRS": "192.0.2.0/24,2001:db8::/64",
               "GENZOROOM_PERSIST_ROOT": tmp_path.as_posix(), "GENZOROOM_PORT": "",
               "IMMICH_DOCKER_NETWORK": "existing-immich", "IMMICH_URL": "http://immich:2283",
               "IMMICH_API_KEY": "test-key-not-a-real-secret", **overrides}
        args = [docker, "compose", "--env-file", str(empty_env), "-p", "distribution-test"]
        for filename in files:
            args.extend(["-f", str(ROOT / filename)])
        return subprocess.run([*args, "config", "--format", "json"], cwd=ROOT,
                              env=env, text=True, capture_output=True)
    return config


def resolved(result):
    assert result.returncode == 0, result.stderr
    return json.loads(result.stdout)


@pytest.mark.parametrize("tag,expected", [("", "latest"), ("v1.2.3", "v1.2.3")])
@pytest.mark.parametrize("port,expected_port", [("", "3190"), ("3191", "3191")])
def test_distribution_compose_defaults_to_latest_and_allows_release_tag(compose, tag, expected, port, expected_port):
    service = resolved(compose(["compose.release.yml"], GENZOROOM_IMAGE_TAG=tag,
                               GENZOROOM_PORT=port))["services"]["genzoroom"]
    assert "build" not in service
    assert service["image"] == f"ghcr.io/ikuo-310/genzoroom:{expected}"
    assert len(service["ports"]) == 1
    assert str(service["ports"][0]["published"]) == expected_port
    assert service["ports"][0]["target"] == 3190
    assert service["restart"] == "unless-stopped"
    assert service["stop_grace_period"] == "1m15s"
    assert service["cap_drop"] == ["ALL"]
    assert service["security_opt"] == ["no-new-privileges:true"]
    assert service["volumes"][0]["target"] == "/genzoroom"
    assert service["volumes"][0]["type"] == "bind"
    assert service["volumes"][0]["bind"]["create_host_path"] is False
    assert service["networks"] == {"default": None}
    assert service["environment"] == {"GENZOROOM_ALLOWED_CIDRS": "192.0.2.0/24,2001:db8::/64",
                                       "IMMICH_API_KEY": "test-key-not-a-real-secret",
                                       "IMMICH_URL": "http://immich:2283"}


def test_optional_immich_network_override_uses_existing_external_network(compose):
    combined = resolved(compose(["compose.release.yml", "compose.release.immich-network.yml"]))
    assert set(combined["services"]["genzoroom"]["networks"]) == {"default", "immich"}
    assert combined["networks"]["immich"]["name"] == "existing-immich"
    assert combined["networks"]["immich"]["external"] is True
    assert "outbound" not in combined["networks"]


@pytest.mark.parametrize("variable,files", [
    ("GENZOROOM_ALLOWED_CIDRS", ["docker-compose.yml"]),
    ("GENZOROOM_ALLOWED_CIDRS", ["compose.release.yml"]),
    ("GENZOROOM_PERSIST_ROOT", ["compose.release.yml"]),
    ("IMMICH_DOCKER_NETWORK", ["compose.release.yml", "compose.release.immich-network.yml"]),
])
def test_distribution_compose_refuses_missing_required_values(compose, variable, files):
    result = compose(files, **{variable: ""})
    assert result.returncode != 0
    assert variable in result.stderr


def test_development_network_override_keeps_policy_at_frontend(compose):
    services = resolved(compose(["docker-compose.yml", "docker-compose.immich-network.yml"]))["services"]
    assert services["frontend"]["environment"] == {"GENZOROOM_ALLOWED_CIDRS": "192.0.2.0/24,2001:db8::/64"}
    assert set(services["backend"]["networks"]) == {"api", "outbound", "immich"}
    assert not services["backend"].get("ports")
