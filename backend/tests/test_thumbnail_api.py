import asyncio
import copy
import threading
from copy import deepcopy
from types import SimpleNamespace
from unittest.mock import AsyncMock, Mock
from uuid import uuid4

import httpx
import pytest
from starlette.requests import Request

from backend_logging import backend_logger
import edit_store
import main
from edit_store import StoreUnavailable
from immich import ImmichRequestError, ImmichThumbnail
from thumbnail_cache import ThumbnailCache
from thumbnail_publication import ThumbnailPublicationHub
from thumbnail_scheduler import ThumbnailScheduler
from tests.test_thumbnail_generator import ASSET, snapshot
from tests.test_thumbnail_scheduler import until

PATH = f"/assets/{ASSET}/rendered-thumbnail"
IMMERSIVE_PATH = f"/assets/{ASSET}/immersive-preview"
EDIT_PATH = f"/assets/{ASSET}/edit-state"


@pytest.fixture
def setup(tmp_path, monkeypatch):
    monkeypatch.setattr(edit_store, "DB_PATH", tmp_path / "edits.db")
    cache = ThumbnailCache(tmp_path / "thumbnails")
    now = [0]
    generate = AsyncMock(return_value=b"rendered")
    hub = ThumbnailPublicationHub()
    scheduler = ThumbnailScheduler(cache, generate, clock=lambda: now[0], publication_hub=hub)
    monkeypatch.setattr(main.app.state, "thumbnail_scheduler", scheduler, raising=False)
    monkeypatch.setattr(main.app.state, "thumbnail_cache", cache, raising=False)
    monkeypatch.setattr(main.app.state, "thumbnail_publication_hub", hub, raising=False)
    original = AsyncMock(return_value=ImmichThumbnail(b"original", "image/jpeg"))
    monkeypatch.setattr(main, "get_asset_thumbnail", original)
    monkeypatch.setattr(main, "get_asset_detail", AsyncMock(return_value=SimpleNamespace(is_raw=False)))
    return cache, scheduler, now, generate, original


def client():
    return httpx.AsyncClient(transport=httpx.ASGITransport(app=main.app), base_url="http://test")


async def put(client, state=None, revision=0, save_id=None):
    return await client.put(EDIT_PATH, headers={"X-GenzoRoom-Edit-Scope": main.edit_profile_scope()}, json={"expectedRevision": revision,
                                            "saveId": str(save_id or uuid4()),
                                            **(state if state is not None else snapshot())})


def test_reset_cleanup_failure_cannot_republish_after_reedit_or_restart(setup, monkeypatch):
    from pathlib import Path

    cache, _, _, generate, _ = setup
    unlink = Path.unlink

    def deny_jpeg(path, *args, **kwargs):
        if path.name == f"{ASSET}.jpg":
            raise PermissionError()
        return unlink(path, *args, **kwargs)

    async def run():
        async with client() as api:
            assert (await put(api)).status_code == 200
            cache.store(ASSET, b"before reset")
            old = cache.version(ASSET)
            with monkeypatch.context() as disk:
                disk.setattr(Path, "unlink", deny_jpeg)
                assert (await put(api, snapshot(0), 1)).status_code == 200
            assert cache._path(ASSET).exists()
            restarted_cache = ThumbnailCache(cache.root)
            hub = ThumbnailPublicationHub()
            generate.side_effect = RuntimeError("render failed")
            worker = ThumbnailScheduler(restarted_cache, generate, publication_hub=hub)
            monkeypatch.setattr(main.app.state, "thumbnail_cache", restarted_cache)
            monkeypatch.setattr(main.app.state, "thumbnail_scheduler", worker)
            monkeypatch.setattr(main.app.state, "thumbnail_publication_hub", hub)
            await worker.start()
            try:
                assert (await put(api, snapshot(2), 2)).status_code == 200
                assert (await api.post(PATH)).status_code == 202
                await until(lambda: worker.generation_state(ASSET) == "failed")
                status = await api.post("/thumbnail-publications/status", json={"assetIds": [str(ASSET)]})
                assert status.json()["items"][str(ASSET)]["publicationVersion"] is None
                assert (await api.get(PATH, params={"publication": old})).status_code == 409
                assert (await api.get(PATH)).content == b"original"
            finally:
                await worker.close()

    asyncio.run(run())


def test_save_debounce_history_only_replay_reset_and_conflict(setup):
    cache, scheduler, now, generate, _ = setup
    async def run():
        async with client() as api:
            first_id = uuid4()
            first = await put(api, save_id=first_id)
            assert first.status_code == 200 and first.json()["revision"] == 1
            assert scheduler._deadlines == {ASSET: 60}
            now[0] = 10
            assert (await put(api, save_id=first_id)).json() == first.json()
            assert scheduler._deadlines == {ASSET: 60}
            history = snapshot()
            history["history"] = [{"kind": "exposure", "before": snapshot(0)["currentRecipe"],
                                    "after": deepcopy(history["currentRecipe"])}]
            history["historyCursor"] = 1
            assert (await put(api, history, 1)).status_code == 200
            assert scheduler._deadlines == {ASSET: 60}
            now[0] = 20
            assert (await put(api, snapshot(2), 2)).status_code == 200
            assert scheduler._deadlines == {ASSET: 80}
            assert (await put(api, snapshot(3), 1)).status_code == 409
            assert scheduler._deadlines == {ASSET: 80}
            cache.store(ASSET, b"old")
            assert (await put(api, snapshot(0), 3)).status_code == 200
            assert cache.read(ASSET) is None and not scheduler._deadlines
            generate.assert_not_called()
    asyncio.run(run())


