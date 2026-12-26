import os
import json
import copy
import hashlib
import asyncio
import re
from contextlib import asynccontextmanager
from datetime import date
from time import monotonic
from urllib.parse import urlencode
from uuid import UUID, uuid4
from typing import Literal

from fastapi import BackgroundTasks, FastAPI, HTTPException, Query, Request, Response
from fastapi.exceptions import RequestValidationError
from fastapi.exception_handlers import request_validation_exception_handler
from starlette.concurrency import run_in_threadpool
from starlette.responses import PlainTextResponse, RedirectResponse, StreamingResponse
from starlette.responses import JSONResponse
from starlette.background import BackgroundTask
from pydantic import BaseModel, ConfigDict, Field

from backend_logging import LogLevel, backend_logger
import storage
from storage import (development_engine, StorageInitializationError, initialize_storage, log_storage_failure,
                     validate_existing_database)
from edit_state import InvalidEditState, validate_snapshot, has_non_default_recipe
from edit_state import _recipe
from export_engine_diagnostics import ExportEngineError, diagnostic_failure, generate_diagnostic, generate_roundtrip_diagnostic, decode_diagnostic
from export_runtime import ExportRuntime, ImmichExportSource
from immich_export import ImmichFamilyFilenameProvider, ImmichExportRegistrar
from genzoroom_tag_repair import GenzoRoomTagRepair
from export_runtime_store import runtime_log, RuntimeRejected, recoverable_export_run, request_export_stop, retry_export_assets, get_export_run
from development_exclusions import ExclusionTarget, ExclusionStatusRequest, ExclusionStackConfiguration, statuses, register, remove
from stack_write import StackApplyRequest, StackApplyResponse, apply_stacks
from edit_store import (
    StoreConflict, StoreUnavailable, QueueRejected, get_edit_state, put_edit_state, get_edit_statuses,
    list_export_queue, enqueue_export_assets, dequeue_export_asset, initialize_database,
    put_edit_state_with_recipe_change, get_thumbnail_recipe_states,
)
from thumbnail_cache import ThumbnailCache, thumbnail_log
from thumbnail_generator import generate_thumbnail
from thumbnail_scheduler import ThumbnailScheduler
from thumbnail_publication import ThumbnailPublicationHub
from raw_recipe_store import get_raw_saved_state

from immich import (
    ImmichAbout,
    get_immich_about,
    AssetDetail,
    ImmichRequestError,
    ImmichStatus,
    AlbumSummary,
    CalendarHeatmap,
    CalendarMinimumYear,
    RecentAsset,
    ImmichStack,
    resolve_stacks,
    get_albums,
    get_album_assets,
    get_favorite_assets,
    get_calendar_day_assets,
    get_calendar_min_year,
    get_calendar_heatmap,
    check_immich_status,
    get_asset_detail,
    get_asset_preview,
    create_immich_read_client,
    get_asset_original,
    get_asset_thumbnail,
    get_recent_assets,
)


def thumbnail_diagnostic_start(request: Request, asset_id: UUID, surface: str):
    if backend_logger.get_level() != "debug":
        return None
    diagnostic_id = request.query_params.get("__diag")
    try:
        diagnostic_id = str(UUID(diagnostic_id)) if diagnostic_id else None
    except ValueError:
        diagnostic_id = None
    context = {"requestId": diagnostic_id or uuid4().hex, "assetId": str(asset_id),
               "surface": surface, "correlated": diagnostic_id is not None}
    started = monotonic()
    thumbnail_log("request.received", component="thumbnail_http", **context)
    return context, started


def immich_read_client_option(request: Request) -> dict:
    client = getattr(request.app.state, "immich_read_client", None)
    return {"client": client} if client is not None else {}


def asset_image_response(request: Request, content: bytes, media_type: str, *, cacheable: bool) -> Response:
    if not cacheable:
        return Response(content=content, media_type=media_type,
                        headers={"Cache-Control": "private, no-store"})
    # Validation follows the current authorized Immich fetch, so an ETag never bypasses access checks.
    etag = '"' + hashlib.sha256(media_type.encode() + b"\0" + content).hexdigest() + '"'
    headers = {"Cache-Control": "private, no-cache", "ETag": etag}
    candidates = (candidate.strip() for value in request.headers.getlist("if-none-match")
                  for candidate in value.split(","))
    if request.method in ("GET", "HEAD") and any(
        candidate == "*" or candidate.removeprefix("W/") == etag for candidate in candidates
    ):
        return Response(status_code=304, media_type=media_type, headers=headers)
    return Response(content=content, media_type=media_type, headers=headers)


def is_asset_image_path(path: str) -> bool:
    parts = path.strip("/").split("/")
    return len(parts) == 3 and parts[0] == "assets" and parts[2] in {
        "thumbnail", "rendered-thumbnail", "preview", "immersive-preview", "original",
    }


class AssetImageErrorCacheMiddleware:
    """Set no-store on returned asset-image errors without touching response streams."""

    def __init__(self, app):
        self.app = app

    async def __call__(self, scope, receive, send):
        if scope["type"] != "http" or not is_asset_image_path(scope.get("path", "")):
            await self.app(scope, receive, send)
            return

        async def send_image_response(message):
            if message["type"] == "http.response.start" and message["status"] >= 400:
                headers = [(key, value) for key, value in message.get("headers", [])
                           if key.lower() != b"cache-control"]
                message = {**message, "headers": headers + [(b"cache-control", b"private, no-store")]}
            await send(message)

        await self.app(scope, receive, send_image_response)


def thumbnail_diagnostic_finish(diagnostic, status: int):
    if diagnostic is None:
        return
    context, started = diagnostic
    level = "debug" if status < 400 else "warn"
    thumbnail_log("response.completed" if status < 400 else "response.failed", level=level,
                  component="thumbnail_http", **context, httpStatus=status,
                  durationMs=round((monotonic() - started) * 1000))


