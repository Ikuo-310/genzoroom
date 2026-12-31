import asyncio
import base64
import copy
import hashlib
import io
import json
from pathlib import Path
import threading

from PIL import Image
import pytest

import lightcraft_raw as module
from lightcraft_raw import (DevelopSnapshot, LightCraftRawSession, PreviewFrame, RawTimeouts,
                            SUPERSEDED, _settings_json, _validate_png)
from lightcraft_mcp import LightCraftError, MCPTransportError, MAX_PREVIEW_LINE_BYTES
from lightcraft_runtime import LightCraftManager
from lightcraft_artifact import MANAGED
from tests.test_lightcraft_mcp import reply, until
from tests.test_lightcraft_runtime import FakeProcess, FAST, assert_reaped


DEFAULT = {"version": 1, "process": 2, "wb": {"mode": "custom", "temp": 6500., "tint": 0., "scale": "kelvin"},
           "point_colors": [],
           "crop": {"geometry": {"rect": {"x0": 0., "y0": 0., "x1": 1., "y1": 1.}, "angle": 0.},
                    "aspect": None, "flip_h": False, "flip_v": False}, "orientation": "Normal",
           "disabled_sections": [],
           "light": {key: 0. for key in ("exposure", "contrast", "highlights", "shadows", "whites", "blacks")},
           "grading": {**{band: {"hue": 0., "sat": 0., "lum": 0.} for band in ("shadows", "midtones", "highlights", "global")}, "blending": 50., "balance": 0.},
           "color": {"vibrance": 0., "saturation": 0.}, "geometry": {"scale": 100.},
           "calibration": {field: 0. for field in ("shadows_tint", "red_hue", "red_sat",
               "green_hue", "green_sat", "blue_hue", "blue_sat")},
           "mixer": {color: {field: 0. for field in ("hue", "sat", "lum")}
                     for color in ("red", "orange", "yellow", "green", "aqua", "blue", "purple", "magenta")},
           "effects": {"texture": 0., "clarity": 0., "dehaze": 0.},
           "vignette": {"amount": 0., "midpoint": 50., "feather": 50., "roundness": 0., "highlights": 0., "style": "highlightPriority"},
           "grain": {"amount": 0., "size": 25., "roughness": 50., "seed": 0},
           "detail": {"sharpen_amount": 40., "sharpen_radius": 1., "sharpen_detail": 25., "sharpen_masking": 0.,
                      "nr_luminance": 0., "nr_detail": 50., "nr_contrast": 0., "nr_color": 25.,
                      "nr_color_detail": 50., "nr_color_smoothness": 50.},
           "optics": {"remove_ca": False, "lens_profile": False, "profile_distortion": 100., "profile_vignetting": 100.,
                      "defringe_purple_amount": 0., "defringe_purple_hue_lo": 30., "defringe_purple_hue_hi": 70.,
                      "defringe_green_amount": 0., "defringe_green_hue_lo": 40., "defringe_green_hue_hi": 60.,
                      "distortion": 0., "vignetting": 0., "vignetting_midpoint": 50., "ca_red": 0., "ca_blue": 0.},
           "enhance": {"denoise": 0., "raw_details": False, "super_resolution": False},
           "curve": {"highlights": 0., "lights": 0., "darks": 0., "shadows": 0.,
                     "split_shadows": 25., "split_mid": 50., "split_highlights": 75.,
                     "master": [{"x": 0., "y": 0.}, {"x": 1., "y": 1.}],
                     "red": [], "green": [], "blue": [], "refine_saturation": 100.}}
QUICK = RawTimeouts(admission=.5, command=1, import_raw=2, preview=1, validation=1, ready=1)
NATIVE_DETAIL_CONTROLS = {
    'sharpenAmount': ('sharpen_amount', 0), 'sharpenRadius': ('sharpen_radius', 1),
    'sharpenDetail': ('sharpen_detail', 25), 'sharpenMasking': ('sharpen_masking', 0),
    'nrLuminance': ('nr_luminance', 0), 'nrDetail': ('nr_detail', 50), 'nrColor': ('nr_color', 0),
    'nrColorDetail': ('nr_color_detail', 50), 'nrColorSmoothness': ('nr_color_smoothness', 50),
}
NATIVE_OPTICS_CONTROLS = {
    'profileDistortion': 'profile_distortion', 'profileVignetting': 'profile_vignetting',
    'vignettingMidpoint': 'vignetting_midpoint', 'defringePurple': 'defringe_purple_amount',
    'defringePurpleHueLo': 'defringe_purple_hue_lo', 'defringePurpleHueHi': 'defringe_purple_hue_hi',
    'defringeGreen': 'defringe_green_amount', 'defringeGreenHueLo': 'defringe_green_hue_lo',
    'defringeGreenHueHi': 'defringe_green_hue_hi', 'caRed': 'ca_red', 'caBlue': 'ca_blue',
}


def png(w=16, h=12):
    buffer = io.BytesIO()
    Image.new("RGBA", (w, h), (30, 50, 80, 255)).save(buffer, "PNG")
    return buffer.getvalue()


def point_color(hue_shift=0.):
    return {"lum": .4, "chroma": .15, "hue": 42., "hue_shift": hue_shift, "sat_shift": 0.,
            "lum_shift": 0., "variance": 0., "range": 50., "hue_range": 50., "sat_range": 50., "lum_range": 50.}


def test_point_color_pick_and_delete_use_native_command_and_readback(tmp_path):
    async def run():
        raw, _, children, files = await create(tmp_path)
        try:
            handle, baseline = await raw.open_raw("pixel", files[0])
            child = children[0]
            picked = await raw._pick_point_color(handle, .25, .75, baseline.revision)
            assert picked.settings["point_colors"] == [
                {**point_color(), "lum": .51, "chroma": .12, "hue": 23.}]
            assert child.commands.count(("pointColor.pick", {"x": .25, "y": .75})) == 1
            duplicate = await raw._pick_point_color(handle, .25, .75, picked.revision)
            assert duplicate.settings["point_colors"] == picked.settings["point_colors"] * 2
            assert child.commands.count(("pointColor.pick", {"x": .25, "y": .75})) == 2
            revision = duplicate.revision

            child.photos[1]["settings"]["point_colors"] = [point_color(), point_color(), point_color()]
            current = await raw.get_settings(handle)
            # Native arrays have no stable IDs; deletion follows current ordered indexes.
            removed = await raw._delete_point_color(handle, 1, current.revision)
            assert removed.settings["point_colors"] == [point_color(), point_color()]
            assert child.commands.count(("pointColor.delete", {"index": 1})) == 1
            assert removed.revision > revision
        finally:
            await raw.close()
    asyncio.run(run())


@pytest.mark.parametrize("fault,code", [
    ("bad_reply_index", "raw_point_color_pick_mismatch"),
    ("readback_count", "raw_point_color_pick_mismatch"),
    ("existing_changed", "raw_point_color_pick_mismatch"),
])
def test_point_color_pick_readback_failures_desynchronize_without_retry(tmp_path, fault, code):
    async def run():
        raw, _, children, files = await create(tmp_path)
        try:
            handle, baseline = await raw.open_raw("pixel", files[0])
            child = children[0]
            child.photos[1]["settings"]["point_colors"] = [point_color()]
            child.point_pick_fault = fault
            with pytest.raises(LightCraftError, match=code):
                await raw._pick_point_color(handle, .2, .3, baseline.revision)
            assert sum(command == "pointColor.pick" for command, _ in child.commands) == 1
            assert raw._photos["pixel"].sync == "desynchronized"
        finally:
            await raw.close()
    asyncio.run(run())


@pytest.mark.parametrize("fault", ["native_error", "unknown_after_mutation", "readback_failure"])
def test_point_color_pick_error_is_not_retried(tmp_path, fault):
    async def run():
        raw, _, children, files = await create(tmp_path)
        try:
            handle, baseline = await raw.open_raw("pixel", files[0])
            child = children[0]
            if fault == "native_error":
                child.fail_commands.add("pointColor.pick")
            elif fault == "unknown_after_mutation":
                child.point_pick_fault = fault
            else:
                child.fail_get_after_point_mutation = True
            with pytest.raises((LightCraftError, MCPTransportError)):
                await raw._pick_point_color(handle, .2, .3, baseline.revision)
            assert sum(command == "pointColor.pick" for command, _ in child.commands) == 1
            if fault != "native_error":
                assert raw._photos["pixel"].sync == "desynchronized" or raw.status().state == "lost"
        finally:
            await raw.close()
    asyncio.run(run())


@pytest.mark.parametrize("index", [0, 1, 3, -1])
def test_point_color_delete_preserves_remaining_order_and_rejects_bad_index(tmp_path, index):
    async def run():
        raw, _, children, files = await create(tmp_path)
        try:
            handle, baseline = await raw.open_raw("pixel", files[0])
            child = children[0]
            source = [point_color(n) for n in (1., 2., 3.)]
            child.photos[1]["settings"]["point_colors"] = copy.deepcopy(source)
            current = await raw.get_settings(handle)
            if index == 3 or index == -1:
                with pytest.raises(LightCraftError, match="raw_invalid_point_color_index"):
                    await raw._delete_point_color(handle, index, current.revision)
                assert not any(command == "pointColor.delete" for command, _ in child.commands)
                return
            deleted = await raw._delete_point_color(handle, index, current.revision)
            assert deleted.settings["point_colors"] == source[:index] + source[index + 1:]
            assert sum(command == "pointColor.delete" for command, _ in child.commands) == 1
        finally:
            await raw.close()
    asyncio.run(run())


def test_point_color_rejects_capacity_revision_and_interaction_owners(tmp_path):
    async def run():
        raw, _, children, files = await create(tmp_path, adaptive=True)
        try:
            handle, baseline = await raw.open_raw("pixel", files[0])
            child = children[0]
            child.photos[1]["settings"]["point_colors"] = [point_color() for _ in range(8)]
            full = await raw.get_settings(handle)
            with pytest.raises(LightCraftError, match="raw_point_color_limit"):
                await raw._pick_point_color(handle, .5, .5, full.revision)
            assert not any(command == "pointColor.pick" for command, _ in child.commands)
            child.photos[1]["settings"]["point_colors"] = []
            current = await raw.get_settings(handle)
            with pytest.raises(LightCraftError, match="raw_revision_conflict"):
                await raw._pick_point_color(handle, .5, .5, current.revision + 1)

            curve_id = await raw.begin_curve_interaction(handle, "master", current.revision)
            with pytest.raises(LightCraftError, match="raw_curve_interaction_pending"):
                await raw._pick_point_color(handle, .5, .5, current.revision)
            await raw.cancel_curve_interaction(handle, curve_id, current.revision)

            mixer_id = await raw.begin_mixer_interaction(handle, "hue", .2, .3, current.revision)
            with pytest.raises(LightCraftError, match="raw_mixer_interaction_pending"):
                await raw._delete_point_color(handle, 0, current.revision)
            await raw.cancel_mixer_interaction(handle, mixer_id, current.revision)
            with pytest.raises(LightCraftError, match="raw_invalid_point_color_coordinates"):
                await raw._pick_point_color(handle, 2, .5, current.revision)
            assert not any(command.startswith("pointColor.") for command, _ in child.commands)

            raw._lost = True
            with pytest.raises(LightCraftError, match="raw_session_lost"):
                await raw._pick_point_color(handle, .5, .5, current.revision)
            raw._lost = False
            raw._desynchronized = True
            with pytest.raises(LightCraftError, match="raw_session_desynchronized"):
                await raw._pick_point_color(handle, .5, .5, current.revision)
            assert not any(command.startswith("pointColor.") for command, _ in child.commands)
        finally:
            await raw.close()
    asyncio.run(run())


def test_point_color_delete_rejects_empty_array_without_native_mutation(tmp_path):
    async def run():
        raw, _, children, files = await create(tmp_path)
        try:
            handle, baseline = await raw.open_raw("pixel", files[0])
            with pytest.raises(LightCraftError, match="raw_invalid_point_color_index"):
                await raw._delete_point_color(handle, 0, baseline.revision)
            assert not any(command == "pointColor.delete" for command, _ in children[0].commands)
        finally:
            await raw.close()
    asyncio.run(run())


@pytest.mark.parametrize("fault", ["native_error", "unknown_after_mutation", "readback_mismatch"])
def test_point_color_delete_failure_is_not_retried(tmp_path, fault):
    async def run():
        raw, _, children, files = await create(tmp_path)
        try:
            handle, _ = await raw.open_raw("pixel", files[0])
            child = children[0]
            child.photos[1]["settings"]["point_colors"] = [point_color(), point_color(2.)]
            current = await raw.get_settings(handle)
            if fault == "native_error":
                child.fail_commands.add("pointColor.delete")
            else:
                child.point_delete_fault = fault
            with pytest.raises((LightCraftError, MCPTransportError)):
                await raw._delete_point_color(handle, 0, current.revision)
            assert sum(command == "pointColor.delete" for command, _ in child.commands) == 1
            if fault != "native_error":
                assert raw._photos["pixel"].sync == "desynchronized" or raw.status().state == "lost"
        finally:
            await raw.close()
    asyncio.run(run())


@pytest.mark.parametrize("field,index,value", [
    ("hueShift", 0, -12.5), ("satShift", 0, 12.5), ("lumShift", 0, 3.25), ("variance", 0, -8.75),
    ("range", 1, 62.5), ("hueRange", 1, 37.25), ("satRange", 1, 81.5), ("lumRange", 1, 24.75),
])
def test_point_color_indexed_control_set_preserves_other_values(tmp_path, field, index, value):
    async def run():
        raw, _, children, files = await create(tmp_path)
        try:
            handle, _ = await raw.open_raw("pixel", files[0])
            child = children[0]
            child.photos[1]["settings"]["point_colors"] = [point_color(), point_color(3.)]
            before = await raw.get_settings(handle)
            result = await raw._set_point_color_control(handle, f"pointColor.{index}.{field}", value, before.revision)
            native_field = {"hueShift": "hue_shift", "satShift": "sat_shift", "lumShift": "lum_shift",
                            "variance": "variance", "range": "range", "hueRange": "hue_range",
                            "satRange": "sat_range", "lumRange": "lum_range"}[field]
            expected = copy.deepcopy(before.settings)
            expected["point_colors"][index][native_field] = value
            assert result.settings == expected
            assert child.commands.count(("develop.set", {"control": f"pointColor.{index}.{field}", "value": value})) == 1
        finally:
            await raw.close()
    asyncio.run(run())


def test_point_color_indexed_set_normalizes_legacy_wb_scale_on_readback(tmp_path):
    async def run():
        raw, _, children, files = await create(tmp_path)
        try:
            handle, _ = await raw.open_raw("pixel", files[0])
            child = children[0]
            child.photos[1]["settings"]["wb"]["scale"] = "legacy"
            child.photos[1]["settings"]["point_colors"] = [point_color()]
            before = await raw.get_settings(handle)
            child.omit_legacy_wb_scale = True

            result = await raw._set_point_color_control(
                handle, "pointColor.0.hueShift", 15.5, before.revision)

            assert result.settings["wb"]["scale"] == "legacy"
            assert result.settings["point_colors"][0]["hue_shift"] == 15.5
            assert child.commands.count(("develop.set", {
                "control": "pointColor.0.hueShift", "value": 15.5,
            })) == 1
        finally:
            await raw.close()
    asyncio.run(run())


@pytest.mark.parametrize("field,index", [(field, 1 if field.endswith("Range") or field == "range" else 0)
                                           for field in ("hueShift", "satShift", "lumShift", "variance", "range",
                                                         "hueRange", "satRange", "lumRange")])
def test_point_color_indexed_control_reset_uses_native_default(tmp_path, field, index):
    async def run():
        raw, _, children, files = await create(tmp_path)
        try:
            handle, _ = await raw.open_raw("pixel", files[0])
            child = children[0]
            colors = [point_color(10.), point_color(20.)]
            colors[index][{"hueShift": "hue_shift", "satShift": "sat_shift", "lumShift": "lum_shift",
                           "variance": "variance", "range": "range", "hueRange": "hue_range",
                           "satRange": "sat_range", "lumRange": "lum_range"}[field]] = 70. if field.endswith("Range") or field == "range" else 15.5
            child.photos[1]["settings"]["point_colors"] = copy.deepcopy(colors)
            before = await raw.get_settings(handle)
            result = await raw._reset_point_color_control(handle, f"pointColor.{index}.{field}", before.revision)
            from raw_controls import POINT_COLOR_FIELDS
            expected = copy.deepcopy(before.settings)
            expected["point_colors"][index][POINT_COLOR_FIELDS[field][0]] = POINT_COLOR_FIELDS[field][3]
            assert result.settings == expected
            assert child.commands.count(("develop.resetControl", {"control": f"pointColor.{index}.{field}"})) == 1
        finally:
            await raw.close()
    asyncio.run(run())


def test_point_color_indexed_reset_normalizes_legacy_wb_scale_on_readback(tmp_path):
    async def run():
        raw, _, children, files = await create(tmp_path)
        try:
            handle, _ = await raw.open_raw("pixel", files[0])
            child = children[0]
            child.photos[1]["settings"]["wb"]["scale"] = "legacy"
            colors = [point_color()]
            colors[0]["hue_shift"] = 15.5
            child.photos[1]["settings"]["point_colors"] = colors
            before = await raw.get_settings(handle)
            child.omit_legacy_wb_scale = True

            result = await raw._reset_point_color_control(
                handle, "pointColor.0.hueShift", before.revision)

            assert result.settings["wb"]["scale"] == "legacy"
            assert result.settings["point_colors"][0]["hue_shift"] == 0
            assert child.commands.count(("develop.resetControl", {
                "control": "pointColor.0.hueShift",
            })) == 1
        finally:
            await raw.close()
    asyncio.run(run())


