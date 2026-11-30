import asyncio
import threading
from uuid import uuid4

import httpx
import pytest

import edit_store
import main
import windows_raw_api as module
import raw_source
from raw_source import RawSourceCache
from tests.test_raw_source import Original
from lightcraft_raw import _validate_png
from tests.test_lightcraft_raw import create, image_result, png
from tests.test_lightcraft_mcp import until
from tests.test_windows_local import local, client, authenticate
from lightcraft_mcp import LightCraftError


def test_public_region_mapping_reports_missing_revision_and_geometry_reasons():
    target = {"documentRevision": 7, "geometryId": "a" * 64}
    mapping = (7, "a" * 64, "b" * 64)
    assert module._public_region_mapping_reason(None, 7, target) == "public_mapping_missing"
    assert module._public_region_mapping_reason((6, "a" * 64, "b" * 64), 7, target) == "public_revision_mismatch"
    assert module._public_region_mapping_reason(mapping, 7, target | {"geometryId": "c" * 64}) == "public_geometry_mismatch"
    assert module._public_region_mapping_reason(mapping, 7, target) is None


async def setup(tmp_path, local, monkeypatch):
    # ASGITransport does not enter the common lifespan that initializes the selected profile DB.
    edit_store.DB_PATH.parent.mkdir(parents=True, exist_ok=True)
    edit_store.initialize_database()
    raw, manager, children, _ = await create(tmp_path)
    api = local.raw_api
    api.bind(raw, manager)
    cache_root = tmp_path / "sources"
    cache_root.mkdir()
    async def acquire(_): return Original(), "dng"
    monkeypatch.setattr(module, "RawSourceCache", lambda: RawSourceCache(root=cache_root, acquire=acquire))
    return api, manager, children, cache_root


async def open_document(http):
    response = await http.post("/api/raw/workspaces", json={})
    assert response.status_code == 200, response.text
    workspace = response.json()["workspaceId"]
    response = await http.post("/api/raw/documents", json={"workspaceId": workspace, "assetId": str(uuid4())})
    assert response.status_code == 200, response.text
    return workspace, response.json()


def close_headers(doc):
    return {"X-Raw-Workspace": doc["workspaceId"], "X-Raw-Generation": str(doc["generation"]),
            "X-Raw-Token": doc["documentToken"], "X-Raw-Revision": str(doc["revision"])}


def test_document_close_keeps_workspace_and_replays_only_latest_receipt(local, tmp_path, monkeypatch):
    async def run():
        api, manager, children, root = await setup(tmp_path, local, monkeypatch)
        try:
            async with client(local) as http:
                await authenticate(http, local)
                workspace, first = await open_document(http)
                async def acquire(asset_id):
                    return Original(data=str(asset_id).encode()), "dng"
                api.cache._acquire = acquire
                first_url = f'/api/raw/documents/{first["handle"]}'
                assert (await http.delete(first_url, headers=close_headers(first))).status_code == 204
                assert api.workspace == workspace and api.document is None
                assert manager.status().generation == first["generation"]
                assert (await http.delete(first_url, headers=close_headers(first))).status_code == 204
                response = await http.post("/api/raw/documents", json={"workspaceId": workspace, "assetId": str(uuid4())})
                assert response.status_code == 200, response.text
                second = response.json()
                assert second["generation"] == first["generation"] and api.workspace == workspace
                assert (await http.delete(first_url, headers=close_headers(first))).status_code == 204
                assert api.document["handle"] == second["handle"]
                bad = await http.delete(first_url, headers=close_headers(first) | {"X-Raw-Revision": "999"})
                assert bad.status_code == 409 and api.document["handle"] == second["handle"]
                assert (await http.delete(f'/api/raw/documents/{second["handle"]}', headers=close_headers(second))).status_code == 204
                assert (await http.delete(first_url, headers=close_headers(first))).status_code == 409
                assert (await http.delete(f"/api/raw/workspaces/{workspace}")).status_code == 204
                assert not list(root.iterdir()) and children[0].returncode is not None
        finally:
            await api.close()
    asyncio.run(asyncio.wait_for(run(), 15))


@pytest.mark.parametrize("ending", ["discard", "shutdown", "open_failure"])
def test_closed_document_workspace_cleanup(local, tmp_path, monkeypatch, ending):
    async def run():
        api, _, children, root = await setup(tmp_path, local, monkeypatch)
        try:
            async with client(local) as http:
                await authenticate(http, local)
                workspace, doc = await open_document(http)
                assert (await http.delete(f'/api/raw/documents/{doc["handle"]}', headers=close_headers(doc))).status_code == 204
                assert api._document_close_receipt is not None
                if ending == "discard":
                    result = await http.post(f"/api/raw/workspaces/{workspace}/discard", json={"scope": "workspace"})
                    assert result.status_code == 204
                elif ending == "open_failure":
                    async def fail(_):
                        raise LightCraftError("raw_download_failed")
                    monkeypatch.setattr(api.cache, "download", fail)
                    result = await http.post("/api/raw/documents", json={"workspaceId": workspace, "assetId": str(uuid4())})
                    assert result.status_code != 200
                else:
                    await api.close()
                assert api.workspace is None and api._document_close_receipt is None
                assert children[0].returncode is not None and not list(root.iterdir())
        finally:
            await api.close()
    asyncio.run(asyncio.wait_for(run(), 15))


