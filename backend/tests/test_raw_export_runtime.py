import asyncio
import copy
from uuid import uuid4

from tests.raw_recipe_fixtures import read_saved_recipe, seed_recipe_row
import pytest

import edit_store
import raw_recipe_store as raw
import export_runtime as runtime_module
import storage
from edit_store import enqueue_export_assets, list_export_queue
from export_artifact import ExportArtifact
from export_runtime import ExportRuntime, RegistrationResult
from export_runtime_store import (create_export_run, get_export_run, fail_export_item,
    retry_export_assets, begin_export_item, transition_export_item, request_export_stop)
from tests.test_export_queue import A, B, C, db as queue_db, save as save_jpeg
from tests.test_raw_recipe_store import identity, settings
from tests.test_export_runtime import Source, Family


@pytest.fixture
def db(queue_db, monkeypatch):
    monkeypatch.setattr(storage, "WINDOWS_STORAGE", True)
    return queue_db


def save_raw(asset=A, exposure=.7, revision=0, engine=None):
    key = identity(assetId=str(asset), **(engine or {}))
    defaults = settings()
    value = copy.deepcopy(defaults)
    value['light']['exposure'] = float(exposure)
    if exposure:
        for band in ('shadows', 'midtones', 'highlights'):
            value['grading'][band].update(hue=240, sat=25, lum=-4)
        value['grading'].update(blending=67, balance=-23)
    return seed_recipe_row(key, revision, uuid4(), value,
        import_defaults_fingerprint=raw._digest(raw._settings_json(defaults, 1)))


class MixedSource(Source):
    async def detail(self, asset_id):
        detail = await super().detail(asset_id)
        return detail.model_copy(update={'format':'PEF', 'is_raw':asset_id != B, 'filename':'IMG.PEF'})


class Recorder:
    def __init__(self, fail=False):
        self.calls=[]
        self.fail=fail
    async def register(self, source, artifact, context):
        self.calls.append((source,artifact,context))
        if self.fail:
            raise RuntimeError('registration failure')
        return RegistrationResult(uuid4())


def test_optics_frozen_recipe_reaches_export_and_registrar(db):
    saved = settings()
    saved['optics'].update(lens_profile=False, profile_distortion=0., profile_vignetting=100.,
        distortion=-35., vignetting=-40., remove_ca=True, ca_red=12., ca_blue=-15.,
        defringe_purple_amount=8., defringe_green_amount=6.)
    saved['crop']['geometry']['angle'] = 5.
    seed_recipe_row(identity(), 0, uuid4(), saved,
        import_defaults_fingerprint=raw._digest(raw._settings_json(settings(), 1)))
    enqueue_export_assets([A])
    calls, registrar = [], Recorder()

    async def artifact(request):
        calls.append(copy.deepcopy(request.settings))
        save_raw(exposure=2, revision=1)
        return ExportArtifact('IMG-Genzo04.jpg', b'raw-jpeg')

    async def run():
        runtime = ExportRuntime(source=MixedSource(), family=Family(), registrar=registrar, raw_artifact=artifact)
        run_id = await runtime.start([A])
        await runtime.wait()
        return get_export_run(run_id)

    result = asyncio.run(run())
    assert calls == [saved]
    assert result.items[0].recipe['settings'] == saved
    assert result.items[0].status == 'succeeded'
    assert len(registrar.calls) == 1 and registrar.calls[0][1].jpeg == b'raw-jpeg'


def test_queue_worker_passes_frozen_raw_recipe_to_adapter_and_completes(db):
    from io import BytesIO
    from PIL import Image
    from tests.test_raw_export_artifact import jpeg

    saved = settings()
    saved['light']['exposure'] = .85
    saved['color']['vibrance'] = 17.
    saved['grading']['shadows'].update(hue=215., sat=22., lum=-5.)
    saved['detail']['nr_luminance'] = 19.
    recipe = seed_recipe_row(identity(), 0, uuid4(), saved,
        import_defaults_fingerprint=raw._digest(raw._settings_json(settings(), 1)))
    enqueue_export_assets([A])
    seen, registrar = [], Recorder()

    async def adapter(request):
        seen.append(request)
        assert request.source_filename == 'IMG.PEF'
        assert request.expected_content_hash == recipe['recipe']['sourceContentHash']
        assert request.settings == saved
        # A Recipe edit after run creation must not replace the run's frozen snapshot.
        save_raw(exposure=2., revision=1)
        return ExportArtifact('IMG-Genzo04.jpg', jpeg())

    async def run():
        runtime = ExportRuntime(source=MixedSource(), family=Family(), registrar=registrar,
                                raw_artifact=adapter)
        run_id = await runtime.start([A])
        await runtime.wait()
        return get_export_run(run_id)

    result = asyncio.run(run())
    assert len(seen) == 1
    item = result.items[0]
    assert item.asset_id == A and item.kind == 'raw' and item.frozen_revision == 1
    assert item.recipe['settings'] == saved and item.status == 'succeeded'
    assert list_export_queue() == []
    assert len(registrar.calls) == 1
    with Image.open(BytesIO(registrar.calls[0][1].jpeg)) as image:
        image.load()
        assert image.format == 'JPEG' and image.size == (32, 24)
    assert read_saved_recipe(identity())['recipe']['settings']['light']['exposure'] == 2.