def thumbnail_diagnostic_error(diagnostic, error: Exception):
    if diagnostic is None:
        return
    context, _ = diagnostic
    thumbnail_log("response.interrupted", level="error", component="thumbnail_http",
                  **context, errorCode=type(error).__name__)


def thumbnail_diagnostic_event(diagnostic, event: str, **details):
    if diagnostic is None:
        return
    context, _ = diagnostic
    thumbnail_log(event, component="thumbnail_http", **context, **details)

@asynccontextmanager
async def lifespan(app: FastAPI):
    if not storage.profile_configured():
        # Windows keeps the connection settings UI available without opening a shared fallback DB.
        app.state.export_runtime = None
        app.state.tag_repair = None
        app.state.thumbnail_cache = None
        app.state.thumbnail_publication_hub = None
        app.state.thumbnail_scheduler = None
        app.state.immich_read_client = None
        yield
        return
    # Refuse ephemeral/unwritable storage before recovery can create or claim any DB state.
    try:
        await run_in_threadpool(initialize_storage)
        await run_in_threadpool(validate_existing_database)
        await run_in_threadpool(initialize_database)
    except StorageInitializationError as error:
        log_storage_failure(error)
        raise RuntimeError(f"Persistence startup failed: {error}") from None
    url, key = os.getenv("IMMICH_URL"), os.getenv("IMMICH_API_KEY")
    runtime = ExportRuntime(source=ImmichExportSource(url, key), family=ImmichFamilyFilenameProvider(url, key),
                            registrar=ImmichExportRegistrar(url, key)) if (url or '').strip() and (key or '').strip() else ExportRuntime()
    app.state.export_runtime = runtime
    app.state.tag_repair = GenzoRoomTagRepair(url, key)
    cache = ThumbnailCache()
    publication_hub = ThumbnailPublicationHub()
    async def generate(asset_id):
        return await generate_saved_thumbnail(asset_id, immich_url=url, api_key=key,
                                              client=immich_read_client)
    scheduler = ThumbnailScheduler(cache, generate, publication_hub=publication_hub, recipe_states=get_thumbnail_recipe_states)
    immich_read_client = create_immich_read_client()
    app.state.immich_read_client = immich_read_client
    app.state.thumbnail_cache = cache
    app.state.thumbnail_publication_hub = publication_hub
    app.state.thumbnail_scheduler = scheduler
    try:
        await runtime.recover()
    except StoreUnavailable as error:
        # Persistence failure must not prevent unrelated read-only Immich routes from starting.
        runtime_log("recovery.readFailed", level="error", errorCode=error.code)
    try:
        await scheduler.start()
        yield
    finally:
        try:
            await scheduler.close()
        finally:
            try:
                await app.state.tag_repair.close()
            finally:
                try:
                    await runtime.wait()
                finally:
                    await immich_read_client.aclose()


app = FastAPI(docs_url=None, redoc_url=None, openapi_url=None, lifespan=lifespan)
MAX_EDIT_STATE_BYTES = 8 * 1024 * 1024
app.add_middleware(AssetImageErrorCacheMiddleware)


def begin_server_shutdown():
    """End long-lived publication streams before Uvicorn drains HTTP tasks."""
    hub = getattr(app.state, "thumbnail_publication_hub", None)
    if hub is not None:
        hub.begin_shutdown()


@app.exception_handler(RequestValidationError)
async def safe_diagnostic_validation(request: Request, error: RequestValidationError):
    if request.url.path.startswith("/export/"):
        return JSONResponse(status_code=422, content={"detail": {"code": "invalid_export_request"}},
                            headers={"Cache-Control": "private, no-store"})
    if request.url.path in ("/developer/export-engine", "/developer/export-engine/decode", "/developer/export-engine/roundtrip"):
        # Pydantic's default response reflects rejected inputs, including injected Recipe bodies.
        return JSONResponse(status_code=422, content={"detail": {"code": "invalid_diagnostic_request"}},
                            headers={"Cache-Control": "private, no-store"})
    return await request_validation_exception_handler(request, error)


@app.exception_handler(Exception)
async def safe_unhandled_exception(request: Request, error: Exception):
    headers = {"Cache-Control": "private, no-store"} if is_asset_image_path(request.url.path) else None
    # ServerErrorMiddleware still re-raises after sending this default-safe 500 for normal server logging.
    return PlainTextResponse("Internal Server Error", status_code=500, headers=headers)


class BackendLogLevelRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    level: LogLevel


class ExportEngineDiagnosticRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    assetId: UUID
    expectedRevision: int = Field(ge=1, strict=True)


class DecodeDiagnosticRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    assetId: UUID


@app.post("/developer/export-engine/decode")
async def export_engine_decode_diagnostic(payload: DecodeDiagnosticRequest) -> Response:
    headers = {"Cache-Control": "private, no-store"}
    original = None
    source = bytearray()
    try:
        try:
            original = await get_asset_original(os.getenv("IMMICH_URL"), os.getenv("IMMICH_API_KEY"), payload.assetId)
            async for chunk in original.chunks():
                source.extend(chunk)
        finally:
            if original is not None:
                await original.close()
    except Exception as error:
        source.clear()
        diagnostic_failure("original_fetch_failed", "original")
        raise HTTPException(status_code=502, detail={"code": "original_fetch_failed"}, headers=headers) from error
    try:
        pixels, metadata = await run_in_threadpool(decode_diagnostic, source)
    except ExportEngineError as error:
        raise HTTPException(status_code=422, detail={"code": error.code}, headers=headers) from error
    finally:
        source.clear()
    headers["X-GenzoRoom-Decode"] = json.dumps(metadata, separators=(",", ":"), allow_nan=False)
    return Response(content=pixels, media_type="application/octet-stream", headers=headers)


