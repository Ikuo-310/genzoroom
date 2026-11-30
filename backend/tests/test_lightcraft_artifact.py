import asyncio
import hashlib
import json
import threading

import pytest

from lightcraft_artifact import ENGINE_VERSION, MANAGED, managed_manifest, resolve_managed_executable, verified_artifact
from tests.test_lightcraft_runtime import make_manager
from tests.test_lightcraft_mcp import until


def write_receipt(executable, **changes):
    digest = hashlib.sha256(executable.read_bytes()).hexdigest()
    value = {**{key: MANAGED[key] for key in ('version', 'commit', 'patches')},
             'binarySha256': digest, 'wholeFrameContract': 1,
             **{key: 1 for key in ('cropEditContract', 'beforeAfterContract', 'draftContract')
                if MANAGED.get(key) == 1},
             **({'regionContract': 1, 'geometryDescriptorContract': MANAGED['geometryDescriptorContract']}
                if MANAGED.get('regionContract') == 1 else {}),
             **({'wbContract': 1} if MANAGED.get('wbContract') == 1 else {}),
             **({'pointColorRangeContract': 1} if MANAGED.get('pointColorRangeContract') == 1 else {}),
             **({'sharpenPreviewContract': 1} if MANAGED.get('sharpenPreviewContract') == 1 else {}),
             **({'headlessResidentContract': 1} if MANAGED.get('headlessResidentContract') == 1 else {}),
             'histogramContract': 1, 'waveformContract': 2, 'vectorscopeContract': 1, **changes}
    executable.with_suffix('.genzoroom.json').write_text(json.dumps(value), encoding='utf-8')
    return digest


@pytest.mark.parametrize('changes', [
    {'version': '0.10.0'}, {'commit': 'a' * 40}, {'binarySha256': 'b' * 64},
    {'patches': []}, {'wholeFrameContract': True}, {'wholeFrameContract': 2}, {'wholeFrameContract': None},
    {'cropEditContract': True}, {'cropEditContract': 2}, {'cropEditContract': None},
    {'beforeAfterContract': True}, {'beforeAfterContract': 2}, {'beforeAfterContract': None},
    {'draftContract': True}, {'draftContract': 2}, {'draftContract': None},
    {'beforeContract': 1}, {'regionContract': 2}, {'geometryDescriptorContract': 1},
    {'wbContract': True}, {'wbContract': 2}, {'wbContract': None},
    {'pointColorRangeContract': True}, {'pointColorRangeContract': 2}, {'pointColorRangeContract': None},
    {'sharpenPreviewContract': True}, {'sharpenPreviewContract': 2}, {'sharpenPreviewContract': None},
    {'headlessResidentContract': True}, {'headlessResidentContract': 2}, {'headlessResidentContract': None},
    {'histogramContract': True}, {'histogramContract': 2}, {'histogramContract': None},
    {'waveformContract': True}, {'waveformContract': 1}, {'waveformContract': 3}, {'waveformContract': None},
    {'vectorscopeContract': True}, {'vectorscopeContract': 2}, {'vectorscopeContract': None},
])
def test_receipt_mismatch_never_claims_a_managed_version(tmp_path, changes):
    executable = tmp_path / 'engine.exe'
    executable.write_bytes(b'actual engine')
    digest = write_receipt(executable, **changes)
    assert verified_artifact(executable, digest, ENGINE_VERSION) is None


def test_missing_malformed_and_replaced_binary_receipts(tmp_path):
    executable = tmp_path / 'engine.exe'
    executable.write_bytes(b'actual engine')
    digest = hashlib.sha256(executable.read_bytes()).hexdigest()
    assert verified_artifact(executable, digest, ENGINE_VERSION) is None
    executable.with_suffix('.genzoroom.json').write_text('{', encoding='utf-8')
    assert verified_artifact(executable, digest, ENGINE_VERSION) is None
    write_receipt(executable)
    assert verified_artifact(executable, digest, ENGINE_VERSION)['version'] == ENGINE_VERSION
    assert verified_artifact(executable, 'c' * 64, ENGINE_VERSION) is None


def test_receipt_without_whole_frame_contract_is_not_managed(tmp_path):
    executable = tmp_path / 'engine.exe'
    executable.write_bytes(b'actual engine')
    digest = write_receipt(executable)
    path = executable.with_suffix('.genzoroom.json')
    receipt = json.loads(path.read_text(encoding='utf-8'))
    del receipt['wholeFrameContract']
    path.write_text(json.dumps(receipt), encoding='utf-8')
    assert verified_artifact(executable, digest, ENGINE_VERSION) is None