def test_windows_native_export_accepts_non_raw_immich_asset(db, monkeypatch):
    monkeypatch.setattr(storage, "WINDOWS_STORAGE", True)
    save_raw()
    enqueue_export_assets([A])
    registrar = Recorder()
    async def artifact(request):
        assert request.source_filename == "IMG.PNG"
        return ExportArtifact("IMG-Genzo04.jpg", b"native-jpeg")
    source = Source()
    async def detail(asset_id):
        value = await Source.detail(source, asset_id)
        return value.model_copy(update={"format": "PNG", "is_raw": False, "filename": "IMG.PNG"})
    source.detail = detail
    async def run():
        runtime = ExportRuntime(source=source, family=Family(), registrar=registrar, raw_artifact=artifact)
        run_id = await runtime.start([A])
        await runtime.wait()
        return get_export_run(run_id)
    result = asyncio.run(run())
    assert result.items[0].status == "succeeded"
    assert registrar.calls[0][1].jpeg == b"native-jpeg"


def test_windows_recovery_fails_old_jpeg_processing_version_without_fallback(db, monkeypatch):
    monkeypatch.setattr(storage, "WINDOWS_STORAGE", False)
    save_jpeg(A)
    enqueue_export_assets([A])
    previous = create_export_run([A], worker_id=uuid4())
    monkeypatch.setattr(storage, "WINDOWS_STORAGE", True)
    source = Source()
    async def unexpected_detail(asset_id):
        raise AssertionError("old JPEG run must not acquire or render its source")
    source.detail = unexpected_detail
    async def run():
        runtime = ExportRuntime(source=source, family=Family(), registrar=Recorder())
        assert await runtime.recover() == previous.run_id
        await runtime.wait()
        return get_export_run(previous.run_id)
    result = asyncio.run(run())
    assert result.items[0].status == "failed"
    assert result.items[0].error_code == "unsupported_processing_version"


def test_docker_recovery_fails_native_processing_version_without_fallback(db, monkeypatch):
    monkeypatch.setattr(storage, "WINDOWS_STORAGE", True)
    save_raw()
    enqueue_export_assets([A])
    previous = create_export_run([A], worker_id=uuid4())
    monkeypatch.setattr(storage, "WINDOWS_STORAGE", False)
    source = Source()
    async def unexpected_detail(asset_id):
        raise AssertionError("Docker must reject Native run before source acquisition")
    source.detail = unexpected_detail
    async def artifact(request):
        raise AssertionError("Docker must not invoke Native artifact generation")
    async def run():
        runtime = ExportRuntime(source=source, family=Family(), registrar=Recorder(), raw_artifact=artifact)
        assert await runtime.recover() == previous.run_id
        await runtime.wait()
        return get_export_run(previous.run_id)
    result = asyncio.run(run())
    assert result.items[0].status == "failed"
    assert result.items[0].error_code == "unsupported_processing_version"


def test_export_saved_state_follows_engine_when_both_recipes_exist(db, monkeypatch):
    from raw_recipe_store import RAW_EXPORT_PROCESSING_VERSION
    save_jpeg(A)
    monkeypatch.setattr(storage, "WINDOWS_STORAGE", True)
    save_raw()
    with edit_store._connection() as connection:
        native = edit_store._export_saved_state(connection, A)
        monkeypatch.setattr(storage, "WINDOWS_STORAGE", False)
        jpeg = edit_store._export_saved_state(connection, A)
    assert native["processingVersion"] == RAW_EXPORT_PROCESSING_VERSION
    assert jpeg["processingVersion"] != RAW_EXPORT_PROCESSING_VERSION