def test_thumbnail_http_diagnostics_correlate_frontend_id_and_response(setup):
    _, _, _, _, _ = setup
    backend_logger.clear()
    backend_logger.set_level("debug")
    diagnostic_id = str(uuid4())

    async def run():
        async with client() as api:
            response = await api.get(f"/assets/{ASSET}/thumbnail", params={"__diag": diagnostic_id})
            assert response.status_code == 200
            assert response.content == b"original"

    try:
        asyncio.run(asyncio.wait_for(run(), timeout=5))
        events = [entry for entry in backend_logger.get_entries() if entry["component"] == "thumbnail_http"]
        assert [entry["event"] for entry in events] == ["request.received", "response.completed"]
        assert all(entry["context"]["requestId"] == diagnostic_id for entry in events)
        assert events[-1]["context"]["httpStatus"] == 200
    finally:
        backend_logger.set_level("off")
        backend_logger.clear()


def test_thumbnail_cache_revalidates_current_asset_before_returning_not_modified(setup):
    _, _, _, _, original = setup
    original.side_effect = [
        ImmichThumbnail(b"same-image", "image/jpeg"),
        ImmichThumbnail(b"same-image", "image/jpeg"),
        ImmichThumbnail(b"updated-image", "image/jpeg"),
    ]

    async def run():
        async with client() as api:
            first = await api.get(f"/assets/{ASSET}/thumbnail")
            assert first.status_code == 200 and first.content == b"same-image"
            assert first.headers["cache-control"] == "private, no-cache"
            assert first.headers["etag"].startswith('"')
            unchanged = await api.get(f"/assets/{ASSET}/thumbnail",
                                      headers={"If-None-Match": first.headers["etag"]})
            assert unchanged.status_code == 304 and not unchanged.content
            assert unchanged.headers["etag"] == first.headers["etag"]
            updated = await api.get(f"/assets/{ASSET}/thumbnail",
                                    headers={"If-None-Match": first.headers["etag"]})
            assert updated.status_code == 200 and updated.content == b"updated-image"
            assert updated.headers["etag"] != first.headers["etag"]
        assert original.await_count == 3
    asyncio.run(run())


def test_asset_image_upstream_errors_are_never_cached(setup):
    _, _, _, _, original = setup
    original.side_effect = ImmichRequestError("unreachable", "unreachable")

    async def run():
        async with client() as api:
            response = await api.get(f"/assets/{ASSET}/thumbnail")
            assert response.status_code == 503
            assert response.headers["cache-control"] == "private, no-store"
    asyncio.run(run())


@pytest.mark.parametrize(("error", "status"), [
    (ImmichRequestError("unreachable", "unreachable"), 503),
    (ImmichRequestError("authentication_failed", "safe upstream error"), 502),
])
def test_asset_image_http_errors_are_never_cached(setup, error, status):
    _, _, _, _, original = setup
    original.side_effect = error

    async def run():
        async with client() as api:
            response = await api.get(f"/assets/{ASSET}/thumbnail")
            assert response.status_code == status
            assert response.headers["cache-control"] == "private, no-store"
    asyncio.run(run())


def test_asset_image_validation_error_is_never_cached(setup):
    async def run():
        async with client() as api:
            response = await api.get("/assets/not-a-uuid/thumbnail")
            assert response.status_code == 422
            assert response.headers["cache-control"] == "private, no-store"
    asyncio.run(run())


def test_uncaught_asset_image_exception_returns_safe_uncached_500(setup):
    _, _, _, _, original = setup
    original.side_effect = RuntimeError("private credential detail")

    async def run():
        transport = httpx.ASGITransport(app=main.app, raise_app_exceptions=False)
        async with httpx.AsyncClient(transport=transport, base_url="http://test") as api:
            response = await api.get(f"/assets/{ASSET}/thumbnail")
            assert response.status_code == 500
            assert response.headers["cache-control"] == "private, no-store"
            assert response.text == "Internal Server Error"
            assert "private credential detail" not in response.text
    asyncio.run(run())