def test_document_close_drains_preview_before_release(local, tmp_path, monkeypatch):
    async def run():
        api, manager, children, root = await setup(tmp_path, local, monkeypatch)
        child = children[0]
        try:
            async with client(local) as http:
                await authenticate(http, local)
                workspace, doc = await open_document(http)
                child.gate = asyncio.Event()
                child.render_started.clear()
                url = f'/api/raw/documents/{doc["handle"]}'
                preview = asyncio.create_task(http.post(url + "/preview", json=preview_body(doc)))
                await child.render_started.wait()
                closing = asyncio.create_task(http.delete(url, headers=close_headers(doc)))
                await until(lambda: api._document_close_draining)
                assert not closing.done() and not api._lock.locked()
                blocked = await http.post(url + "/preview", json=preview_body(doc, 2))
                assert blocked.status_code == 409 and blocked.json()["code"] == "raw_busy"
                child.gate.set()
                assert (await preview).status_code == 204
                assert (await closing).status_code == 204
                assert api.workspace == workspace and manager.status().generation == doc["generation"]
                assert list(root.iterdir())
                assert (await http.delete(f"/api/raw/workspaces/{workspace}")).status_code == 204
                assert not list(root.iterdir())
        finally:
            if child.gate:
                child.gate.set()
            await api.close()
    asyncio.run(asyncio.wait_for(run(), 15))


def test_document_close_waits_for_response_send_lease(local, tmp_path, monkeypatch):
    async def run():
        api, _, _, root = await setup(tmp_path, local, monkeypatch)
        gate, sending = asyncio.Event(), asyncio.Event()
        try:
            async with client(local) as http:
                await authenticate(http, local)
                workspace, doc = await open_document(http)
                lease = object()
                api._image_leases.add(lease)
                response = api._hold_image_response(module._ImageResponse(b"image"), lease)
                async def send(message):
                    if message["type"] == "http.response.body":
                        sending.set()
                        await gate.wait()
                transfer = asyncio.create_task(response({"type": "http", "method": "GET"}, None, send))
                await sending.wait()
                closing = asyncio.create_task(http.delete(f'/api/raw/documents/{doc["handle"]}', headers=close_headers(doc)))
                await until(lambda: api._document_close_draining)
                assert not closing.done() and not api._lock.locked() and list(root.iterdir())
                gate.set()
                await transfer
                assert (await closing).status_code == 204
                assert not api._image_leases and list(root.iterdir())
                assert (await http.delete(f"/api/raw/workspaces/{workspace}")).status_code == 204
                assert not list(root.iterdir())
        finally:
            gate.set()
            await api.close()
    asyncio.run(asyncio.wait_for(run(), 15))


@pytest.mark.parametrize("header,value,code,status", [
    ("X-Raw-Workspace", "wrong", "raw_workspace_conflict", 409),
    ("X-Raw-Generation", "999", "raw_stale_handle", 409),
    ("X-Raw-Token", "a" * 32, "raw_stale_handle", 409),
    ("X-Raw-Revision", "999", "raw_revision_conflict", 409),
    ("X-Raw-Revision", "-1", "raw_invalid_request", 400),
])
def test_document_close_rejects_invalid_owner(local, tmp_path, monkeypatch, header, value, code, status):
    async def run():
        api, _, _, _ = await setup(tmp_path, local, monkeypatch)
        try:
            async with client(local) as http:
                await authenticate(http, local)
                _, doc = await open_document(http)
                response = await http.delete(f'/api/raw/documents/{doc["handle"]}',
                                             headers=close_headers(doc) | {header: value})
                assert response.status_code == status and response.json()["code"] == code
                assert api.document["handle"] == doc["handle"]
        finally:
            await api.close()
    asyncio.run(run())


def test_document_close_blocks_new_work_and_joins_same_owner(local, tmp_path, monkeypatch):
    async def run():
        api, manager, _, root = await setup(tmp_path, local, monkeypatch)
        entered, resume = asyncio.Event(), asyncio.Event()
        checkpoint = api._history_checkpoint
        async def delayed():
            entered.set()
            await resume.wait()
            await checkpoint()
        monkeypatch.setattr(api, "_history_checkpoint", delayed)
        try:
            async with client(local) as http:
                await authenticate(http, local)
                workspace, doc = await open_document(http)
                generation = manager.status().generation
                url = f'/api/raw/documents/{doc["handle"]}'
                first = asyncio.create_task(http.delete(url, headers=close_headers(doc)))
                await entered.wait()
                second = asyncio.create_task(http.delete(url, headers=close_headers(doc)))
                await asyncio.sleep(0)
                blocked = await http.post("/api/raw/documents", json={"workspaceId": workspace, "assetId": str(uuid4())})
                assert blocked.status_code == 409 and blocked.json()["code"] == "raw_busy"
                resume.set()
                assert (await first).status_code == 204
                assert (await second).status_code == 204
                assert api.document is None and api.workspace == workspace
                assert manager.status().generation == generation and list(root.iterdir())
                assert (await http.delete(f"/api/raw/workspaces/{workspace}")).status_code == 204
        finally:
            resume.set()
            await api.close()
    asyncio.run(asyncio.wait_for(run(), 15))