@pytest.mark.parametrize("windows,save_native,save_legacy,expected", [
    (False, False, True, "jpeg"), (False, True, False, None),
    (True, True, False, "native"), (True, False, True, None),
])
def test_export_saved_state_selects_only_platform_recipe(db, monkeypatch, windows, save_native, save_legacy, expected):
    if save_legacy:
        save_jpeg(A)
    if save_native:
        monkeypatch.setattr(storage, "WINDOWS_STORAGE", True)
        save_raw()
    monkeypatch.setattr(storage, "WINDOWS_STORAGE", windows)
    with edit_store._connection() as connection:
        state = edit_store._export_saved_state(connection, A)
    assert (None if state is None else "native" if state["processingVersion"].startswith("raw-") else "jpeg") == expected


def test_raw_eligibility_and_start_freeze(db):
    save_raw(exposure=0)
    with pytest.raises(edit_store.QueueRejected): enqueue_export_assets([A])
    save_raw(revision=1)
    enqueue_export_assets([A])
    save_raw(exposure=1.1,revision=2)
    run=create_export_run([A])
    item=run.items[0]
    assert item.kind=='raw' and item.frozen_revision==3
    assert item.recipe['settings']['light']['exposure']==1.1
    assert item.recipe['settings']['grading']['midtones'] == {'hue': 240, 'sat': 25, 'lum': -4}
    assert item.recipe['settings']['grading']['blending'] == 67
    save_raw(exposure=2,revision=3)
    assert get_export_run(run.run_id).items[0].recipe==item.recipe


@pytest.mark.parametrize('fail_raw',[False,True])
def test_mixed_serial_pipeline_and_snapshot(db,monkeypatch,fail_raw):
    save_raw();save_raw(B);save_raw(C)
    enqueue_export_assets([A,B,C])
    calls=[];registrar=Recorder();source=MixedSource()
    async def artifact(request):
        calls.append(copy.deepcopy(request.settings))
        assert request.source and request.source_filename=='IMG.PEF'
        assert request.expected_content_hash in {identity(assetId=str(asset))['sourceContentHash'] for asset in (A,B,C)}
        assert request.family_filenames==('IMG-Genzo03.jpg',)
        if len(calls)==1:
            save_raw(exposure=3,revision=1)
        if fail_raw and len(calls)==1:
            raise RuntimeError('native failure')
        return ExportArtifact('IMG-Genzo04.jpg',b'raw-jpeg')
    monkeypatch.setattr(runtime_module,'export_raw_artifact',artifact)
    async def run():
        runtime=ExportRuntime(source=source,family=Family(),registrar=registrar)
        run_id=await runtime.start([A,B,C]);await runtime.wait()
        return get_export_run(run_id)
    result=asyncio.run(run())
    assert calls[0]['light']['exposure']==.7
    assert [r[0].id for r in registrar.calls]==([B,C] if fail_raw else [A,B,C])
    assert result.items[0].status==('failed' if fail_raw else 'succeeded')
    assert result.items[0].error_code==('encoding_failed' if fail_raw else None)
    assert result.items[1].kind=='raw' and result.items[1].status=='succeeded'
    assert result.items[2].status=='succeeded'
    assert all(o.closed==1 for o in source.originals)


def test_raw_retry_uses_current_recipe_without_jpeg_identity(db):
    save_raw();enqueue_export_assets([A]);run=create_export_run([A],worker_id=uuid4())
    begin_export_item(run.run_id,run.worker_id)
    fail_export_item(run.run_id,A,run.worker_id,'waiting','registration_failed')
    retry_export_assets([A]);second=create_export_run([A],worker_id=uuid4())
    assert second.items[0].export_timestamp!=run.items[0].export_timestamp
    begin_export_item(second.run_id,second.worker_id)
    fail_export_item(second.run_id,A,second.worker_id,'waiting','registration_failed')
    save_raw(exposure=1.5,revision=1)
    retry_export_assets([A]);third=create_export_run([A])
    assert third.items[0].recipe['settings']['light']['exposure']==1.5


def test_raw_recovery_keeps_frozen_recipe_after_reset(db):
    save_raw();save_raw(B);enqueue_export_assets([A,B])
    run=create_export_run([A,B],worker_id=uuid4())
    begin_export_item(run.run_id,run.worker_id)
    transition_export_item(run.run_id,A,run.worker_id,'waiting','encoding')
    transition_export_item(run.run_id,A,run.worker_id,'encoding','registering')
    raw.delete_raw_edits(str(A))
    calls=[]
    async def artifact(request):
        calls.append(request.settings)
        return ExportArtifact('IMG-Genzo04.jpg',b'different-on-recovery')
    async def recover():
        runtime=ExportRuntime(source=MixedSource(),family=Family(),registrar=Recorder(),raw_artifact=artifact)
        assert await runtime.recover()==run.run_id
        await runtime.wait()
    asyncio.run(recover())
    result=get_export_run(run.run_id)
    assert result.status=='completed' and result.worker_id!=run.worker_id
    assert calls[0]==run.items[0].recipe['settings']


