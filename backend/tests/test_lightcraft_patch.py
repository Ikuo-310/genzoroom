import hashlib
import importlib.util
import json
from pathlib import Path
import subprocess
import sys

import pytest

spec = importlib.util.spec_from_file_location("lightcraft_build", Path(__file__).parents[2] / "native/lightcraft/build.py")
build = importlib.util.module_from_spec(spec)
spec.loader.exec_module(build)


def test_manifest_patch_digest_and_targets():
    value = build.manifest()
    assert value["version"] == "0.24.0"
    assert value["commit"] == "3fce8cc399e982319f362c7d819221fd1b379562"
    assert value['wholeFrameContract'] == 1
    assert value['histogramContract'] == 1
    assert value['waveformContract'] == 2
    assert len(value["patches"]) == 1
    patch = (build.ROOT / value["patches"][0]["file"]).read_text(encoding="utf-8")
    assert '"include_frame"' in patch
    assert all(f"a/{target}" in patch for target in value["patches"][0]["targets"])
    assert 'GEOMETRY_DESCRIPTOR_CONTRACT: u64 = 2' in patch


@pytest.mark.parametrize('changes', [
    {'wholeFrameContract': True}, {'wholeFrameContract': 2},
    {'developmentTargetDir': None}, {'developmentTargetDir': '../target'},
    {'cropEditContract': True}, {'cropEditContract': 2},
    {'histogramContract': True}, {'histogramContract': 2},
    {'waveformContract': True}, {'waveformContract': 1}, {'waveformContract': 3}, {'waveformContract': None},
])
def test_whole_frame_manifest_rejects_invalid_contract_or_target(tmp_path, changes):
    path = tmp_path / 'manifest.json'
    path.write_text(json.dumps({**build.manifest(), **changes}), encoding='utf-8')
    expected = 'invalid (?:histogram|waveform) contract' if 'histogramContract' in changes or 'waveformContract' in changes else 'invalid Whole Frame contract'
    with pytest.raises(ValueError, match=expected):
        build.manifest(path)


def test_whole_frame_manifest_requires_waveform_contract_with_histogram(tmp_path):
    value = build.manifest()
    del value['waveformContract']
    path = tmp_path / 'manifest.json'
    path.write_text(json.dumps(value), encoding='utf-8')

    with pytest.raises(ValueError, match='invalid waveform contract'):
        build.manifest(path)


def test_whole_frame_receipt_claims_only_managed_preview_contracts(tmp_path):
    binary = tmp_path / 'engine.exe'
    binary.write_bytes(b'fixture executable')
    receipt = build.receipt(binary, build.manifest())
    assert receipt['wholeFrameContract'] == 1
    assert receipt['cropEditContract'] == 1
    assert receipt['binarySha256'] == hashlib.sha256(binary.read_bytes()).hexdigest()
    assert receipt['beforeAfterContract'] == receipt['draftContract'] == receipt['regionContract'] == 1
    assert receipt['geometryDescriptorContract'] == 2
    assert not {'beforeContract', 'previewContract'} & receipt.keys()
    assert receipt['wbContract'] == 1
    assert receipt['pointColorRangeContract'] == 1
    assert receipt['sharpenPreviewContract'] == 1
    assert receipt['histogramContract'] == 1
    assert receipt['waveformContract'] == 2


@pytest.mark.parametrize('value', [True, 2, None])
def test_sharpen_preview_manifest_rejects_invalid_contract(tmp_path, value):
    path = tmp_path / 'manifest.json'
    path.write_text(json.dumps({**build.manifest(), 'sharpenPreviewContract': value}), encoding='utf-8')
    with pytest.raises(ValueError, match='invalid sharpening preview contract'):
        build.manifest(path)


def test_archived_020_manifest_preserves_the_scope_managed_tuple():
    value = build.manifest(build.ROOT / 'versions/0.20.0.json')
    assert value['version'] == '0.20.0'
    assert value['commit'] == '192ff72923c39e6623f2c7ff67ab3a119deb8071'
    assert value['patches'][0]['sha256'] == 'bf4f348a545c83d46e3c80daa747aa8b0212479df558490441a3256946d36b4a'
    assert value['waveformContract'] == 2 and value['vectorscopeContract'] == 1


def test_archived_010_manifest_and_patch_remain_reproducible():
    value = build.manifest(build.ROOT / 'versions/0.10.0.json')
    assert value['version'] == '0.10.0'
    assert value['patches'][0]['sha256'] == '6d2e4113001aa8d9661ac706857191b2286ca420e4987be987bf55b6462609dc'