@app.post("/developer/export-engine")
async def export_engine_diagnostic(payload: ExportEngineDiagnosticRequest) -> Response:
    headers = {"Cache-Control": "private, no-store"}

    def fail(code: str, status: int = 422, phase: str = "recipe") -> HTTPException:
        diagnostic_failure(code, phase)
        return HTTPException(status_code=status, detail={"code": code}, headers=headers)

    try:
        saved = await run_in_threadpool(get_edit_state, payload.assetId)
    except StoreUnavailable as error:
        raise fail("saved_recipe_unavailable", 503) from error
    if saved["state"] is None:
        raise fail("saved_recipe_unavailable", 404)
    current = saved["state"]["currentRecipe"]
    if current.get("version") != 18:
        raise fail("unsupported_recipe_version")
    if saved["revision"] != payload.expectedRevision:
        # The browser preview and backend must use the same persisted revision.
        raise fail("saved_recipe_changed", 409)
    try:
        recipe = copy.deepcopy(_recipe(current, 18))
    except InvalidEditState as error:
        raise fail("saved_recipe_unavailable") from error
    saved = None  # History and source identity never enter the engine worker.
    original = None
    source = bytearray()
    try:
        try:
            original = await get_asset_original(os.getenv("IMMICH_URL"), os.getenv("IMMICH_API_KEY"), payload.assetId)
            async for chunk in original.chunks():
                source.extend(chunk)
        finally:
            if original is not None:
                await original.close()
    except Exception as error:
        source.clear()
        raise fail("original_fetch_failed", 502, "original") from error
    try:
        jpeg, metadata = await run_in_threadpool(generate_diagnostic, source, recipe)
    except ExportEngineError as error:
        # The worker already logged the terminal boundary; expose only its safe code.
        raise HTTPException(status_code=422, detail={"code": error.code}, headers=headers) from error
    finally:
        source.clear()
    # JSON header values are solely finite numbers and fixed enums from the engine.
    headers["X-GenzoRoom-Export-Engine"] = json.dumps(metadata, separators=(",", ":"), allow_nan=False)
    return Response(content=jpeg, media_type="image/jpeg", headers=headers)


@app.post("/developer/export-engine/roundtrip")
async def export_engine_roundtrip_diagnostic(payload: ExportEngineDiagnosticRequest) -> Response:
    headers = {"Cache-Control": "private, no-store"}

    def fail(code: str, status: int = 422, phase: str = "recipe") -> HTTPException:
        diagnostic_failure(code, phase)
        return HTTPException(status_code=status, detail={"code": code}, headers=headers)

    try:
        saved = await run_in_threadpool(get_edit_state, payload.assetId)
    except StoreUnavailable as error:
        raise fail("saved_recipe_unavailable", 503) from error
    if saved["state"] is None:
        raise fail("saved_recipe_unavailable", 404)
    current = saved["state"]["currentRecipe"]
    if current.get("version") != 18:
        raise fail("unsupported_recipe_version")
    if saved["revision"] != payload.expectedRevision:
        raise fail("saved_recipe_changed", 409)
    try:
        recipe = copy.deepcopy(_recipe(current, 18))
    except InvalidEditState as error:
        raise fail("saved_recipe_unavailable") from error
    saved = None
    original = None
    source = bytearray()
    try:
        try:
            original = await get_asset_original(os.getenv("IMMICH_URL"), os.getenv("IMMICH_API_KEY"), payload.assetId)
            async for chunk in original.chunks():
                source.extend(chunk)
        finally:
            if original is not None:
                await original.close()
    except Exception as error:
        source.clear()
        raise fail("original_fetch_failed", 502, "original") from error
    try:
        jpeg, metadata, rgb = await run_in_threadpool(generate_roundtrip_diagnostic, source, recipe)
    except ExportEngineError as error:
        raise HTTPException(status_code=422, detail={"code": error.code}, headers=headers) from error
    finally:
        source.clear()

    metadata.update(pixelFormat="rgb8", rgbBytes=len(rgb))
    headers["X-GenzoRoom-Encode-Roundtrip"] = json.dumps(metadata, separators=(",", ":"), allow_nan=False)

    async def parts():
        # Yield the original encoder output and its source separately to avoid one combined server-side copy.
        yield jpeg
        yield rgb

    return StreamingResponse(parts(), media_type="application/octet-stream", headers=headers)


@app.get("/developer/logs/backend")
def developer_backend_logs() -> dict:
    return backend_logger.create_report()


@app.delete("/developer/logs/backend", status_code=204)
def clear_developer_backend_logs() -> Response:
    backend_logger.clear()
    return Response(status_code=204)


@app.get("/developer/logs/backend/level")
def developer_backend_log_level() -> dict[str, LogLevel]:
    return {"level": backend_logger.get_level()}


@app.put("/developer/logs/backend/level")
def set_developer_backend_log_level(payload: BackendLogLevelRequest) -> dict[str, LogLevel]:
    return {"level": backend_logger.set_level(payload.level)}


@app.get("/immich/about", response_model=ImmichAbout, response_model_exclude_none=True)
async def immich_about() -> ImmichAbout:
    return await get_immich_about(os.getenv("IMMICH_URL"), os.getenv("IMMICH_API_KEY"))


@app.get("/assets/{asset_id}/original")
async def asset_original(asset_id: UUID) -> StreamingResponse:
    try:
        original = await get_asset_original(
            os.getenv("IMMICH_URL"), os.getenv("IMMICH_API_KEY"), asset_id,
        )
    except ImmichRequestError as error:
        raise _upstream_error(error) from error
    # Headers are validated before committing the response. Later stream failures
    # terminate the transfer so the frontend cannot accept a truncated original.
    return StreamingResponse(
        original.chunks(), media_type="image/jpeg",
        headers={"Cache-Control": "private, no-store", "X-Accel-Buffering": "no"},
        background=BackgroundTask(original.close),
    )


def _edit_error(status: int, code: str) -> HTTPException:
    return HTTPException(status_code=status, detail={"code": code})