def test_raw_stop_finishes_current_releases_suffix(db):
    save_raw();save_raw(B);enqueue_export_assets([A,B])
    async def artifact(request):
        active=__import__('export_runtime_store').recoverable_export_run()
        request_export_stop(active.run_id)
        return ExportArtifact('IMG-Genzo04.jpg',b'raw')
    async def run():
        runtime=ExportRuntime(source=MixedSource(),family=Family(),registrar=Recorder(),raw_artifact=artifact)
        run_id=await runtime.start([A,B]);await runtime.wait();return get_export_run(run_id)
    result=asyncio.run(run())
    assert result.status=='stopped'
    assert [i.status for i in result.items]==['succeeded','released']
    assert list_export_queue()[0]['status']=='queued'


def test_raw_default_and_reset_keep_intent_but_start_revalidates(db):
    save_raw();enqueue_export_assets([A]);save_raw(exposure=0,revision=1)
    with pytest.raises(__import__('export_runtime_store').RuntimeRejected,match='asset_not_eligible'):
        create_export_run([A])
    assert list_export_queue()[0]['status']=='queued'
    raw.delete_raw_edits(str(A))
    with pytest.raises(__import__('export_runtime_store').RuntimeRejected,match='saved_recipe_missing'):
        create_export_run([A])


def test_old_recipe_engine_does_not_pin_export_engine(db):
    save_raw(engine={'engineVersion':'0.9.1','engineCommit':'a'*40})
    with pytest.raises(edit_store.QueueRejected, match='asset_not_eligible'):
        enqueue_export_assets([A])
    assert list_export_queue() == []


def test_raw_unknown_baseline_is_not_eligible(db):
    seed_recipe_row(identity(),0,uuid4(),settings())
    with pytest.raises(edit_store.QueueRejected):enqueue_export_assets([A])