def test_document_close_refuses_unsaved_changes_and_keeps_owner(local, tmp_path, monkeypatch):
    async def run():
        api, _, _, _ = await setup(tmp_path, local, monkeypatch)
        try:
            async with client(local) as http:
                await authenticate(http, local)
                workspace, doc = await open_document(http)
                changed = await http.post(f'/api/raw/documents/{doc["handle"]}/controls',
                    json={k: doc[k] for k in ("workspaceId", "generation", "documentToken")} |
                         {"expectedRevision": doc["revision"], "values": {"light.exposure": 1.}})
                assert changed.status_code == 200
                doc = changed.json()
                response = await http.delete(f'/api/raw/documents/{doc["handle"]}', headers=close_headers(doc))
                assert response.status_code == 409 and response.json()["code"] == "raw_history_commit_required"
                assert api.workspace == workspace and api.document["handle"] == doc["handle"]
                assert api._document_close_receipt is None
                assert (await http.delete(f"/api/raw/workspaces/{workspace}")).status_code == 204
        finally:
            await api.close()
    asyncio.run(run())


def test_document_close_waits_for_accepted_mutation_and_rechecks_revision(local, tmp_path, monkeypatch):
    async def run():
        api, _, _, _ = await setup(tmp_path, local, monkeypatch)
        entered, resume = asyncio.Event(), asyncio.Event()
        original = api.raw.set_controls
        async def delayed(*args):
            entered.set()
            await resume.wait()
            return await original(*args)
        monkeypatch.setattr(api.raw, "set_controls", delayed)
        try:
            async with client(local) as http:
                await authenticate(http, local)
                workspace, doc = await open_document(http)
                url = f'/api/raw/documents/{doc["handle"]}'
                mutation = asyncio.create_task(http.post(url + "/controls",
                    json={k: doc[k] for k in ("workspaceId", "generation", "documentToken")} |
                         {"expectedRevision": doc["revision"], "values": {"light.exposure": 1.}}))
                await entered.wait()
                closing = asyncio.create_task(http.delete(url, headers=close_headers(doc)))
                await until(lambda: api._document_close_task is not None)
                assert not closing.done()
                assert (await http.delete(f"/api/raw/workspaces/{workspace}")).json()["code"] == "raw_busy"
                resume.set()
                assert (await mutation).status_code == 200
                result = await closing
                assert result.status_code == 409 and result.json()["code"] == "raw_revision_conflict"
                assert api.document["handle"] == doc["handle"] and api.workspace == workspace
        finally:
            resume.set()
            await api.close()
    asyncio.run(asyncio.wait_for(run(), 15))


def test_raw_edit_status_route_uses_raw_store_without_open_workspace(local, tmp_path, monkeypatch):
    async def run():
        api, _, _, _ = await setup(tmp_path, local, monkeypatch)
        try:
            async with client(local) as http:
                await authenticate(http, local)
                asset_id = str(uuid4())
                response = await http.post("/api/raw/edit-status", json={"assetIds": [asset_id]})
                assert response.status_code == 200, response.text
                assert response.json() == {"edited": {asset_id: False}}
        finally:
            await api.close()
    asyncio.run(run())


def test_lens_database_status_and_update_use_sanitized_existing_raw_api(local, tmp_path, monkeypatch):
    async def run():
        api, manager, _, _ = await setup(tmp_path, local, monkeypatch)
        state = {"dir": "C:\\Users\\PRIVATE\\Lensfun", "lenses": 12,
                 "download": {"state": "running", "bytes": 100, "total": 200}}
        calls = 0

        async def status():
            return state

        async def download():
            nonlocal calls
            calls += 1
            return {"started": True, "dir": state["dir"]}

        monkeypatch.setattr(api.raw, "lens_database_status", status)
        monkeypatch.setattr(api.raw, "download_lens_database", download)
        monkeypatch.setattr(manager, "lensfun_override_configured", lambda: False)
        try:
            async with client(local) as http:
                await authenticate(http, local)
                response = await http.get("/api/raw/lens-database")
                assert response.status_code == 200
                assert response.json() == {"available": True, "lensCount": 12, "userDirectoryConfigured": False,
                                           "download": {"state": "running", "bytes": 100, "total": 200}}
                assert "PRIVATE" not in response.text and "C:\\Users" not in response.text
                response = await http.post("/api/raw/lens-database", json={})
                assert response.status_code == 409 and response.json()["code"] == "raw_busy"
                assert calls == 0
                state["download"] = {"state": "idle"}
                response = await http.post("/api/raw/lens-database", json={})
                assert response.status_code == 200 and calls == 1
                assert response.json()["download"] == {"state": "idle"}
                monkeypatch.setattr(manager, "lensfun_override_configured", lambda: True)
                response = await http.post("/api/raw/lens-database", json={})
                assert response.status_code == 409 and response.json()["code"] == "raw_lens_database_user_directory"
                assert calls == 1
        finally:
            await api.close()
    asyncio.run(run())