def test_uncaught_asset_image_exception_is_still_propagated(setup):
    _, _, _, _, original = setup
    original.side_effect = RuntimeError("private credential detail")

    async def run():
        messages = []
        async def receive():
            return {"type": "http.request", "body": b"", "more_body": False}
        async def send(message):
            messages.append(message)
        path = f"/assets/{ASSET}/thumbnail"
        scope = {
            "type": "http", "asgi": {"version": "3.0", "spec_version": "2.3"},
            "http_version": "1.1", "method": "GET", "scheme": "http", "path": path,
            "raw_path": path.encode(), "query_string": b"", "root_path": "",
            "headers": [(b"host", b"test")], "client": ("127.0.0.1", 12345),
            "server": ("test", 80), "state": {},
        }
        with pytest.raises(RuntimeError, match="private credential detail"):
            await main.app(scope, receive, send)
        response_start = next(message for message in messages if message["type"] == "http.response.start")
        response_body = b"".join(message.get("body", b"") for message in messages
                                  if message["type"] == "http.response.body")
        headers = {key.lower(): value for key, value in response_start["headers"]}
        assert response_start["status"] == 500
        assert headers[b"cache-control"] == b"private, no-store"
        assert response_body == b"Internal Server Error"
    asyncio.run(run())


def test_store_failure_never_reserves(setup, monkeypatch):
    _, scheduler, _, _, _ = setup
    def fail(*args):
        raise StoreUnavailable()
    monkeypatch.setattr(main, "put_edit_state_with_recipe_change", fail)
    async def run():
        async with client() as api:
            assert (await put(api)).status_code == 503
        assert not scheduler._deadlines
    asyncio.run(run())


@pytest.mark.parametrize("phase", ["schedule", "delete"])
def test_optional_maintenance_failure_does_not_fail_committed_save(setup, monkeypatch, phase):
    cache, scheduler, _, _, _ = setup
    def fail(*args, **kwargs):
        raise OSError("private failure")
    async def run():
        async with client() as api:
            if phase == "schedule":
                monkeypatch.setattr(scheduler, "schedule", fail)
                result = await put(api)
            else:
                await put(api)
                monkeypatch.setattr(cache, "delete", fail)
                result = await put(api, snapshot(0), 1)
            assert result.status_code == 200
            assert edit_store.get_edit_state(ASSET) == result.json()
    asyncio.run(run())


def test_default_recipe_after_delete_failure_falls_back_to_original(setup, monkeypatch):
    cache, scheduler, _, generate, original = setup
    subscriber = main.app.state.thumbnail_publication_hub.subscribe()
    def fail_delete(*args, **kwargs):
        raise OSError("private failure")
    async def run():
        async with client() as api:
            assert (await put(api, snapshot(1))).status_code == 200
            cache.store(ASSET, b"stale rendered thumbnail")
            monkeypatch.setattr(cache, "delete", fail_delete)
            reset = await put(api, snapshot(0), 1)
            assert reset.status_code == 200
            assert edit_store.get_edit_state(ASSET)["state"]["currentRecipe"] == snapshot(0)["currentRecipe"]
            assert cache.read(ASSET) == b"stale rendered thumbnail"
            result = await api.get(PATH)
            assert result.status_code == 200 and result.content == b"original"
            assert result.headers["cache-control"] == "private, no-store"
        assert original.await_count == 1
        generate.assert_not_called()
        assert not scheduler._pending and not scheduler._deadlines
        events = []
        while not subscriber.empty():
            events.append(subscriber.get_nowait())
        assert events[-1]["state"] == "reset" and events[-1]["publicationVersion"] is None
        main.app.state.thumbnail_publication_hub.unsubscribe(subscriber)
    asyncio.run(run())


def test_recipe_lookup_failure_never_serves_cached_thumbnail(setup, monkeypatch):
    cache, _, _, generate, original = setup
    cache.store(ASSET, b"rendered")
    def fail(*args):
        raise StoreUnavailable()
    monkeypatch.setattr(main, "get_edit_state", fail)
    async def run():
        async with client() as api:
            result = await api.get(PATH)
            assert result.status_code == 503
            assert result.json()["detail"]["code"] == "persistence_unavailable"
        original.assert_not_awaited()
        generate.assert_not_called()
    asyncio.run(run())


def test_get_only_reads_cache_or_original_and_never_generates(setup):
    cache, scheduler, _, generate, original = setup
    async def run():
        async with client() as api:
            missing = await api.post("/thumbnail-publications/status", json={"assetIds": [str(ASSET)]})
            assert missing.json()["items"][str(ASSET)] == {
                "recipeRevision": None, "state": "recipe_missing", "publicationVersion": None,
            }
            assert (await put(api, snapshot(1))).status_code == 200
            scheduler._deadlines.clear()
            result = await api.get(PATH)
            assert result.status_code == 200 and result.content == b"original"
            assert result.headers["cache-control"] == "private, no-store"
            cache.store(ASSET, b"rendered")
            scheduler._active = ASSET
            redirect = await api.get(PATH)
            assert redirect.status_code == 307 and redirect.headers["cache-control"] == "private, no-store"
            assert f"publication={cache.version(ASSET)}" in redirect.headers["location"]
            assert main.get_asset_detail.await_count == 1
            result = await api.get(PATH, params={"publication": cache.version(ASSET)})
            assert result.content == b"rendered" and result.headers["content-type"] == "image/jpeg"
            assert result.headers["cache-control"] == "private, no-cache"
            cache.store(ASSET, b"updated")
            updated_version = cache.version(ASSET)
            assert (await api.get(PATH, params={"publication": updated_version})).content == b"updated"
            source = await api.get(f"/assets/{ASSET}/thumbnail")
            assert source.content == b"original"
            assert source.headers["cache-control"] == "private, no-cache"
            assert source.headers["etag"].startswith('"')
        assert original.await_count == 2
        assert main.get_asset_detail.await_count == 3
        generate.assert_not_called()
        assert not scheduler._pending and not scheduler._deadlines
    asyncio.run(run())