def _store_error(error: StoreUnavailable) -> HTTPException:
    return _edit_error(503, error.code)


class EditStatusRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    assetIds: list[UUID] = Field(max_length=100)


class ThumbnailPublicationRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    assetIds: list[UUID] = Field(min_length=1, max_length=1000)


class ExportQueueRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    assetIds: list[UUID] = Field(min_length=1, max_length=100)


class ExportRuntimeResponse(BaseModel):
    model_config = ConfigDict(extra="forbid")
    runId: UUID | None
    status: Literal['active', 'completed', 'failed', 'stopped'] | None
    stopRequested: bool
    stopAllowed: bool
    currentAssetId: UUID | None


def _runtime_response(run):
    return {"runId": run.run_id if run else None, "status": run.status if run else None,
            "stopRequested": run.stop_requested if run else False,
            "stopAllowed": bool(run and run.status == "active" and not run.stop_requested),
            "currentAssetId": run.items[run.current_position].asset_id if run and run.current_position is not None else None}


@app.get("/export/runtime", response_model=ExportRuntimeResponse)
def export_runtime_status():
    try:
        return _runtime_response(recoverable_export_run())
    except StoreUnavailable as error:
        raise _store_error(error) from error


@app.post("/export/runtime/start", response_model=ExportRuntimeResponse)
async def start_export_run(payload: ExportQueueRequest, request: Request):
    try:
        runtime = getattr(request.app.state, "export_runtime", None)
        if runtime is None:
            raise RuntimeRejected("runtime_not_configured")
        run_id = await runtime.start(payload.assetIds)
        return _runtime_response(await run_in_threadpool(get_export_run, run_id))
    except RuntimeRejected as error:
        status = 503 if error.code == 'runtime_not_configured' else 422 if error.code in (
            'invalid_asset_ids', 'duplicate_asset_ids', 'asset_not_eligible', 'saved_recipe_missing', 'unsupported_recipe_version') else 409
        raise _edit_error(status, error.code) from error
    except StoreUnavailable as error:
        raise _store_error(error) from error


@app.post("/export/runs/{run_id}/stop", response_model=ExportRuntimeResponse)
def stop_export_run(run_id: UUID):
    try:
        return _runtime_response(request_export_stop(run_id))
    except RuntimeRejected as error:
        raise _edit_error(409, error.code) from error
    except StoreUnavailable as error:
        raise _store_error(error) from error


class ExportQueueItemResponse(BaseModel):
    model_config = ConfigDict(extra="forbid")
    assetId: UUID
    status: Literal['queued', 'waiting', 'encoding', 'registering', 'failed']
    nativeUpload: Literal["known", "unknown"] | None = None
    queuedAt: str
    updatedAt: str


class ExportQueueResponse(BaseModel):
    model_config = ConfigDict(extra="forbid")
    items: list[ExportQueueItemResponse]


@app.post("/export/queue/retry", response_model=ExportQueueResponse, response_model_exclude_none=True)
def retry_export_queue(payload: ExportQueueRequest):
    try:
        return {"items": retry_export_assets(payload.assetIds)}
    except RuntimeRejected as error:
        status = 409 if error.code == "queue_item_not_failed" else 422
        raise _edit_error(status, error.code) from error
    except StoreUnavailable as error:
        raise _store_error(error) from error


@app.get("/export/queue")
def export_queue() -> dict:
    try:
        return {"items": list_export_queue()}
    except StoreUnavailable as error:
        raise _store_error(error) from error


@app.post("/export/queue")
def enqueue_export_queue(payload: ExportQueueRequest) -> dict:
    try:
        return {"items": enqueue_export_assets(payload.assetIds)}
    except QueueRejected as error:
        raise _edit_error(422, error.code) from error
    except StoreUnavailable as error:
        raise _store_error(error) from error


@app.delete("/export/queue/{asset_id}", status_code=204)
def dequeue_export_queue(asset_id: UUID) -> Response:
    try:
        dequeue_export_asset(asset_id)
        return Response(status_code=204)
    except QueueRejected as error:
        raise _edit_error(409, error.code) from error
    except StoreUnavailable as error:
        raise _store_error(error) from error


@app.post("/assets/edit-status")
def asset_edit_statuses(payload: EditStatusRequest) -> dict:
    if len(set(payload.assetIds)) != len(payload.assetIds):
        raise _edit_error(422, "duplicate_asset_ids")
    try:
        return {"edited": get_edit_statuses(payload.assetIds)}
    except StoreUnavailable as error:
        raise _store_error(error) from error