def preview_body(doc, serial=1):
    return {key: doc[key] for key in ("workspaceId", "generation", "documentToken", "revision")} | {"serial": serial}


def assert_whole_preview_transport(response, expected_png, scope_data=None):
    expected_body = expected_png if scope_data is None else b"".join((
        expected_png, scope_data.histogram, scope_data.waveform, scope_data.vectorscope))
    if scope_data is not None:
        assert (len(scope_data.histogram), len(scope_data.waveform), len(scope_data.vectorscope)) == (4_100, 65_536, 264_196)
        assert len(expected_body) == len(expected_png) + 333_832
    assert response.headers["content-type"] == "application/vnd.genzoroom.raw-preview-v3"
    assert response.headers["x-raw-png-bytes"] == str(len(expected_png))
    assert response.headers["content-length"] == str(len(expected_body))
    assert response.content == expected_body
    assert "x-raw-histogram" not in response.headers
    assert "x-raw-histogram-format" not in response.headers


def expected_scope_data():
    return _validate_png(image_result(), 1, 1024)[4]


def test_native_before_http_identity_cache_and_after_edit_independence(local, tmp_path, monkeypatch):
    async def run():
        api, manager, children, _ = await setup(tmp_path, local, monkeypatch)
        children[0].before_supported = True
        try:
            async with client(local) as http:
                await authenticate(http, local)
                _, doc = await open_document(http)
                key, revision = doc["beforeKey"], doc["revision"]
                url = f'/api/raw/documents/{doc["handle"]}'
                response = await http.post(url + "/preview", json=preview_body(doc) | {"kind": "before"})
                assert response.status_code == 200, response.text
                assert_whole_preview_transport(response, png(), expected_scope_data())
                assert response.headers["x-raw-kind"] == "before"
                assert response.headers["x-raw-before-key"] == key
                assert response.headers["cache-control"] == "no-store"
                assert api.document["revision"] == revision and api.document["recipeRevision"] == 0
                identity = {name: doc[name] for name in ("workspaceId", "generation", "documentToken")}
                changed = await http.post(url + "/controls", json=identity | {
                    "expectedRevision": revision, "values": {"light.exposure": 1.25}})
                assert changed.status_code == 200, changed.text
                doc = changed.json()
                assert doc["beforeKey"] == key
                response = await http.post(url + "/preview", json=preview_body(doc, 2) | {"kind": "before"})
                assert response.status_code == 200
                assert_whole_preview_transport(response, png(), expected_scope_data())
                assert response.headers["x-raw-revision"] == str(doc["revision"])
                assert children[0].render_count == 1
                response = await http.post(url + "/preview", json=preview_body(doc, 3))
                assert response.status_code == 200 and response.headers["x-raw-kind"] == "after"
                assert_whole_preview_transport(response, png(), expected_scope_data())
                assert children[0].render_count == 2
        finally:
            await api.close()
    asyncio.run(run())


def test_actual_adapter_render_preview_and_safe_release(local, tmp_path, monkeypatch):
    async def run():
        api, manager, children, cache_root = await setup(tmp_path, local, monkeypatch)
        try:
            async with client(local) as http:
                assert (await http.get("/api/raw/capabilities")).status_code == 401
                await authenticate(http, local)
                cap = await http.get("/api/raw/capabilities")
                assert cap.json()["available"] is True
                for headers in ({"Origin": "http://evil.example"}, {"Host": "evil.example"}):
                    assert (await http.get("/api/raw/capabilities", headers=headers)).status_code == 403
                workspace, doc = await open_document(http)
                assert set(doc) == {"handle", "assetId", "generation", "documentToken", "revision", "workspaceId",
                                    "recipeStatus", "recipeRevision", "settingsFingerprint", "recipeFingerprint",
                                    "importDefaultsFingerprint",
                                    "mutationAttempts", "mutationLimit", "regenerationThreshold", "beforeKey",
                                    "sourceWidth", "sourceHeight", "sourceWbMode", "recipeRecoveryPending"}
                assert doc["recipeStatus"] == "none" and doc["recipeRevision"] == 0
                state = await http.get(f'/api/raw/documents/{doc["handle"]}', headers={"X-Raw-Workspace": workspace})
                assert state.json()["revision"] == doc["revision"]
                response = await http.post(f'/api/raw/documents/{doc["handle"]}/preview', json=preview_body(doc))
                assert response.status_code == 200, response.text
                assert_whole_preview_transport(response, png(), expected_scope_data())
                assert children[0].render_count == 1
                assert response.headers["x-raw-token"] == doc["documentToken"]
                assert response.headers["x-raw-generation"] == str(doc["generation"])
                assert response.headers["cache-control"] == "no-store"
                assert (await http.delete(f"/api/raw/workspaces/{workspace}")).status_code == 204
                assert not list(cache_root.iterdir())
                assert children[0].returncode is not None
                assert (await http.get(f'/api/raw/documents/{doc["handle"]}', headers={"X-Raw-Workspace": workspace})).status_code == 409
                assert (await http.get("/api/health")).status_code == 200
        finally: await api.close()
        assert not api._tasks and manager.status().state == "stopped"
    asyncio.run(run())