def test_publication_status_and_versioned_image_follow_saved_recipe_and_reset(setup):
    cache, scheduler, _, generate, original = setup
    async def run():
        async with client() as api:
            missing = await api.post("/thumbnail-publications/status", json={"assetIds": [str(ASSET)]})
            assert missing.json()["items"][str(ASSET)] == {
                "recipeRevision": None, "state": "recipe_missing", "publicationVersion": None,
            }
            assert (await put(api, snapshot(1))).status_code == 200
            cache.store(ASSET, b"published")
            status = await api.post("/thumbnail-publications/status", json={"assetIds": [str(ASSET)]})
            assert status.status_code == 200
            publication = status.json()["items"][str(ASSET)]
            assert publication == {"recipeRevision": 1, "state": "reserved",
                                  "publicationVersion": cache.version(ASSET)}
            assert status.headers["cache-control"] == "private, no-store"

            current = await api.get(PATH, params={"publication": publication["publicationVersion"]})
            assert current.status_code == 200 and current.content == b"published"
            assert current.headers["cache-control"] == "private, no-cache"
            assert current.headers["etag"].startswith('"')
            unchanged = await api.get(PATH, params={"publication": publication["publicationVersion"]},
                                      headers={"If-None-Match": current.headers["etag"]})
            assert unchanged.status_code == 304 and not unchanged.content
            assert unchanged.headers["etag"] == current.headers["etag"]

            stale = await api.get(PATH, params={"publication": "0" * 32})
            assert stale.status_code == 409 and stale.headers["cache-control"] == "private, no-store"
            assert original.await_count == 0

            assert (await put(api, snapshot(0), 1)).status_code == 200
            reset = await api.post("/thumbnail-publications/status", json={"assetIds": [str(ASSET)]})
            assert reset.json()["items"][str(ASSET)] == {
                "recipeRevision": 2, "state": "recipe_default", "publicationVersion": None,
            }
            fallback = await api.get(PATH)
            assert fallback.status_code == 200 and fallback.content == b"original"
            assert fallback.headers["cache-control"] == "private, no-store"
        generate.assert_not_called()
        assert scheduler.generation_state(ASSET) == "reset"
    asyncio.run(run())


@pytest.mark.parametrize("publication", ["1", "A" * 32, "g" * 32, "a" * 33])
def test_invalid_publication_identity_is_rejected_without_cacheable_response(setup, publication):
    async def run():
        async with client() as api:
            response = await api.get(PATH, params={"publication": publication})
        assert response.status_code == 400
        assert response.headers["cache-control"] == "private, no-store"

    asyncio.run(run())


@pytest.mark.parametrize("path", [PATH, IMMERSIVE_PATH])
def test_cached_publication_requires_current_asset_access_before_redirect_or_not_modified(setup, monkeypatch, path):
    cache, _, _, generate, original = setup
    cache.store(ASSET, b"private rendered image")
    denied = ImmichRequestError("authentication_failed", "safe upstream error", status_code=403)
    current_version = cache.version(ASSET)

    async def run():
        async with client() as api:
            assert (await put(api, snapshot(1))).status_code == 200
            monkeypatch.setattr(main, "get_asset_detail", AsyncMock(side_effect=denied))
            redirect = await api.get(path)
            assert redirect.status_code == 502
            assert redirect.headers["cache-control"] == "private, no-store"
            assert "location" not in redirect.headers
            assert b"private rendered image" not in redirect.content
            assert f"publication={current_version}" not in redirect.text

            revalidated = await api.get(path, params={"publication": current_version},
                                        headers={"If-None-Match": "*"})
            assert revalidated.status_code == 502
            assert revalidated.headers["cache-control"] == "private, no-store"
            assert "etag" not in revalidated.headers
            assert b"private rendered image" not in revalidated.content

        assert main.get_asset_detail.await_count == 2
        original.assert_not_awaited()
        generate.assert_not_called()

    asyncio.run(run())


def test_thumbnail_recipe_status_projects_current_recipe_without_reading_history(setup, monkeypatch):
    state = snapshot(0)
    history = []
    previous = copy.deepcopy(state["currentRecipe"])
    for index in range(1, 31):
        following = copy.deepcopy(previous)
        following["adjustments"]["exposure"] = index / 10
        history.append({"kind": "exposure", "before": previous, "after": following})
        previous = following
    state["history"] = history
    state["historyCursor"] = 0
    assert edit_store.put_edit_state(ASSET, 0, uuid4(), state)["revision"] == 1

    def unexpected_history_restore(*_args):
        pytest.fail("thumbnail status must not restore History")

    monkeypatch.setattr(edit_store, "_snapshot", unexpected_history_restore)
    queries = []
    connect = edit_store.sqlite3.connect

    def traced_connect(*args, **kwargs):
        connection = connect(*args, **kwargs)
        connection.set_trace_callback(queries.append)
        return connection

    monkeypatch.setattr(edit_store.sqlite3, "connect", traced_connect)
    assert edit_store.get_thumbnail_recipe_states([ASSET]) == {
        str(ASSET): {"recipeRevision": 1, "edited": False},
    }
    selects = [query.lower() for query in queries if query.lstrip().lower().startswith("select")]
    assert selects and all("history_json" not in query for query in selects)


