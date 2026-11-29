import base64
import importlib.util
from pathlib import Path

import pytest


SPEC = importlib.util.spec_from_file_location('lightcraft_build_probe', Path(__file__).with_name('build.py'))
BUILD = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(BUILD)


def whole_result(*, waveform=None, metadata='{}', image_type='image/png'):
    waveform = waveform if waveform is not None else BUILD.WAVEFORM_PREFIX + base64.b64encode(
        bytes(BUILD.WAVEFORM_BYTES)).decode('ascii')
    return {'isError': False, 'content': [
        {'type': 'image', 'mimeType': image_type, 'data': ''},
        {'type': 'text', 'text': metadata},
        {'type': 'text', 'text': waveform},
    ]}


def test_whole_waveform_envelope_accepts_fixed_contract():
    metadata, image, waveform, metadata_bytes = BUILD.validate_waveform_response(
        whole_result(), 24 * 1024**2)

    assert metadata == {}
    assert image['mimeType'] == 'image/png'
    assert len(waveform) == BUILD.WAVEFORM_BYTES
    assert metadata_bytes == 2


@pytest.mark.parametrize('result,line_bytes', [
    (whole_result()['content'][:2], None),
    ({**whole_result(), 'content': [{'type': 'text'}, *whole_result()['content'][1:]]}, None),
    (whole_result(waveform='wrong-prefix:' + 'A' * BUILD.WAVEFORM_BASE64_CHARS), None),
    (whole_result(waveform=BUILD.WAVEFORM_PREFIX + '!' * BUILD.WAVEFORM_BASE64_CHARS), None),
    (whole_result(waveform=BUILD.WAVEFORM_PREFIX + 'A' * (BUILD.WAVEFORM_BASE64_CHARS - 4)), None),
    (whole_result(waveform=BUILD.WAVEFORM_PREFIX + 'A' * (BUILD.WAVEFORM_BASE64_CHARS - 2) + '=='), None),
    (whole_result(metadata='{"_genzoroom_waveform":"hidden"}'), None),
    (whole_result(metadata=' ' * (16 * 1024 + 1)), None),
    (whole_result(), 24 * 1024**2 + 1),
    (whole_result(image_type='image/jpeg'), None),
])
def test_whole_waveform_envelope_rejects_contract_mismatches(result, line_bytes):
    if isinstance(result, list):
        result = {'isError': False, 'content': result}
    with pytest.raises(ValueError):
        BUILD.validate_waveform_response(result, line_bytes)


def test_whole_waveform_envelope_checks_decoded_capacity(monkeypatch):
    result = whole_result()
    monkeypatch.setattr(BUILD, 'WAVEFORM_BYTES', BUILD.WAVEFORM_BYTES - 1)

    with pytest.raises(ValueError, match='decoded capacity'):
        BUILD.validate_waveform_response(result)


@pytest.mark.parametrize('metadata', [{}, {'genzoroom.waveformContract': True},
                                      {'genzoroom.waveformContract': 2}])
def test_schema_marker_requires_integer_contract_one(metadata):
    with pytest.raises(ValueError, match='genzoroom.waveformContract mismatch'):
        BUILD.validate_schema_marker(metadata, 'genzoroom.waveformContract', 1)


def test_schema_marker_accepts_integer_contract_one():
    BUILD.validate_schema_marker({'genzoroom.waveformContract': 1}, 'genzoroom.waveformContract', 1)