def test_archived_014_manifest_preserves_the_previous_managed_tuple():
    value = build.manifest(build.ROOT / 'versions/0.14.0.json')
    assert value['version'] == '0.14.0'
    assert value['commit'] == '03c88c166c054c009db2a47187d59991f6232b85'
    assert value['patches'][0]['sha256'] == '9308d0663de3e4d1f6fd65e564fb04cc7ac1c993b5c1a2aae29ef1f72b521063'
    assert value['contracts'] == {'before': 1, 'preview': 1, 'region': 1, 'wb': 1}
    assert value['geometryDescriptorContract'] == 2


def test_archived_018_manifest_preserves_the_crop_managed_tuple():
    value = build.manifest(build.ROOT / 'versions/0.18.0.json')
    assert value['version'] == '0.18.0'
    assert value['commit'] == '32d569ad5d19a6b55cf8d5c077127faa0f44a83b'
    assert value['patches'][0]['sha256'] == '2efba419baca52467cef95a3a8160be3098d94fba848e28ac2951163dc556ebc'
    assert value['cropEditContract'] == 1
    assert value['geometryDescriptorContract'] == 2


@pytest.mark.parametrize('changes', [
    {'contracts': {'before': 1, 'preview': 1, 'region': 1, 'wb': True}},
    {'contracts': {'before': 1, 'preview': 1, 'region': 1, 'wb': 2}},
    {'developmentTargetDir': None}, {'developmentTargetDir': 'target'},
    {'developmentTargetDir': '../target'}, {'developmentTargetDir': 'target/release'},
    {'cropEditContract': True}, {'cropEditContract': 2},
    {'lensProfileInfoContract': True}, {'lensProfileInfoContract': 2},
])
def test_wb_manifest_requires_a_supported_contract_and_independent_target(tmp_path, changes):
    value = {**build.manifest(build.ROOT / 'versions/0.18.0.json'), **changes}
    path = tmp_path / 'manifest.json'
    path.write_text(json.dumps(value), encoding='utf-8')
    with pytest.raises(ValueError, match='unsupported managed contracts|invalid managed development target|unsupported crop editing contract|unsupported lens profile information contract'):
        build.manifest(path)


def test_wb_receipt_adds_only_the_independent_wb_contract(tmp_path):
    binary = tmp_path / 'engine.exe'
    binary.write_bytes(b'fixture executable')
    value = build.manifest(build.ROOT / 'versions/0.18.0.json')
    actual = build.receipt(binary, value)
    assert actual['wbContract'] == 1
    assert actual['cropEditContract'] == 1
    assert all(actual[key] == 1 for key in ('beforeContract', 'previewContract', 'regionContract'))
    assert actual['geometryDescriptorContract'] == 2
    assert actual['binarySha256'] == hashlib.sha256(binary.read_bytes()).hexdigest()
    without_wb = {**value, 'contracts': {'before': 1, 'preview': 1, 'region': 1}}
    assert 'wbContract' not in build.receipt(binary, without_wb)


def test_browser_identity_is_generated_from_the_managed_manifest():
    source = build.ROOT / 'sync_identity.py'
    spec = importlib.util.spec_from_file_location('sync_identity', source)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    assert (build.ROOT.parents[1] / 'frontend/src/lightcraftEngine.ts').read_text(encoding='utf-8') == module.identity_source(build.manifest())


@pytest.mark.parametrize('version', ['0.10.0', '0.14.0', '0.18.0', '0.18.1'])
def test_shared_region_artifact_gate_cannot_be_skipped_by_version(tmp_path, monkeypatch, version):
    shared = tmp_path / 'repository'
    managed = shared / 'native/lightcraft'
    managed.mkdir(parents=True)
    source = tmp_path / 'upstream'
    for native, original in [('region_schema.json', 'frontend/src/rawRegion.schema.json'),
                             ('region_contract.json', 'frontend/src/rawRegionContract.json'),
                             ('region_fixtures.json', 'frontend/src/test-fixtures/raw-region-v1.json'),
                             ('region_schema.json', 'backend/raw_region_schema.json')]:
        target = source / 'crates/mcp/src' / native
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_bytes(b'{}\n')
        expected = shared / original
        expected.parent.mkdir(parents=True, exist_ok=True)
        expected.write_bytes(b'{}\n')
    monkeypatch.setattr(build, 'ROOT', managed)
    monkeypatch.setattr(build, 'source_state', lambda *_: 'patched')
    spec = {'version': version, 'geometryDescriptorContract': 2}
    assert build.prepare(source, spec) == 'patched'
    (source / 'crates/mcp/src/region_schema.json').write_bytes(b'{"foreign":true}\n')
    with pytest.raises(ValueError, match='shared contract artifact mismatch'):
        build.prepare(source, spec)