@pytest.mark.parametrize("change", ["workspace", "handle", "generation", "revision", "token", "extra", "oversize"])
def test_invalid_ownership_metadata_and_body_never_render(local, tmp_path, monkeypatch, change):
    async def run():
        api, _, children, _ = await setup(tmp_path, local, monkeypatch)
        try:
            async with client(local) as http:
                await authenticate(http, local)
                _, doc = await open_document(http)
                body = preview_body(doc)
                handle = doc["handle"]
                if change == "workspace": body["workspaceId"] = "wrong"
                if change == "handle": handle = "wrong"
                if change == "generation": body["generation"] += 1
                if change == "revision": body["revision"] += 1
                if change == "token": body["documentToken"] = "wrong"
                if change == "extra": body["path"] = "PRIVATE"
                if change == "oversize": body["path"] = "x" * 4096
                response = await http.post(f"/api/raw/documents/{handle}/preview", json=body)
                assert response.status_code in (409, 413)
                assert children[0].render_count == 0 and "PRIVATE" not in response.text
        finally: await api.close()
    asyncio.run(run())


def test_stale_generation_and_child_failure_leave_jpeg_available(local, tmp_path, monkeypatch):
    async def run():
        api, manager, children, root = await setup(tmp_path, local, monkeypatch)
        try:
            async with client(local) as http:
                await authenticate(http, local)
                workspace, doc = await open_document(http)
                await manager.restart()
                await until(lambda: manager.status().state == "ready")
                response = await http.get(f'/api/raw/documents/{doc["handle"]}', headers={"X-Raw-Workspace": workspace})
                assert response.status_code == 409
                children[-1].exit(1)
                await until(lambda: manager.status().state == "failed")
                assert not (await http.get("/api/raw/capabilities")).json()["available"]
                assert (await http.get("/api/health")).status_code == 200
        finally: await api.close()
        assert not list(root.iterdir())
    asyncio.run(run())


def test_cancelled_http_waiter_does_not_cancel_render_or_delete_source(local, tmp_path, monkeypatch):
    async def run():
        api, manager, children, root = await setup(tmp_path, local, monkeypatch)
        try:
            async with client(local) as http:
                await authenticate(http, local)
                workspace, doc = await open_document(http)
                gate = children[0].gate = asyncio.Event()
                # Ignore the bootstrap render; cancellation must target the new in-flight request.
                children[0].render_started.clear()
                task = asyncio.create_task(http.post(f'/api/raw/documents/{doc["handle"]}/preview', json=preview_body(doc)))
                await children[0].render_started.wait()
                task.cancel()
                with pytest.raises(asyncio.CancelledError): await task
                assert manager.status().state == 'ready' and api.raw.status().preview_running
                child = children[0]
                child.ignore_eof = True
                kill_requested = asyncio.Event()
                real_kill = child.kill
                monkeypatch.setattr(child, 'kill', kill_requested.set)
                release = asyncio.create_task(http.delete(f"/api/raw/workspaces/{workspace}"))
                try:
                    # A 20 ms sleep races the 20 ms shutdown deadline; hold reaping explicitly.
                    await asyncio.wait_for(kill_requested.wait(), .5)
                    assert list(root.rglob("*.dng")) and manager._session is not None
                finally:
                    child.kill = real_kill
                    child.exit(0)
                    gate.set()
                assert (await release).status_code == 204
                assert not list(root.iterdir()) and not api._tasks
        finally: await api.close()
    asyncio.run(run())


def test_docker_app_has_no_raw_routes():
    async def run():
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=main.app), base_url="http://test") as http:
            assert (await http.get("/raw/capabilities")).status_code == 404
            assert (await http.post("/raw/documents", json={})).status_code == 404
    asyncio.run(run())


def test_shutdown_during_preview_reaps_before_cache_cleanup(local, tmp_path, monkeypatch):
    async def run():
        api, manager, children, root = await setup(tmp_path, local, monkeypatch)
        async with client(local) as http:
            await authenticate(http, local)
            _, doc = await open_document(http)
            children[0].gate = asyncio.Event()
            task = asyncio.create_task(http.post(f'/api/raw/documents/{doc["handle"]}/preview', json=preview_body(doc)))
            await children[0].render_started.wait()
            await api.close()
            assert (await task).status_code == 502
            assert children[0].returncode is not None and manager.status().state == "stopped"
            assert not api._tasks and not list(root.iterdir())
    asyncio.run(run())


def test_invalid_native_png_never_returns_image_bytes(local, tmp_path, monkeypatch):
    async def run():
        api, _, children, _ = await setup(tmp_path, local, monkeypatch)
        try:
            async with client(local) as http:
                await authenticate(http, local)
                _, doc = await open_document(http)
                children[0].bad_image = True
                response = await http.post(f'/api/raw/documents/{doc["handle"]}/preview', json=preview_body(doc))
                assert response.status_code == 502
                assert response.headers["content-type"] == "application/json"
                assert len(response.content) < 4096
        finally: await api.close()
    asyncio.run(run())