@app.post("/thumbnail-publications/status")
async def thumbnail_publication_status(payload: ThumbnailPublicationRequest, request: Request) -> Response:
    if len(set(payload.assetIds)) != len(payload.assetIds):
        raise _edit_error(422, "duplicate_asset_ids")
    scheduler = getattr(request.app.state, "thumbnail_scheduler", None)
    cache = getattr(request.app.state, "thumbnail_cache", None)
    hub = getattr(request.app.state, "thumbnail_publication_hub", None)
    if scheduler is None or cache is None or hub is None:
        raise _edit_error(503, "thumbnail_scheduler_unavailable")

    def compose(recipe_states, publications):
        items = {}
        for asset_id in payload.assetIds:
            key = str(asset_id)
            recipe = recipe_states[key]
            edited = recipe["edited"]
            recipe_revision = recipe["recipeRevision"]
            state = scheduler.generation_state(asset_id)
            version, published_key = publications[key] if edited is True else (None, None)
            # Only requested, already-published images need restart reconciliation.
            # Do not extend debounce, retry failures on every poll, or replace the last good UUID.
            if version and state is None and recipe.get("recipeKey") != published_key:
                scheduler.schedule(asset_id)
                state = scheduler.generation_state(asset_id)
            if edited is None:
                visible_state = "recipe_unknown"
            elif edited is not True:
                visible_state = "recipe_missing" if recipe_revision is None else "recipe_default"
            elif version is None:
                visible_state = "cache_missing" if state in (None, "published", "cache_missing") else state
            else:
                visible_state = state or "published"
            items[key] = {"recipeRevision": recipe_revision,
                          "state": visible_state, "publicationVersion": version}
        generation_id, sequence = hub.position()
        return {"generationId": generation_id, "sequence": sequence, "items": items}

    try:
        snapshot = None
        # Disk/DB reads stay outside the mutation fence; accept them only if no publication
        # crossed the read window, otherwise retry before taking the short state snapshot.
        for _ in range(3):
            start_position = hub.consistency_position()
            recipe_states = await run_in_threadpool(get_thumbnail_recipe_states, payload.assetIds)
            publications = await run_in_threadpool(cache.publications, payload.assetIds)
            async with scheduler.mutation_lock:
                current_position = hub.consistency_position()
                if current_position != start_position:
                    continue
                snapshot = compose(recipe_states, publications)
                break
        if snapshot is None:
            # Under sustained publication churn, take one serialized snapshot rather than
            # returning a mixed Recipe/cache revision or starving the synchronization request.
            async with scheduler.mutation_lock:
                recipe_states = await run_in_threadpool(get_thumbnail_recipe_states, payload.assetIds)
                publications = await run_in_threadpool(cache.publications, payload.assetIds)
                snapshot = compose(recipe_states, publications)
    except StoreUnavailable as error:
        raise _store_error(error) from error
    return JSONResponse(snapshot,
                        headers={"Cache-Control": "private, no-store"})


@app.get("/thumbnail-publications/events")
async def thumbnail_publication_events(request: Request) -> Response:
    hub = getattr(request.app.state, "thumbnail_publication_hub", None)
    if hub is None:
        raise _edit_error(503, "thumbnail_scheduler_unavailable")
    if hub.stopping:
        raise _edit_error(503, "thumbnail_scheduler_unavailable")
    async def events():
        queue = hub.subscribe()
        try:
            yield b": connected\n\n"
            while not hub.stopping and not await request.is_disconnected():
                try:
                    event = await asyncio.wait_for(queue.get(), timeout=15)
                except TimeoutError:
                    yield b": keepalive\n\n"
                    continue
                if event is None:
                    break
                event_name = "resync" if event.get("type") == "resync" else "publication"
                payload = json.dumps(event, separators=(",", ":")).encode("utf-8")
                yield b"event: " + event_name.encode("ascii") + b"\ndata: " + payload + b"\n\n"
        finally:
            hub.unsubscribe(queue)

    return StreamingResponse(events(), media_type="text/event-stream", headers={
        "Cache-Control": "private, no-store", "X-Accel-Buffering": "no", "Connection": "keep-alive",
    })


def edit_profile_scope():
    # Stable across key rotation and restarts without exposing the storage directory ID.
    if not storage.PROFILE_ID:
        raise _edit_error(409, "profile_changed")
    return hashlib.sha256(f"edit-state:{storage.PROFILE_ID}".encode()).hexdigest()


@app.get("/assets/{asset_id}/edit-state")
def asset_edit_state(asset_id: UUID, response: Response) -> dict:
    response.headers["X-GenzoRoom-Edit-Scope"] = edit_profile_scope()
    response.headers["Cache-Control"] = "no-store"
    try:
        return get_edit_state(asset_id)
    except StoreUnavailable as error:
        raise _store_error(error) from error


@app.put("/assets/{asset_id}/edit-state")
async def save_asset_edit_state(asset_id: UUID, request: Request) -> dict:
    length = request.headers.get("content-length")
    if length is not None and length.isdecimal() and int(length) > MAX_EDIT_STATE_BYTES:
        raise _edit_error(413, "payload_too_large")
    body = bytearray()
    async for chunk in request.stream():
        body.extend(chunk)
        if len(body) > MAX_EDIT_STATE_BYTES:
            raise _edit_error(413, "payload_too_large")
    try:
        payload = json.loads(body)
    except (ValueError, UnicodeDecodeError, RecursionError):
        raise _edit_error(422, "invalid_payload") from None
    if not isinstance(payload, dict) or payload.keys() != {
        "expectedRevision", "saveId", "stateFormatVersion", "recipeVersion",
        "processingVersion", "currentRecipe", "history", "historyCursor", "sourceIdentity",
    }:
        raise _edit_error(422, "invalid_payload")
    if request.headers.get("X-GenzoRoom-Edit-Scope") != edit_profile_scope():
        raise _edit_error(409, "profile_changed")
    revision = payload.pop("expectedRevision")
    save_id_value = payload.pop("saveId")
    if type(revision) is not int or revision < 0 or type(save_id_value) is not str:
        raise _edit_error(422, "invalid_payload")
    try:
        save_id = UUID(save_id_value)
    except ValueError:
        raise _edit_error(422, "invalid_payload") from None
    try:
        validate_snapshot(payload, asset_id)
    except InvalidEditState as error:
        raise _edit_error(422, error.code) from error
    try:
        scheduler = getattr(request.app.state, "thumbnail_scheduler", None)
        if scheduler is None:
            return await run_in_threadpool(put_edit_state, asset_id, revision, save_id, payload)
        async with scheduler.mutation_lock:
            if has_non_default_recipe(payload) and await thumbnail_recipe_reason(asset_id) == "recipe_default":
                # Recover a reset interrupted after its Recipe commit but before cache fencing.
                try:
                    await run_in_threadpool(scheduler.cache.fence_reset, asset_id)
                except OSError as error:
                    raise _edit_error(503, "thumbnail_scheduler_unavailable") from error
            result, recipe_changed, state_changed = await run_in_threadpool(
                put_edit_state_with_recipe_change, asset_id, revision, save_id, payload)
            if state_changed and scheduler.publication_hub is not None:
                scheduler.publication_hub.record_mutation()
            try:
                if recipe_changed:
                    if has_non_default_recipe(result["state"]):
                        scheduler.schedule(asset_id)
                    else:
                        await scheduler.reset(asset_id)
            except Exception:
                # The DB commit is authoritative; optional thumbnail maintenance cannot fail a save.
                thumbnail_log("saveNotification.failed", level="warn", component="thumbnail_scheduler",
                              assetId=str(asset_id), errorCode="thumbnail_maintenance_failed")
            return result
    except StoreConflict as error:
        raise _edit_error(409, error.code) from error
    except StoreUnavailable as error:
        raise _store_error(error) from error


