import asyncio
import copy
import json
import sqlite3
import tempfile
import unittest
from contextlib import contextmanager
from pathlib import Path
from unittest.mock import patch
from uuid import UUID, uuid4

import httpx

from edit_state import validate_snapshot
from edit_store import SCHEMA, SCHEMA_VERSION
from main import app, edit_profile_scope

ASSET_ID = UUID("12345678-1234-4234-9234-123456789abc")
PATH = f"/assets/{ASSET_ID}/edit-state"
FLAGS = (
    "whiteBalanceEnabled", "basicEnabled", "colorGradingEnabled", "gradingShadowsEnabled",
    "gradingMidtonesEnabled", "gradingHighlightsEnabled", "colorEnabled",
)
ADJUSTMENTS = (
    "temperature", "tint", "exposure", "contrast", "highlights", "whites", "shadows", "blacks",
    "shadowsTemperature", "shadowsTint", "midtonesTemperature", "midtonesTint", "highlightsTemperature",
    "highlightsTint", "vibrance", "saturation",
)


def recipe(**changes):
    result = {"version": 17, "adjustments": {key: 0 for key in ADJUSTMENTS}}
    result.update({key: True for key in FLAGS})
    result["adjustments"].update(changes)
    return result


def state():
    before = recipe()
    after = recipe(temperature=12)
    return {
        "stateFormatVersion": 1, "recipeVersion": 17,
        "processingVersion": "jpeg-preview-srgb8-v1",
        "currentRecipe": after,
        "history": [{"kind": "temperature", "before": before, "after": after}],
        "historyCursor": 1,
        "sourceIdentity": {"provider": "immich", "assetId": str(ASSET_ID), "inputKind": "immich-preview"},
    }


def payload(snapshot=None, revision=0, save_id=None):
    return {"expectedRevision": revision, "saveId": str(save_id or uuid4()), **(snapshot or state())}