def test_point_color_indexed_set_and_reset_noops_do_not_send_native_commands(tmp_path):
    async def run():
        raw, _, children, files = await create(tmp_path)
        try:
            handle, _ = await raw.open_raw("pixel", files[0])
            child = children[0]
            child.photos[1]["settings"]["point_colors"] = [point_color()]
            before = await raw.get_settings(handle)
            unchanged = await raw._set_point_color_control(handle, "pointColor.0.hueShift", 0., before.revision)
            reset = await raw._reset_point_color_control(handle, "pointColor.0.hueShift", unchanged.revision)
            assert unchanged.revision == reset.revision == before.revision
            assert not any(command in ("develop.set", "develop.resetControl") and
                           params.get("control", "").startswith("pointColor.") for command, params in child.commands)
        finally:
            await raw.close()
    asyncio.run(run())


@pytest.mark.parametrize("control,value", [
    ("pointColor.1.hueShift", 1.), ("pointColor.0.unknown", 1.), ("pointColor.0.hueShift", 100.1),
    ("pointColor.0.range", -0.1), ("pointColor.0.range", float("nan")),
    ("pointColor.0.range", float("inf")),
])
def test_point_color_indexed_set_rejects_invalid_input_before_mutation(tmp_path, control, value):
    async def run():
        raw, _, children, files = await create(tmp_path)
        try:
            handle, _ = await raw.open_raw("pixel", files[0])
            children[0].photos[1]["settings"]["point_colors"] = [point_color()]
            before = await raw.get_settings(handle)
            with pytest.raises(LightCraftError):
                await raw._set_point_color_control(handle, control, value, before.revision)
            assert not any(command == "develop.set" and params.get("control", "").startswith("pointColor.")
                           for command, params in children[0].commands)
        finally:
            await raw.close()
    asyncio.run(run())


def test_point_color_set_detects_native_success_without_readback_change(tmp_path):
    async def run():
        raw, _, children, files = await create(tmp_path)
        try:
            handle, _ = await raw.open_raw("pixel", files[0])
            child = children[0]
            child.photos[1]["settings"]["point_colors"] = [point_color()]
            child.point_control_noop = True
            before = await raw.get_settings(handle)
            with pytest.raises(LightCraftError, match="raw_point_color_control_mismatch"):
                await raw._set_point_color_control(handle, "pointColor.0.hueShift", 15.5, before.revision)
            assert sum(command == "develop.set" and params.get("control") == "pointColor.0.hueShift"
                       for command, params in child.commands) == 1
            assert raw._photos["pixel"].sync == "desynchronized"
        finally:
            await raw.close()
    asyncio.run(run())


def test_point_color_set_rejects_unexpected_other_setting_change(tmp_path):
    async def run():
        raw, _, children, files = await create(tmp_path)
        try:
            handle, _ = await raw.open_raw("pixel", files[0])
            child = children[0]
            child.photos[1]["settings"]["point_colors"] = [point_color()]
            child.point_control_fault = "other_setting_changed"
            before = await raw.get_settings(handle)
            with pytest.raises(LightCraftError, match="raw_point_color_control_mismatch"):
                await raw._set_point_color_control(handle, "pointColor.0.hueShift", 15.5, before.revision)
            assert child.photos[1]["settings"]["point_colors"][0]["hue_shift"] == 15.5
            assert raw._photos["pixel"].sync == "desynchronized"
        finally:
            await raw.close()
    asyncio.run(run())


def test_point_color_reset_detects_native_success_without_readback_change(tmp_path):
    async def run():
        raw, _, children, files = await create(tmp_path)
        try:
            handle, _ = await raw.open_raw("pixel", files[0])
            child = children[0]
            colors = [point_color()]
            colors[0]["hue_shift"] = 15.5
            child.photos[1]["settings"]["point_colors"] = colors
            child.point_reset_noop = True
            before = await raw.get_settings(handle)
            with pytest.raises(LightCraftError, match="raw_point_color_reset_mismatch"):
                await raw._reset_point_color_control(handle, "pointColor.0.hueShift", before.revision)
            assert sum(command == "develop.resetControl" for command, _ in child.commands) == 1
            assert raw._photos["pixel"].sync == "desynchronized"
        finally:
            await raw.close()
    asyncio.run(run())


def test_point_color_reset_rejects_invalid_index_and_field_before_native_mutation(tmp_path):
    async def run():
        raw, _, children, files = await create(tmp_path)
        try:
            handle, _ = await raw.open_raw("pixel", files[0])
            children[0].photos[1]["settings"]["point_colors"] = [point_color()]
            before = await raw.get_settings(handle)
            for control in ("pointColor.1.range", "pointColor.0.unknown"):
                with pytest.raises(LightCraftError):
                    await raw._reset_point_color_control(handle, control, before.revision)
            assert not any(command == "develop.resetControl" for command, _ in children[0].commands)
        finally:
            await raw.close()
    asyncio.run(run())


def test_point_color_array_reset_preserves_other_settings_and_noops_when_empty(tmp_path):
    async def run():
        raw, _, children, files = await create(tmp_path)
        try:
            handle, _ = await raw.open_raw("pixel", files[0])
            child = children[0]
            child.photos[1]["settings"]["point_colors"] = [point_color(), point_color(12.)]
            child.photos[1]["settings"]["light"]["exposure"] = 1.25
            before = await raw.get_settings(handle)
            reset = await raw._reset_point_colors(handle, before.revision)
            expected = copy.deepcopy(before.settings)
            expected["point_colors"] = []
            assert reset.settings == expected
            assert child.commands.count(("develop.merge", {"settings": {"point_colors": []}})) == 1
            unchanged = await raw._reset_point_colors(handle, reset.revision)
            assert unchanged.revision == reset.revision
            assert child.commands.count(("develop.merge", {"settings": {"point_colors": []}})) == 1
        finally:
            await raw.close()
    asyncio.run(run())


def test_point_color_array_reset_normalizes_legacy_wb_scale_on_readback(tmp_path):
    async def run():
        raw, _, children, files = await create(tmp_path)
        try:
            handle, _ = await raw.open_raw("pixel", files[0])
            child = children[0]
            child.photos[1]["settings"]["wb"]["scale"] = "legacy"
            child.photos[1]["settings"]["point_colors"] = [point_color(), point_color(12.)]
            before = await raw.get_settings(handle)
            child.omit_legacy_wb_scale = True

            result = await raw._reset_point_colors(handle, before.revision)

            assert result.settings["wb"]["scale"] == "legacy"
            assert result.settings["point_colors"] == []
            assert child.commands.count(("develop.merge", {"settings": {"point_colors": []}})) == 1
        finally:
            await raw.close()
    asyncio.run(run())


def test_point_color_array_reset_succeeds_with_kelvin_wb(tmp_path):
    async def run():
        raw, _, children, files = await create(tmp_path)
        try:
            handle, _ = await raw.open_raw("pixel", files[0])
            child = children[0]
            child.photos[1]["settings"]["wb"].update(scale="kelvin", mode="custom", temp=5200., tint=8.)
            child.photos[1]["settings"]["point_colors"] = [point_color()]
            before = await raw.get_settings(handle)

            result = await raw._reset_point_colors(handle, before.revision)

            assert result.settings["wb"] == before.settings["wb"]
            assert result.settings["point_colors"] == []
            assert child.commands.count(("develop.merge", {"settings": {"point_colors": []}})) == 1
        finally:
            await raw.close()
    asyncio.run(run())


def test_point_color_array_reset_detects_noop_native_success(tmp_path):
    async def run():
        raw, _, children, files = await create(tmp_path)
        try:
            handle, _ = await raw.open_raw("pixel", files[0])
            child = children[0]
            child.photos[1]["settings"]["point_colors"] = [point_color()]
            child.point_all_reset_noop = True
            before = await raw.get_settings(handle)
            with pytest.raises(LightCraftError, match="raw_point_color_reset_mismatch"):
                await raw._reset_point_colors(handle, before.revision)
            assert child.commands.count(("develop.merge", {"settings": {"point_colors": []}})) == 1
            assert raw._photos["pixel"].sync == "desynchronized"
        finally:
            await raw.close()
    asyncio.run(run())


def test_point_color_array_reset_rejects_unexpected_other_setting_change(tmp_path):
    async def run():
        raw, _, children, files = await create(tmp_path)
        try:
            handle, _ = await raw.open_raw("pixel", files[0])
            child = children[0]
            child.photos[1]["settings"]["point_colors"] = [point_color()]
            before = await raw.get_settings(handle)
            child.mismatch = True
            with pytest.raises(LightCraftError, match="raw_point_color_reset_mismatch"):
                await raw._reset_point_colors(handle, before.revision)
            assert child.photos[1]["settings"]["point_colors"] == []
            assert raw._photos["pixel"].sync == "desynchronized"
        finally:
            await raw.close()
    asyncio.run(run())


@pytest.mark.parametrize("operation,command", [
    ("set", "develop.set"), ("reset", "develop.resetControl"), ("all", "develop.merge")
])
@pytest.mark.parametrize("fault", ["native_error", "unknown_after_mutation", "readback_failure"])
def test_point_color_operations_fail_without_retry_and_enter_recovery(tmp_path, operation, command, fault):
    async def run():
        raw, _, children, files = await create(tmp_path)
        try:
            handle, _ = await raw.open_raw("pixel", files[0])
            child = children[0]
            child.photos[1]["settings"]["point_colors"] = [point_color()]
            child.photos[1]["settings"]["point_colors"][0]["hue_shift"] = 15.5
            if operation == "set":
                method = lambda revision: raw._set_point_color_control(
                    handle, "pointColor.0.hueShift", 16.5, revision)
            elif operation == "reset":
                method = lambda revision: raw._reset_point_color_control(
                    handle, "pointColor.0.hueShift", revision)
            else:
                method = lambda revision: raw._reset_point_colors(handle, revision)
            before = await raw.get_settings(handle)
            if fault == "native_error":
                child.fail_commands.add(command)
            elif fault == "unknown_after_mutation":
                child.point_control_fault = "unknown_after_mutation"
            else:
                child.fail_get_after_point_mutation = True
            with pytest.raises((LightCraftError, MCPTransportError)):
                await method(before.revision)
            assert any(native_command == command and (
                params.get("control") == "pointColor.0.hueShift" if operation != "all"
                else params.get("settings") == {"point_colors": []})
                for native_command, params in child.commands)
            assert raw._photos["pixel"].sync == "desynchronized" or raw.status().state == "lost"
        finally:
            await raw.close()
    asyncio.run(run())


def test_point_color_set_reset_and_array_reset_use_existing_owners(tmp_path):
    async def run():
        raw, _, children, files = await create(tmp_path, adaptive=True)
        try:
            handle, _ = await raw.open_raw("pixel", files[0])
            child = children[0]
            colors = [point_color()]
            colors[0]["hue_shift"] = 12.5
            child.photos[1]["settings"]["point_colors"] = colors
            before = await raw.get_settings(handle)
            with pytest.raises(LightCraftError, match="raw_revision_conflict"):
                await raw._set_point_color_control(handle, "pointColor.0.hueShift", 1.5, before.revision + 1)
            curve_id = await raw.begin_curve_interaction(handle, "master", before.revision)
            with pytest.raises(LightCraftError, match="raw_curve_interaction_pending"):
                await raw._set_point_color_control(handle, "pointColor.0.hueShift", 1.5, before.revision)
            await raw.cancel_curve_interaction(handle, curve_id, before.revision)
            mixer_id = await raw.begin_mixer_interaction(handle, "hue", .2, .3, before.revision)
            with pytest.raises(LightCraftError, match="raw_mixer_interaction_pending"):
                await raw._reset_point_color_control(handle, "pointColor.0.hueShift", before.revision)
            await raw.cancel_mixer_interaction(handle, mixer_id, before.revision)
            raw._lost = True
            with pytest.raises(LightCraftError, match="raw_session_lost"):
                await raw._reset_point_colors(handle, before.revision)
            raw._lost = False
            raw._desynchronized = True
            with pytest.raises(LightCraftError, match="raw_session_desynchronized"):
                await raw._set_point_color_control(handle, "pointColor.0.hueShift", 1.5, before.revision)
            assert not any(command in ("develop.set", "develop.resetControl", "develop.merge")
                           and (command != "develop.merge" or params == {"settings": {"point_colors": []}})
                           and (command != "develop.set" or params.get("control", "").startswith("pointColor."))
                           for command, params in child.commands)
        finally:
            await raw.close()
    asyncio.run(run())


def test_point_color_history_dispatch_uses_all_existing_native_helpers(tmp_path):
    async def run():
        raw, _, children, files = await create(tmp_path)
        try:
            handle, initial = await raw.open_raw("pixel", files[0])
            picked = await raw.apply_history_operation(handle, "pointColorPick", {"x": .125, "y": .75}, initial.revision)
            assert isinstance(picked, DevelopSnapshot)
            assert len(picked.settings["point_colors"]) == 1

            edited = await raw.apply_history_operation(handle, "pointColorControl",
                {"control": "pointColor.0.hueShift", "value": -12.375}, picked.revision)
            assert edited.settings["point_colors"][0]["hue_shift"] == -12.375
            reset = await raw.apply_history_operation(handle, "pointColorControlReset",
                {"control": "pointColor.0.hueShift"}, edited.revision)
            assert reset.settings["point_colors"][0]["hue_shift"] == 0.

            second = await raw.apply_history_operation(handle, "pointColorPick", {"x": .125, "y": .75}, reset.revision)
            deleted = await raw.apply_history_operation(handle, "pointColorDelete", {"index": 0}, second.revision)
            assert len(deleted.settings["point_colors"]) == 1
            assert deleted.settings["point_colors"][0] == second.settings["point_colors"][1]

            cleared = await raw.apply_history_operation(handle, "pointColorReset", {}, deleted.revision)
            assert cleared.settings["point_colors"] == []
            assert cleared.settings["light"] == initial.settings["light"]
            point_commands = [(command, params) for command, params in children[0].commands
                              if command.startswith("pointColor.") or command == "develop.set" and
                              params.get("control", "").startswith("pointColor.") or
                              command == "develop.resetControl" and params.get("control", "").startswith("pointColor.") or
                              command == "develop.merge" and params.get("settings") == {"point_colors": []}]
            assert [command for command, _ in point_commands] == ["pointColor.pick", "develop.set",
                "develop.resetControl", "pointColor.pick", "pointColor.delete", "develop.merge"]
        finally:
            await raw.close()
    asyncio.run(run())


@pytest.mark.parametrize("kind,metadata", [
    ([], {}), ("pointColorPick", {"x": .5, "y": .5, "extra": 1}),
    ("pointColorDelete", {"index": -1}), ("pointColorControl", {"control": "pointColor.0.unknown", "value": 1}),
])
def test_point_color_history_dispatch_rejects_invalid_kind_and_metadata_before_native(kind, metadata, tmp_path):
    async def run():
        raw, _, children, files = await create(tmp_path)
        try:
            handle, initial = await raw.open_raw("pixel", files[0])
            with pytest.raises(LightCraftError, match="raw_invalid_request"):
                await raw.apply_history_operation(handle, kind, metadata, initial.revision)
            assert not any(command in ("pointColor.pick", "pointColor.delete") or
                           command == "develop.set" and params.get("control", "").startswith("pointColor.") or
                           command == "develop.resetControl" and params.get("control", "").startswith("pointColor.") or
                           command == "develop.merge" and params.get("settings") == {"point_colors": []}
                           for command, params in children[0].commands)
        finally:
            await raw.close()
    asyncio.run(run())


def test_point_color_history_dispatch_rejects_curve_payload(tmp_path):
    async def run():
        raw, _, children, files = await create(tmp_path)
        try:
            handle, initial = await raw.open_raw("pixel", files[0])
            with pytest.raises(LightCraftError, match="raw_invalid_request"):
                await raw.apply_history_operation(handle, "pointColorReset", {}, initial.revision,
                                                  curve_points=[[0., 0.]])
            assert not any(command == "develop.merge" and params.get("settings") == {"point_colors": []}
                           for command, params in children[0].commands)
        finally:
            await raw.close()
    asyncio.run(run())


def test_point_color_history_dispatch_defers_snapshot_validation_to_native_helpers(tmp_path):
    async def run():
        raw, _, children, files = await create(tmp_path)
        try:
            handle, initial = await raw.open_raw("pixel", files[0])
            child = children[0]
            child.photos[1]["settings"]["point_colors"] = [point_color() for _ in range(8)]
            full = await raw.get_settings(handle)
            with pytest.raises(LightCraftError, match="raw_point_color_limit"):
                await raw.apply_history_operation(handle, "pointColorPick", {"x": .5, "y": .5}, full.revision)
            with pytest.raises(LightCraftError, match="raw_invalid_point_color_index"):
                await raw.apply_history_operation(handle, "pointColorDelete", {"index": 8}, full.revision)
            with pytest.raises(LightCraftError, match="raw_invalid_point_color_control"):
                await raw.apply_history_operation(handle, "pointColorControl",
                    {"control": "pointColor.8.hueShift", "value": 1.5}, full.revision)
            assert not any(command in ("pointColor.pick", "pointColor.delete") or
                           command == "develop.set" and params.get("control", "").startswith("pointColor.")
                           for command, params in child.commands)
            assert initial.revision <= full.revision
        finally:
            await raw.close()
    asyncio.run(run())