@app.get("/health")
def health() -> dict[str, str]:
    return {"status": "ok"}


@app.get("/development-policy")
def development_policy() -> dict[str, str]:
    """Expose the startup-selected engine independently of its current availability."""
    return {"engine": development_engine()}


@app.get(
    "/immich/status",
    response_model=ImmichStatus,
    response_model_exclude_none=True,
)
async def immich_status() -> ImmichStatus:
    return await check_immich_status(
        os.getenv("IMMICH_URL"),
        os.getenv("IMMICH_API_KEY"),
    )


def _upstream_error(error: ImmichRequestError) -> HTTPException:
    status_code = 503 if error.error_code in ("configuration_missing", "unreachable") else 502
    return HTTPException(status_code=status_code, detail=str(error))


class StackResolveRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    stackIds: list[UUID] = Field(max_length=100)


class StackRefreshRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    assetIds: list[UUID] = Field(max_length=1000)


@app.post("/stacks/refresh", response_model=list[ImmichStack])
async def refresh_selected_stacks(payload: StackRefreshRequest) -> list[ImmichStack]:
    try:
        return await resolve_stacks(os.getenv("IMMICH_URL"), os.getenv("IMMICH_API_KEY"), [], asset_ids=payload.assetIds)
    except ImmichRequestError as error:
        raise _upstream_error(error) from error


@app.post("/stacks/apply", response_model=StackApplyResponse, response_model_exclude_none=True)
async def write_stacks(payload: StackApplyRequest) -> StackApplyResponse:
    return await apply_stacks(os.getenv("IMMICH_URL"), os.getenv("IMMICH_API_KEY"), payload)


@app.post("/stacks/resolve", response_model=list[ImmichStack])
async def selected_stacks(payload: StackResolveRequest) -> list[ImmichStack]:
    try:
        return await resolve_stacks(os.getenv("IMMICH_URL"), os.getenv("IMMICH_API_KEY"), payload.stackIds)
    except ImmichRequestError as error:
        raise _upstream_error(error) from error


def _home_with_tag_repair(assets, background_tasks):
    repair = getattr(app.state, "tag_repair", None)
    if repair is not None:
        # Submission runs after response delivery; the worker is owned and cancelled by app lifespan.
        background_tasks.add_task(repair.submit, assets)
    return assets


@app.get("/assets/recent", response_model=list[RecentAsset])
async def recent_assets(background_tasks: BackgroundTasks, limit: int = Query(default=100, ge=50, le=500, multiple_of=50)) -> list[RecentAsset]:
    try:
        assets = await get_recent_assets(
            os.getenv("IMMICH_URL"),
            os.getenv("IMMICH_API_KEY"),
            limit=limit,
        )
        return _home_with_tag_repair(assets, background_tasks)
    except ImmichRequestError as error:
        raise _upstream_error(error) from error


@app.get("/assets/favorites", response_model=list[RecentAsset])
async def favorite_assets(background_tasks: BackgroundTasks) -> list[RecentAsset]:
    try:
        assets = await get_favorite_assets(os.getenv("IMMICH_URL"), os.getenv("IMMICH_API_KEY"))
        return _home_with_tag_repair(assets, background_tasks)
    except ImmichRequestError as error:
        raise _upstream_error(error) from error


@app.get("/albums", response_model=list[AlbumSummary])
async def albums() -> list[AlbumSummary]:
    try:
        return await get_albums(os.getenv("IMMICH_URL"), os.getenv("IMMICH_API_KEY"))
    except ImmichRequestError as error:
        raise _upstream_error(error) from error


@app.get("/albums/{album_id}/assets", response_model=list[RecentAsset])
async def album_assets(album_id: UUID, background_tasks: BackgroundTasks) -> list[RecentAsset]:
    try:
        assets = await get_album_assets(os.getenv("IMMICH_URL"), os.getenv("IMMICH_API_KEY"), album_id)
        return _home_with_tag_repair(assets, background_tasks)
    except ImmichRequestError as error:
        raise _upstream_error(error) from error


@app.get("/calendar/heatmap", response_model=CalendarHeatmap)
async def calendar_heatmap(
    year: int = Query(ge=1, le=9999), month: int | None = Query(default=None, ge=1, le=12),
) -> CalendarHeatmap:
    try:
        return await get_calendar_heatmap(os.getenv("IMMICH_URL"), os.getenv("IMMICH_API_KEY"), year, month)
    except ImmichRequestError as error:
        raise _upstream_error(error) from error


@app.get("/calendar/min-year", response_model=CalendarMinimumYear)
async def calendar_min_year() -> CalendarMinimumYear:
    try:
        return CalendarMinimumYear(minYear=await get_calendar_min_year(
            os.getenv("IMMICH_URL"), os.getenv("IMMICH_API_KEY"),
        ))
    except ImmichRequestError as error:
        raise _upstream_error(error) from error


@app.get("/calendar/{selected_day}/assets", response_model=list[RecentAsset])
async def calendar_day_assets(selected_day: date, background_tasks: BackgroundTasks) -> list[RecentAsset]:
    if selected_day == date.max:
        raise HTTPException(status_code=422, detail="Date is outside the supported range")
    try:
        assets = await get_calendar_day_assets(os.getenv("IMMICH_URL"), os.getenv("IMMICH_API_KEY"), selected_day)
        return _home_with_tag_repair(assets, background_tasks)
    except ImmichRequestError as error:
        raise _upstream_error(error) from error