def test_thumbnail_status_accepts_a_full_thousand_asset_batch(setup):
    asset_ids = [str(uuid4()) for _ in range(1000)]

    async def run():
        async with client() as api:
            response = await api.post("/thumbnail-publications/status", json={"assetIds": asset_ids})
        assert response.status_code == 200
        assert len(response.json()["items"]) == 1000
        assert all(item["state"] == "recipe_missing" for item in response.json()["items"].values())

    asyncio.run(run())


def test_thumbnail_status_preserves_mixed_raw_revision_states_in_a_thousand_asset_batch(setup, monkeypatch):
    cache, _, _, _, _ = setup
    asset_ids = [uuid4() for _ in range(1000)]
    states = {str(asset_id): {"recipeRevision": None, "edited": False} for asset_id in asset_ids}
    states[str(asset_ids[1])] = {"recipeRevision": 0, "edited": False}
    states[str(asset_ids[2])] = {"recipeRevision": 1, "edited": False}
    states[str(asset_ids[3])] = {"recipeRevision": 2, "edited": True, "recipeKey": "a" * 64}
    cache.store(asset_ids[3], b"current engine publication")
    monkeypatch.setattr(main, "get_thumbnail_recipe_states", lambda _ids: states)

    async def run():
        async with client() as api:
            response = await api.post("/thumbnail-publications/status",
                json={"assetIds": [str(asset_id) for asset_id in asset_ids]})
        assert response.status_code == 200
        items = response.json()["items"]
        assert len(items) == 1000
        assert items[str(asset_ids[0])] == {
            "recipeRevision": None, "state": "recipe_missing", "publicationVersion": None,
        }
        assert items[str(asset_ids[1])] == {
            "recipeRevision": 0, "state": "recipe_default", "publicationVersion": None,
        }
        assert items[str(asset_ids[2])] == {
            "recipeRevision": 1, "state": "recipe_default", "publicationVersion": None,
        }
        assert items[str(asset_ids[3])] == {
            "recipeRevision": 2, "state": "reserved", "publicationVersion": cache.version(asset_ids[3]),
        }

    asyncio.run(run())


def test_publication_status_retries_a_stale_read_window_after_recipe_save(setup, monkeypatch):
    original = main.get_thumbnail_recipe_states
    entered, release, calls = threading.Event(), threading.Event(), [0]

    def delayed_read(asset_ids):
        result = original(asset_ids)
        calls[0] += 1
        if calls[0] == 1:
            entered.set()
            release.wait(3)
        return result

    monkeypatch.setattr(main, "get_thumbnail_recipe_states", delayed_read)

    async def run():
        async with client() as api:
            assert (await put(api, snapshot(1))).status_code == 200
            pending = asyncio.create_task(api.post("/thumbnail-publications/status",
                json={"assetIds": [str(ASSET)]}))
            assert await asyncio.to_thread(entered.wait, 3)
            assert (await put(api, snapshot(2), 1)).status_code == 200
            release.set()
            response = await pending
            assert response.status_code == 200
            item = response.json()["items"][str(ASSET)]
            assert item["recipeRevision"] == 2 and item["state"] == "reserved"
            assert response.json()["sequence"] == main.app.state.thumbnail_publication_hub.position()[1]
            assert calls[0] >= 2
        release.set()

    asyncio.run(run())


def test_publication_status_retries_when_history_only_save_advances_revision(setup, monkeypatch):
    cache, scheduler, _, generate, original = setup
    first_save_id, history_save_id = uuid4(), uuid4()
    entered, release, calls = threading.Event(), threading.Event(), [0]
    original_read = main.get_thumbnail_recipe_states

    def delayed_read(asset_ids):
        result = original_read(asset_ids)
        calls[0] += 1
        if calls[0] == 1:
            entered.set()
            release.wait(3)
        return result

    monkeypatch.setattr(main, "get_thumbnail_recipe_states", delayed_read)

    async def run():
        async with client() as api:
            assert (await put(api, snapshot(1), save_id=first_save_id)).status_code == 200
            cache.store(ASSET, b"last published image")
            version = cache.version(ASSET)
            deadline = dict(scheduler._deadlines)
            public_sequence, mutation_sequence = scheduler.publication_hub.position()[1], \
                scheduler.publication_hub.consistency_position()[2]

            pending = asyncio.create_task(api.post("/thumbnail-publications/status",
                json={"assetIds": [str(ASSET)]}))
            assert await asyncio.to_thread(entered.wait, 3)

            history_only = snapshot(1)
            history_only["history"] = [{"kind": "exposure", "before": snapshot(1)["currentRecipe"],
                                         "after": snapshot(1.2)["currentRecipe"]}]
            history_only["historyCursor"] = 0
            response = await put(api, history_only, 1, save_id=history_save_id)
            assert response.status_code == 200 and response.json()["revision"] == 2
            assert scheduler.publication_hub.position()[1] == public_sequence
            assert scheduler.publication_hub.consistency_position()[2] == mutation_sequence + 1
            release.set()

            status = await pending
            item = status.json()["items"][str(ASSET)]
            assert item == {"recipeRevision": 2, "state": "reserved", "publicationVersion": version}
            assert status.json()["sequence"] == public_sequence and calls[0] >= 2

            replay = await put(api, history_only, 1, save_id=history_save_id)
            assert replay.status_code == 200 and replay.json()["revision"] == 2
            assert scheduler.publication_hub.position()[1] == public_sequence
            assert scheduler.publication_hub.consistency_position()[2] == mutation_sequence + 1
            assert scheduler._deadlines == deadline
        generate.assert_not_called()
        original.assert_not_called()

    try:
        asyncio.run(run())
    finally:
        release.set()