def test_receipt_without_point_color_range_contract_is_not_managed(tmp_path):
    executable = tmp_path / 'engine.exe'
    executable.write_bytes(b'actual engine')
    digest = write_receipt(executable)
    path = executable.with_suffix('.genzoroom.json')
    receipt = json.loads(path.read_text(encoding='utf-8'))
    del receipt['pointColorRangeContract']
    path.write_text(json.dumps(receipt), encoding='utf-8')
    assert verified_artifact(executable, digest, ENGINE_VERSION) is None


def test_receipt_without_sharpen_preview_contract_is_not_managed(tmp_path):
    executable = tmp_path / 'engine.exe'
    executable.write_bytes(b'actual engine')
    digest = write_receipt(executable)
    path = executable.with_suffix('.genzoroom.json')
    receipt = json.loads(path.read_text(encoding='utf-8'))
    del receipt['sharpenPreviewContract']
    path.write_text(json.dumps(receipt), encoding='utf-8')
    assert verified_artifact(executable, digest, ENGINE_VERSION) is None


def test_receipt_without_crop_edit_contract_is_not_managed(tmp_path):
    executable = tmp_path / 'engine.exe'
    executable.write_bytes(b'actual engine')
    digest = write_receipt(executable)
    path = executable.with_suffix('.genzoroom.json')
    receipt = json.loads(path.read_text(encoding='utf-8'))
    del receipt['cropEditContract']
    path.write_text(json.dumps(receipt), encoding='utf-8')
    assert verified_artifact(executable, digest, ENGINE_VERSION) is None


def test_receipt_without_headless_resident_contract_is_not_managed(tmp_path):
    executable = tmp_path / 'engine.exe'
    executable.write_bytes(b'actual engine')
    digest = write_receipt(executable)
    path = executable.with_suffix('.genzoroom.json')
    receipt = json.loads(path.read_text(encoding='utf-8'))
    del receipt['headlessResidentContract']
    path.write_text(json.dumps(receipt), encoding='utf-8')
    assert verified_artifact(executable, digest, ENGINE_VERSION) is None


def test_receipt_without_histogram_contract_is_not_managed(tmp_path):
    executable = tmp_path / 'engine.exe'
    executable.write_bytes(b'actual engine')
    digest = write_receipt(executable)
    path = executable.with_suffix('.genzoroom.json')
    receipt = json.loads(path.read_text(encoding='utf-8'))
    del receipt['histogramContract']
    path.write_text(json.dumps(receipt), encoding='utf-8')
    assert verified_artifact(executable, digest, ENGINE_VERSION) is None


def test_receipt_without_waveform_contract_is_not_managed(tmp_path):
    executable = tmp_path / 'engine.exe'
    executable.write_bytes(b'actual engine')
    digest = write_receipt(executable)
    path = executable.with_suffix('.genzoroom.json')
    receipt = json.loads(path.read_text(encoding='utf-8'))
    del receipt['waveformContract']
    path.write_text(json.dumps(receipt), encoding='utf-8')
    assert verified_artifact(executable, digest, ENGINE_VERSION) is None


def test_receipt_without_vectorscope_contract_is_not_managed(tmp_path):
    executable = tmp_path / 'engine.exe'
    executable.write_bytes(b'actual engine')
    digest = write_receipt(executable)
    path = executable.with_suffix('.genzoroom.json')
    receipt = json.loads(path.read_text(encoding='utf-8'))
    del receipt['vectorscopeContract']
    path.write_text(json.dumps(receipt), encoding='utf-8')
    assert verified_artifact(executable, digest, ENGINE_VERSION) is None


@pytest.mark.parametrize('contract', ['beforeAfterContract', 'draftContract'])
def test_receipt_without_preview_contract_is_not_managed(tmp_path, contract):
    executable = tmp_path / 'engine.exe'
    executable.write_bytes(b'actual engine')
    digest = write_receipt(executable)
    path = executable.with_suffix('.genzoroom.json')
    receipt = json.loads(path.read_text(encoding='utf-8'))
    del receipt[contract]
    path.write_text(json.dumps(receipt), encoding='utf-8')
    assert verified_artifact(executable, digest, ENGINE_VERSION) is None


def test_runtime_attestation_belongs_only_to_the_ready_generation(tmp_path):
    async def run():
        manager, _, _ = make_manager(tmp_path)
        write_receipt(tmp_path / 'lightcraft-cli.exe')
        assert manager.artifact_info() is None
        await manager.start()
        await until(lambda: manager.status().state == 'ready')
        assert manager.artifact_info()['version'] == ENGINE_VERSION
        assert manager.artifact_info()['histogramContract'] == 1
        assert manager.artifact_info()['waveformContract'] == 2
        assert manager.artifact_info()['vectorscopeContract'] == 1
        await manager.close()
        assert manager.artifact_info() is None
        (tmp_path / 'lightcraft-cli.genzoroom.json').write_text('{}', encoding='utf-8')
        await manager.start()
        await until(lambda: manager.status().state == 'ready')
        assert manager.artifact_info() is None
        await manager.close()
    asyncio.run(run())