class EditStateApiTests(unittest.TestCase):
    def setUp(self):
        self.directory = tempfile.TemporaryDirectory()
        self.addCleanup(self.directory.cleanup)
        self.db_path = Path(self.directory.name) / "genzoroom.db"
        db_patch = patch("edit_store.DB_PATH", self.db_path)
        db_patch.start()
        self.addCleanup(db_patch.stop)

    @contextmanager
    def database(self):
        connection = sqlite3.connect(self.db_path)
        try:
            yield connection
            connection.commit()
        finally:
            connection.close()

    def request(self, method, body=None):
        async def run():
            async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://testserver") as client:
                return await client.request(method, PATH, json=body, headers={"X-GenzoRoom-Edit-Scope": edit_profile_scope()})
        return asyncio.run(run())

    def code(self, response):
        return response.json()["detail"]["code"]

    def test_first_get_creates_schema_and_returns_null(self):
        response = self.request("GET")
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json(), {"state": None})
        with self.database() as connection:
            self.assertEqual(connection.execute("PRAGMA user_version").fetchone()[0], SCHEMA_VERSION)
            self.assertEqual(connection.execute("PRAGMA journal_mode").fetchone()[0], "wal")
            self.assertEqual(connection.execute("SELECT count(*) FROM asset_edit_states").fetchone()[0], 0)

    def test_initial_update_get_and_revision_increment(self):
        original = state()
        first = self.request("PUT", payload(original))
        self.assertEqual(first.status_code, 200)
        self.assertEqual(first.json()["state"], original)
        self.assertEqual(first.json()["revision"], 1)
        self.assertTrue(first.json()["updatedAt"].endswith("Z"))
        self.assertEqual(self.request("GET").json(), first.json())
        second_state = copy.deepcopy(original)
        second_state["history"].append({"kind": "temperature", "before": recipe(temperature=12), "after": recipe(temperature=8)})
        second_state["currentRecipe"] = recipe(temperature=8)
        second_state["historyCursor"] = 2
        second = self.request("PUT", payload(second_state, revision=1))
        self.assertEqual(second.status_code, 200)
        self.assertEqual(second.json()["revision"], 2)
        self.assertEqual(self.request("GET").json()["state"], second_state)

    def test_revision_conflict_and_save_id_retry(self):
        request = payload()
        first = self.request("PUT", request)
        retry = self.request("PUT", request)
        self.assertEqual(retry.status_code, 200)
        self.assertEqual(retry.json(), first.json())
        reused = copy.deepcopy(request)
        reused["currentRecipe"] = recipe(temperature=9)
        reused["history"][0]["after"] = recipe(temperature=9)
        response = self.request("PUT", reused)
        self.assertEqual(response.status_code, 409)
        self.assertEqual(self.code(response), "save_id_reused")
        conflict = self.request("PUT", payload(revision=0))
        self.assertEqual(conflict.status_code, 409)
        self.assertEqual(self.code(conflict), "revision_conflict")
        second = self.request("PUT", payload(revision=1))
        self.assertEqual(second.status_code, 200)
        self.assertEqual(second.json()["revision"], 2)
        stale_retry = self.request("PUT", request)
        self.assertEqual(stale_retry.status_code, 409)
        self.assertEqual(self.code(stale_retry), "revision_conflict")

    def test_reusing_save_id_with_a_different_expected_revision_is_rejected(self):
        request = payload()
        self.assertEqual(self.request("PUT", request).status_code, 200)
        request["expectedRevision"] = 1
        response = self.request("PUT", request)
        self.assertEqual(response.status_code, 409)
        self.assertEqual(self.code(response), "save_id_reused")

    def test_initial_save_requires_expected_revision_zero(self):
        response = self.request("PUT", payload(revision=1))
        self.assertEqual(response.status_code, 409)
        self.assertEqual(self.request("GET").json(), {"state": None})

    def test_versions_and_invalid_payload(self):
        for field, value, code in (
            ("stateFormatVersion", 3, "unsupported_state_format_version"),
            ("recipeVersion", 19, "unsupported_recipe_version"),
            ("processingVersion", "future", "unsupported_processing_version"),
        ):
            with self.subTest(field=field):
                invalid = payload()
                invalid[field] = value
                response = self.request("PUT", invalid)
                self.assertEqual(response.status_code, 422)
                self.assertEqual(self.code(response), code)
        invalid = payload()
        invalid["saveId"] = "not-uuid"
        self.assertEqual(self.request("PUT", invalid).status_code, 422)

    def test_invalid_recipe_history_cursor_and_identity(self):
        cases = []
        invalid = state(); invalid["currentRecipe"]["adjustments"]["exposure"] = 6
        cases.append((invalid, "invalid_recipe"))
        invalid = state(); invalid["history"][0]["kind"] = "unknown"
        cases.append((invalid, "invalid_history"))
        invalid = state(); invalid["history"].append({"kind": "temperature", "before": recipe(), "after": recipe(temperature=8)})
        cases.append((invalid, "history_discontinuity"))
        invalid = state(); invalid["historyCursor"] = 2
        cases.append((invalid, "invalid_history_cursor"))
        invalid = state(); invalid["currentRecipe"] = recipe(temperature=8)
        cases.append((invalid, "current_recipe_mismatch"))
        invalid = state(); invalid["sourceIdentity"]["assetId"] = str(uuid4())
        cases.append((invalid, "invalid_source_identity"))
        invalid = state(); invalid["sourceIdentity"]["checksum"] = "abc"
        cases.append((invalid, "invalid_source_identity"))
        invalid = state(); invalid["history"][0]["kind"] = "exposure"
        cases.append((invalid, "invalid_history_semantics"))
        for invalid, code in cases:
            with self.subTest(code=code):
                response = self.request("PUT", payload(invalid))
                self.assertEqual(response.status_code, 422)
                self.assertEqual(self.code(response), code)

    def test_huge_integer_is_rejected_without_changing_saved_state(self):
        original = self.request("PUT", payload()).json()
        invalid = state()
        invalid["currentRecipe"]["adjustments"]["temperature"] = 10**400
        response = self.request("PUT", payload(invalid, revision=1))
        self.assertEqual(response.status_code, 422)
        self.assertEqual(self.code(response), "invalid_recipe")
        self.assertEqual(self.request("GET").json(), original)

    def test_deeply_nested_json_is_rejected_without_changing_saved_state(self):
        original = self.request("PUT", payload()).json()
        encoded = json.dumps(payload(revision=1), separators=(",", ":")).encode()
        marker = b'"temperature":0'
        self.assertIn(marker, encoded)
        deeply_nested = b'[' * 20000 + b'0' + b']' * 20000
        body = encoded.replace(marker, b'"temperature":' + deeply_nested, 1)

        async def send():
            async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://testserver") as client:
                return await client.put(PATH, content=body, headers={"content-type": "application/json"})

        response = asyncio.run(send())
        self.assertEqual(response.status_code, 422)
        self.assertEqual(self.code(response), "invalid_payload")
        self.assertEqual(self.request("GET").json(), original)

    def test_missing_column_in_version_one_database_returns_503_without_repair(self):
        schema = SCHEMA.replace("    history_cursor INTEGER NOT NULL CHECK (history_cursor >= 0),\n", "")
        with self.database() as connection:
            connection.executescript(schema)
            connection.execute("PRAGMA user_version=1")
            connection.execute(
                """INSERT INTO asset_edit_states (
                    asset_id, state_format_version, recipe_version, processing_version,
                    current_recipe_json, history_json, source_identity_json, revision, updated_at, last_save_id
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
                (str(ASSET_ID), 1, 17, "jpeg-preview-srgb8-v1", json.dumps(recipe(temperature=12)), "[]",
                 json.dumps(state()["sourceIdentity"]), 1, "2026-09-25T00:00:00Z", str(uuid4())),
            )

        with self.database() as connection:
            columns_before = connection.execute("PRAGMA table_info(asset_edit_states)").fetchall()
            row_before = connection.execute("SELECT * FROM asset_edit_states").fetchone()
        response = self.request("GET")
        self.assertEqual(response.status_code, 503)
        self.assertEqual(self.code(response), "persistence_unavailable")
        self.assertTrue(self.db_path.exists())
        with self.database() as connection:
            self.assertEqual(connection.execute("PRAGMA user_version").fetchone()[0], 1)
            self.assertEqual(connection.execute("PRAGMA table_info(asset_edit_states)").fetchall(), columns_before)
            self.assertEqual(connection.execute("SELECT * FROM asset_edit_states").fetchone(), row_before)

    def test_checksum_pair_is_optional_and_preserved(self):
        saved = state()
        saved["sourceIdentity"].update({"checksum": "abc", "checksumKind": "original"})
        self.assertEqual(self.request("PUT", payload(saved)).status_code, 200)
        self.assertEqual(self.request("GET").json()["state"], saved)

    def test_failed_update_rolls_back_all_columns(self):
        first = self.request("PUT", payload()).json()
        with self.database() as connection:
            connection.execute("CREATE TRIGGER abort_edit BEFORE UPDATE ON asset_edit_states BEGIN SELECT RAISE(ABORT, 'test'); END")
        changed = state()
        changed["currentRecipe"] = recipe(temperature=8)
        changed["history"][0]["after"] = recipe(temperature=8)
        response = self.request("PUT", payload(changed, revision=1))
        self.assertEqual(response.status_code, 503)
        self.assertEqual(self.request("GET").json(), first)

    def test_future_schema_is_preserved(self):
        with self.database() as connection:
            connection.execute("CREATE TABLE marker (value TEXT)")
            connection.execute("INSERT INTO marker VALUES ('keep')")
            connection.execute("PRAGMA user_version=99")
        response = self.request("GET")
        self.assertEqual(response.status_code, 503)
        self.assertEqual(self.code(response), "unsupported_db_schema")
        self.assertEqual(self.request("PUT", payload()).status_code, 503)
        with self.database() as connection:
            self.assertEqual(connection.execute("PRAGMA user_version").fetchone()[0], 99)
            self.assertEqual(connection.execute("SELECT value FROM marker").fetchone()[0], "keep")

    def test_unknown_unversioned_table_is_not_replaced(self):
        with self.database() as connection:
            connection.execute("CREATE TABLE asset_edit_states (marker TEXT)")
            connection.execute("INSERT INTO asset_edit_states VALUES ('keep')")
        response = self.request("GET")
        self.assertEqual(response.status_code, 503)
        with self.database() as connection:
            self.assertEqual(connection.execute("PRAGMA user_version").fetchone()[0], 0)
            self.assertEqual(connection.execute("SELECT marker FROM asset_edit_states").fetchone()[0], "keep")

    def test_unavailable_db_is_not_reported_as_empty(self):
        with patch("edit_store.DB_PATH", Path(self.directory.name) / "missing" / "genzoroom.db"):
            response = self.request("GET")
            self.assertEqual(response.status_code, 503)
            self.assertEqual(self.code(response), "persistence_unavailable")
            async def health():
                async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://testserver") as client:
                    return await client.get("/health")
            self.assertEqual(asyncio.run(health()).status_code, 200)

    def test_oversized_payload_returns_413_without_creating_db(self):
        async def send():
            async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://testserver") as client:
                return await client.put(PATH, content=b" " * (8 * 1024 * 1024 + 1))
        response = asyncio.run(send())
        self.assertEqual(response.status_code, 413)
        self.assertEqual(self.code(response), "payload_too_large")
        self.assertFalse(self.db_path.exists())

    def test_corrupt_row_is_not_reported_as_empty(self):
        self.request("PUT", payload())
        with self.database() as connection:
            connection.execute("UPDATE asset_edit_states SET history_json='not-json'")
        response = self.request("GET")
        self.assertEqual(response.status_code, 503)

    def test_validation_accepts_empty_history_with_current_recipe(self):
        saved = state()
        saved["history"] = []
        saved["historyCursor"] = 0
        self.assertEqual(validate_snapshot(saved, ASSET_ID), saved)

    def paste_state(self):
        saved = state()
        saved["stateFormatVersion"] = 2
        before = saved["currentRecipe"]
        after = copy.deepcopy(before)
        after["adjustments"].update(tint=8, exposure=0.4)
        saved["history"].append({
            "kind": "paste", "before": before, "after": after,
            "metadata": {"sourceAssetId": "source-photo", "sourceFilename": "PXL_20260920_050929890.jpg",
                         "adjustmentIds": ["tint", "exposure", "temperature"]},
        })
        saved["historyCursor"] = 2
        saved["currentRecipe"] = after
        return saved

    def test_v2_paste_sqlite_roundtrip_with_applied_and_redo_metadata(self):
        saved = self.paste_state()
        before = saved["currentRecipe"]
        after = copy.deepcopy(before)
        after["adjustments"]["tint"] = 12
        saved["history"].append({"kind": "paste", "before": before, "after": after,
                                 "metadata": {"sourceAssetId": "other", "sourceFilename": "other.jpg", "adjustmentIds": ["tint"]}})
        self.assertEqual(validate_snapshot(saved, ASSET_ID), saved)
        request = payload(saved)
        first = self.request("PUT", request)
        self.assertEqual(first.status_code, 200)
        self.assertEqual(self.request("GET").json(), first.json())
        self.assertEqual(self.request("GET").json()["state"], saved)
        self.assertEqual(self.request("PUT", request).json(), first.json())
        with self.database() as connection:
            self.assertEqual(connection.execute("PRAGMA user_version").fetchone()[0], SCHEMA_VERSION)
            row = connection.execute("SELECT state_format_version, history_json, history_cursor FROM asset_edit_states").fetchone()
            self.assertEqual(row[0], 2)
            self.assertEqual(json.loads(row[1]), saved["history"])
            self.assertEqual(row[2], 2)

    def test_paste_metadata_and_semantics_rejections_preserve_saved_state(self):
        valid = self.paste_state()
        self.assertEqual(self.request("PUT", payload(valid)).status_code, 200)
        metadata = valid["history"][-1]["metadata"]
        bad_metadata = [None, [], {}, {**metadata, "extra": 1},
                        {**metadata, "sourceAssetId": 1}, {**metadata, "sourceFilename": False},
                        {**metadata, "adjustmentIds": "tint"}, {**metadata, "adjustmentIds": []},
                        {**metadata, "adjustmentIds": ["unknown"]}, {**metadata, "adjustmentIds": [["tint"]]},
                        {**metadata, "adjustmentIds": ["tint", "tint"]}]
        cases = []
        for bad in bad_metadata:
            invalid = copy.deepcopy(valid)
            invalid["history"][-1]["metadata"] = bad
            cases.append((invalid, "invalid_history"))
        for bad in ("flag", "outside", "noop", "recipe", "v1", "unknown", "missing_metadata", "extra_entry"):
            invalid = copy.deepcopy(valid)
            entry = invalid["history"][-1]
            if bad == "flag": entry["after"]["gradingShadowsEnabled"] = False
            if bad == "outside": entry["after"]["adjustments"]["contrast"] = 1
            if bad == "noop": entry["after"] = copy.deepcopy(entry["before"])
            if bad == "recipe": entry["after"]["adjustments"]["exposure"] = 6
            if bad == "v1": invalid["stateFormatVersion"] = 1
            if bad == "unknown": entry["kind"] = "unknown"
            if bad == "missing_metadata": del entry["metadata"]
            if bad == "extra_entry": entry["extra"] = True
            invalid["currentRecipe"] = entry["after"]
            code = "invalid_history_semantics" if bad in ("flag", "outside", "noop") \
                else "invalid_recipe" if bad == "recipe" else "invalid_history"
            cases.append((invalid, code))
        for invalid, code in cases:
            with self.subTest(invalid=invalid):
                response = self.request("PUT", payload(invalid, revision=1))
                self.assertEqual(response.status_code, 422)
                self.assertEqual(self.code(response), code)
                self.assertEqual(self.request("GET").json()["state"], valid)
                self.assertEqual(self.request("GET").json()["revision"], 1)

    def test_v1_read_and_identical_retry_then_v2_save_preserve_revision_rules(self):
        legacy = state()
        request = payload(legacy)
        first = self.request("PUT", request).json()
        self.assertEqual(first["state"], legacy)
        self.assertEqual(self.request("GET").json(), first)
        self.assertEqual(self.request("PUT", request).json(), first)
        upgraded = self.paste_state()
        new_request = payload(upgraded, revision=1)
        second = self.request("PUT", new_request)
        self.assertEqual(second.status_code, 200)
        self.assertEqual(second.json()["revision"], 2)
        self.assertEqual(second.json()["lastSaveId"], new_request["saveId"])
        self.assertEqual(self.request("GET").json()["state"], upgraded)
        self.assertEqual(self.request("PUT", new_request).json(), second.json())
        self.assertEqual(self.request("PUT", request).status_code, 409)

    def test_v1_does_not_accept_metadata_on_legacy_entry(self):
        invalid = state()
        invalid["history"][0]["metadata"] = {"sourceAssetId": "source", "sourceFilename": "source.jpg", "adjustmentIds": ["temperature"]}
        self.assertEqual(self.request("PUT", payload(invalid)).status_code, 422)


    @staticmethod
    def v18_state():
        saved = state()
        saved["stateFormatVersion"] = 2
        saved["recipeVersion"] = 18
        for item in [saved["currentRecipe"], *(r[side] for r in saved["history"] for side in ("before", "after"))]:
            item["version"] = 18
            item["adjustmentEnabled"] = {key: True for key in ADJUSTMENTS}
        return saved

    def test_v17_get_preserves_json_then_v18_put_preserves_redo_and_revision_retry(self):
        legacy = state()
        legacy["stateFormatVersion"] = 2
        legacy["historyCursor"] = 0
        legacy["currentRecipe"] = copy.deepcopy(legacy["history"][0]["before"])
        old_request = payload(legacy)
        first = self.request("PUT", old_request).json()
        with self.database() as db:
            before = db.execute("SELECT * FROM asset_edit_states").fetchone()
        self.assertEqual(self.request("GET").json(), first)
        with self.database() as db:
            self.assertEqual(db.execute("SELECT * FROM asset_edit_states").fetchone(), before)
            self.assertEqual(db.execute("PRAGMA user_version").fetchone()[0], SCHEMA_VERSION)
        upgraded = self.v18_state()
        upgraded["historyCursor"] = 0
        upgraded["currentRecipe"] = copy.deepcopy(upgraded["history"][0]["before"])
        new_request = payload(upgraded, revision=1)
        second = self.request("PUT", new_request)
        self.assertEqual(second.status_code, 200)
        self.assertEqual(second.json()["state"], upgraded)
        self.assertEqual(second.json()["revision"], 2)
        self.assertEqual(self.request("GET").json(), second.json())
        self.assertEqual(self.request("PUT", new_request).json(), second.json())
        self.assertEqual(self.request("PUT", old_request).status_code, 409)

    def test_all_sixteen_individual_toggles_validate_and_roundtrip_with_redo(self):
        saved = self.v18_state()
        for key in ADJUSTMENTS:
            before = copy.deepcopy(saved["currentRecipe"])
            after = copy.deepcopy(before)
            after["adjustmentEnabled"][key] = False
            saved["history"].append({"kind": f"{key}Toggle", "before": before, "after": after})
            saved["currentRecipe"] = after
            saved["historyCursor"] += 1
        self.assertEqual(validate_snapshot(saved, ASSET_ID), saved)
        saved["historyCursor"] = 8
        saved["currentRecipe"] = copy.deepcopy(saved["history"][7]["after"])
        response = self.request("PUT", payload(saved))
        self.assertEqual(response.status_code, 200)
        self.assertEqual(self.request("GET").json()["state"], saved)

    def test_legacy_independent_color_history_and_false_flags_roundtrip_unchanged(self):
        saved = self.v18_state()
        before = copy.deepcopy(saved["history"][0]["before"])
        before["adjustments"].update(temperature=25, vibrance=30, exposure=1)
        for key in ("exposure", "tint", "shadowsTemperature"):
            before["adjustmentEnabled"][key] = False
        toggled = copy.deepcopy(before)
        toggled["colorEnabled"] = False
        reset = copy.deepcopy(toggled)
        reset["adjustments"]["vibrance"] = 0
        saved.update(currentRecipe=reset, historyCursor=2, history=[
            {"kind": "colorToggle", "before": before, "after": toggled},
            {"kind": "colorReset", "before": toggled, "after": reset},
        ])
        self.assertEqual(self.request("PUT", payload(saved)).status_code, 200)
        with self.database() as db:
            original = db.execute("SELECT * FROM asset_edit_states").fetchone()
        self.assertEqual(self.request("GET").json()["state"], saved)
        with self.database() as db:
            self.assertEqual(db.execute("SELECT * FROM asset_edit_states").fetchone(), original)

    def test_integrated_color_toggle_and_reset_validate_as_single_operations(self):
        saved = self.v18_state()
        saved["history"] = []
        saved["historyCursor"] = 0
        current = saved["currentRecipe"] = copy.deepcopy(self.v18_state()["history"][0]["before"])
        current["adjustments"].update(temperature=25, tint=-15, vibrance=30, saturation=-20)

        disabled = copy.deepcopy(current)
        disabled["whiteBalanceEnabled"] = disabled["colorEnabled"] = False
        saved["history"].append({"kind": "colorToggle", "before": current, "after": disabled})

        reset = copy.deepcopy(disabled)
        for key in ("temperature", "tint", "vibrance", "saturation"):
            reset["adjustments"][key] = 0
        saved["history"].append({"kind": "colorReset", "before": disabled, "after": reset})
        saved["currentRecipe"] = reset
        saved["historyCursor"] = 2

        self.assertEqual(validate_snapshot(saved, ASSET_ID), saved)
        response = self.request("PUT", payload(saved))
        self.assertEqual(response.status_code, 200)
        self.assertEqual(self.request("GET").json()["state"], saved)

        invalid = copy.deepcopy(saved)
        invalid["history"][0]["after"]["colorEnabled"] = True
        self.assertEqual(self.request("PUT", payload(invalid, revision=1)).status_code, 422)

    def test_v18_strict_flag_validation_and_history_semantics_do_not_overwrite_saved_v17(self):
        original = self.request("PUT", payload()).json()
        invalid_states = []
        for flags in ({}, {key: True for key in ADJUSTMENTS} | {"extra": True},
                      {key: True for key in ADJUSTMENTS} | {"tint": 1}):
            invalid = self.v18_state()
            invalid["currentRecipe"]["adjustmentEnabled"] = flags
            invalid_states.append(invalid)
        invalid = self.v18_state(); del invalid["currentRecipe"]["adjustmentEnabled"]
        invalid_states.append(invalid)
        invalid = self.v18_state(); invalid["history"][0]["before"] = recipe()
        invalid_states.append(invalid)
        invalid = self.v18_state(); invalid["recipeVersion"] = 17
        invalid_states.append(invalid)
        invalid = self.v18_state()
        invalid["currentRecipe"]["adjustmentEnabled"]["tint"] = False
        invalid["history"][0]["after"]["adjustmentEnabled"]["tint"] = False
        invalid_states.append(invalid)
        invalid = self.v18_state()
        before = copy.deepcopy(invalid["currentRecipe"])
        after = copy.deepcopy(before)
        after["adjustmentEnabled"]["tint"] = False
        after["adjustmentEnabled"]["exposure"] = False
        invalid["history"].append({"kind": "tintToggle", "before": before, "after": after})
        invalid["historyCursor"] += 1
        invalid["currentRecipe"] = after
        invalid_states.append(invalid)
        for invalid in invalid_states:
            with self.subTest(invalid=invalid):
                self.assertEqual(self.request("PUT", payload(invalid, revision=1)).status_code, 422)
                self.assertEqual(self.request("GET").json(), original)

    def test_v18_paste_and_reset_preserve_individual_flags(self):
        saved = self.v18_state()
        for item in [saved["currentRecipe"], saved["history"][0]["before"], saved["history"][0]["after"]]:
            item["adjustmentEnabled"]["tint"] = False
        before = copy.deepcopy(saved["currentRecipe"])
        after = copy.deepcopy(before); after["adjustments"]["tint"] = 25
        saved["history"].append({"kind": "paste", "before": before, "after": after,
                                 "metadata": {"sourceAssetId": "source", "sourceFilename": "source.jpg", "adjustmentIds": ["tint"]}})
        reset = copy.deepcopy(after); reset["adjustments"]["tint"] = 0
        saved["history"].append({"kind": "tintReset", "before": after, "after": reset})
        saved["currentRecipe"] = reset; saved["historyCursor"] = 3
        self.assertEqual(self.request("PUT", payload(saved)).status_code, 200)
        self.assertFalse(self.request("GET").json()["state"]["currentRecipe"]["adjustmentEnabled"]["tint"])


    def test_grading_range_resets_v18_roundtrip_and_redo(self):
        revision = 0
        for scope in ("shadows", "midtones", "highlights"):
            with self.subTest(scope=scope):
                saved = self.v18_state()
                for item in [saved["currentRecipe"], saved["history"][0]["before"], saved["history"][0]["after"]]:
                    for name in ("shadows", "midtones", "highlights"):
                        item["adjustments"][f"{name}Temperature"] = 20
                        item["adjustments"][f"{name}Tint"] = -15
                    item["colorGradingEnabled"] = False
                    item[f"grading{scope.title()}Enabled"] = False
                    item["adjustmentEnabled"][f"{scope}Tint"] = False
                before = copy.deepcopy(saved["currentRecipe"])
                after = copy.deepcopy(before)
                for suffix in ("Temperature", "Tint"):
                    after["adjustments"][f"{scope}{suffix}"] = 0
                saved["history"].append({"kind": f"grading{scope.title()}Reset", "before": before, "after": after})
                saved["currentRecipe"] = after
                saved["historyCursor"] = 2
                response = self.request("PUT", payload(saved, revision=revision))
                self.assertEqual(response.status_code, 200)
                revision += 1
                self.assertEqual(self.request("GET").json()["state"], saved)
                saved["historyCursor"] = 1
                saved["currentRecipe"] = before
                self.assertEqual(self.request("PUT", payload(saved, revision=revision)).status_code, 200)
                revision += 1
                self.assertEqual(self.request("GET").json()["state"], saved)

    def test_grading_range_reset_rejects_unrelated_values_or_flag_changes(self):
        original = self.request("PUT", payload()).json()
        for field in ("other", "range", "individual"):
            saved = self.v18_state()
            before = copy.deepcopy(saved["currentRecipe"])
            after = copy.deepcopy(before)
            if field == "other":
                after["adjustments"]["midtonesTint"] = 10
            elif field == "range":
                after["gradingShadowsEnabled"] = False
            else:
                after["adjustmentEnabled"]["shadowsTint"] = False
            saved["history"].append({"kind": "gradingShadowsReset", "before": before, "after": after})
            saved["currentRecipe"] = after
            saved["historyCursor"] = 2
            self.assertEqual(self.request("PUT", payload(saved, revision=1)).status_code, 422)
            self.assertEqual(self.request("GET").json(), original)

if __name__ == "__main__":
    unittest.main()


def test_old_tab_cannot_create_or_replace_edits_in_another_profile(tmp_path):
    import storage
    import edit_store

    async def exercise():
        header = "X-GenzoRoom-Edit-Scope"
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as client:
            for revision in (0, 1):
                for change_url in (False, True):
                    user = str(uuid4())
                    root = tmp_path / str(uuid4())
                    url = "http://one.invalid"
                    storage.configure_profile(root, url, user)
                    storage.DB_PATH.parent.mkdir(parents=True)
                    if revision:
                        edit_store.put_edit_state(ASSET_ID, 0, uuid4(), state())
                    scope = (await client.get(PATH)).headers[header]
                    pending = payload(revision=revision)
                    storage.configure_profile(root, "http://two.invalid" if change_url else url,
                                              user if change_url else str(uuid4()))
                    storage.DB_PATH.parent.mkdir(parents=True)
                    if revision:
                        edit_store.put_edit_state(ASSET_ID, 0, uuid4(), state())
                    before = (await client.get(PATH)).json()
                    for headers in ({}, {header: scope}):
                        denied = await client.put(PATH, json=pending, headers=headers)
                        assert denied.status_code == 409 and denied.json()["detail"]["code"] == "profile_changed"
                    assert (await client.get(PATH)).json() == before
                    assert edit_store.list_export_queue() == []
                    storage.configure_profile(root, url, user)
                    for _ in range(2):
                        saved = await client.put(PATH, json=pending, headers={header: scope})
                        assert saved.status_code == 200 and saved.json()["revision"] == revision + 1

    asyncio.run(exercise())