def test_slow_thumbnail_disk_prepare_does_not_hold_recipe_mutation_fence(setup, monkeypatch):
    cache, scheduler, _, _, _ = setup
    entered, release = threading.Event(), threading.Event()
    prepare = cache.prepare_store

    def delayed_prepare(content, recipe_key):
        entered.set()
        release.wait(3)
        return prepare(content, recipe_key)

    monkeypatch.setattr(cache, "prepare_store", delayed_prepare)
    hub = main.app.state.thumbnail_publication_hub
    subscriber = hub.subscribe()

    async def run():
        await scheduler.start()
        async with client() as api:
            assert (await put(api, snapshot(1))).status_code == 200
            assert (await api.post(PATH)).status_code == 202
            assert await asyncio.to_thread(entered.wait, 3)
            assert (await api.get("/health")).json() == {"status": "ok"}
            assert (await put(api, snapshot(2), 1)).status_code == 200
            release.set()
            await until(lambda: scheduler._active is None)
            assert cache.read(ASSET) is None
            events = []
            while not subscriber.empty():
                events.append(subscriber.get_nowait())
            assert [event["state"] for event in events][-1] == "reserved"
            assert all(event["state"] != "published" for event in events)
        await scheduler.close()

    try:
        asyncio.run(run())
    finally:
        release.set()
        hub.unsubscribe(subscriber)


@pytest.mark.parametrize("edited,reason,status", [(None, "recipe_missing", 200),
                                                (False, "recipe_default", 200),
                                                (True, None, 202)])
def test_immediate_request_http_contract(setup, edited, reason, status):
    cache, scheduler, _, generate, _ = setup
    async def run():
        async with client() as api:
            if edited is not None:
                await put(api, snapshot(1 if edited else 0))
            result = await api.post(PATH)
            assert result.status_code == status
            assert result.json() == ({"status": "queued"} if edited else {"status": "skipped", "reason": reason})
            if edited:
                assert list(scheduler._pending) == [ASSET] and not scheduler._deadlines
                await api.post(PATH)
                assert list(scheduler._pending) == [ASSET]
            else:
                assert not scheduler._pending and cache.read(ASSET) is None
            assert main.get_asset_detail.await_count == (2 if edited else 1)
            generate.assert_not_called()
    asyncio.run(run())


def test_fallback_failure_preserves_existing_upstream_error_contract(setup):
    _, _, _, generate, original = setup
    original.side_effect = ImmichRequestError("unreachable", "unreachable")
    async def run():
        async with client() as api:
            result = await api.get(PATH)
            assert result.status_code == 503
        generate.assert_not_called()
    asyncio.run(run())


def test_saved_thumbnail_generation_reuses_preview_client_without_detail_lookup(setup, monkeypatch):
    pool = object()
    generated = AsyncMock(return_value=b"rendered")
    monkeypatch.setattr(main, "development_engine", lambda: "jpeg")
    monkeypatch.setattr(main, "generate_thumbnail", generated)

    assert asyncio.run(main.generate_saved_thumbnail(
        ASSET, immich_url="http://immich.test", api_key="private-key", client=pool,
    )) == b"rendered"
    generated.assert_awaited_once_with(ASSET, immich_url="http://immich.test", api_key="private-key",
                                       client=pool, input_kind="jpeg")
    main.get_asset_detail.assert_not_awaited()