@pytest.mark.parametrize('recipe_mode', ['legacy_curve', 'multi_channel_curve', 'point_colors', 'legacy_point_colors'])
def test_raw_saved_recipe_keeps_frozen_settings_and_receipt_unchanged(db, tmp_path, recipe_mode):
    from pathlib import Path
    from raw_controls import (complete_snapshot_for_merge, settings_snapshot_for_comparison, with_legacy_curve_defaults,
                              with_legacy_grading_defaults)
    from raw_export_artifact import export_raw_artifact
    from tests.test_raw_export_artifact import jpeg

    saved = settings()
    saved['light']['exposure'] = .7
    if recipe_mode == 'legacy_curve':
        saved.pop('curve')
    elif recipe_mode == 'multi_channel_curve':
        saved['curve']['master'] = [{'x': 0., 'y': .1}, {'x': 1., 'y': .9}]
        saved['curve']['red'] = [{'x': .25, 'y': .4}]
        saved['curve']['green'] = [{'x': .5, 'y': .6}]
        saved['curve']['blue'] = []
    elif recipe_mode == 'point_colors':
        saved['point_colors'] = [{
            'lum': .625, 'chroma': .145, 'hue': 217.25, 'hue_shift': -12.375,
            'sat_shift': 2.5, 'lum_shift': -3.75, 'variance': .625, 'range': 43.125,
            'hue_range': 32.5, 'sat_range': 67.75, 'lum_range': 81.25,
        }]
    else:
        saved.pop('point_colors', None)
    defaults = settings()
    saved_result = seed_recipe_row(
        identity(), 0, uuid4(), saved,
        import_defaults_fingerprint=raw._digest(raw._settings_json(defaults, 1)),
    )
    enqueue_export_assets([A])
    expected = with_legacy_curve_defaults(with_legacy_grading_defaults(copy.deepcopy(saved)))
    forwarded, commands = [], []

    def persisted_rows():
        with edit_store._connection() as connection:
            return tuple(connection.execute(f'SELECT * FROM {table}').fetchall()
                         for table in ('asset_raw_recipes', 'raw_recipe_saves'))

    before_rows = persisted_rows()

    class Owned:
        async def start(self): pass
        def status(self):
            from types import SimpleNamespace
            return SimpleNamespace(state='ready')
        def artifact_info(self): return {'verified': True}
        def _ready_client(self): return self
        async def close(self): pass
        async def call_tool_result(self, name, args, **kwargs):
            if name == 'command_run':
                commands.append((args['id'], copy.deepcopy(args['params'])))
                if args['id'] == 'photo.inspect':
                    return {'structuredContent': {'content_hash': identity()['sourceContentHash']}}
                if args['id'] == 'develop.merge':
                    forwarded.append(copy.deepcopy(args['params']['settings']))
            elif name == 'import':
                return {'structuredContent': {'imported': [1]}}
            elif name == 'get_develop':
                readback = copy.deepcopy(expected)
                readback.setdefault('point_colors', [])
                return {'structuredContent': readback}
            elif name == 'export':
                Path(args['path']).write_bytes(jpeg())
                return {'structuredContent': {'width': 32, 'height': 24}}
            return {'structuredContent': {}}

    class Manager:
        _gpu_backend = 'dx12'
        def diagnostic_manager(self, backend):
            assert backend == 'dx12'
            return Owned()

    async def artifact(request):
        return await export_raw_artifact(request, manager=Manager(), temp_root=tmp_path)

    async def run():
        runtime = ExportRuntime(source=MixedSource(), family=Family(), registrar=Recorder(), raw_artifact=artifact)
        run_id = await runtime.start([A])
        await runtime.wait()
        return get_export_run(run_id)

    result = asyncio.run(run())
    assert result.items[0].status == 'succeeded'
    wire_settings = complete_snapshot_for_merge(saved)
    assert forwarded == [wire_settings]
    assert ('develop.merge', {'settings': wire_settings}) in commands
    command_names = [name for name, _ in commands]
    assert command_names.index('develop.reset') < command_names.index('develop.merge')
    assert wire_settings['detail']['nr_outliers'] is False
    assert saved_result['recipe']['settings'] == saved
    assert persisted_rows() == before_rows
    if recipe_mode == 'point_colors':
        assert forwarded[0]['point_colors'] == saved['point_colors']
    elif recipe_mode == 'legacy_point_colors':
        assert 'point_colors' not in forwarded[0]
        assert settings_snapshot_for_comparison(expected)['point_colors'] == []


@pytest.mark.parametrize('favorite',[True,False])
def test_raw_uses_existing_immich_registrar_with_album_stack_cover(db,favorite):
    import httpx
    from immich_export import ImmichExportRegistrar
    from tests.test_immich_export import Remote, OUT, DATE, stack
    save_raw();enqueue_export_assets([A])
    album=uuid4();remote=Remote([stack([B,A],B)])
    remote.source_albums=[album];remote.album_members[album]={A,B}
    class FavoriteSource(MixedSource):
        async def detail(self,asset_id):
            detail=await super().detail(asset_id)
            return detail.model_copy(update={'is_favorite':favorite,'date':DATE})
    async def artifact(request):
        return ExportArtifact('IMG-Genzo04.jpg',b'native JPEG')
    async def run():
        registrar=ImmichExportRegistrar('http://immich/api','private-key',transport=httpx.MockTransport(remote.handle))
        runtime=ExportRuntime(source=FavoriteSource(),family=Family(),registrar=registrar,raw_artifact=artifact)
        run_id=await runtime.start([A]);await runtime.wait();return get_export_run(run_id)
    result=asyncio.run(run())
    assert result.status=='completed' and result.items[0].registered_asset_id==OUT
    assert remote.uploads[0][3] is favorite
    assert remote.album_members[album]=={OUT}
    assert remote.stacks[0]['primaryAssetId']==str(OUT)
    assert ('PUT','/tags/assets') in remote.calls
    assert not list_export_queue()