def test_point_color_history_dispatch_preserves_revision_and_interaction_fences(tmp_path):
    async def run():
        raw, _, children, files = await create(tmp_path, adaptive=True)
        try:
            handle, initial = await raw.open_raw("pixel", files[0])
            child = children[0]
            child.photos[1]["settings"]["point_colors"] = [point_color()]
            current = await raw.get_settings(handle)
            with pytest.raises(LightCraftError, match="raw_revision_conflict"):
                await raw.apply_history_operation(handle, "pointColorControl",
                    {"control": "pointColor.0.hueShift", "value": 1.5}, current.revision + 1)
            curve_id = await raw.begin_curve_interaction(handle, "master", current.revision)
            with pytest.raises(LightCraftError, match="raw_curve_interaction_pending"):
                await raw.apply_history_operation(handle, "pointColorReset", {}, current.revision)
            await raw.cancel_curve_interaction(handle, curve_id, current.revision)
            mixer_id = await raw.begin_mixer_interaction(handle, "hue", .2, .3, current.revision)
            with pytest.raises(LightCraftError, match="raw_mixer_interaction_pending"):
                await raw.apply_history_operation(handle, "pointColorControlReset",
                    {"control": "pointColor.0.hueShift"}, current.revision)
            await raw.cancel_mixer_interaction(handle, mixer_id, current.revision)
            assert not any(command in ("pointColor.pick", "pointColor.delete") or
                           command == "develop.set" and params.get("control", "").startswith("pointColor.") or
                           command == "develop.resetControl" and params.get("control", "").startswith("pointColor.") or
                           command == "develop.merge" and params.get("settings") == {"point_colors": []}
                           for command, params in child.commands)
            raw._lost = True
            with pytest.raises(LightCraftError, match="raw_session_lost"):
                await raw.apply_history_operation(handle, "pointColorReset", {}, current.revision)
            raw._lost = False
            raw._desynchronized = True
            with pytest.raises(LightCraftError, match="raw_session_desynchronized"):
                await raw.apply_history_operation(handle, "pointColorReset", {}, current.revision)
            assert initial.handle == handle
        finally:
            await raw.close()
    asyncio.run(run())


@pytest.mark.parametrize("fault", ["native_error", "readback_mismatch", "readback_failure"])
def test_point_color_history_dispatch_uses_existing_mutation_recovery(tmp_path, fault):
    async def run():
        raw, _, children, files = await create(tmp_path)
        try:
            handle, _ = await raw.open_raw("pixel", files[0])
            child = children[0]
            child.photos[1]["settings"]["point_colors"] = [point_color()]
            before = await raw.get_settings(handle)
            if fault == "native_error":
                child.fail_commands.add("develop.set")
            elif fault == "readback_mismatch":
                child.point_control_noop = True
            else:
                child.fail_get_after_point_mutation = True
            with pytest.raises((LightCraftError, MCPTransportError)):
                await raw.apply_history_operation(handle, "pointColorControl",
                    {"control": "pointColor.0.hueShift", "value": 12.5}, before.revision)
            assert sum(command == "develop.set" and params.get("control") == "pointColor.0.hueShift"
                       for command, params in child.commands) == 1
            assert raw._photos["pixel"].sync == "desynchronized" or raw.status().state == "lost"
        finally:
            await raw.close()
    asyncio.run(run())