@pytest.mark.parametrize("saved_state,cache_content,expected", [
    ("edited", b"cached-jpeg", b"cached-jpeg"),
    (None, b"unused-cache", b"immich-preview"),
    ("default", b"unused-cache", b"immich-preview"),
    ("edited", None, b"immich-preview"),
])
def test_immersive_preview_prefers_only_saved_edited_cache(setup, monkeypatch, saved_state, cache_content, expected):
    cache, scheduler, _, generate, _ = setup
    preview = AsyncMock(return_value=ImmichThumbnail(b"immich-preview", "image/jpeg"))
    monkeypatch.setattr(main, "get_asset_preview", preview)
    async def run():
        async with client() as api:
            if saved_state is not None:
                state = snapshot(0) if saved_state == "default" else snapshot()
                assert (await put(api, state)).status_code == 200
            if cache_content is not None:
                cache.store(ASSET, cache_content)
            pending_before = dict(scheduler._pending)
            deadlines_before = dict(scheduler._deadlines)
            result = await api.get(IMMERSIVE_PATH)
            if expected == b"cached-jpeg":
                assert result.status_code == 307 and result.headers["cache-control"] == "private, no-store"
                result = await api.get(IMMERSIVE_PATH, params={"publication": cache.version(ASSET)})
            assert result.status_code == 200 and result.content == expected
            assert result.headers["cache-control"] == ("private, no-cache" if expected == b"cached-jpeg" else "private, no-store")
            assert scheduler._pending == pending_before and scheduler._deadlines == deadlines_before
            if expected == b"cached-jpeg":
                preview.assert_not_awaited()
                assert main.get_asset_detail.await_count == 2
            else: preview.assert_awaited_once()
            generate.assert_not_called()
    asyncio.run(run())


def test_immersive_preview_cache_read_failure_falls_back_and_preview_failure_maps_error(setup, monkeypatch):
    cache, _, _, generate, _ = setup
    monkeypatch.setattr(main, "get_asset_preview", AsyncMock(return_value=ImmichThumbnail(b"preview", "image/jpeg")))
    class BrokenPath:
        def stat(self): raise OSError("private cache failure")
        def read_bytes(self): raise OSError("private cache failure")
        def open(self, *_): raise OSError("private cache failure")
    monkeypatch.setattr(cache, "_path", lambda _asset_id: BrokenPath())
    async def run():
        async with client() as api:
            assert (await put(api)).status_code == 200
            result = await api.get(IMMERSIVE_PATH)
            assert result.status_code == 200 and result.content == b"preview"
            monkeypatch.setattr(main, "get_asset_preview", AsyncMock(side_effect=ImmichRequestError("unreachable", "unreachable")))
            failed = await api.get(IMMERSIVE_PATH)
            assert failed.status_code == 503
        generate.assert_not_called()
    asyncio.run(run())


def test_original_preview_bypasses_edited_cache_without_loading_recipe_or_scheduling(setup, monkeypatch):
    cache, scheduler, _, generate, _ = setup
    preview = AsyncMock(return_value=ImmichThumbnail(b"original-preview", "image/jpeg"))
    monkeypatch.setattr(main, "get_asset_preview", preview)
    async def run():
        async with client() as api:
            assert (await put(api)).status_code == 200
            cache.store(ASSET, b"edited-cache")
            pending_before = dict(scheduler._pending)
            monkeypatch.setattr(main, "get_edit_state", Mock(side_effect=AssertionError("Recipe must not be read")))
            monkeypatch.setattr(cache, "read", Mock(side_effect=AssertionError("Cache must not be read")))
            result = await api.get(f"/assets/{ASSET}/preview")
            assert result.status_code == 200 and result.content == b"original-preview"
            assert result.headers["cache-control"] == "private, no-cache"
            assert result.headers["etag"].startswith('"')
            assert scheduler._pending == pending_before
            preview.assert_awaited_once()
            generate.assert_not_called()
    asyncio.run(run())


def test_lifespan_owns_scheduler_and_closes_it(setup, monkeypatch):
    cache, _, _, _, _ = setup
    monkeypatch.setattr(main, "ThumbnailCache", lambda: cache)
    monkeypatch.setattr(main, "initialize_storage", lambda: None)
    monkeypatch.setattr(main, "validate_existing_database", lambda: None)
    async def run():
        async with main.app.router.lifespan_context(main.app):
            scheduler = main.app.state.thumbnail_scheduler
            read_client = main.app.state.immich_read_client
            assert not read_client.is_closed
            assert scheduler._task is not None and not scheduler._task.done()
            async with client() as api:
                await put(api)
            assert ASSET in scheduler._deadlines
        assert scheduler._closed and scheduler._task.done()
        assert read_client.is_closed
        assert not scheduler._deadlines
    asyncio.run(run())


def test_api_reset_during_generation_never_resurrects_cache(setup):
    cache, scheduler, _, generate, _ = setup
    async def run():
        entered, release = asyncio.Event(), asyncio.Event()
        async def render(asset_id):
            entered.set()
            await release.wait()
            return b"stale output"
        generate.side_effect = render
        await scheduler.start()
        try:
            async with client() as api:
                await put(api)
                cache.store(ASSET, b"previous output")
                assert (await api.post(PATH)).status_code == 202
                await entered.wait()
                redirect = await api.get(PATH)
                assert redirect.status_code == 307
                assert (await api.get(PATH, params={"publication": cache.version(ASSET)})).content == b"previous output"
                assert (await put(api, snapshot(0), 1)).status_code == 200
                assert cache.read(ASSET) is None
                release.set()
                await until(lambda: scheduler._active is None)
                assert cache.read(ASSET) is None
                assert (await api.get(PATH)).content == b"original"
        finally:
            release.set()
            await scheduler.close()
    asyncio.run(run())