def test_shutdown_cancels_only_download_and_reclaims_its_partial(local, tmp_path, monkeypatch):
    async def run():
        api, manager, _, root = await setup(tmp_path, local, monkeypatch)
        original = Original(gate=asyncio.Event())
        async def acquire(_): return original, "dng"
        monkeypatch.setattr(module, "RawSourceCache", lambda: RawSourceCache(root=root, acquire=acquire))
        async with client(local) as http:
            await authenticate(http, local)
            workspace = (await http.post("/api/raw/workspaces", json={})).json()["workspaceId"]
            opening = asyncio.create_task(http.post("/api/raw/documents", json={"workspaceId": workspace, "assetId": str(uuid4())}))
            await until(lambda: bool(list(root.rglob("*.part"))))
            await api.close()
            assert (await opening).status_code == 502
            assert original.closed and not list(root.iterdir()) and not api._tasks
            assert manager.status().state == "stopped"
    asyncio.run(run())


def test_failed_native_close_never_deletes_an_in_use_source(local, tmp_path, monkeypatch):
    async def run():
        api, _, _, root = await setup(tmp_path, local, monkeypatch)
        async with client(local) as http:
            await authenticate(http, local)
            await open_document(http)
        close = api.raw.close
        async def failed(): raise LightCraftError("lightcraft_cleanup_failed")
        monkeypatch.setattr(api.raw, "close", failed)
        with pytest.raises(LightCraftError, match="lightcraft_cleanup_failed"):
            await api.close()
        assert list(root.rglob("*.dng"))
        monkeypatch.setattr(api.raw, "close", close)
        await api.close()
        assert not list(root.iterdir())
    asyncio.run(run())


def test_cancelled_shutdown_waits_for_owned_process_and_cache_cleanup(local, tmp_path, monkeypatch):
    async def run():
        api, manager, _, root = await setup(tmp_path, local, monkeypatch)
        async with client(local) as http:
            await authenticate(http, local)
            await open_document(http)
        entered, gate = asyncio.Event(), asyncio.Event()
        close = api.raw.close
        async def delayed():
            entered.set()
            await gate.wait()
            await close()
        monkeypatch.setattr(api.raw, "close", delayed)
        closing = asyncio.create_task(api.close())
        await entered.wait()
        closing.cancel()
        gate.set()
        with pytest.raises(asyncio.CancelledError): await closing
        assert manager.status().state == "stopped" and not list(root.iterdir())
    asyncio.run(run())


def test_expired_workspace_releases_native_source_and_allows_new_owner(local, tmp_path, monkeypatch):
    async def run():
        monkeypatch.setattr(module, "LEASE_POLL_SECONDS", .01)
        api, _, children, root = await setup(tmp_path, local, monkeypatch)
        try:
            async with client(local) as http:
                await authenticate(http, local)
                await open_document(http)
                api._touched -= module.LEASE_SECONDS + 1
                await until(lambda: api.workspace is None)
                assert children[0].returncode is not None and not list(root.iterdir())
                assert (await http.post("/api/raw/workspaces", json={})).status_code == 200
        finally: await api.close()
    asyncio.run(run())


def test_expired_workspace_retries_cleanup_after_confirmed_native_loss(local, tmp_path, monkeypatch):
    async def run():
        monkeypatch.setattr(module, "LEASE_POLL_SECONDS", .01)
        api, manager, children, root = await setup(tmp_path, local, monkeypatch)
        reset = api.raw.reset_session
        attempts = 0
        try:
            async with client(local) as http:
                await authenticate(http, local)
                await open_document(http)
                await manager.close()

                async def fail_once(*args, **kwargs):
                    nonlocal attempts
                    attempts += 1
                    if attempts == 1:
                        raise LightCraftError("raw_reset_failed")
                    return await reset(*args, **kwargs)
                monkeypatch.setattr(api.raw, "reset_session", fail_once)
                api._touched -= module.LEASE_SECONDS + 1
                await until(lambda: api.workspace is None)
                assert attempts == 2
                assert manager.status().state == "ready"
                assert children[0].returncode is not None and not list(root.iterdir())
        finally:
            await api.close()
    asyncio.run(asyncio.wait_for(run(), 20))