@app.get("/assets/{asset_id}/thumbnail")
async def asset_thumbnail(asset_id: UUID, request: Request) -> Response:
    diagnostic = thumbnail_diagnostic_start(request, asset_id, "thumbnail")
    try:
        thumbnail = await get_asset_thumbnail(
            os.getenv("IMMICH_URL"),
            os.getenv("IMMICH_API_KEY"),
            asset_id,
            **immich_read_client_option(request),
        )
    except ImmichRequestError as error:
        thumbnail_diagnostic_error(diagnostic, error)
        raise _upstream_error(error) from error
    except Exception as error:
        thumbnail_diagnostic_error(diagnostic, error)
        raise

    response = asset_image_response(request, thumbnail.content, thumbnail.media_type,
                                    cacheable=request.url.path.endswith("/thumbnail"))
    thumbnail_diagnostic_finish(diagnostic, response.status_code)
    return response


async def generate_saved_thumbnail(asset_id, *, immich_url, api_key, client=None):
    if development_engine() == "lightcraft":
        return await generate_thumbnail(asset_id, immich_url=immich_url, api_key=api_key, input_kind="raw")
    return await generate_thumbnail(asset_id, immich_url=immich_url, api_key=api_key,
                                    client=client, input_kind="jpeg")


async def require_immich_asset(asset_id: UUID, request: Request) -> None:
    try:
        await get_asset_detail(os.getenv("IMMICH_URL"), os.getenv("IMMICH_API_KEY"), asset_id,
                               **immich_read_client_option(request))
    except ImmichRequestError as error:
        raise _upstream_error(error) from error


async def thumbnail_recipe_reason(asset_id):
    # The selected development engine defines which saved-state store owns this Asset's Recipe.
    if development_engine() == "lightcraft":
        state = await run_in_threadpool(get_raw_saved_state, asset_id)
        if state is None:
            return "recipe_missing"
        if state["exportEligible"] is None:
            return "recipe_unknown"
        return None if state["exportEligible"] is True else "recipe_default"
    state = (await run_in_threadpool(get_edit_state, asset_id))["state"]
    return "recipe_missing" if state is None else "recipe_default" if not has_non_default_recipe(state) else None


def _stale_publication_response():
    return Response(status_code=409, headers={"Cache-Control": "private, no-store"})


async def corrected_thumbnail_cache_response(asset_id: UUID, request: Request, cache, diagnostic):
    requested_version = request.query_params.get("publication")
    if requested_version is not None and re.fullmatch(r"[0-9a-f]{32}", requested_version) is None:
        raise HTTPException(status_code=400, detail={"code": "invalid_thumbnail_publication"})
    try:
        reason = await thumbnail_recipe_reason(asset_id)
    except StoreUnavailable as error:
        thumbnail_diagnostic_error(diagnostic, error)
        raise _store_error(error) from error
    except Exception as error:
        thumbnail_diagnostic_error(diagnostic, error)
        raise
    cached = await run_in_threadpool(cache.read_versioned, asset_id) if cache is not None and reason is None else None
    if requested_version is None and cached is not None:
        try:
            await require_immich_asset(asset_id, request)
        except Exception as error:
            thumbnail_diagnostic_error(diagnostic, error)
            raise
        query = {"publication": cached[1]}
        diagnostic_id = request.query_params.get("__diag")
        if diagnostic_id and len(diagnostic_id) <= 64 and all(char.isalnum() or char in "-_" for char in diagnostic_id):
            query["__diag"] = diagnostic_id
        response = RedirectResponse("?" + urlencode(query), status_code=307,
                                    headers={"Cache-Control": "private, no-store"})
        thumbnail_diagnostic_event(diagnostic, "publication.redirected", publicationVersion=cached[1])
        thumbnail_diagnostic_finish(diagnostic, response.status_code)
        return response, reason
    if requested_version is not None and (cached is None or requested_version != cached[1]):
        try:
            await require_immich_asset(asset_id, request)
        except Exception as error:
            thumbnail_diagnostic_error(diagnostic, error)
            raise
        thumbnail_diagnostic_event(diagnostic, "publication.stale", requestedVersion=requested_version,
                                   currentVersion=cached[1] if cached is not None else None)
        response = _stale_publication_response()
        thumbnail_diagnostic_finish(diagnostic, response.status_code)
        return response, reason
    if cached is None:
        return None, reason
    content, version = cached
    try:
        await require_immich_asset(asset_id, request)
    except Exception as error:
        thumbnail_diagnostic_error(diagnostic, error)
        raise
    # A concurrent Reset or replacement may finish while Immich access is being checked.
    current_version = await run_in_threadpool(cache.version, asset_id)
    if current_version != version:
        thumbnail_diagnostic_event(diagnostic, "publication.stale", requestedVersion=requested_version,
                                   currentVersion=current_version)
        response = _stale_publication_response()
        thumbnail_diagnostic_finish(diagnostic, response.status_code)
        return response, reason
    thumbnail_diagnostic_event(diagnostic, "cache.hit")
    response = asset_image_response(request, content, "image/jpeg", cacheable=True)
    thumbnail_diagnostic_finish(diagnostic, response.status_code)
    return response, reason