def test_stalled_receipt_io_cannot_hold_the_loop_or_shutdown(tmp_path, monkeypatch):
    import lightcraft_runtime
    async def run():
        gate, entered = threading.Event(), threading.Event()
        def stalled(*_):
            entered.set()
            gate.wait(5)
            return None
        monkeypatch.setattr(lightcraft_runtime, 'verified_artifact', stalled)
        manager, _, launches = make_manager(tmp_path)
        await manager.start()
        try:
            await until(entered.is_set)
            await until(lambda: manager.status().state == 'failed')
            assert manager.status().error_code == 'lightcraft_startup_timeout'
            await asyncio.wait_for(manager.close(), .2)
            assert not launches
        finally:
            gate.set()
    asyncio.run(run())


def test_managed_executable_discovery_is_dev_only_and_manifest_bound(tmp_path):
    root = tmp_path / 'checkout'
    (root / '.git').mkdir(parents=True)
    manifest = root / 'native' / 'lightcraft' / 'manifest.json'
    manifest.parent.mkdir(parents=True)
    manifest.write_text(json.dumps(MANAGED), encoding='utf-8')
    executable = root / '.tmp' / f"lightcraft-{'.'.join(MANAGED['version'].split('.')[:2])}" / MANAGED['developmentTargetDir'] / 'release' / 'lightcraft-cli.exe'
    executable.parent.mkdir(parents=True)
    executable.write_bytes(b'managed executable')
    assert resolve_managed_executable({}, 'win32', project_root=root, frozen=False) == str(executable)
    assert resolve_managed_executable({'GENZOROOM_LIGHTCRAFT_EXE': 'custom.exe'}, 'win32',
                                      project_root=root, frozen=False) == 'custom.exe'
    assert resolve_managed_executable({}, 'win32', project_root=root, frozen=True) == ''
    assert resolve_managed_executable({}, 'linux', project_root=root, frozen=False) == ''

    exact = root / '.tmp' / f"lightcraft-{MANAGED['version']}" / MANAGED['developmentTargetDir'] / 'release' / 'lightcraft-cli.exe'
    exact.parent.mkdir(parents=True)
    exact.write_bytes(b'patch-version executable')
    assert resolve_managed_executable({}, 'win32', project_root=root, frozen=False) == str(exact)
    p1 = root / '.tmp' / f"lightcraft-{MANAGED['version']}-p1" / MANAGED['developmentTargetDir'] / 'release' / 'lightcraft-cli.exe'
    p1.parent.mkdir(parents=True)
    p1.write_bytes(b'p1 executable')
    assert resolve_managed_executable({}, 'win32', project_root=root, frozen=False) == str(p1)
    p3 = root / '.tmp' / f"lightcraft-{MANAGED['version']}-p3" / MANAGED['developmentTargetDir'] / 'release' / 'lightcraft-cli.exe'
    p3.parent.mkdir(parents=True)
    p3.write_bytes(b'p3 executable')
    assert resolve_managed_executable({}, 'win32', project_root=root, frozen=False) == str(p3)
    p3.unlink()
    p1.unlink()
    assert verified_artifact(exact, hashlib.sha256(exact.read_bytes()).hexdigest(), ENGINE_VERSION) is None
    exact.unlink()
    assert resolve_managed_executable({}, 'win32', project_root=root, frozen=False) == str(executable)

    write_receipt(executable)
    digest = hashlib.sha256(executable.read_bytes()).hexdigest()
    assert verified_artifact(executable, digest, ENGINE_VERSION)['version'] == ENGINE_VERSION
    executable.with_suffix('.genzoroom.json').unlink()
    assert verified_artifact(executable, digest, ENGINE_VERSION) is None
    assert resolve_managed_executable({}, 'win32', project_root=root, frozen=False) == str(executable)

    executable.with_suffix('.genzoroom.json').write_text('{}', encoding='utf-8')
    assert verified_artifact(executable, digest, ENGINE_VERSION) is None
    write_receipt(executable)
    assert verified_artifact(executable, '0' * 64, ENGINE_VERSION) is None
    write_receipt(executable, version='0.10.0')
    assert verified_artifact(executable, digest, ENGINE_VERSION) is None
    stale = root / '.tmp' / 'lightcraft-0.10' / 'target' / 'release' / 'lightcraft-cli.exe'
    stale.parent.mkdir(parents=True)
    stale.write_bytes(b'old')
    executable.unlink()
    executable.with_suffix('.genzoroom.json').unlink()
    assert resolve_managed_executable({}, 'win32', project_root=root, frozen=False) == ''

    manifest.write_text(json.dumps({**MANAGED, 'version': '0.10.0'}), encoding='utf-8')
    executable.parent.mkdir(parents=True, exist_ok=True)
    executable.write_bytes(b'managed executable')
    assert resolve_managed_executable({}, 'win32', project_root=root, frozen=False) == ''