@pytest.mark.parametrize("failure", ["timeout", "io_error"])
def test_failed_open_cleanup_blocks_reopen_until_explicit_release(local, tmp_path, monkeypatch, failure):
    async def run():
        loop = asyncio.get_running_loop()
        entered = asyncio.Event()
        gate = threading.Event()
        api, manager, children, root = await setup(tmp_path, local, monkeypatch)
        try:
            async with client(local) as http:
                await authenticate(http, local)
                workspace = (await http.post("/api/raw/workspaces", json={})).json()["workspaceId"]
                cache = api.cache
                remove, close = cache._remove, cache.close
                def blocked_remove(*target):
                    loop.call_soon_threadsafe(entered.set)
                    if failure == "io_error":
                        raise OSError("PRIVATE path and upstream text")
                    gate.wait()
                    remove(*target)
                async def short_close():
                    with monkeypatch.context() as deadline:
                        deadline.setattr(raw_source, "IO_SECONDS", 0)
                        await close()
                monkeypatch.setattr(cache, "_remove", blocked_remove)
                if failure == "timeout": monkeypatch.setattr(cache, "close", short_close)
                children[0].import_failure = True
                failed = await http.post("/api/raw/documents", json={"workspaceId": workspace, "assetId": str(uuid4())})
                assert failed.status_code in (409, 502)
                assert "PRIVATE" not in failed.text
                await entered.wait()
                assert api._workspace_state == "cleanup_failed" and api.workspace == workspace
                worker = cache._io_worker
                generation = manager.status().generation
                rejected = await http.post("/api/raw/documents", json={"workspaceId": workspace, "assetId": str(uuid4())})
                assert rejected.status_code == 409
                assert rejected.json() == {"code": "raw_workspace_cleanup_failed"}
                assert api.document is None and cache._io_worker is worker
                cap = (await http.get("/api/raw/capabilities")).json()
                assert cap["workspaceState"] == "cleanup_failed"
                assert cap["cleanupPending"] is (failure == "timeout")
                assert (await http.get("/api/health")).status_code == 200
                gate.set()
                if failure == "timeout":
                    await cache._cleanup_task
                    assert not cache.cleanup_pending
                    # Worker completion alone must not reopen an unconfirmed workspace.
                    assert (await http.post("/api/raw/documents", json={"workspaceId": workspace, "assetId": str(uuid4())})).status_code == 409
                monkeypatch.setattr(cache, "_remove", remove)
                monkeypatch.setattr(cache, "close", close)
                assert (await http.delete(f"/api/raw/workspaces/{workspace}")).status_code == 204
                assert api._workspace_state == "empty" and not list(root.iterdir())
                assert manager.status().generation == generation
                children[0].import_failure = False
                next_workspace, doc = await open_document(http)
                assert next_workspace != workspace and doc["generation"] == generation
                new_path = next(root.rglob("*.dng"))
                assert (await http.post("/api/raw/documents", json={"workspaceId": workspace, "assetId": str(uuid4())})).status_code == 409
                # Joining the old cleanup again cannot affect the new workspace's directory.
                await cache.close()
                assert new_path.exists()
                result = await http.post(f'/api/raw/documents/{doc["handle"]}/preview', json=preview_body(doc))
                assert result.status_code == 200 and new_path.exists()
                assert (await http.delete(f"/api/raw/workspaces/{next_workspace}")).status_code == 204
        finally:
            gate.set()
            await api.close()
    asyncio.run(asyncio.wait_for(run(), 15))


def test_shutdown_retains_pending_cleanup_worker_and_retries_same_resource(local, tmp_path, monkeypatch):
    async def run():
        loop = asyncio.get_running_loop()
        entered = asyncio.Event()
        gate = threading.Event()
        api, manager, children, root = await setup(tmp_path, local, monkeypatch)
        try:
            async with client(local) as http:
                await authenticate(http, local)
                workspace, _ = await open_document(http)
                cache = api.cache
                remove, close = cache._remove, cache.close
                def blocked_remove(*target):
                    assert children[0].returncode is not None
                    loop.call_soon_threadsafe(entered.set)
                    gate.wait()
                    remove(*target)
                async def short_close():
                    with monkeypatch.context() as deadline:
                        deadline.setattr(raw_source, "IO_SECONDS", 0)
                        await close()
                monkeypatch.setattr(cache, "_remove", blocked_remove)
                monkeypatch.setattr(cache, "close", short_close)
                response = await http.delete(f"/api/raw/workspaces/{workspace}")
                assert response.status_code == 409
                await entered.wait()
                worker = cache._io_worker
                with pytest.raises(LightCraftError, match="raw_cache_cleanup_pending"):
                    await api.close()
                assert api.cache is cache and api.workspace == workspace
                assert cache._io_worker is worker and cache.cleanup_pending
                assert api._workspace_state == "cleanup_failed" and manager.status().state == "stopped"
                assert (await http.post("/api/raw/documents", json={"workspaceId": workspace, "assetId": str(uuid4())})).status_code == 409
                gate.set()
                await cache._cleanup_task
                monkeypatch.setattr(cache, "close", close)
                await api.close()
                assert api.cache is None and api.workspace is None and api._workspace_state == "empty"
                assert not list(root.iterdir())
        finally:
            gate.set()
            await api.close()
    asyncio.run(asyncio.wait_for(run(), 15))