def test_queue_export_registers_jpeg_and_promotes_it_as_stack_cover(db):
    import httpx
    from io import BytesIO
    from PIL import Image
    from immich_export import ImmichExportRegistrar
    from tests.test_immich_export import Remote, OUT, DATE, stack
    from tests.test_raw_export_artifact import jpeg
    from tests.test_export_runtime import jpg

    recipe_result = save_raw()
    saved_recipe = read_saved_recipe(identity())
    enqueue_export_assets([A])
    album = uuid4()

    class CapturingRemote(Remote):
        stack_request = None

        async def handle(self, request):
            if request.method == 'POST' and request.url.path == '/api/stacks':
                self.stack_request = __import__('json').loads(request.content)
            return await super().handle(request)

    remote = CapturingRemote([stack([B, A], B)])
    remote.source_albums = [album]
    remote.album_members[album] = {A, B}
    class MockImmichSource(MixedSource):
        async def detail(self, asset_id):
            detail = await super().detail(asset_id)
            return detail.model_copy(update={'date': DATE})
    source = MockImmichSource()
    artifacts = []

    async def adapter(request):
        assert request.expected_content_hash == recipe_result['recipe']['sourceContentHash']
        assert request.settings == saved_recipe['recipe']['settings']
        artifact = ExportArtifact('IMG-Genzo04.jpg', jpeg())
        artifacts.append(artifact)
        return artifact

    def rows():
        with edit_store._connection() as connection:
            return tuple(connection.execute(f'SELECT * FROM {table}').fetchall() for table in (
                'asset_raw_recipes', 'raw_recipe_saves', 'asset_raw_histories',
                'asset_raw_history_steps', 'raw_history_saves'))

    rows_before = rows()

    async def run():
        registrar = ImmichExportRegistrar('http://immich/api', 'private-key',
            transport=httpx.MockTransport(remote.handle))
        runtime = ExportRuntime(source=source, family=Family(), registrar=registrar, raw_artifact=adapter)
        run_id = await runtime.start([A])
        await runtime.wait()
        return get_export_run(run_id)

    result = asyncio.run(run())
    item = result.items[0]
    assert result.status == 'completed' and item.status == 'succeeded', item
    assert item.asset_id == A and item.recipe == saved_recipe['recipe']
    assert item.registered_asset_id == OUT
    assert remote.uploads[0][0] == 'IMG-Genzo04.jpg' and remote.uploads[0][1] == artifacts[0].jpeg
    with Image.open(BytesIO(remote.uploads[0][1])) as uploaded:
        uploaded.load()
        assert uploaded.format == 'JPEG' and uploaded.size == (32, 24)
    assert remote.stack_request == {'assetIds': [str(OUT), str(B)]}
    assert remote.stacks[0]['primaryAssetId'] == str(OUT)
    assert {member['id'] for member in remote.stacks[0]['assets']} == {str(A), str(B), str(OUT)}
    assert source.started == [A] and len(source.originals) == 1
    assert source.originals[0].closed == 1 and source.originals[0].content == jpg()
    assert rows() == rows_before
    assert read_saved_recipe(identity()) == saved_recipe
    assert not list_export_queue()


def test_raw_source_mismatch_does_not_encode(db):
    save_raw();enqueue_export_assets([A])
    async def artifact(request):raise AssertionError('must not encode incorrect source')
    async def run():
        runtime=ExportRuntime(source=Source(),family=Family(),registrar=Recorder(),raw_artifact=artifact)
        run_id=await runtime.start([A]);await runtime.wait();return get_export_run(run_id)
    assert asyncio.run(run()).items[0].error_code=='encoding_failed'


def test_raw_retry_can_produce_different_bytes_and_use_new_snapshot(db):
    save_raw();enqueue_export_assets([A]);registrar=Recorder(fail=True)
    produced=[]
    async def artifact(request):
        content=b'jpeg-attempt-'+str(request.settings['light']['exposure']).encode()
        produced.append(content)
        return ExportArtifact('IMG-Genzo04.jpg',content)
    async def run():
        first=ExportRuntime(source=MixedSource(),family=Family(),registrar=registrar,raw_artifact=artifact)
        one=await first.start([A]);await first.wait()
        assert get_export_run(one).items[0].error_code=='registration_failed'
        save_raw(exposure=1.8,revision=1)
        retry_export_assets([A]);registrar.fail=False
        second=ExportRuntime(source=MixedSource(),family=Family(),registrar=registrar,raw_artifact=artifact)
        two=await second.start([A]);await second.wait()
        assert get_export_run(two).status=='completed'
    asyncio.run(run())
    assert len(produced)==2 and produced[0]!=produced[1]
    assert registrar.calls[0][1].jpeg!=registrar.calls[1][1].jpeg


def test_mixed_enqueue_rejection_is_atomic_and_raw_api_accepts_saved_recipe(db, monkeypatch):
    from tests.test_export_queue import request
    save_raw(exposure=0);save_jpeg(B)
    with pytest.raises(edit_store.QueueRejected):enqueue_export_assets([B,A])
    assert not list_export_queue()
    save_raw(revision=1)
    monkeypatch.setattr(storage, "WINDOWS_STORAGE", True)
    response=request('POST','/export/queue',{'assetIds':[str(A)]})
    assert response.status_code==200
    assert response.json()['items'][0]['assetId']==str(A)