def test_closing_sse_response_releases_backend_subscriber(setup):
    _, _, _, _, _ = setup
    hub = main.app.state.thumbnail_publication_hub

    async def run():
        request = Request({"type": "http", "method": "GET", "path": "/thumbnail-publications/events",
                          "headers": [], "query_string": b"", "server": ("test", 80),
                          "client": ("test", 1), "scheme": "http", "app": main.app})
        response = await main.thumbnail_publication_events(request)
        iterator = response.body_iterator
        assert await anext(iterator) == b": connected\n\n"
        assert len(hub._subscribers) == 1
        await iterator.aclose()
        assert len(hub._subscribers) == 0

    asyncio.run(run())


def test_server_shutdown_closes_existing_and_rejects_new_sse_subscribers(setup):
    _, _, _, _, _ = setup
    hub = main.app.state.thumbnail_publication_hub

    async def run():
        request = Request({"type": "http", "method": "GET", "path": "/thumbnail-publications/events",
                          "headers": [], "query_string": b"", "server": ("test", 80),
                          "client": ("test", 1), "scheme": "http", "app": main.app})
        response = await main.thumbnail_publication_events(request)
        iterator = response.body_iterator
        assert await anext(iterator) == b": connected\n\n"
        queue = next(iter(hub._subscribers))
        main.begin_server_shutdown()
        try:
            await anext(iterator)
        except StopAsyncIteration:
            pass
        else:
            raise AssertionError("the shutdown signal must finish the SSE response")
        assert len(hub._subscribers) == 0
        assert queue.qsize() == 1
        hub.publish(ASSET, "published", "1")
        assert queue.qsize() == 1
        hub.unsubscribe(queue)
        try:
            await main.thumbnail_publication_events(request)
        except Exception as error:
            assert getattr(error, "status_code", None) == 503
        else:
            raise AssertionError("a new SSE request was accepted during shutdown")

    asyncio.run(run())


@pytest.mark.parametrize("native", [False, True])
@pytest.mark.parametrize("change", ["recipe", "history", "failure", "reset", "during_generation"])
def test_restart_reconciles_only_changed_publications(setup, monkeypatch, native, change):
    import storage
    from tests.test_raw_thumbnail_lifecycle import save as save_native

    monkeypatch.setattr(storage, "WINDOWS_STORAGE", native)
    cache, _, now, generate, _ = setup

    def save(revision, exposure):
        if native:
            save_native("default" if not exposure else "edited", revision=revision, exposure=exposure)
        else:
            edit_store.put_edit_state(ASSET, revision, uuid4(), snapshot(exposure))

    async def start():
        fresh = ThumbnailCache(cache.root)
        hub = ThumbnailPublicationHub()
        worker = ThumbnailScheduler(fresh, generate, clock=lambda: now[0], publication_hub=hub,
                                    recipe_states=edit_store.get_thumbnail_recipe_states)
        monkeypatch.setattr(main.app.state, "thumbnail_scheduler", worker)
        monkeypatch.setattr(main.app.state, "thumbnail_cache", fresh)
        monkeypatch.setattr(main.app.state, "thumbnail_publication_hub", hub)
        await worker.start()
        return worker

    async def status():
        async with client() as api:
            response = await api.post("/thumbnail-publications/status", json={"assetIds": [str(ASSET)]})
            return response.json()["items"][str(ASSET)]

    async def run():
        save(0, 1)
        first = await start()
        first.schedule(ASSET, immediate=True)
        await until(lambda: first.generation_state(ASSET) == "published")
        version = cache.version(ASSET)
        assert version and cache.read(ASSET) == b"rendered"
        save(1, 1 if change == "history" else 0 if change == "reset" else 2)
        if change == "reset":
            await first.reset(ASSET)
        elif change != "history":
            first.schedule(ASSET)
        await first.close()

        worker = await start()
        try:
            assert not worker._deadlines
            item = await status()
            if change == "reset":
                assert item["publicationVersion"] is None and item["state"] == "recipe_default"
                assert cache.read(ASSET) is None and not worker._deadlines
                return
            assert item["publicationVersion"] == version
            if change == "history":
                assert item["state"] == "published" and not worker._deadlines
                return
            assert item["state"] == "reserved" and worker._deadlines[ASSET] == 60
            now[0] = 20
            await status()
            assert worker._deadlines[ASSET] == 60 and generate.await_count == 1
            if change == "failure":
                generate.side_effect = RuntimeError()
            elif change == "during_generation":
                async def reedit(asset):
                    async with worker.mutation_lock:
                        save(2, 3)
                        worker.schedule(asset)
                    return b"obsolete"
                generate.side_effect = reedit
            now[0] = 60
            worker._wake.set()
            await until(lambda: generate.await_count == 2 and worker._active is None)
            after = await status()
            if change == "failure":
                assert after["state"] == "failed" and not worker._deadlines
                assert cache.read_versioned(ASSET) == (b"rendered", version)
            elif change == "during_generation":
                assert after["state"] == "reserved" and cache.read_versioned(ASSET) == (b"rendered", version)
            else:
                assert after["state"] == "published" and after["publicationVersion"] != version
        finally:
            await worker.close()

    asyncio.run(run())