@app.post("/assets/{asset_id}/rendered-thumbnail", status_code=202)
async def request_rendered_thumbnail(asset_id: UUID, request: Request) -> Response:
    scheduler = getattr(request.app.state, "thumbnail_scheduler", None)
    if scheduler is None:
        raise HTTPException(status_code=503, detail={"code": "thumbnail_scheduler_unavailable"})
    async with scheduler.mutation_lock:
        await require_immich_asset(asset_id, request)
        try:
            reason = await thumbnail_recipe_reason(asset_id)
        except StoreUnavailable as error:
            raise _store_error(error) from error
        try:
            if reason is not None:
                await scheduler.reset(asset_id)
            else:
                scheduler.schedule(asset_id, immediate=True)
        except Exception:
            thumbnail_log("request.failed", level="warn", component="thumbnail_scheduler",
                          assetId=str(asset_id), errorCode="thumbnail_maintenance_failed")
            raise HTTPException(status_code=503, detail={"code": "thumbnail_scheduler_unavailable"}) from None
    return JSONResponse(status_code=200 if reason else 202,
                        content={"status": "skipped", "reason": reason} if reason else {"status": "queued"},
                        headers={"Cache-Control": "private, no-store"})


@app.get("/assets/{asset_id}/rendered-thumbnail")
async def rendered_thumbnail(asset_id: UUID, request: Request) -> Response:
    diagnostic = thumbnail_diagnostic_start(request, asset_id, "rendered-thumbnail")
    cache = getattr(request.app.state, "thumbnail_cache", None)
    response, reason = await corrected_thumbnail_cache_response(asset_id, request, cache, diagnostic)
    if response is not None:
        return response
    # A cache miss only reads Immich's original thumbnail; display never schedules generation.
    thumbnail_diagnostic_event(diagnostic, "fallback.selected", fallback="immich_thumbnail",
                               recipeReason=reason or "cache_miss")
    response = await asset_thumbnail(asset_id, request)
    response.headers["Cache-Control"] = "private, no-store"
    thumbnail_diagnostic_finish(diagnostic, response.status_code)
    return response


@app.get("/assets/{asset_id}/immersive-preview")
async def immersive_preview(asset_id: UUID, request: Request) -> Response:
    diagnostic = thumbnail_diagnostic_start(request, asset_id, "immersive-preview")
    cache = getattr(request.app.state, "thumbnail_cache", None)
    response, reason = await corrected_thumbnail_cache_response(asset_id, request, cache, diagnostic)
    if response is not None:
        return response
    thumbnail_diagnostic_event(diagnostic, "fallback.selected", fallback="immich_preview",
                               recipeReason=reason or "cache_miss")
    try:
        preview = await get_asset_preview(os.getenv("IMMICH_URL"), os.getenv("IMMICH_API_KEY"), asset_id,
                                          **immich_read_client_option(request))
    except ImmichRequestError as error:
        thumbnail_diagnostic_error(diagnostic, error)
        raise _upstream_error(error) from error
    except Exception as error:
        thumbnail_diagnostic_error(diagnostic, error)
        raise
    response = Response(content=preview.content, media_type=preview.media_type,
                        headers={"Cache-Control": "private, no-store"})
    thumbnail_diagnostic_finish(diagnostic, response.status_code)
    return response


@app.get(
    "/assets/{asset_id}",
    response_model=AssetDetail,
    response_model_exclude_none=True,
)
async def asset_detail(asset_id: UUID, request: Request) -> AssetDetail:
    try:
        return await get_asset_detail(
            os.getenv("IMMICH_URL"),
            os.getenv("IMMICH_API_KEY"),
            asset_id,
            **immich_read_client_option(request),
        )
    except ImmichRequestError as error:
        raise _upstream_error(error) from error


@app.get("/assets/{asset_id}/preview")
async def asset_preview(asset_id: UUID, request: Request) -> Response:
    diagnostic = thumbnail_diagnostic_start(request, asset_id, "preview")
    try:
        preview = await get_asset_preview(
            os.getenv("IMMICH_URL"),
            os.getenv("IMMICH_API_KEY"),
            asset_id,
            **immich_read_client_option(request),
        )
    except ImmichRequestError as error:
        thumbnail_diagnostic_error(diagnostic, error)
        raise _upstream_error(error) from error
    except Exception as error:
        thumbnail_diagnostic_error(diagnostic, error)
        raise

    response = asset_image_response(request, preview.content, preview.media_type, cacheable=True)
    thumbnail_diagnostic_finish(diagnostic, response.status_code)
    return response



@app.post("/development-exclusions/status")
async def development_exclusion_status(payload: ExclusionStatusRequest) -> dict:
    if len({(t.kind, t.id) for t in payload.targets}) != len(payload.targets):
        raise _edit_error(422, "duplicate_targets")
    try:
        return await statuses(payload.targets, os.getenv("IMMICH_URL"), os.getenv("IMMICH_API_KEY"))
    except StoreUnavailable as error:
        raise _store_error(error) from error


@app.get("/development-exclusions/{kind}/{target_id}")
async def development_exclusion(kind: Literal["asset", "stack"], target_id: UUID) -> dict:
    return await development_exclusion_status(ExclusionStatusRequest(targets=[ExclusionTarget(kind=kind, id=target_id)]))


@app.put("/development-exclusions/{kind}/{target_id}")
async def register_development_exclusion(kind: Literal["asset", "stack"], target_id: UUID,
                                         payload: ExclusionStackConfiguration | None = None) -> dict:
    if kind == "stack" and payload is None:
        raise _edit_error(422, "expected_stack_configuration_required")
    try:
        status = await register(kind, target_id, os.getenv("IMMICH_URL"), os.getenv("IMMICH_API_KEY"), payload)
        if status not in ("confirmed", "single"):
            raise _edit_error(404 if status == "absent" else 409, "exclusion_target_" + status)
        return {"kind": kind, "id": str(target_id), "excluded": True, "configuration": status}
    except ImmichRequestError as error:
        raise _upstream_error(error) from error
    except StoreUnavailable as error:
        raise _store_error(error) from error


@app.delete("/development-exclusions/{kind}/{target_id}", status_code=204)
def remove_development_exclusion(kind: Literal["asset", "stack"], target_id: UUID) -> Response:
    try:
        remove(kind, target_id)
        return Response(status_code=204)
    except StoreUnavailable as error:
        raise _store_error(error) from error