def test_patch_apply_verify_duplicate_and_unknown_changes_fail_closed(tmp_path, monkeypatch):
    source = tmp_path / "source"
    source.mkdir()
    def git(*args):
        return subprocess.check_output(["git", "-C", str(source), *args])
    git("init", "-q")
    (source / "fixture.txt").write_text("original\n", encoding="utf-8")
    git("add", "fixture.txt")
    git("-c", "user.name=fixture", "-c", "user.email=fixture@example.invalid", "commit", "-qm", "fixture")
    commit = git("rev-parse", "HEAD").decode().strip()
    (source / "fixture.txt").write_text("patched\n", encoding="utf-8")
    patch = git("diff", "--binary", "--full-index", "--no-ext-diff", "--no-color")
    (source / "fixture.txt").write_text("original\n", encoding="utf-8")
    patches = tmp_path / "patches"
    patches.mkdir()
    (patches / "fixture.patch").write_bytes(patch)
    monkeypatch.setattr(build, "ROOT", patches)
    value = {"version": "fixture", "commit": commit, "patches": [
        {"file": "fixture.patch", "sha256": hashlib.sha256(patch).hexdigest()}]}
    (patches / "manifest.json").write_text(json.dumps(value), encoding="utf-8")
    assert build.manifest() == value
    assert build.prepare(source, value) == "upstream"
    assert build.prepare(source, value, apply=True) == "patched"
    with pytest.raises(ValueError, match="already applied"):
        build.prepare(source, value, apply=True)
    (source / "fixture.txt").write_text("partial or foreign edit\n", encoding="utf-8")
    with pytest.raises(ValueError, match="unrecognized changes"):
        build.prepare(source, value)
    with pytest.raises(ValueError, match="HEAD differs"):
        build.prepare(source, {**value, "commit": "0" * 40})
    (source / "fixture.txt").write_text("original\n", encoding="utf-8")
    (patches / "fixture.patch").write_bytes(patch.replace(b"-original", b"-not-the-upstream-content"))
    with pytest.raises(subprocess.CalledProcessError):
        build.prepare(source, value, apply=True)
    assert (source / "fixture.txt").read_text(encoding="utf-8") == "original\n"
    assert build.source_state(source, value) == "upstream"
    (patches / "fixture.patch").write_bytes(patch + b"tampered")
    with pytest.raises(ValueError, match="digest mismatch"):
        build.manifest()


def test_replaced_binary_is_rejected_before_execution(tmp_path, monkeypatch):
    binary = tmp_path / "engine.exe"
    binary.write_bytes(b"verified-build")
    spec = build.manifest()
    binary.with_suffix(".genzoroom.json").write_text(json.dumps(build.receipt(binary, spec)), encoding="utf-8")
    binary.write_bytes(b"replaced-binary")
    monkeypatch.setattr(sys, "argv", ["build.py", "--binary", str(binary)])
    monkeypatch.setattr(build, "probe", lambda _: pytest.fail("a replaced binary must not run"))
    with pytest.raises(ValueError, match="receipt mismatch"):
        build.main()


def test_managed_new_source_joins_diff_without_admitting_untracked_files(tmp_path, monkeypatch):
    source = tmp_path / "source"
    source.mkdir()
    def git(*args):
        return subprocess.check_output(["git", "-C", str(source), *args])
    git("init", "-q")
    (source / "base.txt").write_text("upstream\n", encoding="utf-8")
    git("add", "base.txt")
    git("-c", "user.name=fixture", "-c", "user.email=fixture@example.invalid", "commit", "-qm", "fixture")
    commit = git("rev-parse", "HEAD").decode().strip()
    added = source / "managed.rs"
    added.write_text("managed source\n", encoding="utf-8")
    git("add", "--intent-to-add", "managed.rs")
    patch = git("diff", "--binary", "--full-index", "--no-ext-diff", "--no-color")
    git("rm", "--cached", "-f", "managed.rs")
    added.unlink()
    patches = tmp_path / "patches"
    patches.mkdir()
    (patches / "fixture.patch").write_bytes(patch)
    monkeypatch.setattr(build, "ROOT", patches)
    value = {"version": "fixture", "commit": commit, "patches": [
        {"file": "fixture.patch", "sha256": hashlib.sha256(patch).hexdigest()}]}
    assert build.prepare(source, value, apply=True) == "patched"
    assert not git("diff", "--cached", "--name-only").strip()
    assert not git("ls-files", "--others", "--exclude-standard").strip()
    with pytest.raises(ValueError, match="already applied"):
        build.prepare(source, value, apply=True)
    (source / "unmanaged.rs").write_text("not managed\n", encoding="utf-8")
    with pytest.raises(ValueError, match="untracked source"):
        build.source_state(source, value)