_WAVEFORM_FIXTURE = bytes((index * 37 + 11 + (index // 16_384) * 53) % 256
                          for index in range(module.WAVEFORM_BYTES))
_VECTORSCOPE_FIXTURE = bytes((index * 29 + 7 + (index // 65_536) * 31) % 256
                             for index in range(module.VECTORSCOPE_BYTES))


def image_result(photo=1, data=None, w=16, h=12):
    samples = w * h
    histogram = {channel: [0] * 256 for channel in ("r", "g", "b", "luma")}
    for channel, value in zip(("r", "g", "b", "luma"), (30, 50, 80, 42)):
        histogram[channel][value] = samples
    histogram["samples"] = samples
    waveform = base64.b64encode(_WAVEFORM_FIXTURE).decode("ascii")
    vectorscope = base64.b64encode(_VECTORSCOPE_FIXTURE).decode("ascii")
    return {"isError": False, "content": [
        {"type": "image", "data": base64.b64encode(data or png(w, h)).decode(), "mimeType": "image/png"},
        {"type": "text", "text": json.dumps({"id": photo, "width": w, "height": h, "histogram": histogram})},
        {"type": "text", "text": module.WAVEFORM_PREFIX + waveform},
        {"type": "text", "text": module.VECTORSCOPE_PREFIX + vectorscope}]}


def merge(base, patch):
    for k, v in patch.items():
        if k not in base:
            # Native serde recognizes this optional field even when it was omitted in readback.
            if k == 'camera_local_tone' and v is False:
                base.pop(k, None)
            elif k in ('denoise_on', 'nr_outliers', 'camera_local_tone') and type(v) is bool:
                base[k] = v
            elif k == 'profile' and type(v) is dict:
                base[k] = {"id": "lc.color", "amount": 100.}
                merge(base[k], v)
            continue
        if isinstance(base[k], dict) and isinstance(v, dict):
            merge(base[k], v)
        else:
            if k in ('nr_outliers', 'camera_local_tone') and v is False:
                base.pop(k, None)
            else:
                base[k] = copy.deepcopy(v)


class RawProcess(FakeProcess):
    def __init__(self):
        super().__init__()
        self.stdout._limit = MAX_PREVIEW_LINE_BYTES
        self.pid = 12345
        self.photos = {}
        self.next_photo_id = 1
        self.released_photos = []
        self.eviction_on_import = False
        self.resident_results = []
        self.active = None
        self.commands = []
        self.gate = None
        self.render_started = asyncio.Event()
        self.render_count = self.inflight = self.max_inflight = 0
        self.deferred = set()
        self.kind = "raw"
        self.bad_detail_reset = False
        self.preview_only = None
        self.import_failure = self.partial_failure = False
        self.fail_get = self.mismatch = False
        self.optics_mismatch = False
        self.bad_image = False
        self.raw_tool_error = False
        self.as_shot_wb = None
        self.lens_profile_info = {"cameraMake": "Testcam", "cameraModel": "TC-1", "lensMake": "Testcam",
            "lensModel": "18-55mm", "lensId": None, "profileAvailable": True, "profileSource": "database",
            "profileName": "Testcam 18-55mm", "profileHasDistortion": True, "profileHasVignetting": False}
        self.fail_commands = set()
        self.wb_mismatch = False
        self.wb_override = {}
        self.before_supported = False
        self.before_wrong_kind = False
        self.point_color_range_supported = False
        self.adaptive_supported = False
        self.sharpen_preview_supported = False
        self.frame_supported = False
        self.simple_crop_supported = False
        self.frame_fault = None
        self.execution = None
        self.preview_arguments = []
        self.preview_error_code = None
        self.curve_reset_mismatch = False
        self.interaction = None
        self.interaction_history = []
        self.curve_updates = []
        self.point_pick_reply_index = None
        self.point_pick_fault = None
        self.point_delete_fault = None
        self.point_control_noop = False
        self.point_control_fault = None
        self.point_control_float_readback = False
        self.point_reset_noop = False
        self.point_all_reset_noop = False
        self.omit_legacy_wb_scale = False
        self.fail_get_after_point_mutation = False
        self.point_mutated = False

    def tool(self, message, value=None, error=False):
        result = {"isError": error, "content": [{"type": "text", "text": "PRIVATE C:/photo.raw API_KEY secret"}]}
        if not error:
            result["structuredContent"] = value
        reply(self.stdout, message, result)

    def respond(self, message):
        if message["method"] == "tools/list":
            def preview_tool(properties):
                return {"name": "render_preview", "_meta": {"genzoroom.histogramContract": 1,
                            "genzoroom.waveformContract": 2, "genzoroom.vectorscopeContract": 1},
                        "inputSchema": {"properties": properties}}
            if self.sharpen_preview_supported:
                return reply(self.stdout, message, {"tools": [preview_tool({
                    "before": {"type": "boolean"}, "quality": {"type": "string", "enum": ["draft", "full"]},
                    "include_frame": {"type": "boolean"},
                    "sharpen_preview": {"type": "string", "enum": ["grayscale", "detail", "mask"]}})]})
            if self.point_color_range_supported:
                range_index = {"type": "integer", "minimum": 0, "maximum": 7}
                return reply(self.stdout, message, {"tools": [
                    preview_tool({"before": {"type": "boolean"}, "point_color_range_index": range_index}),
                    {"name": "render_region_preview", "inputSchema": {"properties": {
                        "point_color_range_index": range_index}}}]})
            if self.simple_crop_supported:
                return reply(self.stdout, message, {"tools": [preview_tool(
                    {"include_frame": {"type": "boolean"}, "crop_edit": {"type": "boolean"}})]})
            if self.frame_supported:
                return reply(self.stdout, message, {"tools": [preview_tool({"include_frame": {"type": "boolean"}})]})
            if self.adaptive_supported or self.before_supported:
                return reply(self.stdout, message, {"tools": [preview_tool({
                    "before": {"type": "boolean"}, "quality": {"type": "string", "enum": ["draft", "full"]},
                    "include_frame": {"type": "boolean"}})]})
            return reply(self.stdout, message, {"tools": [preview_tool(
                {"before": {"type": "boolean"}} if self.before_supported else {})]})
        if message["method"] != "tools/call":
            return super().respond(message)
        args = message["params"]["arguments"]
        tool_name = message["params"]["name"]
        if tool_name == "headless_release_photo":
            photo_id = args["id"]
            if photo_id not in self.photos or self.interaction is not None:
                return self.tool(message, error=True)
            self.released_photos = [item for item in self.released_photos if item != photo_id]
            self.released_photos.append(photo_id)
            if self.active == photo_id:
                self.active = None
            self.commands.append(("headless.releasePhoto", copy.deepcopy(args)))
            result = {"released": photo_id}
            self.resident_results.append((tool_name, copy.deepcopy(result)))
            return self.tool(message, result)
        if tool_name == "headless_import_with_eviction":
            path = args["paths"][0]
            self.commands.append(("headless.importWithEviction", copy.deepcopy(args)))
            retired = []
            if self.eviction_on_import:
                candidate = next((item for item in self.released_photos if item != self.active), None)
                if candidate is None:
                    result = {"status": "rejected", "importedIds": [], "retiredIds": [],
                              "error": "cache pressure has no released inactive photo"}
                    self.resident_results.append((tool_name, copy.deepcopy(result)))
                    return self.tool(message, result)
                self.photos.pop(candidate)
                self.released_photos.remove(candidate)
                retired.append(candidate)
                if self.partial_failure:
                    result = {"status": "partial_failure", "importedIds": [], "retiredIds": retired,
                              "error": "fixture import failure"}
                    self.resident_results.append((tool_name, copy.deepcopy(result)))
                    return self.tool(message, result)
            if self.import_failure:
                status = "partial_failure" if retired else "rejected"
                result = {"status": status, "importedIds": [], "retiredIds": retired, "error": "fixture import failure"}
                self.resident_results.append((tool_name, copy.deepcopy(result)))
                return self.tool(message, result)
            digest = hashlib.sha256(Path(path).read_bytes()).hexdigest()
            if any(value["hash"] == digest for value in self.photos.values()):
                result = {"status": "rejected", "importedIds": [], "retiredIds": retired,
                          "error": "duplicate source", "errorCode": "duplicate_source"}
                self.resident_results.append((tool_name, copy.deepcopy(result)))
                return self.tool(message, result)
            photo_id = self.next_photo_id
            self.next_photo_id += 1
            settings = copy.deepcopy(DEFAULT)
            settings["detail"]["nr_outliers"] = True
            self.photos[photo_id] = {"hash": digest, "settings": settings}
            self.commands.append(("library.import", {"paths": [path], "mode": "add"}))
            result = {"status": "ok", "importedIds": [photo_id], "retiredIds": retired, "error": None}
            self.resident_results.append((tool_name, copy.deepcopy(result)))
            return self.tool(message, result)
        if message["params"]["name"] == "get_develop":
            settings = self.photos[args['id']]['settings']
            return reply(self.stdout, message, {'isError': False, 'content': [{'type': 'text', 'text': json.dumps(settings, sort_keys=True)}],
                'structuredContent': copy.deepcopy(settings)})
        if message["params"]["name"] == "render_preview":
            self.preview_arguments.append(copy.deepcopy(args))
            self.render_count += 1
            self.inflight += 1
            self.max_inflight = max(self.max_inflight, self.inflight)
            self.render_started.set()

            async def render():
                try:
                    if self.gate is not None:
                        await self.gate.wait()
                    if self.preview_error_code is not None:
                        reply(self.stdout, message, {"isError": True, "content": [{"type": "text",
                            "text": json.dumps({"code": self.preview_error_code})}]})
                    elif self.raw_tool_error:
                        self.tool(message, error=True)
                    else:
                        result = image_result(args["id"])
                        metadata = json.loads(result["content"][1]["text"])
                        metadata.update(kind="before" if args.get("before") else "after",
                                        quality=args.get("quality", "full"))
                        if "point_color_range_index" in args:
                            metadata["pointColorRangeIndex"] = args["point_color_range_index"]
                        if "sharpen_preview" in args:
                            metadata["sharpenPreview"] = args["sharpen_preview"]
                        result["content"][1]["text"] = json.dumps(metadata)
                        if args.get("before"):
                            settings = self.photos[args["id"]]["settings"]
                            metadata = {"id": args["id"], "width": 16, "height": 12,
                                        "kind": "after" if self.before_wrong_kind else "before",
                                        "quality": args.get("quality", "full"), "beforeFingerprint": getattr(self, "before_digest", "b" * 16),
                                        "geometry": {name: settings.get(name) for name in ("crop", "orientation")},
                                        "histogram": metadata["histogram"]}
                            result["content"][1]["text"] = json.dumps(metadata)
                        if args.get("include_frame"):
                            metadata = json.loads(result["content"][1]["text"])
                            if self.frame_fault != "missing":
                                metadata["frame"] = {"geometryId": "a" * 64, "nativeWidth": 6000,
                                    "nativeHeight": 4500, "aspect": 4 / 3,
                                    "fullWidth": 15 if self.frame_fault == "size" else 16,
                                    "fullHeight": 12, "window": None}
                            result["content"][1]["text"] = json.dumps(metadata)
                        if args.get("crop_edit"):
                            metadata = json.loads(result["content"][1]["text"])
                            metadata["cropEdit"] = True
                            result["content"][1]["text"] = json.dumps(metadata)
                        if any(key in args for key in ("crop_edit", "simple_crop", "point_color_range_index", "sharpen_preview")):
                            del result["content"][2:]
                        if self.bad_image:
                            result["content"][0]["data"] = "broken"
                        reply(self.stdout, message, result)
                finally:
                    self.inflight -= 1

            task = asyncio.create_task(render())
            self.deferred.add(task)
            task.add_done_callback(self.deferred.discard)
            return
        command, params = args["id"], args["params"]
        self.commands.append((command, copy.deepcopy(params)))
        if command in self.fail_commands:
            return self.tool(message, error=True)
        if command == "pointColor.pick":
            settings = self.photos[self.active]["settings"]
            settings["point_colors"].append({"lum": .51, "chroma": .12, "hue": 23.,
                "hue_shift": 0., "sat_shift": 0., "lum_shift": 0., "variance": 0.,
                "range": 50., "hue_range": 50., "sat_range": 50., "lum_range": 50.})
            if self.point_pick_fault == "existing_changed" and len(settings["point_colors"]) > 1:
                settings["point_colors"][0]["hue_shift"] = 1.
            if self.point_pick_fault == "readback_count":
                settings["point_colors"].pop()
            self.point_mutated = True
            value = {"index": (len(settings["point_colors"]) - 1 if self.point_pick_reply_index is None
                                else self.point_pick_reply_index), "lum": .51, "chroma": .12, "hue": 23.}
            if self.point_pick_fault == "unknown_after_mutation":
                return self.tool(message, error=True)
            if self.point_pick_fault == "bad_reply_index":
                value["index"] += 1
        elif command == "pointColor.delete":
            settings = self.photos[self.active]["settings"]
            settings["point_colors"].pop(params["index"])
            if self.point_delete_fault == "readback_mismatch":
                if settings["point_colors"]:
                    settings["point_colors"][0]["hue_shift"] = 1.
            self.point_mutated = True
            if self.point_delete_fault == "unknown_after_mutation":
                return self.tool(message, error=True)
            value = {"ok": True}
        elif command == "develop.set" and "control" in params:
            if self.point_control_noop:
                value = {"ok": True}
            else:
                group, index, field = params["control"].split(".")
                assert group == "pointColor"
                from raw_controls import POINT_COLOR_FIELDS
                native_field = POINT_COLOR_FIELDS[field][0]
                value = float(params["value"]) if self.point_control_float_readback else params["value"]
                self.photos[self.active]["settings"]["point_colors"][int(index)][native_field] = value
                if self.point_control_fault == "other_setting_changed":
                    self.photos[self.active]["settings"]["light"]["exposure"] += 1.
                value = {"ok": True}
            self.point_mutated = True
            if self.point_control_fault == "unknown_after_mutation":
                return self.tool(message, error=True)
        elif command == "app.memoryBudget":
            value = {"budget": params["mb"] * 1024 * 1024}
        elif command == "library.import":
            path = params["paths"][0]
            digest = hashlib.sha256(Path(path).read_bytes()).hexdigest()
            old = next((k for k, v in self.photos.items() if v["hash"] == digest), None)
            value = {"imported": [], "duplicates": [], "failed": []}
            if self.import_failure:
                value["failed"] = [[path, "PRIVATE secret"]]
            elif old is not None:
                value["duplicates"] = [{"existing": old, "reason": "content", "path": path}]
            else:
                photo_id = self.next_photo_id
                self.next_photo_id += 1
                settings = copy.deepcopy(DEFAULT)
                settings["detail"]["nr_outliers"] = True
                self.photos[photo_id] = {"hash": digest, "settings": settings}
                value["imported"] = [photo_id]
            if self.partial_failure:
                value["failed"] = [[path, "PRIVATE secret"]]
        elif command == "photo.inspect":
            value = {"id": params["id"], "kind": self.kind, "width": 4000, "height": 3000,
                     "content_hash": self.photos[params["id"]]["hash"], "as_shot_wb": self.as_shot_wb}
            if self.preview_only:
                value["preview_only"] = self.preview_only
        elif command == "photo.lensProfileInfo":
            value = copy.deepcopy(self.lens_profile_info)
        elif command == "library.refreshLensProfiles":
            value = {"checked": len(params.get("ids", [])), "database": True, "found": []}
        elif command == "library.select":
            self.active = params["active"]
            self.released_photos = [item for item in self.released_photos if item != self.active]
            value = {"selected": 1}
        elif command == "beforeAfter.setBefore":
            assert params == {"source": "import"}
            value = {"before": "import", **({"beforeFingerprint": "b" * 16} if self.before_supported else {})}
        elif command == "develop.get":
            if self.fail_get or self.fail_get_after_point_mutation and self.point_mutated:
                return self.tool(message, error=True)
            value = copy.deepcopy(self.photos[params["id"]]["settings"])
            if self.omit_legacy_wb_scale and value.get("wb", {}).get("scale") == "legacy":
                value["wb"].pop("scale")
        elif command == "develop.beginInteraction":
            if self.interaction is not None:
                return self.tool(message, error=True)
            self.interaction = copy.deepcopy(self.photos[self.active]["settings"])
            value = {"ok": True}
        elif command == "develop.endInteraction":
            if self.interaction is None:
                return self.tool(message, error=True)
            if self.photos[self.active]["settings"] != self.interaction:
                self.interaction_history.append(copy.deepcopy(self.photos[self.active]["settings"]))
            self.interaction = None
            value = {"ok": True}
        elif command == "develop.cancelInteraction":
            if self.interaction is None:
                return self.tool(message, error=True)
            self.photos[self.active]["settings"] = self.interaction
            self.interaction = None
            value = {"ok": True}
        elif command == "develop.reset":
            self.photos[self.active]["settings"] = copy.deepcopy(DEFAULT)
            self.photos[self.active]["settings"]["detail"]["nr_outliers"] = True
            value = {"ok": True}
        elif command == "develop.sectionEnabled":
            settings = self.photos[self.active]["settings"]
            sections = [section for section in settings["disabled_sections"] if section != params["section"]]
            settings["disabled_sections"] = sections + ([] if params["enabled"] else [params["section"]])
            value = {"ok": True}
        elif command == "develop.resetControl":
            *parents, key = params["control"].split(".")
            group = parents[0]
            target = self.photos[self.active]["settings"]
            defaults = DEFAULT
            if group == "pointColor":
                from raw_controls import POINT_COLOR_FIELDS
                index = int(parents[1])
                native_field, _low, _high, default = POINT_COLOR_FIELDS[key]
                if self.point_reset_noop:
                    value = {"ok": True}
                else:
                    target["point_colors"][index][native_field] = default
                    value = {"ok": True}
                self.point_mutated = True
                if self.point_control_fault == "unknown_after_mutation":
                    return self.tool(message, error=True)
                self.tool(message, value)
                return
            for parent in parents:
                target, defaults = target[parent], defaults[parent]
            if group == 'detail':
                field, default = NATIVE_DETAIL_CONTROLS[key]
            elif group == 'optics':
                field, default = NATIVE_OPTICS_CONTROLS.get(key, key), defaults[NATIVE_OPTICS_CONTROLS.get(key, key)]
            elif group == 'calibration':
                from raw_controls import CONTROL_PATHS
                field = CONTROL_PATHS[params["control"]][1]
                default = defaults[field]
            else:
                field, default = key, defaults[key]
            target[field] = default
            value = {"ok": True}
        elif command == "develop.resetSection":
            settings = self.photos[self.active]["settings"]
            section = params["section"]
            if section == 'vignette':
                settings[section].update({key: value for key, value in DEFAULT[section].items() if key != 'style'})
            else:
                settings[section] = copy.deepcopy(DEFAULT[section])
            if section == "detail":
                settings["detail"].update(sharpen_amount=0., nr_color=0.)
                settings["detail"].pop("nr_outliers", None)
                if self.bad_detail_reset:
                    settings["detail"]["nr_outliers"] = True
                settings["enhance"]["denoise"] = 0.
                settings["enhance"].pop("denoise_on", None)
            if section == "color":
                settings["wb"].update(mode="asShot", temp=6500., tint=0.)
            value = {"ok": True}
        elif command == "develop.wb":
            temp, tint = self.as_shot_wb or [5500., 0.]
            self.photos[self.active]["settings"]["wb"].update(mode="asShot", temp=temp if not self.wb_mismatch else 6500.,
                                                             tint=tint, scale="kelvin")
            self.photos[self.active]["settings"]["wb"].update(self.wb_override)
            value = {"temp": temp, "tint": tint}
        elif command == "develop.curve":
            settings = self.photos[self.active]["settings"]
            settings["curve"][params["channel"]] = [
                {"x": float(point[0]), "y": float(point[1])} for point in params["points"]
            ]
            self.curve_updates.append(copy.deepcopy(params))
            value = {"ok": True}
        elif command == "develop.targeted":
            from bisect import bisect_left
            from math import isfinite
            settings = self.photos[self.active]["settings"]
            if params.get("target", "curve") in ("hue", "sat", "lum"):
                target = params["target"]
                changes = {}
                # Exercise the published multi-band contract without duplicating Native colour analysis.
                for color, weight in (("red", 1.), ("orange", .5)):
                    key = f"mixer.{color}.{target}"
                    value = settings["mixer"][color][target] + params["delta"] * weight
                    value = max(-100., min(100., value))
                    settings["mixer"][color][target] = value
                    changes[key] = value
                value = changes
                return reply(self.stdout, message, {"isError": False,
                    "content": [{"type": "text", "text": json.dumps(changes)}], "structuredContent": changes})
            channel = params["channel"]
            points = settings["curve"][channel]
            x, delta = params["x"], params["delta"] / 255
            if not points:
                points = [{"x": 0., "y": 0.}, {"x": 1., "y": 1.}]
                settings["curve"][channel] = points
            i = next((i for i, p in enumerate(points) if abs(p["x"] - x) < .03), None)
            if i is None:
                i = bisect_left([p["x"] for p in points], x)
                left, right = points[max(0, i-1)], points[min(len(points)-1, i)]
                y = left["y"] + (right["y"] - left["y"]) * (x-left["x"]) / max(1e-12, right["x"]-left["x"])
                points.insert(i, {"x": x, "y": max(0., min(1., y+delta))})
            else:
                points[i]["y"] = max(0., min(1., points[i]["y"] + delta))
            value = {"ok": True}
        elif command == "curve.reset":
            curve = self.photos[self.active]["settings"]["curve"]
            channels = ("master", "red", "green", "blue") if params["channel"] == "point" else (params["channel"],)
            for channel in channels:
                curve[channel] = []
            if self.curve_reset_mismatch:
                curve["refine_saturation"] = 99.
            value = {"ok": True}
        elif command in ("develop.set", "develop.merge"):
            settings = self.photos[self.active]["settings"]
            if command == "develop.set":
                for k, v in params["values"].items():
                    *parents, key = k.split(".")
                    section = parents[0]
                    target = settings
                    for parent in parents:
                        target = target.get(parent, {})
                    key = NATIVE_DETAIL_CONTROLS[key][0] if section == 'detail' and key in NATIVE_DETAIL_CONTROLS else key
                    key = NATIVE_OPTICS_CONTROLS.get(key, key) if section == 'optics' else key
                    if section == 'calibration':
                        from raw_controls import CONTROL_PATHS
                        key = CONTROL_PATHS[k][1]
                    if key not in target:
                        return self.tool(message, error=True)
                    target[key] = v
                    if section == "wb":
                        settings["wb"]["mode"] = "custom"
            else:
                if not (self.point_all_reset_noop and params.get("settings") == {"point_colors": []}):
                    merge(settings, params["settings"])
                if params.get("settings") == {"point_colors": []}:
                    self.point_mutated = True
                    if self.point_control_fault == "unknown_after_mutation":
                        return self.tool(message, error=True)
                if self.optics_mismatch:
                    settings["optics"]["remove_ca"] = False
            # Independent fake clamp oracle: sent extremes must not become the adapter's truth.
            settings["light"]["exposure"] = max(-5., min(5., settings["light"]["exposure"]))
            settings["geometry"]["scale"] = max(50., min(200., settings["geometry"]["scale"]))
            for point in settings["curve"]["master"]:
                point["x"] = max(0., min(1., point["x"]))
                point["y"] = max(0., min(1., point["y"]))
            if self.mismatch:
                settings["light"]["exposure"] = 4.
            value = {"ok": True}
        else:
            raise AssertionError(command)
        self.tool(message, value)

    def exit(self, code):
        for task in self.deferred:
            task.cancel()
        super().exit(code)


async def create(tmp_path, *, timeouts=QUICK, adaptive=False, point_color_range=False):
    exe = tmp_path / "engine.exe"
    exe.write_bytes(b"fake")
    # RAW fixtures attest their exact synthetic executable, like a managed production process.
    exe.with_suffix('.genzoroom.json').write_text(json.dumps({
        **{key: MANAGED[key] for key in ('version', 'commit', 'patches')},
        'binarySha256': hashlib.sha256(b'fake').hexdigest(),
        'wholeFrameContract': 1, 'histogramContract': 1, 'waveformContract': 2, 'vectorscopeContract': 1,
        **{key: 1 for key in ('cropEditContract', 'beforeAfterContract', 'draftContract', 'regionContract')
           if MANAGED.get(key) == 1},
        **({'geometryDescriptorContract': MANAGED['geometryDescriptorContract']}
           if MANAGED.get('regionContract') == 1 else {}),
        **({'wbContract': 1} if MANAGED.get('wbContract') == 1 else {}),
        **({'pointColorRangeContract': 1} if MANAGED.get('pointColorRangeContract') == 1 else {}),
        **({'sharpenPreviewContract': 1} if MANAGED.get('sharpenPreviewContract') == 1 else {}),
        **({'headlessResidentContract': 1} if MANAGED.get('headlessResidentContract') == 1 else {})}), encoding='utf-8')
    children = []

    async def spawn(*args, **kwargs):
        child = RawProcess()
        child.adaptive_supported = adaptive
        child.point_color_range_supported = point_color_range
        children.append(child)
        return child

    manager = LightCraftManager(environment={"GENZOROOM_LIGHTCRAFT_EXE": str(exe)}, platform="win32",
                                spawn=spawn, timeouts=FAST)
    await manager.start()
    await until(lambda: manager.status().state == "ready")
    service = LightCraftRawSession(manager, timeouts=timeouts)
    files = [tmp_path / f"{n}.DNG" for n in range(3)]
    for n, file in enumerate(files):
        file.write_bytes(f"fake-raw-{n}".encode())
    return service, manager, children, files


def test_import_edit_readback_restore_preview_and_capacity(tmp_path):
    async def run():
        raw, manager, children, files = await create(tmp_path)
        try:
            handle, initial = await raw.open_raw("pixel", files[0])
            child = children[0]
            assert child.commands[0] == ("app.memoryBudget", {"mb": 1024})
            assert child.commands[2] == ("library.import", {"paths": [str(files[0])], "mode": "add"})
            changed = await raw.set_controls(handle, {"light.exposure": 1000}, initial.revision)
            assert changed.settings["light"]["exposure"] == 5
            leaked = changed.settings
            leaked["light"]["exposure"] = -5
            assert (await raw.get_settings(handle)).settings["light"]["exposure"] == 5
            merged = await raw.merge_settings(handle, {"geometry": {"scale": 0}, "unknown": 42,
                "curve": {"master": [{"x": -1, "y": 20}]}}, changed.revision)
            assert merged.settings["geometry"]["scale"] == 50
            assert merged.settings["curve"]["master"] == [{"x": 0., "y": 1.}]
            assert "unknown" not in merged.settings
            restored = await raw.restore_settings(handle, initial, merged.revision)
            assert restored.settings == initial.settings
            assert [c for c, _ in child.commands][-3:] == ["develop.reset", "develop.merge", "develop.get"]
            frame = await raw.request_preview(handle, restored.revision)
            assert isinstance(frame, PreviewFrame) and frame.data.startswith(b"\x89PNG")
            assert frame.scope_data is not None
            assert len(frame.scope_data.histogram) == module.HISTOGRAM_BYTES
            assert len(frame.scope_data.waveform) == module.WAVEFORM_BYTES
            assert len(frame.scope_data.vectorscope) == module.VECTORSCOPE_BYTES
            assert frame.scope_data.waveform == _WAVEFORM_FIXTURE
            assert frame.scope_data.vectorscope == _VECTORSCOPE_FIXTURE
            assert frame.scope_data.waveform[49_152:] == _WAVEFORM_FIXTURE[49_152:]
            assert int.from_bytes(frame.scope_data.histogram[30 * 4:31 * 4], "little") == 192
            assert int.from_bytes(frame.scope_data.histogram[-4:], "little") == 192
            assert frame.handle == handle and frame.revision == restored.revision
            second, _ = await raw.open_raw("pentax", files[1])
            assert (await raw.select(handle)).handle == handle
            third, _ = await raw.open_raw("third", files[2])
            assert third.generation == handle.generation
            await raw.select(second)
            assert raw.status().resident_count == 3
        finally:
            session = manager._session
            await raw.close()
        assert_reaped(session)
        assert raw.status().state == "stopped"
    asyncio.run(run())


def test_point_color_range_zero_preview_has_no_scope_data(tmp_path):
    async def run():
        raw, _, children, files = await create(tmp_path, point_color_range=True)
        try:
            handle, snapshot = await raw.open_raw("pixel", files[0])
            frame = await raw.request_preview(handle, snapshot.revision, point_color_range_index=0)
            assert frame.point_color_range_index == 0
            assert frame.scope_data is None
            assert children[0].preview_arguments[-1]["point_color_range_index"] == 0
        finally:
            await raw.close()
    asyncio.run(run())


def test_detail_reset_accepts_omitted_false_but_keeps_full_snapshot_checks(tmp_path):
    async def run():
        raw, _, children, files = await create(tmp_path)
        try:
            handle, initial = await raw.open_raw("detail-reset", files[0])
            before = initial.settings
            assert before["detail"]["nr_outliers"] is True
            result = await raw.apply_history_operation(
                handle, "sectionReset", {"section": "detail"}, initial.revision)
            assert result.settings["detail"].get("nr_outliers", False) is False
            assert result.settings["detail"]["sharpen_amount"] == 0.
            assert result.settings["detail"]["nr_color"] == 0.
            assert result.settings["optics"] == before["optics"]
            assert result.settings["wb"] == before["wb"]

            child = children[0]
            child.bad_detail_reset = True
            malformed = await raw.get_settings(handle)
            with pytest.raises(LightCraftError, match="raw_operation_readback_mismatch"):
                await raw.apply_history_operation(
                    handle, "sectionReset", {"section": "detail"}, malformed.revision)
        finally:
            await raw.close()
    asyncio.run(run())


def test_reset_twice_without_readback_keeps_restored_settings(tmp_path):
    async def run():
        raw, manager, children, files = await create(tmp_path)
        try:
            handle, initial = await raw.open_raw("pixel", files[0])
            expected = await raw.set_controls(handle, {"light.exposure": 1.25}, initial.revision)
            await raw.reset_session()
            # The second reset must restore the first reset's confirmed state, without a repairing get.
            second = await raw.reset_session()
            assert children[2].photos[1]["settings"]["light"]["exposure"] == 1.25
            assert second.generation == 3
            assert raw._photos["pixel"].settings_json == _settings_json(children[2].photos[1]["settings"])
            confirmed = await raw.get_settings(second)
            assert confirmed.revision == raw._photos["pixel"].applied_revision > expected.revision
            assert confirmed.settings["light"]["exposure"] == 1.25
        finally:
            await raw.close()
    asyncio.run(run())


def test_curve_reset_trusts_native_readback_without_full_snapshot_prediction(tmp_path):
    async def run():
        raw, manager, children, files = await create(tmp_path)
        try:
            handle, initial = await raw.open_raw("pixel", files[0])
            edited = await raw.apply_history_operation(handle, "curve", {"channel": "red"}, initial.revision,
                curve_points=[[0, 0], [1, 1]])
            child = children[0]
            child.curve_reset_mismatch = True
            reset = await raw.apply_history_operation(handle, "curveReset", {"channel": "red"}, edited.revision)
            assert reset.settings["curve"]["red"] == []
            assert reset.settings["curve"]["refine_saturation"] == 99.
        finally:
            await raw.close()
    asyncio.run(run())


def test_curve_interaction_update_preview_cancel_and_finalize(tmp_path, monkeypatch):
    async def run():
        raw, manager, children, files = await create(tmp_path, adaptive=True)
        try:
            handle, baseline = await raw.open_raw("pixel", files[0])
            other, _ = await raw.open_raw("other", files[1])
            await raw.select(handle)
            child = children[0]
            commits = []
            original_commit = raw._commit
            monkeypatch.setattr(raw, "_commit", lambda *args, **kwargs: (commits.append(True),
                original_commit(*args, **kwargs))[1])

            interaction_id = await raw.begin_curve_interaction(handle, "master", baseline.revision)
            assert child.interaction is not None
            assert raw._photos["pixel"].settings_json == _settings_json(baseline.settings)
            assert raw._photos["pixel"].applied_revision == raw._photos["pixel"].requested_revision == baseline.revision
            with pytest.raises(LightCraftError, match="raw_curve_interaction_pending"):
                await raw.begin_curve_interaction(handle, "red", baseline.revision)
            with pytest.raises(LightCraftError, match="raw_curve_interaction_pending"):
                await raw.set_controls(handle, {"light.exposure": 1}, baseline.revision)
            with pytest.raises(LightCraftError, match="raw_curve_interaction_pending"):
                await raw.select(other)
            with pytest.raises(LightCraftError, match="raw_curve_interaction_stale"):
                await raw.update_curve_interaction(other, interaction_id, baseline.revision, [[0, 0], [1, 1]])
            with pytest.raises(LightCraftError, match="raw_revision_conflict"):
                await raw.update_curve_interaction(handle, interaction_id, baseline.revision + 1, [[0, 0], [1, 1]])
            with pytest.raises(LightCraftError):
                raw.request_preview(handle, baseline.revision)

            points = [[0, 0], [.5, .8], [1, 1]]
            update = await raw.update_curve_interaction(handle, interaction_id, baseline.revision, points)
            assert update.applied and update.settings["curve"]["master"] == [
                {"x": 0, "y": 0}, {"x": .5, "y": .8}, {"x": 1, "y": 1}]
            frame = await update.preview_ticket
            assert isinstance(frame, PreviewFrame)
            assert frame.interaction_id == interaction_id and frame.interaction_sequence == update.sequence
            assert frame.revision == baseline.revision
            assert raw._photos["pixel"].settings_json == _settings_json(baseline.settings)
            assert raw._photos["pixel"].applied_revision == baseline.revision
            assert commits == []

            result = await raw.end_curve_interaction(handle, interaction_id, baseline.revision, points)
            assert result.settings["curve"]["master"] == update.settings["curve"]["master"]
            assert [entry[0] for entry in child.commands].count("develop.curve") == 1
            assert child.interaction is None and len(child.interaction_history) == 1
            assert raw._photos["pixel"].settings_json == _settings_json(baseline.settings)
            with pytest.raises(LightCraftError, match="raw_curve_interaction_pending"):
                await raw.set_controls(handle, {"light.exposure": 1}, baseline.revision)
            committed = raw.confirm_curve_interaction(handle, interaction_id, baseline.revision)
            assert committed.settings == result.settings and committed.revision > baseline.revision
        finally:
            await raw.close()
    asyncio.run(run())


@pytest.mark.parametrize("mode", ["points", "targeted"])
def test_curve_interaction_counts_only_changed_end_at_last_session_slot(tmp_path, mode):
    async def run():
        raw, manager, children, files = await create(tmp_path, adaptive=True)
        try:
            handle, baseline = await raw.open_raw("pixel", files[0])
            raw._edits = 255
            interaction_id = await raw.begin_curve_interaction(handle, "master", baseline.revision, mode)
            assert raw._edits == 255
            await raw.cancel_curve_interaction(handle, interaction_id, baseline.revision)
            assert raw._edits == 255
            interaction_id = await raw.begin_curve_interaction(handle, "master", baseline.revision, mode)
            baseline_points = [[p["x"], p["y"]] for p in baseline.settings["curve"]["master"]]
            await raw.end_curve_interaction(handle, interaction_id, baseline.revision, baseline_points)
            raw.confirm_curve_interaction(handle, interaction_id, baseline.revision)
            assert raw._edits == 255
            baseline = await raw.get_settings(handle)
            interaction_id = await raw.begin_curve_interaction(handle, "master", baseline.revision, mode)
            points = [[0, 0], [.5, .7], [1, 1]]
            for _ in range(140):
                update = (await raw.update_curve_interaction(handle, interaction_id, baseline.revision, points)
                    if mode == "points" else await raw.update_targeted_curve_interaction(handle, interaction_id,
                        baseline.revision, {"x": .5, "y": .5}, [1, -1]))
                await update.preview_ticket
            assert raw._edits == 255
            await raw.end_curve_interaction(handle, interaction_id, baseline.revision, points)
            assert raw._edits == 256
            await raw.end_curve_interaction(handle, interaction_id, baseline.revision, points)
            assert raw._edits == 256
            raw.confirm_curve_interaction(handle, interaction_id, baseline.revision)
        finally:
            await raw.close()
    asyncio.run(run())


def test_targeted_curve_steps_preserve_order_and_finalize_without_reapplying(tmp_path):
    async def run():
        raw, manager, children, files = await create(tmp_path, adaptive=True)
        try:
            handle, baseline = await raw.open_raw("pixel", files[0])
            child = children[0]
            interaction_id = await raw.begin_curve_interaction(handle, "master", baseline.revision, "targeted")
            update = await raw.update_targeted_curve_interaction(handle, interaction_id, baseline.revision,
                {"x": 0., "y": .5}, [2, -4, 1])
            frame = await update.preview_ticket
            assert frame.interaction_sequence == update.sequence
            points = update.settings["curve"]["master"]
            assert points == [{"x": 0., "y": 1/255}, {"x": 1., "y": 1.}]
            assert [p[1]["delta"] for p in child.commands if p[0] == "develop.targeted"] == [2, -4, 1]
            assert raw._photos["pixel"].settings_json == _settings_json(baseline.settings)
            result = await raw.end_curve_interaction(handle, interaction_id, baseline.revision, [])
            assert result.settings["curve"]["master"] == update.settings["curve"]["master"]
            assert len([x for x in child.interaction_history]) == 1
            committed = raw.confirm_curve_interaction(handle, interaction_id, baseline.revision)
            assert committed.settings == result.settings
        finally:
            await raw.close()
    asyncio.run(run())


@pytest.mark.parametrize("target", ["hue", "sat", "lum"])
def test_mixer_target_interaction_reads_all_bands_and_commits_once(tmp_path, target):
    async def run():
        raw, _, children, files = await create(tmp_path, adaptive=True)
        try:
            handle, baseline = await raw.open_raw("mixer", files[0])
            interaction_id = await raw.begin_mixer_interaction(handle, target, .25, .75, baseline.revision)
            with pytest.raises(LightCraftError, match="raw_mixer_interaction_pending"):
                await raw.begin_mixer_interaction(handle, target, .25, .75, baseline.revision)
            with pytest.raises(LightCraftError, match="raw_mixer_interaction_pending"):
                await raw.begin_curve_interaction(handle, "master", baseline.revision)
            update = await raw.update_mixer_interaction(handle, interaction_id, baseline.revision,
                1, 1.5, max_side=512)
            assert update.changes == {f"mixer.red.{target}": 1.5, f"mixer.orange.{target}": .75}
            assert update.settings["mixer"]["red"][target] == 1.5
            assert update.settings["mixer"]["orange"][target] == .75
            frame = await update.preview_ticket
            assert frame.interaction_id == interaction_id and frame.interaction_sequence == 1
            assert raw._photos["mixer"].settings_json == _settings_json(baseline.settings)
            with pytest.raises(LightCraftError, match="raw_mixer_interaction_sequence"):
                await raw.update_mixer_interaction(handle, interaction_id, baseline.revision, 3, 1.)
            update = await raw.update_mixer_interaction(handle, interaction_id, baseline.revision, 2, -0.25)
            await update.preview_ticket
            result = await raw.end_mixer_interaction(handle, interaction_id, baseline.revision, target)
            assert result.settings["mixer"]["red"][target] == 1.25
            assert result.settings["mixer"]["orange"][target] == .625
            assert len(children[0].interaction_history) == 1
            committed = raw.confirm_mixer_interaction(handle, interaction_id, baseline.revision)
            assert committed.settings == result.settings and committed.revision > baseline.revision
            assert raw.status().edits == 1
        finally:
            await raw.close()
    asyncio.run(run())


def test_mixer_target_cancel_restores_all_bands_and_blocks_unrelated_changes(tmp_path):
    async def run():
        raw, _, children, files = await create(tmp_path, adaptive=True)
        try:
            handle, baseline = await raw.open_raw("mixer", files[0])
            other, _ = await raw.open_raw("other", files[1])
            baseline = await raw.select(handle)
            interaction_id = await raw.begin_mixer_interaction(handle, "hue", .4, .6, baseline.revision)
            with pytest.raises(LightCraftError, match="raw_mixer_interaction_pending"):
                await raw.set_controls(handle, {"light.exposure": 1}, baseline.revision)
            with pytest.raises(LightCraftError, match="raw_mixer_interaction_pending"):
                await raw.select(other)
            update = await raw.update_mixer_interaction(handle, interaction_id, baseline.revision, 1, 5.)
            await update.preview_ticket
            await raw.cancel_mixer_interaction(handle, interaction_id, baseline.revision)
            assert (await raw.get_settings(handle)).settings == baseline.settings
            assert children[0].interaction is None and not children[0].interaction_history
        finally:
            await raw.close()
    asyncio.run(run())


def test_point_color_interaction_previews_draft_and_promotes_only_after_history_confirmation(tmp_path):
    async def run():
        raw, _, children, files = await create(tmp_path, adaptive=True)
        try:
            handle, baseline = await raw.open_raw("pixel", files[0])
            child = children[0]
            child.photos[1]["settings"]["point_colors"] = [point_color()]
            baseline = await raw.get_settings(handle)
            interaction_id = await raw.begin_point_color_interaction(handle, "pointColor.0.hueShift", baseline.revision)
            update = await raw.update_point_color_interaction(handle, interaction_id, baseline.revision, 1, 18.5,
                max_side=512)
            frame = await update.preview_ticket
            assert frame.interaction_id == interaction_id and frame.interaction_sequence == 1
            assert child.preview_arguments[-1]["quality"] == "draft"
            assert raw._photos["pixel"].settings_json == _settings_json(baseline.settings)
            assert child.photos[1]["settings"]["point_colors"][0]["hue_shift"] == 18.5
            result = await raw.end_point_color_interaction(handle, interaction_id, baseline.revision,
                "pointColor.0.hueShift", 18.5)
            assert result.settings["point_colors"][0]["hue_shift"] == 18.5
            assert raw._photos["pixel"].settings_json == _settings_json(baseline.settings)
            assert len(child.interaction_history) == 1
            committed = raw.confirm_point_color_interaction(handle, interaction_id, baseline.revision)
            assert committed.settings == result.settings and committed.revision > baseline.revision
            assert raw.status().edits == 1
            assert [command for command, _ in child.commands].count("develop.set") == 1
        finally:
            await raw.close()
    asyncio.run(run())


def test_point_color_end_conflict_logs_only_safe_sequence_and_value_diagnostics(tmp_path, monkeypatch):
    async def run():
        raw, _, children, files = await create(tmp_path, adaptive=True)
        try:
            handle, baseline = await raw.open_raw("pixel", files[0])
            children[0].photos[1]["settings"]["point_colors"] = [point_color()]
            baseline = await raw.get_settings(handle)
            interaction_id = await raw.begin_point_color_interaction(handle, "pointColor.0.hueShift", baseline.revision)
            update = await raw.update_point_color_interaction(handle, interaction_id, baseline.revision, 1, 25)
            await update.preview_ticket
            logged = []
            monkeypatch.setattr(module, "lightcraft_log", lambda event, **context: logged.append((event, context)))
            with pytest.raises(LightCraftError, match="raw_point_color_interaction_conflict"):
                await raw.end_point_color_interaction(handle, interaction_id, baseline.revision,
                    "pointColor.0.hueShift", 26)
            event, context = next(item for item in logged if item[0] == "raw.pointColor.interactionConflict")
            assert context == {"level": "warn", "generation": raw._generation, "controlMatches": True,
                "state": "open", "latestSequence": 1, "appliedSequence": 1,
                "requestedValue": 26., "appliedValue": 25.}
            assert not any("settings" in key.lower() or "snapshot" in key.lower() for key in context)
        finally:
            await raw.close()
    asyncio.run(run())


def test_point_color_end_revalidates_after_an_inflight_update_finishes(tmp_path, monkeypatch):
    async def run():
        raw, _, children, files = await create(tmp_path, adaptive=True)
        try:
            handle, baseline = await raw.open_raw("pixel", files[0])
            children[0].photos[1]["settings"]["point_colors"] = [point_color()]
            baseline = await raw.get_settings(handle)
            interaction_id = await raw.begin_point_color_interaction(handle, "pointColor.0.hueShift", baseline.revision)
            entered, release = asyncio.Event(), asyncio.Event()
            original = raw._command

            async def delayed(command, params, deadline):
                if command == "develop.set":
                    entered.set()
                    await release.wait()
                return await original(command, params, deadline)

            monkeypatch.setattr(raw, "_command", delayed)
            update_task = asyncio.create_task(raw.update_point_color_interaction(
                handle, interaction_id, baseline.revision, 1, 25))
            await entered.wait()
            end_task = asyncio.create_task(raw.end_point_color_interaction(
                handle, interaction_id, baseline.revision, "pointColor.0.hueShift", 0))
            await asyncio.sleep(0)
            assert not end_task.done()
            release.set()
            update = await update_task
            await update.preview_ticket
            with pytest.raises(LightCraftError, match="raw_point_color_interaction_conflict"):
                await end_task
            assert not any(command == "develop.endInteraction" for command, _ in children[0].commands)
            assert raw._point_color_interaction.state == "open"
            assert raw._photos["pixel"].settings_json == _settings_json(baseline.settings)
        finally:
            await raw.close()
    asyncio.run(run())


@pytest.mark.parametrize("fault", ["target", "other_setting"])
def test_point_color_preview_readback_mismatch_never_promotes_unverified_snapshot(tmp_path, monkeypatch, fault):
    async def run():
        raw, _, children, files = await create(tmp_path, adaptive=True)
        try:
            handle, baseline = await raw.open_raw("pixel", files[0])
            child = children[0]
            child.photos[1]["settings"]["point_colors"] = [point_color()]
            baseline = await raw.get_settings(handle)
            interaction_id = await raw.begin_point_color_interaction(handle, "pointColor.0.hueShift", baseline.revision)
            update = await raw.update_point_color_interaction(handle, interaction_id, baseline.revision, 1, 25)
            original = raw._read_settings
            calls = 0

            async def altered_readback(photo, deadline, validate=None):
                nonlocal calls
                calls += 1
                if calls == 1:
                    settings = child.photos[1]["settings"]
                    if fault == "target":
                        settings["point_colors"][0]["hue_shift"] = 99.
                    else:
                        settings["light"]["exposure"] = 1.
                return await original(photo, deadline, validate=validate)

            monkeypatch.setattr(raw, "_read_settings", altered_readback)
            with pytest.raises(LightCraftError, match="raw_point_color_control_mismatch"):
                await update.preview_ticket
            interaction = raw._point_color_interaction
            assert interaction.state == "failed"
            assert raw._desynchronized
            assert json.loads(interaction.working_settings_json)["point_colors"][0]["hue_shift"] == 25.
            assert raw._photos["pixel"].settings_json == _settings_json(baseline.settings)
            with pytest.raises(LightCraftError, match="raw_point_color_interaction_conflict"):
                await raw.end_point_color_interaction(handle, interaction_id, baseline.revision,
                    "pointColor.0.hueShift", 25)
            assert child.interaction_history == []
        finally:
            await raw.close()
    asyncio.run(run())


def test_point_color_end_accepts_last_ack_after_waiting_for_inflight_update(tmp_path, monkeypatch):
    async def run():
        raw, _, children, files = await create(tmp_path, adaptive=True)
        try:
            handle, baseline = await raw.open_raw("pixel", files[0])
            children[0].photos[1]["settings"]["point_colors"] = [point_color()]
            baseline = await raw.get_settings(handle)
            interaction_id = await raw.begin_point_color_interaction(handle, "pointColor.0.hueShift", baseline.revision)
            entered, release = asyncio.Event(), asyncio.Event()
            original = raw._command

            async def delayed(command, params, deadline):
                if command == "develop.set":
                    entered.set()
                    await release.wait()
                return await original(command, params, deadline)

            monkeypatch.setattr(raw, "_command", delayed)
            update_task = asyncio.create_task(raw.update_point_color_interaction(
                handle, interaction_id, baseline.revision, 1, 25))
            await entered.wait()
            end_task = asyncio.create_task(raw.end_point_color_interaction(
                handle, interaction_id, baseline.revision, "pointColor.0.hueShift", 25))
            await asyncio.sleep(0)
            assert not end_task.done()
            release.set()
            update = await update_task
            await update.preview_ticket
            ended = await end_task
            committed = raw.confirm_point_color_interaction(handle, interaction_id, baseline.revision)
            assert ended.value == 25 and ended.settings["point_colors"][0]["hue_shift"] == 25
            assert committed.settings["point_colors"][0]["hue_shift"] == 25
            assert len(children[0].interaction_history) == 1
        finally:
            await raw.close()
    asyncio.run(run())


def test_point_color_update_waiting_behind_end_is_rejected_without_native_mutation(tmp_path, monkeypatch):
    async def run():
        raw, _, children, files = await create(tmp_path, adaptive=True)
        try:
            handle, baseline = await raw.open_raw("pixel", files[0])
            children[0].photos[1]["settings"]["point_colors"] = [point_color()]
            baseline = await raw.get_settings(handle)
            interaction_id = await raw.begin_point_color_interaction(handle, "pointColor.0.hueShift", baseline.revision)
            entered, release = asyncio.Event(), asyncio.Event()
            original = raw._command

            async def delayed(command, params, deadline):
                if command == "develop.endInteraction":
                    entered.set()
                    await release.wait()
                return await original(command, params, deadline)

            monkeypatch.setattr(raw, "_command", delayed)
            end_task = asyncio.create_task(raw.end_point_color_interaction(
                handle, interaction_id, baseline.revision, "pointColor.0.hueShift", 0))
            await entered.wait()
            update_task = asyncio.create_task(raw.update_point_color_interaction(
                handle, interaction_id, baseline.revision, 1, 25))
            await asyncio.sleep(0)
            try:
                assert update_task.done()
                with pytest.raises(LightCraftError, match="raw_point_color_interaction_stale"):
                    await update_task
                assert not any(command == "develop.set" for command, _ in children[0].commands)
            finally:
                release.set()
            await end_task
        finally:
            await raw.close()
    asyncio.run(run())


def test_point_color_interaction_update_and_end_accept_integer_float_readback_but_keep_type_safety(tmp_path):
    async def run():
        raw, _, children, files = await create(tmp_path, adaptive=True)
        try:
            handle, baseline = await raw.open_raw("pixel", files[0])
            child = children[0]
            child.photos[1]["settings"]["point_colors"] = [point_color()]
            child.point_control_float_readback = True
            baseline = await raw.get_settings(handle)

            interaction_id = await raw.begin_point_color_interaction(handle, "pointColor.0.hueShift", baseline.revision)
            update = await raw.update_point_color_interaction(handle, interaction_id, baseline.revision, 1, 25)
            await update.preview_ticket
            assert json.loads(raw._point_color_interaction.working_settings_json)["point_colors"][0]["hue_shift"] == 25.
            # Exercise end against a persisted draft using an integer JSON token, as if it came from an older caller.
            working = json.loads(raw._point_color_interaction.working_settings_json)
            working["point_colors"][0]["hue_shift"] = 25
            raw._point_color_interaction.working_settings_json = json.dumps(working, separators=(",", ":"))
            ended = await raw.end_point_color_interaction(handle, interaction_id, baseline.revision,
                "pointColor.0.hueShift", 25)
            committed = raw.confirm_point_color_interaction(handle, interaction_id, baseline.revision)
            assert ended.settings["point_colors"][0]["hue_shift"] == 25.
            assert committed.settings["point_colors"][0]["hue_shift"] == 25.

            next_interaction = await raw.begin_point_color_interaction(handle, "pointColor.0.satShift", committed.revision)
            zero_update = await raw.update_point_color_interaction(handle, next_interaction, committed.revision, 1, 0)
            await zero_update.preview_ticket
            assert json.loads(raw._point_color_interaction.working_settings_json)["point_colors"][0]["sat_shift"] == 0.
            await raw.cancel_point_color_interaction(handle, next_interaction, committed.revision)
        finally:
            await raw.close()
    asyncio.run(run())


def test_point_color_settings_equality_is_structural_type_safe_and_finite():
    equal = module._settings_values_equal
    expected = copy.deepcopy(DEFAULT)
    expected["point_colors"] = [point_color()]
    expected["point_colors"][0].update(hue_shift=25, lum_shift=0)
    native = copy.deepcopy(expected)
    native["point_colors"][0].update(hue_shift=25.0, lum_shift=0.0)
    assert _settings_json(expected) != _settings_json(native)
    assert module._safe_settings_differences(expected, native) == []
    assert equal(expected, native)
    assert equal({"value": 0}, {"value": 0.0})
    assert not equal({"x": True}, {"x": 1})
    assert not equal({"x": 0}, {"x": False})
    assert not equal({"x": 1}, {"x": 1, "extra": 2})
    assert not equal({"x": [1, 2]}, {"x": [1.0]})
    assert not equal({"x": "25"}, {"x": 25.0})
    assert not equal({"x": float("nan")}, {"x": float("nan")})


def test_point_color_interaction_cancel_restores_baseline_without_history(tmp_path):
    async def run():
        raw, _, children, files = await create(tmp_path, adaptive=True)
        try:
            handle, baseline = await raw.open_raw("pixel", files[0])
            child = children[0]
            child.photos[1]["settings"]["point_colors"] = [point_color()]
            baseline = await raw.get_settings(handle)
            interaction_id = await raw.begin_point_color_interaction(handle, "pointColor.0.range", baseline.revision)
            update = await raw.update_point_color_interaction(handle, interaction_id, baseline.revision, 1, 63.25)
            await update.preview_ticket
            restored = await raw.cancel_point_color_interaction(handle, interaction_id, baseline.revision)
            assert restored.settings == baseline.settings
            assert child.interaction is None and child.interaction_history == []
            assert raw.status().edits == 0
        finally:
            await raw.close()
    asyncio.run(run())


def test_point_color_interaction_reset_drops_preview_owner_and_rejects_old_id(tmp_path):
    async def run():
        raw, _, children, files = await create(tmp_path, adaptive=True)
        try:
            handle, baseline = await raw.open_raw("pixel", files[0])
            child = children[0]
            child.photos[1]["settings"]["point_colors"] = [point_color()]
            baseline = await raw.get_settings(handle)
            interaction_id = await raw.begin_point_color_interaction(handle, "pointColor.0.hueShift", baseline.revision)
            update = await raw.update_point_color_interaction(handle, interaction_id, baseline.revision, 1, 19.5,
                max_side=512)
            old_ticket = update.preview_ticket

            await raw.reset_session(restore_active=False)
            assert raw._point_color_interaction is None
            assert await old_ticket is SUPERSEDED
            with pytest.raises(LightCraftError, match="raw_point_color_interaction_stale"):
                await raw.update_point_color_interaction(handle, interaction_id, baseline.revision, 2, 24.)

            next_handle, next_snapshot = await raw.open_raw("other", files[1])
            assert next_handle.source_key == "other" and next_snapshot.settings["point_colors"] == []
        finally:
            await raw.close()
    asyncio.run(run())


@pytest.mark.parametrize("fault,expected_field,expected_value,actual_value", [
    ("noop", "point_colors[0].hue_shift", 19.5, 0.),
    ("other_setting_changed", "light.exposure", 0., 1.),
])
def test_failed_point_color_interaction_logs_limited_readback_difference_and_does_not_promote_draft(
        tmp_path, monkeypatch, fault, expected_field, expected_value, actual_value):
    async def run():
        raw, _, children, files = await create(tmp_path, adaptive=True)
        try:
            handle, baseline = await raw.open_raw("pixel", files[0])
            child = children[0]
            child.photos[1]["settings"]["point_colors"] = [point_color()]
            baseline = await raw.get_settings(handle)
            interaction_id = await raw.begin_point_color_interaction(handle, "pointColor.0.hueShift", baseline.revision)
            if fault == "noop":
                child.point_control_noop = True
            else:
                child.point_control_fault = fault
            logged = []
            monkeypatch.setattr(module, "lightcraft_log", lambda event, **context: logged.append((event, context)))
            with pytest.raises(LightCraftError, match="raw_point_color_control_mismatch"):
                await raw.update_point_color_interaction(handle, interaction_id, baseline.revision, 1, 19.5)
            event, context = next(item for item in logged if item[0] == "raw.pointColor.readbackMismatch")
            difference = next(item for item in context["mismatchFields"] if item["field"] == expected_field)
            assert (difference["expected"], difference["actual"]) == (expected_value, actual_value)
            assert raw._point_color_interaction.state == "failed"
            assert raw._photos["pixel"].settings_json == _settings_json(baseline.settings)

            await raw.reset_session(restore_active=False)
            assert raw._point_color_interaction is None
            next_handle, next_snapshot = await raw.open_raw("other", files[1])
            assert next_handle.source_key == "other" and next_snapshot.settings["point_colors"] == []
        finally:
            await raw.close()
    asyncio.run(run())


def test_point_color_interaction_close_drops_owner_and_completes_preview_ticket(tmp_path):
    async def run():
        raw, _, children, files = await create(tmp_path, adaptive=True)
        try:
            handle, baseline = await raw.open_raw("pixel", files[0])
            child = children[0]
            child.photos[1]["settings"]["point_colors"] = [point_color()]
            baseline = await raw.get_settings(handle)
            interaction_id = await raw.begin_point_color_interaction(handle, "pointColor.0.hueShift", baseline.revision)
            update = await raw.update_point_color_interaction(handle, interaction_id, baseline.revision, 1, 19.5,
                max_side=512)
            old_ticket = update.preview_ticket

            await raw.close()
            assert raw._point_color_interaction is None
            assert await old_ticket is SUPERSEDED
            with pytest.raises(LightCraftError, match="raw_point_color_interaction_stale"):
                await raw.update_point_color_interaction(handle, interaction_id, baseline.revision, 2, 24.)
        finally:
            await raw.close()
    asyncio.run(run())


def test_curve_interaction_coalesces_pending_updates_and_cancel_restores_baseline(tmp_path):
    async def run():
        raw, manager, children, files = await create(tmp_path, adaptive=True)
        try:
            handle, baseline = await raw.open_raw("pixel", files[0])
            child = children[0]
            interaction_id = await raw.begin_curve_interaction(handle, "blue", baseline.revision)
            started, release = asyncio.Event(), asyncio.Event()
            original = manager._raw_command
            first = True

            async def delayed(generation, command, params, *, timeout=None):
                nonlocal first
                if command == "develop.curve" and first:
                    first = False
                    started.set()
                    await release.wait()
                return await original(generation, command, params, timeout=timeout)

            manager._raw_command = delayed
            p1, p2, p3 = ([[0, 0], [.3, .2], [1, 1]], [[0, 0], [.4, .4], [1, 1]], [[0, 0], [.7, .9], [1, 1]])
            t1 = asyncio.create_task(raw.update_curve_interaction(handle, interaction_id, baseline.revision, p1))
            await asyncio.wait_for(started.wait(), 1)
            t2 = asyncio.create_task(raw.update_curve_interaction(handle, interaction_id, baseline.revision, p2))
            t3 = asyncio.create_task(raw.update_curve_interaction(handle, interaction_id, baseline.revision, p3))
            await asyncio.sleep(0)
            release.set()
            r1, r2, r3 = await asyncio.gather(t1, t2, t3)
            assert r1 is SUPERSEDED and r2 is SUPERSEDED
            assert r3.applied and r3.settings["curve"]["blue"][1]["y"] == .9
            assert [entry["points"] for entry in child.curve_updates] == [p1, p3]
            await r3.preview_ticket
            final_points = [[0, 0], [.8, .7], [1, 1]]
            await raw.end_curve_interaction(handle, interaction_id, baseline.revision, final_points)
            assert [entry["points"] for entry in child.curve_updates] == [p1, p3, final_points]

            # A second interaction exercises cancel and leaves the durable baseline untouched.
            current = raw._photos["pixel"]
            # The finalized owner deliberately fences operations until the history owner confirms it.
            raw.confirm_curve_interaction(handle, interaction_id, baseline.revision)
            next_revision = current.applied_revision
            before = current.settings_json
            second_id = await raw.begin_curve_interaction(handle, "green", next_revision)
            await raw.update_curve_interaction(handle, second_id, next_revision, [[0, 0], [.5, .1], [1, 1]])
            restored = await raw.cancel_curve_interaction(handle, second_id, next_revision)
            assert restored.settings == json.loads(before)
            assert current.settings_json == before and current.applied_revision == next_revision
            assert child.interaction is None
        finally:
            await raw.close()
    asyncio.run(run())


def test_curve_interaction_discards_preview_from_superseded_sequence(tmp_path):
    async def run():
        raw, manager, children, files = await create(tmp_path, adaptive=True)
        try:
            handle, baseline = await raw.open_raw("pixel", files[0])
            child = children[0]
            interaction_id = await raw.begin_curve_interaction(handle, "master", baseline.revision)
            child.gate = asyncio.Event()
            first = await raw.update_curve_interaction(handle, interaction_id, baseline.revision,
                                                       [[0, 0], [.4, .3], [1, 1]])
            await asyncio.wait_for(child.render_started.wait(), 2)
            second_task = asyncio.create_task(raw.update_curve_interaction(handle, interaction_id,
                baseline.revision, [[0, 0], [.65, .85], [1, 1]]))
            await asyncio.sleep(0)
            child.gate.set()
            second = await asyncio.wait_for(second_task, 3)
            assert (await first.preview_ticket) is SUPERSEDED
            final_frame = await second.preview_ticket
            assert isinstance(final_frame, PreviewFrame)
            assert final_frame.interaction_sequence == second.sequence
            assert first.preview_ticket.interaction_sequence < final_frame.interaction_sequence
            assert raw._photos["pixel"].applied_revision == baseline.revision
            await raw.cancel_curve_interaction(handle, interaction_id, baseline.revision)
        finally:
            await raw.close()
    asyncio.run(run())


def test_curve_interaction_begin_failure_preview_failure_and_close_cleanup(tmp_path):
    async def run():
        raw, manager, children, files = await create(tmp_path, adaptive=True)
        try:
            handle, baseline = await raw.open_raw("pixel", files[0])
            child = children[0]
            child.fail_commands.add("develop.beginInteraction")
            with pytest.raises(LightCraftError):
                await raw.begin_curve_interaction(handle, "red", baseline.revision)
            assert raw._curve_interaction.state == "cancelled"
            child.fail_commands.clear()

            rejected_id = await raw.begin_curve_interaction(handle, "red", baseline.revision)
            child.fail_commands.add("develop.curve")
            with pytest.raises(LightCraftError):
                await raw.update_curve_interaction(handle, rejected_id, baseline.revision,
                                                   [[0, 0], [.5, .55], [1, 1]])
            assert raw._curve_interaction.state == "open"
            child.fail_commands.clear()
            await raw.cancel_curve_interaction(handle, rejected_id, baseline.revision)

            interaction_id = await raw.begin_curve_interaction(handle, "red", baseline.revision)
            child.preview_error_code = "preview_rejected"
            points = [[0, 0], [.5, .6], [1, 1]]
            update = await raw.update_curve_interaction(handle, interaction_id, baseline.revision, points)
            with pytest.raises(LightCraftError):
                await update.preview_ticket
            child.preview_error_code = None
            result = await raw.end_curve_interaction(handle, interaction_id, baseline.revision, points)
            assert result.settings["curve"]["red"][1]["y"] == .6
            assert raw._photos["pixel"].applied_revision == baseline.revision
            raw.confirm_curve_interaction(handle, interaction_id, baseline.revision)

            confirmed_revision = raw._photos["pixel"].applied_revision
            pending_id = await raw.begin_curve_interaction(handle, "green", confirmed_revision)
            await raw.close()
            assert raw._curve_interaction is None
            assert pending_id
        finally:
            if not raw._stop.is_set():
                await raw.close()
    asyncio.run(run())


def test_curve_interaction_transport_failure_and_reset_release_owner(tmp_path):
    async def run():
        raw, manager, children, files = await create(tmp_path, adaptive=True)
        try:
            handle, baseline = await raw.open_raw("pixel", files[0])
            interaction_id = await raw.begin_curve_interaction(handle, "green", baseline.revision)
            original = manager._raw_command

            async def broken(generation, command, params, *, timeout=None):
                if command == "develop.curve":
                    raise MCPTransportError("native_result_unknown")
                return await original(generation, command, params, timeout=timeout)

            manager._raw_command = broken
            with pytest.raises(MCPTransportError):
                await raw.update_curve_interaction(handle, interaction_id, baseline.revision,
                                                   [[0, 0], [.5, .7], [1, 1]])
            assert raw._curve_interaction.state == "failed"
            assert raw._photos["pixel"].settings_json == _settings_json(baseline.settings)
            manager._raw_command = original
            refreshed = await raw.reset_session()
            assert refreshed is not None and raw._curve_interaction is None
            assert raw._photos["pixel"].settings_json == _settings_json(baseline.settings)
        finally:
            await raw.close()
    asyncio.run(run())


def test_unbounded_native_residency_keeps_existing_photo_editable_and_previewable(tmp_path):
    async def run():
        raw, manager, children, files = await create(tmp_path)
        try:
            first, snapshot = await raw.open_raw("pixel", files[0])
            second, _ = await raw.open_raw("pentax", files[1])
            await raw.select(first)
            old_epoch = raw.status().selection_epoch
            third, _ = await raw.open_raw("third", files[2])
            assert third.generation == first.generation and raw.status().resident_count == 3
            assert raw.status().selection_epoch > old_epoch
            old_epoch = raw.status().selection_epoch
            with pytest.raises(LightCraftError):
                await raw.open_raw("bad-path", tmp_path / "missing.DNG")
            assert raw.status().selection_epoch == old_epoch
            await raw.select(first)
            changed = await raw.set_controls(first, {"light.exposure": .75}, snapshot.revision)
            frame = await raw.request_preview(first, changed.revision)
            assert frame.data.startswith(b"\x89PNG") and frame.handle == first
            assert raw.status().resident_count == 3
        finally:
            await raw.close()
    asyncio.run(run())


def test_reopen_rotates_token_and_reuses_photo_without_import(tmp_path):
    async def run():
        raw, _, children, files = await create(tmp_path)
        try:
            old, _ = await raw.open_raw("same", files[0])
            children[0].lens_profile_info["profileName"] = "Updated Testcam 18-55mm"
            new, state = await raw.open_raw("same", files[0])
            assert new.document_token != old.document_token
            assert sum(c == "library.import" for c, _ in children[0].commands) == 1
            refreshes = [(command, params) for command, params in children[0].commands
                         if command == "library.refreshLensProfiles"]
            assert refreshes == [("library.refreshLensProfiles", {"ids": [1], "all": True})]
            assert state.lens_profile_info["profileName"] == "Updated Testcam 18-55mm"
            with pytest.raises(LightCraftError, match="raw_stale_handle"):
                await raw.get_settings(old)
            assert (await raw.get_settings(new)).handle == new
        finally:
            await raw.close()
    asyncio.run(run())


def test_a_b_a_reuses_resident_and_restores_import_snapshot(tmp_path):
    async def run():
        raw, _, children, files = await create(tmp_path)
        try:
            a, initial_a = await raw.open_raw("a", files[0])
            edited_a = await raw.set_controls(a, {"light.exposure": 2.}, initial_a.revision)
            await raw.open_raw("b", files[1])
            reopened_a, state_a = await raw.open_raw("a", files[0])
            assert reopened_a.generation == a.generation
            assert reopened_a.document_token != a.document_token
            assert state_a.settings == edited_a.settings
            assert sum(name == "library.import" for name, _ in children[0].commands) == 2
            defaults = await raw.restore_import_defaults(reopened_a, state_a.revision)
            assert defaults.settings == json.loads(raw._photos["a"].import_settings_json)
        finally:
            await raw.close()
    asyncio.run(run())


def test_native_rejected_import_does_not_desynchronize_known_residents(tmp_path):
    async def run():
        raw, manager, children, files = await create(tmp_path)
        child = children[0]
        handle, _ = await raw.open_raw("existing", files[0])
        child.eviction_on_import = True
        try:
            with pytest.raises(LightCraftError, match="raw_import_failed"):
                await raw.open_raw("new", files[1])
            assert manager.status().state == "ready"
            assert raw.status().state == "synced" and raw._photos["existing"].photo_id == 1
            assert (await raw.get_settings(handle)).handle == handle
        finally:
            await raw.close()
    asyncio.run(run())


def test_partial_failure_applies_confirmed_retirements_before_recovery(tmp_path):
    async def run():
        raw, _, children, files = await create(tmp_path)
        try:
            handle, _ = await raw.open_raw("a", files[0])
            await raw.release_photo(handle)
            child = children[0]
            child.eviction_on_import = True
            child.partial_failure = True
            with pytest.raises(LightCraftError, match="raw_import_failed"):
                await raw.open_raw("b", files[1])
            assert raw.status().state == "desynchronized"
            assert raw.status().resident_count == 0
            assert raw._photos["a"].photo_id is None
            assert child.resident_results[-1][1] == {
                "status": "partial_failure", "importedIds": [], "retiredIds": [1],
                "error": "fixture import failure"}
        finally:
            await raw.close()
    asyncio.run(run())


@pytest.mark.parametrize("kind,preview_only", [("image", None), ("raw", "embedded")])
def test_native_image_and_preview_only_imports_are_accepted(tmp_path, kind, preview_only):
    async def run():
        raw, _, children, files = await create(tmp_path)
        children[0].kind = kind
        children[0].preview_only = preview_only
        try:
            handle, snapshot = await raw.open_raw("native-source", files[0])
            assert snapshot.handle == handle
            assert snapshot.revision == 1
            assert raw.status().state == "synced"
        finally:
            await raw.close()
    asyncio.run(run())


def test_duplicate_and_fingerprint_changes_require_explicit_reset(tmp_path):
    async def run():
        raw, _, _, files = await create(tmp_path)
        try:
            await raw.open_raw("first", files[0])
            files[1].write_bytes(files[0].read_bytes())
            with pytest.raises(LightCraftError, match="raw_duplicate_source"):
                await raw.open_raw("alias", files[1])
            assert raw.status().resident_count == 1
            files[0].write_bytes(b"changed content")
            with pytest.raises(LightCraftError, match="raw_source_changed"):
                await raw.open_raw("first", files[0])
        finally:
            await raw.close()
    asyncio.run(run())


def test_wb_process_restore_and_partial_failure(tmp_path):
    async def run():
        raw, _, children, files = await create(tmp_path)
        try:
            handle, initial = await raw.open_raw("raw", files[0])
            with pytest.raises(LightCraftError, match="raw_wb_scale_required"):
                await raw.merge_settings(handle, {"wb": {"temp": 5500}}, initial.revision)
            state = await raw.merge_settings(handle, {"process": 1, "wb": {"temp": 5500, "scale": "legacy"}}, initial.revision)
            assert state.settings["process"] == 1 and state.settings["wb"]["scale"] == "legacy"
            newer = await raw.set_controls(handle, {"light.exposure": .5}, state.revision)
            restored = await raw.restore_settings(handle, state, newer.revision)
            assert restored.settings == state.settings
            child = children[0]
            child.fail_get = True
            with pytest.raises(LightCraftError, match="lightcraft_tool_error"):
                await raw.set_controls(handle, {"light.exposure": 1}, restored.revision)
            assert raw.status().state == "desynchronized"
            with pytest.raises(LightCraftError, match="raw_desynchronized"):
                raw.request_preview(handle, restored.revision)
            child.fail_get = False
            recovered = await raw.get_settings(handle)
            assert recovered.settings["light"]["exposure"] == 1
            child.mismatch = True
            with pytest.raises(LightCraftError, match="raw_restore_mismatch"):
                await raw.restore_settings(handle, initial, recovered.revision)
            assert raw.status().state == "desynchronized"
        finally:
            await raw.close()
    asyncio.run(run())


def test_preview_coalesces_latest_and_never_returns_running_stale_bytes(tmp_path):
    async def run():
        raw, _, children, files = await create(tmp_path)
        try:
            handle, settings = await raw.open_raw("raw", files[0])
            child = children[0]
            child.gate = asyncio.Event()
            a = raw.request_preview(handle, settings.revision)
            await child.render_started.wait()
            b = raw.request_preview(handle, settings.revision)
            c = raw.request_preview(handle, settings.revision)
            assert await b is SUPERSEDED
            assert raw.status().preview_running and raw.status().preview_pending
            child.gate.set()
            assert await a is SUPERSEDED
            latest = await c
            assert isinstance(latest, PreviewFrame) and latest.sequence == c.sequence
            assert child.render_count == 2 and child.max_inflight == 1
        finally:
            await raw.close()
    asyncio.run(run())


@pytest.mark.parametrize("action", ["cancel", "replace", "reset", "close"])
def test_preview_worker_rechecks_pending_ticket_after_control_wait(tmp_path, action):
    async def run():
        raw, _, children, files = await create(tmp_path)
        reservation = False
        try:
            handle, settings = await raw.open_raw("raw", files[0])
            raw.reserve_control()
            reservation = True
            stale = raw.request_preview(handle, settings.revision)
            await asyncio.sleep(0)
            worker = raw._worker
            assert worker is not None and not worker.done()

            if action == "cancel":
                raw.cancel_preview(handle, "after", 0)
                raw.release_control()
                reservation = False
            elif action == "replace":
                replacement = raw.request_preview(handle, settings.revision)
                assert await stale is SUPERSEDED
                raw.release_control()
                reservation = False
                assert isinstance(await replacement, PreviewFrame)
            elif action == "reset":
                reset = asyncio.create_task(raw.reset_session())
                await asyncio.sleep(0)
                restored = await reset
                assert restored is not None and not raw._control_idle.is_set()
                raw.release_control()
                reservation = False
            else:
                await raw.close()
                reservation = False

            assert await stale is SUPERSEDED
            await worker
            assert worker.done()
            assert children[0].render_count == (1 if action == "replace" else 0)

            if action == "cancel":
                fresh = raw.request_preview(handle, settings.revision)
                assert isinstance(await fresh, PreviewFrame)
                assert children[0].render_count == 1
            elif action == "reset":
                current = await raw.get_settings(restored)
                fresh = raw.request_preview(restored, current.revision)
                assert isinstance(await fresh, PreviewFrame)
                assert children[-1].render_count == 1
        finally:
            if reservation:
                raw.release_control()
            await raw.close()
    asyncio.run(run())


@pytest.mark.parametrize("change", ["edit", "switch", "reopen"])
def test_inflight_preview_is_discarded_on_edit_or_A_B_A_or_reopen(tmp_path, change):
    async def run():
        raw, _, children, files = await create(tmp_path)
        try:
            a, _ = await raw.open_raw("a", files[0])
            b, _ = await raw.open_raw("b", files[1])
            state = await raw.select(a)
            child = children[0]
            child.gate = asyncio.Event()
            old = raw.request_preview(a, state.revision)
            await child.render_started.wait()
            if change == "edit":
                operation = asyncio.create_task(raw.set_controls(a, {"light.exposure": .5}, state.revision))
            elif change == "switch":
                operation = asyncio.create_task(raw.select(b))
            else:
                operation = asyncio.create_task(raw.open_raw("a", files[0]))
            await asyncio.sleep(.01)
            child.gate.set()
            assert await old is SUPERSEDED
            new_state = await operation
            if change == "switch":
                await raw.select(a)
            elif change == "reopen":
                with pytest.raises(LightCraftError, match="raw_stale_handle"):
                    await raw.get_settings(a)
            else:
                assert new_state.settings["light"]["exposure"] == .5
        finally:
            await raw.close()
    asyncio.run(run())


def test_cancelled_ticket_does_not_cancel_mcp_and_errors_are_redacted(tmp_path):
    async def run():
        raw, manager, children, files = await create(tmp_path)
        try:
            handle, settings = await raw.open_raw("raw", files[0])
            child = children[0]
            child.gate = asyncio.Event()
            ticket = raw.request_preview(handle, settings.revision)
            waiter = asyncio.create_task(ticket.wait())
            await child.render_started.wait()
            waiter.cancel()
            with pytest.raises(asyncio.CancelledError):
                await waiter
            assert manager.status().state == "ready"
            child.gate.set()
            await until(lambda: raw._worker.done())
            assert manager.status().state == "ready" and ticket._future.result() is SUPERSEDED
            child.raw_tool_error = True
            with pytest.raises(LightCraftError, match="^lightcraft_tool_error$"):
                await raw.request_preview(handle, settings.revision)
            assert manager.status().state == "ready"
        finally:
            await raw.close()
    asyncio.run(run())


@pytest.mark.parametrize("mode", ["kill", "timeout", "image"])
def test_runtime_failures_mark_lost_and_release_all_tickets(tmp_path, mode):
    async def run():
        raw, _, children, files = await create(tmp_path,
            timeouts=RawTimeouts(admission=.5, command=.5, import_raw=1, preview=.05, validation=.5, ready=1))
        try:
            handle, settings = await raw.open_raw("raw", files[0])
            child = children[0]
            child.gate = asyncio.Event() if mode != "image" else None
            child.bad_image = mode == "image"
            ticket = raw.request_preview(handle, settings.revision)
            await child.render_started.wait()
            if mode == "kill":
                child.exit(17)
            with pytest.raises(LightCraftError):
                await ticket
            assert raw.status().state == "lost"
            with pytest.raises(LightCraftError, match="raw_session_lost"):
                raw.request_preview(handle, settings.revision)
            assert len(children) == 1
        finally:
            await raw.close()
    asyncio.run(run())


def test_reset_restores_active_and_invalidates_old_generation_handles(tmp_path):
    async def run():
        raw, manager, children, files = await create(tmp_path)
        try:
            a, initial = await raw.open_raw("a", files[0])
            expected = await raw.set_controls(a, {"light.exposure": .5}, initial.revision)
            b, _ = await raw.open_raw("b", files[1])
            await raw.select(a)
            old_session = manager._session
            new = await raw.reset_session()
            assert new.generation == 2 and new.document_token != a.document_token
            assert (await raw.get_settings(new)).settings == expected.settings
            assert_reaped(old_session)
            assert children[1].photos[1]["settings"]["light"]["exposure"] == .5
            with pytest.raises(LightCraftError, match="raw_stale_handle"):
                await raw.get_settings(a)
            with pytest.raises(LightCraftError, match="raw_stale_handle"):
                await raw.get_settings(b)
            reopened, _ = await raw.open_raw("b", files[1])
            assert reopened.generation == 2 and raw.status().resident_count == 2
            assert raw.status().edits == 0
        finally:
            await raw.close()
    asyncio.run(run())


def test_external_restart_never_migrates_old_operations_and_edit_limit(tmp_path, monkeypatch):
    async def run():
        raw, manager, _, files = await create(tmp_path)
        try:
            handle, snapshot = await raw.open_raw("raw", files[0])
            monkeypatch.setattr(module, "MAX_EDITS", 1)
            changed = await raw.set_controls(handle, {"light.exposure": .5}, snapshot.revision)
            with pytest.raises(LightCraftError, match="raw_session_edit_limit"):
                await raw.set_controls(handle, {"light.exposure": 1}, changed.revision)
            await manager.restart()
            await until(lambda: manager.status().state == "ready")
            assert raw.status().state == "lost"
            with pytest.raises(LightCraftError, match="raw_session_lost"):
                await raw.get_settings(handle)
        finally:
            await raw.close()
    asyncio.run(run())


def test_image_validation_cancel_is_owned_and_next_preview_waits(tmp_path, monkeypatch):
    entered, release = threading.Event(), threading.Event()
    original = module._validate_png

    def validate(*args):
        entered.set()
        release.wait(3)
        return original(*args)

    monkeypatch.setattr(module, "_validate_png", validate)

    async def run():
        raw, manager, children, files = await create(tmp_path)
        handle, snapshot = await raw.open_raw("raw", files[0])
        ticket = raw.request_preview(handle, snapshot.revision)
        try:
            await until(entered.is_set)
            raw.request_preview(handle, snapshot.revision)
            assert children[0].render_count == 1
            closing = asyncio.create_task(raw.close())
            await asyncio.sleep(.02)
            assert not closing.done()
            closing.cancel()
            release.set()
            with pytest.raises(asyncio.CancelledError):
                await closing
            assert manager.status().state == "stopped"
            assert raw._validation is None and raw._worker.done()
            with pytest.raises(LightCraftError):
                await ticket
            await raw.close()
        finally:
            release.set()
            await raw.close()
    asyncio.run(run())


@pytest.mark.parametrize("invalid", ["base64", "mime", "metadata", "missing", "multiple", "id", "dimensions",
                                   "histogram_missing", "histogram_bins", "histogram_negative", "histogram_float",
                                   "histogram_overflow", "waveform_missing", "waveform_extra", "waveform_prefix",
                                   "waveform_v1_prefix", "waveform_length", "waveform_legacy_length",
                                   "waveform_padding", "waveform_noncanonical", "waveform_non_ascii", "waveform_character", "waveform_whitespace",
                                   "waveform_type", "waveform_text_type", "waveform_order",
                                   "vectorscope_missing", "vectorscope_extra", "vectorscope_prefix",
                                   "vectorscope_length", "vectorscope_padding", "vectorscope_noncanonical",
                                   "vectorscope_character", "vectorscope_type", "vectorscope_text_type",
                                   "vectorscope_order", "private_vectorscope_metadata",
                                   "truncated", "crc", "trailing", "huge", "structured"])
def test_png_response_validation(invalid):
    result = image_result()
    image, text = result["content"][:2]
    if invalid == "base64": image["data"] = "!@#="
    elif invalid == "mime": image["mimeType"] = "image/jpeg"
    elif invalid == "metadata": text["text"] = "x" * (module.MAX_METADATA_BYTES + 1)
    elif invalid == "missing": result["content"] = [text]
    elif invalid == "multiple": result["content"].append(image.copy())
    elif invalid == "id": text["text"] = json.dumps({"id": True, "width": 16, "height": 12})
    elif invalid == "dimensions": text["text"] = json.dumps({"id": 1, "width": 15, "height": 12})
    elif invalid == "truncated": image["data"] = base64.b64encode(png()[:-12]).decode()
    elif invalid == "crc": image["data"] = base64.b64encode(png()[:-1] + b"x").decode()
    elif invalid == "trailing": image["data"] = base64.b64encode(png() + b"junk").decode()
    elif invalid == "huge": image["data"] = "a" * (module.MAX_BASE64_CHARS + 1)
    elif invalid == "structured": result["structuredContent"] = {}
    elif invalid == "waveform_missing": result["content"].pop()
    elif invalid == "waveform_extra": result["content"].append(result["content"][2].copy())
    elif invalid == "waveform_prefix": result["content"][2]["text"] = "wrong:" + result["content"][2]["text"].split(":", 1)[1]
    elif invalid == "waveform_v1_prefix":
        result["content"][2]["text"] = "genzoroom-waveform-v1:" + result["content"][2]["text"].split(":", 1)[1]
    elif invalid == "waveform_length": result["content"][2]["text"] = result["content"][2]["text"][:-4]
    elif invalid == "waveform_legacy_length":
        result["content"][2]["text"] = module.WAVEFORM_PREFIX + base64.b64encode(bytes(49_152)).decode("ascii")
    elif invalid == "waveform_padding": result["content"][2]["text"] = result["content"][2]["text"][:-2] + "=A"
    elif invalid == "waveform_noncanonical":
        encoded = base64.b64encode(bytes(module.WAVEFORM_BYTES)).decode("ascii")
        result["content"][2]["text"] = module.WAVEFORM_PREFIX + encoded[:-3] + "B=="
    elif invalid == "waveform_non_ascii": result["content"][2]["text"] = result["content"][2]["text"][:-1] + "é"
    elif invalid == "waveform_character": result["content"][2]["text"] = result["content"][2]["text"][:-1] + "!"
    elif invalid == "waveform_whitespace": result["content"][2]["text"] = result["content"][2]["text"][:-1] + " "
    elif invalid == "waveform_type": result["content"][2]["type"] = "image"
    elif invalid == "waveform_text_type": result["content"][2]["text"] = None
    elif invalid == "waveform_order": result["content"][1], result["content"][2] = result["content"][2], result["content"][1]
    elif invalid == "vectorscope_missing": result["content"].pop()
    elif invalid == "vectorscope_extra": result["content"].append(result["content"][3].copy())
    elif invalid == "vectorscope_prefix": result["content"][3]["text"] = "wrong:" + result["content"][3]["text"].split(":", 1)[1]
    elif invalid == "vectorscope_length": result["content"][3]["text"] = result["content"][3]["text"][:-4]
    elif invalid == "vectorscope_padding": result["content"][3]["text"] = result["content"][3]["text"][:-2] + "=A"
    elif invalid == "vectorscope_noncanonical":
        encoded = base64.b64encode(bytes(module.VECTORSCOPE_BYTES)).decode("ascii")
        result["content"][3]["text"] = module.VECTORSCOPE_PREFIX + encoded[:-3] + "B=="
    elif invalid == "vectorscope_character": result["content"][3]["text"] = result["content"][3]["text"][:-3] + "!="
    elif invalid == "vectorscope_type": result["content"][3]["type"] = "image"
    elif invalid == "vectorscope_text_type": result["content"][3]["text"] = None
    elif invalid == "vectorscope_order": result["content"][2], result["content"][3] = result["content"][3], result["content"][2]
    elif invalid == "private_vectorscope_metadata":
        metadata = json.loads(text["text"])
        metadata["_genzoroom_vectorscope"] = "private"
        text["text"] = json.dumps(metadata)
    elif invalid.startswith("histogram_"):
        metadata = json.loads(text["text"])
        if invalid == "histogram_missing": metadata.pop("histogram")
        elif invalid == "histogram_bins": metadata["histogram"]["r"].pop()
        elif invalid == "histogram_negative": metadata["histogram"]["r"][30] = -1
        elif invalid == "histogram_float": metadata["histogram"]["g"][50] = 192.0
        elif invalid == "histogram_overflow": metadata["histogram"]["samples"] = 2**32
        text["text"] = json.dumps(metadata)
    with pytest.raises(LightCraftError, match="^lightcraft_invalid_preview$"):
        _validate_png(result, 1, 1024)


def test_max_sample_histogram_fits_existing_preview_metadata_limit():
    result = image_result(w=1024, h=1024)
    text = result["content"][1]
    metadata = json.loads(text["text"])
    for channel in ("r", "g", "b", "luma"):
        metadata["histogram"][channel] = [3906] * 256
        metadata["histogram"][channel][0] += 64
    metadata["histogram"]["samples"] = 1_000_000
    text["text"] = json.dumps(metadata, indent=2)
    assert len(text["text"].encode("utf-8")) < module.MAX_METADATA_BYTES
    validated = _validate_png(result, 1, 1024)
    assert len(validated[4].histogram) == module.HISTOGRAM_BYTES


def test_histogram_validator_does_not_recheck_native_bin_sum():
    result = image_result()
    text = result["content"][1]
    metadata = json.loads(text["text"])
    metadata["histogram"]["samples"] = 191
    text["text"] = json.dumps(metadata)
    validated = _validate_png(result, 1, 1024)
    expected_histogram = bytearray(module.HISTOGRAM_BYTES)
    for offset in (30, 256 + 50, 512 + 80, 768 + 42):
        expected_histogram[offset * 4:offset * 4 + 4] = (192).to_bytes(4, "little")
    expected_histogram[-4:] = (191).to_bytes(4, "little")
    assert validated[4].histogram == bytes(expected_histogram)
    assert validated[4].waveform == _WAVEFORM_FIXTURE
    assert validated[4].vectorscope == _VECTORSCOPE_FIXTURE


def test_special_whole_preview_validates_histogram_without_packing_scope(monkeypatch):
    packed_formats = []
    original_pack = module.struct.pack
    def track_pack(format, *values):
        packed_formats.append(format)
        return original_pack(format, *values)
    monkeypatch.setattr(module.struct, "pack", track_pack)

    result = image_result()
    result["content"] = result["content"][:2]
    validated = _validate_png(result, 1, 1024, include_scope=False)
    assert validated[4] is None
    assert "<1025I" not in packed_formats

    invalid_histogram = image_result()
    invalid_histogram["content"] = invalid_histogram["content"][:2]
    metadata = json.loads(invalid_histogram["content"][1]["text"])
    metadata["histogram"]["r"][30] = -1
    invalid_histogram["content"][1]["text"] = json.dumps(metadata)
    with pytest.raises(LightCraftError, match="^lightcraft_invalid_preview$"):
        _validate_png(invalid_histogram, 1, 1024, include_scope=False)
    assert "<1025I" not in packed_formats

    result["content"].extend([
        {"type": "text", "text": module.WAVEFORM_PREFIX + base64.b64encode(bytes(module.WAVEFORM_BYTES)).decode("ascii")},
        {"type": "text", "text": module.VECTORSCOPE_PREFIX + base64.b64encode(bytes(module.VECTORSCOPE_BYTES)).decode("ascii")},
    ])
    with pytest.raises(LightCraftError, match="^lightcraft_invalid_preview$"):
        _validate_png(result, 1, 1024, include_scope=False)


@pytest.mark.parametrize(("metadata_key", "metadata_value", "argument"), [
    ("pointColorRangeIndex", 0, {"point_color_range_index": 0}),
    ("sharpenPreview", "grayscale", {"sharpen_preview": "grayscale"}),
])
def test_overlay_whole_preview_requires_two_contents(metadata_key, metadata_value, argument):
    result = image_result()
    scopes = result["content"][2:]
    result["content"] = result["content"][:2]
    text = result["content"][1]
    metadata = json.loads(text["text"])
    metadata[metadata_key] = metadata_value
    text["text"] = json.dumps(metadata)
    validated = _validate_png(result, 1, 1024, include_scope=False, **argument)
    assert validated[4] is None
    result["content"].extend(scopes)
    with pytest.raises(LightCraftError, match="^lightcraft_invalid_preview$"):
        _validate_png(result, 1, 1024, include_scope=False, **argument)


def test_png_pixel_bounds_before_load_and_encoded_limit(monkeypatch):
    result = image_result()
    huge_header = image_result(data=png(1025, 1))
    def forbidden(*args, **kwargs):
        pytest.fail("oversized header reached pixel allocation")
    monkeypatch.setattr(Image.Image, "load", forbidden)
    with pytest.raises(LightCraftError):
        _validate_png(huge_header, 1, 1024)
    result["content"][1]["text"] = json.dumps({"id": 1, "width": 1_000_000, "height": 1_000_000})
    with pytest.raises(LightCraftError):
        _validate_png(result, 1, 1024)
    monkeypatch.setattr(module, "MAX_IMAGE_BYTES", 20)
    with pytest.raises(LightCraftError):
        _validate_png(huge_header, 1, 1024)


@pytest.mark.parametrize("value", [{"process": float("nan")}, {"x": "s" * (module.MAX_PATCH_BYTES + 1)},
                                 {"x": {"nested": [float("inf")]}}])
def test_settings_reject_nonfinite_and_oversized_input(value):
    with pytest.raises(LightCraftError, match="raw_invalid_settings"):
        module._object_json(value, module.MAX_PATCH_BYTES)


def test_legacy_scale_and_process_are_compared_semantically():
    value = copy.deepcopy(DEFAULT)
    value["process"] = 1
    del value["wb"]["scale"]
    normalized = json.loads(_settings_json(value))
    assert normalized["process"] == 1 and normalized["wb"]["scale"] == "legacy"


def test_real_poc_limits_256_updates_and_two_retained_snapshots(tmp_path):
    async def run():
        raw, _, children, files = await create(tmp_path)
        try:
            handle, state = await raw.open_raw("a", files[0])
            for n in range(256):
                state = await raw.set_controls(handle, {"light.exposure": (n % 5) / 4}, state.revision)
            assert raw.status().edits == 256
            sent = len(children[0].commands)
            with pytest.raises(LightCraftError, match="raw_session_edit_limit"):
                await raw.set_controls(handle, {"light.exposure": 2}, state.revision)
            assert len(children[0].commands) == sent
            await raw.open_raw("b", files[1])
            await raw.reset_session(restore_active=False)
            third, _ = await raw.open_raw("c", files[2])
            assert third.generation == 2 and raw.status().resident_count == 1 and raw.status().edits == 0
        finally:
            await raw.close()
    asyncio.run(run())


def test_conflicting_mutations_are_not_coalesced_or_applied_to_wrong_photo(tmp_path):
    async def run():
        raw, _, children, files = await create(tmp_path)
        try:
            handle, state = await raw.open_raw("a", files[0])
            child = children[0]
            child.gate = asyncio.Event()
            old = raw.request_preview(handle, state.revision)
            await child.render_started.wait()
            a = asyncio.create_task(raw.set_controls(handle, {"light.exposure": .5}, state.revision))
            b = asyncio.create_task(raw.merge_settings(handle, {"light": {"contrast": 20}}, state.revision))
            await asyncio.sleep(.01)
            with pytest.raises(LightCraftError, match="raw_busy"):
                await raw.get_settings(handle)
            child.gate.set()
            assert await old is SUPERSEDED
            changed = await a
            with pytest.raises(LightCraftError, match="raw_revision_conflict"):
                await b
            assert changed.settings["light"] == DEFAULT["light"] | {"exposure": .5}
            assert (await raw.request_preview(handle, changed.revision)).revision == changed.revision
        finally:
            await raw.close()
    asyncio.run(run())


def test_cancel_transmitted_mutation_loses_session_without_retry(tmp_path):
    async def run():
        raw, manager, children, files = await create(tmp_path)
        try:
            handle, state = await raw.open_raw("a", files[0])
            child = children[0]
            original = child.respond
            written = asyncio.Event()
            def respond(message):
                if message.get("params", {}).get("arguments", {}).get("id") == "develop.set":
                    written.set()
                    return
                original(message)
            child.stdin.respond = respond
            operation = asyncio.create_task(raw.set_controls(handle, {"light.exposure": 1}, state.revision))
            await written.wait()
            operation.cancel()
            with pytest.raises(asyncio.CancelledError):
                await operation
            assert raw.status().state == "lost"
            await until(lambda: manager._session.reaped)
            assert len(children) == 1
        finally:
            await raw.close()
    asyncio.run(run())


@pytest.mark.parametrize("mode", ["close", "timeout", "failure"])
def test_file_inspection_is_bounded_and_close_does_not_wait_for_os_io(tmp_path, monkeypatch, mode):
    entered, release = threading.Event(), threading.Event()
    original = module._source_info
    def inspect(path):
        entered.set()
        if mode == "failure":
            raise OSError("PRIVATE C:/secret.raw")
        release.wait(3)
        return original(path)
    monkeypatch.setattr(module, "_source_info", inspect)

    async def run():
        raw, _, children, files = await create(tmp_path,
            timeouts=RawTimeouts(admission=.04, command=1, import_raw=1, preview=1, validation=1, ready=1))
        operation = asyncio.create_task(raw.open_raw("a", files[0]))
        try:
            await until(entered.is_set)
            if mode == "close":
                await asyncio.wait_for(raw.close(), .5)
                assert not release.is_set()
                with pytest.raises((LightCraftError, asyncio.CancelledError)):
                    await operation
            else:
                with pytest.raises(LightCraftError, match="raw_inspection_timeout" if mode == "timeout" else "raw_worker_failed"):
                    await operation
                assert not any(c == "library.import" for c, _ in children[0].commands)
                if mode == "timeout":
                    with pytest.raises(LightCraftError, match="raw_inspection_busy"):
                        await raw.open_raw("a", files[0])
        finally:
            release.set()
            await raw.close()
    asyncio.run(run())


def test_reset_rejects_changed_raw_and_closes_new_child(tmp_path):
    async def run():
        raw, manager, children, files = await create(tmp_path)
        try:
            await raw.open_raw("a", files[0])
            files[0].write_bytes(b"different")
            with pytest.raises(LightCraftError, match="raw_source_changed"):
                await raw.reset_session()
            assert raw.status().state == "lost"
            assert manager.status().state == "stopped" and all(c.returncode is not None for c in children)
        finally:
            await raw.close()
    asyncio.run(run())


@pytest.mark.parametrize("mode", ["close", "cancel"])
def test_reset_ready_wait_can_be_closed_or_cancelled_without_orphans(tmp_path, mode):
    async def run():
        raw, manager, children, files = await create(tmp_path)
        await raw.open_raw("a", files[0])
        original_spawn = manager._spawn
        async def spawn(*args, **kwargs):
            child = await original_spawn(*args, **kwargs)
            child.stall = "initialize"
            return child
        manager._spawn = spawn
        resetting = asyncio.create_task(raw.reset_session())
        try:
            await until(lambda: len(children) == 2)
            if mode == "close":
                await raw.close()
                with pytest.raises(LightCraftError, match="raw_closed"):
                    await resetting
            else:
                resetting.cancel()
                with pytest.raises(asyncio.CancelledError):
                    await resetting
                assert not raw._resetting
            assert manager.status().state == "stopped"
            assert all(c.returncode is not None for c in children)
        finally:
            await raw.close()
    asyncio.run(run())


def test_validation_deadline_aborts_connection_and_releases_retained_worker(tmp_path, monkeypatch):
    entered, release = threading.Event(), threading.Event()
    original = module._validate_png
    def validate(*args):
        entered.set()
        release.wait(3)
        return original(*args)
    monkeypatch.setattr(module, "_validate_png", validate)
    async def run():
        raw, manager, _, files = await create(tmp_path,
            timeouts=RawTimeouts(admission=.5, command=1, import_raw=1, preview=1, validation=.02, ready=1))
        try:
            handle, settings = await raw.open_raw("a", files[0])
            ticket = raw.request_preview(handle, settings.revision)
            await until(entered.is_set)
            await asyncio.sleep(.04)
            assert raw._validation is not None
            release.set()
            with pytest.raises(LightCraftError, match="lightcraft_preview_validation_timeout"):
                await ticket
            assert raw.status().state == "lost" and manager.status().state == "failed"
            assert raw._validation is None
        finally:
            release.set()
            await raw.close()
    asyncio.run(run())


def test_png_rejects_multiple_frames():
    output = io.BytesIO()
    first = Image.new("RGBA", (16, 12), "red")
    second = Image.new("RGBA", (16, 12), "blue")
    first.save(output, "PNG", save_all=True, append_images=[second])
    with pytest.raises(LightCraftError, match="lightcraft_invalid_preview"):
        _validate_png(image_result(data=output.getvalue()), 1, 1024)


def test_raw_diagnostics_never_record_paths_images_settings_or_upstream_text(tmp_path, monkeypatch):
    from backend_logging import backend_logger
    records = []
    monkeypatch.setattr(backend_logger, "add", lambda **kwargs: records.append(kwargs))
    async def run():
        raw, _, children, files = await create(tmp_path)
        try:
            handle, state = await raw.open_raw("safe-key", files[0])
            await raw.request_preview(handle, state.revision)
            children[0].raw_tool_error = True
            with pytest.raises(LightCraftError):
                await raw.request_preview(handle, state.revision)
        finally:
            await raw.close()
        encoded = json.dumps(records)
        assert str(files[0]) not in encoded
        assert all(term not in encoded for term in ("PRIVATE", "API_KEY", "secret", "base64", "light.exposure", "iVBOR"))
        assert any(r["event"] == "preview.completed" for r in records)
    asyncio.run(run())


def test_snapshot_cannot_follow_a_source_key_reused_for_different_bytes(tmp_path):
    async def run():
        raw, _, children, files = await create(tmp_path)
        try:
            _, old = await raw.open_raw("a", files[0])
            await raw.reset_session(restore_active=False)
            files[0].write_bytes(b"new original")
            handle, current = await raw.open_raw("a", files[0])
            count = len(children[-1].commands)
            with pytest.raises(LightCraftError, match="raw_source_changed"):
                await raw.restore_settings(handle, old, current.revision)
            assert len(children[-1].commands) == count
        finally:
            await raw.close()
    asyncio.run(run())


@pytest.mark.parametrize("path", ["relative.DNG", r"\\server\share\photo.DNG", r"\\.\NUL", "missing"])
def test_invalid_source_paths_do_not_reach_import(tmp_path, path):
    async def run():
        raw, _, children, files = await create(tmp_path)
        try:
            value = tmp_path / "missing.DNG" if path == "missing" else path
            with pytest.raises(LightCraftError):
                await raw.open_raw("a", value)
            assert not any(c == "library.import" for c, _ in children[0].commands)
        finally:
            await raw.close()
    asyncio.run(run())


@pytest.mark.parametrize("partial", [{"process": None}, {"process": True}, {"process": -1}, {"version": 2}])
def test_invalid_process_or_schema_never_silently_converts_to_v1(tmp_path, partial):
    async def run():
        raw, _, children, files = await create(tmp_path)
        try:
            handle, state = await raw.open_raw("a", files[0])
            before = len(children[0].commands)
            with pytest.raises(LightCraftError, match="raw_invalid_settings"):
                await raw.merge_settings(handle, partial, state.revision)
            assert len(children[0].commands) == before
        finally:
            await raw.close()
    asyncio.run(run())


@pytest.mark.parametrize("quality", [None, "full"])
@pytest.mark.parametrize("fault", [None, "size", "missing"])
def test_frame_only_whole_preview_uses_native_frame_without_adaptive_contract(tmp_path, fault, quality):
    async def run():
        raw, manager, children, files = await create(tmp_path)
        try:
            child = children[0]
            child.frame_supported = True
            child.frame_fault = fault
            handle, initial = await raw.open_raw("pixel", files[0])
            assert await manager._raw_frame_supported(handle.generation)
            assert not await manager._raw_preview_supported(handle.generation)
            with pytest.raises(LightCraftError, match="raw_preview_unsupported"):
                await manager._raw_preview(handle.generation, 1, 1024, timeout=1, quality="draft")
            ticket = raw.request_preview(handle, initial.revision, quality=quality)
            if fault:
                with pytest.raises(LightCraftError, match="lightcraft_invalid_preview"):
                    await ticket
            else:
                frame = await ticket
                assert frame.data.startswith(b"\x89PNG\r\n\x1a\n")
                assert (frame.width, frame.height) == (16, 12)
                assert frame.frame["geometryId"] == "a" * 64
                assert frame.frame["fullWidth"] == frame.width
                assert frame.frame["fullHeight"] == frame.height
                assert child.preview_arguments[-1] == {"id": 1, "max_side": 1024, "format": "png", "include_frame": True}
                assert not any(k in child.preview_arguments[-1] for k in ("quality", "preview_contract", "stage_cache"))
        finally:
            await raw.close()
            await manager.close()
    asyncio.run(run())


def test_frame_only_preview_discards_stale_response(tmp_path):
    async def run():
        raw, manager, children, files = await create(tmp_path)
        try:
            child = children[0]
            child.frame_supported = True
            handle, settings = await raw.open_raw("pixel", files[0])
            child.gate = asyncio.Event()
            old = raw.request_preview(handle, settings.revision, quality="full")
            await child.render_started.wait()
            latest = raw.request_preview(handle, settings.revision, quality="full")
            child.gate.set()
            assert await old is SUPERSEDED
            frame = await latest
            assert frame.sequence == latest.sequence
            assert frame.frame["geometryId"] == "a" * 64
            assert child.max_inflight == 1
        finally:
            await raw.close()
            await manager.close()
    asyncio.run(run())