def test_releasing_state_and_cancelled_release_keep_cache_owned(local, tmp_path, monkeypatch):
    async def run():
        loop = asyncio.get_running_loop()
        entered = asyncio.Event()
        gate = threading.Event()
        api, manager, children, root = await setup(tmp_path, local, monkeypatch)
        release = None
        try:
            async with client(local) as http:
                await authenticate(http, local)
                workspace, _ = await open_document(http)
                cache = api.cache
                remove = cache._remove
                def blocked_remove(*target):
                    assert children[0].returncode is not None
                    loop.call_soon_threadsafe(entered.set)
                    gate.wait()
                    remove(*target)
                monkeypatch.setattr(cache, "_remove", blocked_remove)
                release = asyncio.create_task(api._release())
                await entered.wait()
                cap = (await http.get("/api/raw/capabilities")).json()
                assert cap["workspaceState"] == "releasing" and cap["cleanupPending"] is True
                release.cancel()
                with pytest.raises(asyncio.CancelledError): await release
                assert api._workspace_state == "cleanup_failed" and api.cache is cache
                assert (await http.post("/api/raw/documents", json={"workspaceId": workspace, "assetId": str(uuid4())})).status_code == 409
                gate.set()
                await cache._cleanup_task
                generation = manager.status().generation
                assert (await http.delete(f"/api/raw/workspaces/{workspace}")).status_code == 204
                assert manager.status().generation == generation and not list(root.iterdir())
        finally:
            gate.set()
            if release is not None:
                await asyncio.gather(release, return_exceptions=True)
            await api.close()
    asyncio.run(asyncio.wait_for(run(), 15))


def test_native_release_failure_cannot_start_cache_cleanup_or_reopen(local, tmp_path, monkeypatch):
    async def run():
        api, _, children, root = await setup(tmp_path, local, monkeypatch)
        try:
            async with client(local) as http:
                await authenticate(http, local)
                workspace, _ = await open_document(http)
                cache = api.cache
                source = next(root.rglob("*.dng"))
                reset = api.raw.reset_session
                async def failed(*args, **kwargs):
                    raise LightCraftError("lightcraft_cleanup_failed")
                monkeypatch.setattr(api.raw, "reset_session", failed)
                response = await http.delete(f"/api/raw/workspaces/{workspace}")
                assert response.status_code == 502
                assert api._workspace_state == "cleanup_failed" and not api._native_released
                assert source.exists() and cache._cleanup_task is None and children[0].returncode is None
                assert (await http.post("/api/raw/documents", json={"workspaceId": workspace, "assetId": str(uuid4())})).status_code == 409
                monkeypatch.setattr(api.raw, "reset_session", reset)
                assert (await http.delete(f"/api/raw/workspaces/{workspace}")).status_code == 204
                assert children[0].returncode is not None and not source.exists()
        finally: await api.close()
    asyncio.run(run())


@pytest.mark.parametrize("quality", ["draft", "full"])
def test_whole_full_frame_response_includes_fixed_scope_binary_body(local, tmp_path, monkeypatch, quality):
    async def run():
        import json
        api, manager, children, _ = await setup(tmp_path, local, monkeypatch)
        child = children[0]
        child.frame_supported = True
        child.sharpen_preview_supported = True
        try:
            async with client(local) as http:
                await authenticate(http, local)
                _, doc = await open_document(http)
                url = f'/api/raw/documents/{doc["handle"]}/preview'
                body = preview_body(doc) | {"quality": quality, "mode": "whole", "maxSide": 1024,
                    "viewGeneration": 1, "geometryId": None}
                result = await http.post(url, json=body)
                assert result.status_code == 200, result.text
                assert_whole_preview_transport(result, png(), expected_scope_data())
                assert result.headers["x-raw-quality"] == quality
                assert result.headers["x-raw-preview-contract"] == "1"
                assert await manager._raw_preview_supported(doc["generation"])
                frame = json.loads(result.headers["x-raw-frame"])
                assert (frame["fullWidth"], frame["fullHeight"], frame["window"]) == (16, 12, None)
                assert len(frame["geometryId"]) == 64
                assert child.preview_arguments[-1]["include_frame"] is True
                assert (await http.post(url, json=body)).status_code == 204
                assert (await http.post(url, json=body | {"serial": 2, "revision": doc["revision"] + 1})).status_code == 409
        finally:
            await api.close()
    asyncio.run(run())


@pytest.mark.parametrize('quality', ['draft', 'full'])
def test_crop_edit_uses_uncropped_native_frame_without_adaptive_contract(local, tmp_path, monkeypatch, quality):
    async def run():
        import json
        api, manager, children, _ = await setup(tmp_path, local, monkeypatch)
        children[0].simple_crop_supported = True
        try:
            async with client(local) as http:
                await authenticate(http, local)
                _, doc = await open_document(http)
                body = preview_body(doc) | {'quality': quality, 'mode': 'crop-edit', 'maxSide': 1024,
                    'viewGeneration': 1, 'geometryId': None}
                response = await http.post(f'/api/raw/documents/{doc["handle"]}/preview', json=body)
                assert response.status_code == 200, response.text
                assert_whole_preview_transport(response, png())
                assert response.headers['x-raw-quality'] == 'full'
                assert response.headers['x-raw-crop-edit-contract'] == '1'
                from raw_geometry import geometry_state
                expected = geometry_state(api.raw.confirmed_settings(api._raw_handle, doc['revision']).settings)
                assert json.loads(response.headers['x-raw-crop'])['canonicalGeometry'] == expected
                assert children[0].preview_arguments[-1]['crop_edit'] is True
                assert not await manager._raw_preview_supported(doc['generation'])
        finally:
            await api.close()
    asyncio.run(run())