@pytest.mark.parametrize('stage', ['waiting', 'encoding', 'registering'])
@pytest.mark.parametrize('field,value', [
    ('engineVersion', '0.20.0'), ('engineCommit', 'a' * 40),
    ('engineName', 'other'), ('settingsSchemaVersion', 2),
])
def test_recovery_rejects_incompatible_frozen_item_before_acquisition(db, stage, field, value):
    import json
    from tests.test_export_queue import database

    save_raw()
    save_raw(B, exposure=1.5)
    enqueue_export_assets([A, B])
    run = create_export_run([A, B], worker_id=uuid4())
    if stage != 'waiting':
        begin_export_item(run.run_id, run.worker_id)
        transition_export_item(run.run_id, A, run.worker_id, 'waiting', 'encoding')
    if stage == 'registering':
        transition_export_item(run.run_id, A, run.worker_id, 'encoding', 'registering')
    frozen = copy.deepcopy(run.items[0].recipe)
    frozen[field] = value
    frozen['settings']['version'] = frozen['settingsSchemaVersion']
    encoded = json.dumps(frozen)
    with database(db) as connection:
        connection.execute('UPDATE export_run_items SET frozen_recipe_json=?, recipe_version=? WHERE asset_id=?',
                           (encoded, frozen['settingsSchemaVersion'], str(A)))
    source, registrar, generated = MixedSource(), Recorder(), []

    async def artifact(request):
        generated.append(request.settings)
        return ExportArtifact('IMG-Genzo04.jpg', b'jpeg')

    async def recover():
        runtime = ExportRuntime(source=source, family=Family(), registrar=registrar, raw_artifact=artifact)
        assert await runtime.recover() == run.run_id
        await runtime.wait()

    asyncio.run(recover())
    result = get_export_run(run.run_id)
    assert source.started == [B] and len(source.originals) == 1
    assert generated == [run.items[1].recipe['settings']]
    assert [call[0].id for call in registrar.calls] == [B]
    assert result.status == 'failed' and result.items[1].status == 'succeeded'
    assert result.items[0].status == 'failed' and result.items[0].error_code == 'unsupported_processing_version'
    with database(db) as connection:
        assert connection.execute('SELECT frozen_recipe_json FROM export_run_items WHERE asset_id=?',
                                  (str(A),)).fetchone() == (encoded,)


def test_upgrade_preserves_old_recipe_history_and_requires_explicit_retry(db, monkeypatch):
    import lightcraft_artifact
    from tests.test_raw_recipe_store import save

    old = identity(engineVersion='0.20.0', engineCommit='a' * 40)
    value = settings()
    value['light']['exposure'] = 1.0
    with monkeypatch.context() as previous:
        previous.setattr(lightcraft_artifact, 'ENGINE_VERSION', old['engineVersion'])
        previous.setattr(lightcraft_artifact, 'ENGINE_COMMIT', old['engineCommit'])
        saved = save(old, value, import_defaults_fingerprint=raw._digest(raw._settings_json(settings(), 1)))
        history = raw.get_raw_history(old)
        enqueue_export_assets([A])
        run = create_export_run([A], worker_id=uuid4())

    source, registrar = MixedSource(), Recorder()

    async def recover():
        runtime = ExportRuntime(source=source, family=Family(), registrar=registrar)
        assert await runtime.recover() == run.run_id
        await runtime.wait()

    asyncio.run(recover())
    assert not source.started and not registrar.calls
    assert get_export_run(run.run_id).items[0].error_code == 'unsupported_processing_version'
    assert read_saved_recipe(old) == saved and raw.get_raw_history(old) == history
    assert raw.lookup_raw_recipe(identity()) == {'status': 'engine_incompatible'}
    save_raw(exposure=1.5)
    retry_export_assets([A])
    retry = create_export_run([A])
    assert retry.items[0].recipe['engineVersion'] == identity()['engineVersion']
    assert retry.items[0].recipe['settings']['light']['exposure'] == 1.5
    assert get_export_run(run.run_id).items[0].recipe == run.items[0].recipe

@pytest.mark.parametrize("failure", ["upload", "tags", "album", "stack", "stack_reply", "restart_upload",
                                     "restart_tags", "owner", "foreign", "bytes", "source", "edited", "legacy",
                                     "duplicate", "changed_stack", "trashed"])