def test_lightcraft_manager_attests_discovered_executable(monkeypatch, tmp_path):
    import lightcraft_runtime
    from tests.test_lightcraft_runtime import FAST, FakeProcess

    async def run():
        executable = tmp_path / 'managed.exe'
        executable.write_bytes(b'managed executable')
        write_receipt(executable)
        children = []
        async def spawn(*args, **kwargs):
            child = FakeProcess()
            children.append(child)
            return child
        monkeypatch.setattr(lightcraft_runtime, 'resolve_managed_executable', lambda *_: str(executable))
        manager = lightcraft_runtime.LightCraftManager(environment={'SYSTEMROOT': 'C:\\Windows'}, platform='win32',
                                                        spawn=spawn, timeouts=FAST)
        await manager.start()
        await until(lambda: manager.status().state == 'ready')
        assert manager.artifact_info()['version'] == ENGINE_VERSION
        assert manager.status().executable_sha256 == hashlib.sha256(executable.read_bytes()).hexdigest()
        await manager.close()
    asyncio.run(run())


def test_unattested_process_cannot_import_or_stamp_a_recipe_tuple(tmp_path):
    from lightcraft_mcp import LightCraftError
    from tests.test_lightcraft_raw import create
    async def run():
        raw, manager, children, files = await create(tmp_path)
        try:
            manager._artifact = None
            with pytest.raises(LightCraftError, match='raw_unverified_artifact'):
                await raw.open_raw('synthetic-source', files[0])
            assert not children[0].commands
        finally:
            await raw.close()
    asyncio.run(run())


@pytest.mark.parametrize(('contract_key', 'contract_value'), [
    ('waveformContract', None), ('waveformContract', 1),
    ('vectorscopeContract', None), ('vectorscopeContract', 2), ('vectorscopeContract', True),
])
def test_raw_entry_rejects_artifact_without_or_with_legacy_scope_contract(tmp_path, contract_key, contract_value):
    from lightcraft_mcp import LightCraftError
    from tests.test_lightcraft_raw import create

    async def run():
        raw, manager, children, files = await create(tmp_path)
        try:
            if contract_value is None:
                manager._artifact.pop(contract_key)
            else:
                manager._artifact[contract_key] = contract_value
            with pytest.raises(LightCraftError, match='raw_unverified_artifact'):
                await raw.open_raw('synthetic-source', files[0])
            assert not children[0].commands
        finally:
            await raw.close()

    asyncio.run(run())


@pytest.mark.parametrize('waveform_contract', [1, True, None])
def test_managed_manifest_rejects_legacy_or_invalid_waveform_contract(tmp_path, monkeypatch, waveform_contract):
    root = tmp_path / 'bundle'
    manifest = root / 'native' / 'lightcraft' / 'manifest.json'
    manifest.parent.mkdir(parents=True)
    value = {**MANAGED, 'waveformContract': waveform_contract}
    manifest.write_text(json.dumps(value), encoding='utf-8')
    monkeypatch.setattr('lightcraft_artifact.sys._MEIPASS', str(root), raising=False)

    with pytest.raises(ValueError, match='invalid managed LightCraft manifest'):
        managed_manifest()


def test_managed_manifest_rejects_missing_waveform_contract(tmp_path, monkeypatch):
    root = tmp_path / 'bundle'
    manifest = root / 'native' / 'lightcraft' / 'manifest.json'
    manifest.parent.mkdir(parents=True)
    value = dict(MANAGED)
    del value['waveformContract']
    manifest.write_text(json.dumps(value), encoding='utf-8')
    monkeypatch.setattr('lightcraft_artifact.sys._MEIPASS', str(root), raising=False)

    with pytest.raises(ValueError, match='invalid managed LightCraft manifest'):
        managed_manifest()


@pytest.mark.parametrize('contract', [None, True, 2])
def test_managed_manifest_rejects_missing_or_invalid_vectorscope_contract(tmp_path, monkeypatch, contract):
    root = tmp_path / 'bundle'
    manifest = root / 'native' / 'lightcraft' / 'manifest.json'
    manifest.parent.mkdir(parents=True)
    value = dict(MANAGED)
    if contract is None:
        del value['vectorscopeContract']
    else:
        value['vectorscopeContract'] = contract
    manifest.write_text(json.dumps(value), encoding='utf-8')
    monkeypatch.setattr('lightcraft_artifact.sys._MEIPASS', str(root), raising=False)

    with pytest.raises(ValueError, match='invalid managed LightCraft manifest'):
        managed_manifest()
