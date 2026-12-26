#!/usr/bin/env bash
set -euo pipefail
: "${IMAGE_REF:?Set IMAGE_REF}"
: "${EXPECTED_REVISION:?Set EXPECTED_REVISION}"
: "${GENZOROOM_CHANNEL:?Set GENZOROOM_CHANNEL}"
: "${GENZOROOM_VERSION:?Set GENZOROOM_VERSION}"
: "${GENZOROOM_COMMIT:?Set GENZOROOM_COMMIT}"
: "${RUNNER_TEMP:?Set RUNNER_TEMP}"

storage_root=$(mktemp -d "$RUNNER_TEMP/genzoroom-smoke.XXXXXX")
sudo chown 10001:10001 "$storage_root"
container=""
cleanup() {
  if [[ -n "$container" ]]; then
    docker logs "$container" || true
    docker rm -f "$container" >/dev/null || true
  fi
}
trap cleanup EXIT

# No Immich credentials or host user data are supplied to this disposable startup check.
# Host requests reach the default bridge through its gateway. Keep loopback denied inside.
gateway=$(docker network inspect bridge --format '{{(index .IPAM.Config 0).Gateway}}')
container=$(docker run -d -e "GENZOROOM_ALLOWED_CIDRS=$gateway/32" --cap-drop ALL --security-opt no-new-privileges:true \
  --stop-timeout 75 -p 127.0.0.1::3190 \
  --mount "type=bind,source=$storage_root,target=/genzoroom" "$IMAGE_REF")
port=$(docker port "$container" 3190/tcp | sed 's/.*://')
healthy=false
for _ in $(seq 1 60); do
  if [[ $(curl --fail --silent --max-time 2 "http://127.0.0.1:$port/api/health" || true) == '{"status":"ok"}' ]]; then
    healthy=true
    break
  fi
  [[ $(docker inspect "$container" --format '{{.State.Running}}') == true ]] || break
  sleep 1
done
[[ "$healthy" == true ]]
[[ $(docker exec "$container" id -u) == 10001 ]]
[[ $(docker exec "$container" id -g) == 10001 ]]
[[ $(docker image inspect "$IMAGE_REF" --format '{{index .Config.Labels "org.opencontainers.image.revision"}}') == "$EXPECTED_REVISION" ]]
docker exec "$container" nginx -t
docker exec "$container" python -c "
import http.client, sys
client = http.client.HTTPConnection('127.0.0.1', 3190, timeout=3)
client.request('GET', '/api/health', headers={'X-Forwarded-For': sys.argv[1], 'CF-Connecting-IP': sys.argv[1]})
assert client.getresponse().status == 403
" "$gateway"
docker exec "$container" python -c '
import shutil, sqlite3, sys
from pathlib import Path
from build_info import BUILD_INFO
import storage
from edit_store import initialize_database
from thumbnail_cache import ThumbnailCache
assert not shutil.which("node") and not shutil.which("npm")
expected = {"name": "GenzoRoom", "channel": sys.argv[1], "version": sys.argv[2], "commit": sys.argv[3]}
assert BUILD_INFO == expected
bundles = list(Path("/usr/share/nginx/html/assets").glob("*.js"))
assert bundles and all(value in "".join(path.read_text() for path in bundles)
                       for value in (expected["channel"], expected["version"], expected["commit"]))
profile = storage.configure_profile(Path("/genzoroom"), "http://smoke.invalid", "00000000-0000-4000-8000-000000000001")
storage.initialize_storage()
initialize_database()
ThumbnailCache().initialize()
database = Path("/genzoroom/profiles") / profile / "data/genzoroom.db"
assert database.is_file()
assert ThumbnailCache().root == Path("/genzoroom/profiles") / profile / "cache/thumbnails"
with sqlite3.connect(f"file:{database}?mode=rw", uri=True) as connection:
    assert connection.execute("PRAGMA user_version").fetchone()[0] == 10
    connection.execute("SELECT queue_id, run_id, position, source_hash, output_hash, output_size, stack_json, output_id FROM native_export_uploads LIMIT 0")
    connection.execute("SELECT export_timestamp FROM export_run_items LIMIT 0")
    connection.execute("SELECT develop_settings_json, recipe_revision, last_save_id, import_defaults_fingerprint FROM asset_raw_recipes LIMIT 0")
    connection.execute("SELECT save_id, request_hash FROM raw_recipe_saves LIMIT 0")
    connection.execute("SELECT baseline_settings_json, history_cursor, last_save_id FROM asset_raw_histories LIMIT 0")
    connection.execute("SELECT position, step_id, kind, metadata_json, develop_settings_json, created_at, save_id FROM asset_raw_history_steps LIMIT 0")
    connection.execute("SELECT save_id, request_hash, request_json, result_json, result_hash, step_id, recipe_revision, updated_at FROM raw_history_saves LIMIT 0")
    assert not connection.execute("PRAGMA foreign_key_check").fetchall()
    assert connection.execute("SELECT 1 FROM sqlite_master WHERE type=? AND name=?",
                              ("table", "development_exclusions")).fetchone()
    assert connection.execute("PRAGMA journal_mode").fetchone()[0] == "wal"
    connection.execute("BEGIN IMMEDIATE")
    connection.rollback()
' "$GENZOROOM_CHANNEL" "$GENZOROOM_VERSION" "$GENZOROOM_COMMIT"
[[ $(docker image inspect "$IMAGE_REF" --format '{{index .Config.Labels "org.opencontainers.image.version"}}') == "$GENZOROOM_VERSION" ]]
docker stop --time 75 "$container" >/dev/null
[[ $(docker inspect "$container" --format '{{.State.ExitCode}}') == 0 ]]