def test_native_upload_receipt_retry_and_recovery(db, failure):
    import httpx
    from immich_export import ImmichExportRegistrar
    from tests.test_immich_export import Remote, OUT, DATE, stack

    save_raw()
    enqueue_export_assets([A])
    owner, album = str(uuid4()), uuid4()
    remote = Remote()
    if failure == "duplicate":
        remote.outputs[b"\x01"] = ("existing.jpg", OUT)
        remote.stacks = [stack([A, OUT], A)]
    remote.source_albums = [album]
    remote.album_members[album] = {A}
    first = True
    generated = []
    writes = []

    class NativeSource(MixedSource):
        async def detail(self, asset_id):
            return (await super().detail(asset_id)).model_copy(update={"date": DATE})

    source = NativeSource()

    async def artifact(request):
        generated.append(request)
        return ExportArtifact("IMG-Genzo04.jpg", bytes([len(generated)]))

    async def handle(request):
        path = request.url.path.removeprefix("/api")
        if request.method != "GET":
            writes.append(path)
        if path == "/users/me":
            return httpx.Response(200, json={"id": owner})
        if path == f"/assets/{OUT}/original":
            return httpx.Response(200, content=b"x" if failure == "bytes" else b"\x01")
        if path in (f"/assets/{A}", f"/assets/{OUT}"):
            return httpx.Response(200, json={**(await remote.handle(request)).json(), "isTrashed": failure == "trashed",
                "ownerId": str(uuid4()) if failure == "owner" and path.endswith(str(OUT)) else owner})
        if first and path == "/tags" and failure == "restart_tags":
            raise asyncio.CancelledError()
        response = await remote.handle(request)
        if first and request.method == "POST":
            if path == "/assets" and failure == "restart_upload":
                raise asyncio.CancelledError()
            if (path, failure) in (("/assets", "upload"), ("/stacks", "stack_reply")):
                raise httpx.ReadTimeout("response lost")
        return response

    async def run(recover=False):
        registrar = ImmichExportRegistrar("http://immich/api", "private-key", transport=httpx.MockTransport(handle))
        runtime = ExportRuntime(source=source, family=Family(), registrar=registrar, raw_artifact=artifact)
        run_id = await runtime.recover() if recover else await runtime.start([A])
        if first and failure.startswith("restart"):
            with pytest.raises(asyncio.CancelledError):
                await runtime.wait()
        else:
            await runtime.wait()
        return get_export_run(run_id).items[0]

    remote.failure = {"album": f"/albums/{album}/assets", "stack": "/stacks", "stack_reply": None}.get(failure, "/tags")
    original = asyncio.run(run())
    assert original.status == ("registering" if failure.startswith("restart") else "failed")
    assert len(remote.uploads) == len(generated) == 1
    first = False
    writes.clear()
    remote.failure = None
    if failure == "legacy":
        # Recreate a v9 database without any upload identity.
        with edit_store._connection() as connection:
            connection.execute("DROP TABLE native_export_uploads")
            connection.execute("PRAGMA user_version=9")
    if failure == "changed_stack":
        remote.stacks = [stack([A, B], A)]
    if failure == "foreign":
        remote.stacks = [stack([B, OUT], B)]
    if failure == "edited":
        save_raw(exposure=1.8, revision=1)
    if failure == "source":
        source.invalid = A
    unknown = failure in ("upload", "restart_upload", "legacy")
    assert list_export_queue()[0]["nativeUpload"] == ("unknown" if unknown else "known")
    restart = failure.startswith("restart")
    if not restart:
        retry_export_assets([A])
    result = asyncio.run(run(restart))
    assert result.export_timestamp == original.export_timestamp
    assert len(remote.uploads) == len(generated) == 1
    if unknown or failure == "edited":
        assert source.started == [A]
    if unknown or failure in ("owner", "foreign", "bytes", "source", "edited", "changed_stack", "trashed"):
        assert result.status == "failed" and not writes
        assert remote.album_members[album] == {A} and not remote.tags
        if failure in ("upload", "edited"):
            edit_store.dequeue_export_asset(A)
            # The shared Album mock only accepts the first output ID.
            remote.source_albums = []
            enqueue_export_assets([A])
            assert asyncio.run(run()).status == "succeeded"
            assert len(remote.uploads) == len(generated) == 2
    else:
        assert result.registered_asset_id == OUT and not list_export_queue()
        assert remote.tags == {OUT} and remote.album_members[album] == {OUT}
        assert remote.stacks[0]["primaryAssetId"] == str(OUT)
