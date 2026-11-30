import base64
import importlib.util
import json
from pathlib import Path

import pytest


SPEC = importlib.util.spec_from_file_location('lightcraft_build_probe', Path(__file__).with_name('build.py'))
BUILD = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(BUILD)


def whole_result(*, waveform=None, vectorscope=None, metadata='{}', image_type='image/png'):
    waveform = waveform if waveform is not None else BUILD.WAVEFORM_PREFIX + base64.b64encode(
        bytes(BUILD.WAVEFORM_BYTES)).decode('ascii')
    vectorscope = vectorscope if vectorscope is not None else BUILD.VECTORSCOPE_PREFIX + base64.b64encode(
        bytes(BUILD.VECTORSCOPE_BYTES)).decode('ascii')
    return {'isError': False, 'content': [
        {'type': 'image', 'mimeType': image_type, 'data': ''},
        {'type': 'text', 'text': metadata},
        {'type': 'text', 'text': waveform},
        {'type': 'text', 'text': vectorscope},
    ]}


def test_whole_waveform_envelope_accepts_fixed_contract():
    encoded = base64.b64encode(bytes(BUILD.WAVEFORM_BYTES)).decode('ascii')
    metadata, image, waveform, metadata_bytes = BUILD.validate_waveform_response(
        whole_result(), BUILD.MAX_WHOLE_RESPONSE_BYTES, vectorscope_contract=True)

    assert metadata == {}
    assert image['mimeType'] == 'image/png'
    assert waveform == bytes(BUILD.WAVEFORM_BYTES)
    assert len(encoded) == BUILD.WAVEFORM_BASE64_CHARS == 87_384
    assert encoded.endswith('==')
    assert metadata_bytes == 2
    assert len(BUILD.validate_vectorscope_text(whole_result()['content'][3]['text'])) == BUILD.VECTORSCOPE_BYTES


def test_vectorscope_and_whole_response_capacity_match_the_plan():
    assert BUILD.VECTORSCOPE_BYTES == 257 * 257 * 4 == 264_196
    assert BUILD.VECTORSCOPE_BASE64_CHARS == 4 * ((BUILD.VECTORSCOPE_BYTES + 2) // 3) == 352_264
    png_base64 = 4 * ((17 * 1024**2 + 2) // 3)
    maximum_parts = png_base64 + BUILD.WAVEFORM_BASE64_CHARS + BUILD.VECTORSCOPE_BASE64_CHARS
    assert maximum_parts == BUILD.MAX_WHOLE_BASE64_BODY_BYTES == 24_207_372
    assert BUILD.MAX_WHOLE_RESPONSE_BYTES - maximum_parts == 958_452


def test_maximum_vectorscope_whole_jsonrpc_line_fits_mcp_and_probe_stdout_limits():
    png_bytes = 17 * 1024**2
    png_base64 = base64.b64encode(bytes(png_bytes)).decode('ascii')
    metadata_limit = 16 * 1024
    metadata = json.dumps({'padding': '\\' * 4_000}, separators=(',', ':'))
    metadata += ' ' * (metadata_limit - len(metadata.encode('utf-8')))
    result = whole_result(metadata=metadata)
    result['content'][0]['data'] = png_base64

    response = {'jsonrpc': '2.0', 'id': 3, 'result': result}
    response_line = (json.dumps(response, separators=(',', ':')) + '\n').encode('utf-8')
    serialized_metadata = json.dumps(metadata, separators=(',', ':')).encode('utf-8')
    base64_payload_bytes = (len(png_base64)
                            + len(result['content'][2]['text']) - len(BUILD.WAVEFORM_PREFIX)
                            + len(result['content'][3]['text']) - len(BUILD.VECTORSCOPE_PREFIX))

    checked_metadata, image, waveform, metadata_bytes = BUILD.validate_waveform_response(
        result, len(response_line), vectorscope_contract=True)

    assert image['type'] == 'image' and image['mimeType'] == 'image/png'
    assert len(base64.b64decode(png_base64, validate=True)) == png_bytes
    assert len(png_base64) == 4 * ((png_bytes + 2) // 3) == 23_767_724
    assert len(waveform) == BUILD.WAVEFORM_BYTES
    assert len(BUILD.validate_vectorscope_text(result['content'][3]['text'])) == BUILD.VECTORSCOPE_BYTES
    assert checked_metadata['padding'].startswith('\\')
    assert metadata_bytes == metadata_limit
    assert len(serialized_metadata) > metadata_bytes, 'outer JSON serialization must account for escaped backslashes'
    assert base64_payload_bytes == BUILD.MAX_WHOLE_BASE64_BODY_BYTES == 24_207_372
    assert response_line.endswith(b'\n')
    assert len(response_line) <= BUILD.MAX_WHOLE_RESPONSE_BYTES
    assert len(response_line) > base64_payload_bytes, 'the measured size must include JSON framing and metadata'

    probe_replies = [
        {'jsonrpc': '2.0', 'id': 1, 'result': {'serverInfo': {'name': 'lightcraft', 'version': '0.20.0'}}},
        {'jsonrpc': '2.0', 'id': 2, 'result': {'structuredContent': {'importedIds': [1]}}},
    ]
    probe_stdout = b''.join((json.dumps(reply, separators=(',', ':')) + '\n').encode('utf-8')
                            for reply in probe_replies) + response_line
    assert len(probe_stdout) <= BUILD.MAX_WHOLE_STDOUT_BYTES

    print(f'max Whole row={len(response_line)} bytes; MCP slack='
          f'{BUILD.MAX_WHOLE_RESPONSE_BYTES - len(response_line)} bytes; '
          f'probe stdout={len(probe_stdout)} bytes / {BUILD.MAX_WHOLE_STDOUT_BYTES} byte limit')


@pytest.mark.parametrize('vectorscope', [
    'wrong-prefix:' + 'A' * BUILD.VECTORSCOPE_BASE64_CHARS,
    BUILD.VECTORSCOPE_PREFIX + '!' * BUILD.VECTORSCOPE_BASE64_CHARS,
    BUILD.VECTORSCOPE_PREFIX + 'A' * (BUILD.VECTORSCOPE_BASE64_CHARS - 4),
    BUILD.VECTORSCOPE_PREFIX + base64.b64encode(bytes(64)).decode('ascii'),
    BUILD.VECTORSCOPE_PREFIX + base64.b64encode(bytes(BUILD.VECTORSCOPE_BYTES)).decode('ascii')[:-2],
], ids=['prefix', 'charset', 'length', 'decoded-length', 'padding'])
def test_vectorscope_envelope_rejects_contract_mismatches(vectorscope):
    with pytest.raises(ValueError):
        BUILD.validate_waveform_response(whole_result(vectorscope=vectorscope), vectorscope_contract=True)


def test_vectorscope_envelope_rejects_missing_or_mistyped_content():
    result = whole_result()
    with pytest.raises(ValueError, match='content order or count'):
        BUILD.validate_waveform_response({**result, 'content': result['content'][:3]}, vectorscope_contract=True)
    result['content'][3]['type'] = 'image'
    with pytest.raises(ValueError, match='content order or count'):
        BUILD.validate_waveform_response(result, vectorscope_contract=True)


@pytest.mark.parametrize('result,line_bytes', [
    (whole_result()['content'][:2], None),
    ({**whole_result(), 'content': [{'type': 'text'}, *whole_result()['content'][1:]]}, None),
    (whole_result(waveform='wrong-prefix:' + 'A' * BUILD.WAVEFORM_BASE64_CHARS), None),
    (whole_result(waveform='genzoroom-waveform-v1:' + base64.b64encode(bytes(BUILD.WAVEFORM_BYTES)).decode('ascii')), None),
    (whole_result(waveform=BUILD.WAVEFORM_PREFIX + '!' * BUILD.WAVEFORM_BASE64_CHARS), None),
    (whole_result(waveform=BUILD.WAVEFORM_PREFIX + 'A' * (BUILD.WAVEFORM_BASE64_CHARS - 4)), None),
    (whole_result(waveform=BUILD.WAVEFORM_PREFIX + base64.b64encode(bytes(49_152)).decode('ascii')), None),
    (whole_result(waveform=BUILD.WAVEFORM_PREFIX + base64.b64encode(bytes(BUILD.WAVEFORM_BYTES)).decode('ascii')[:-2]), None),
    (whole_result(waveform=BUILD.WAVEFORM_PREFIX + base64.b64encode(bytes(BUILD.WAVEFORM_BYTES)).decode('ascii')[:-3] + 'B=='), None),
    (whole_result(metadata='{"_genzoroom_waveform":"hidden"}'), None),
    (whole_result(metadata='{"_genzoroom_vectorscope":"hidden"}'), None),
    (whole_result(metadata=' ' * (16 * 1024 + 1)), None),
    (whole_result(), 24 * 1024**2 + 1),
    (whole_result(image_type='image/jpeg'), None),
])
def test_whole_waveform_envelope_rejects_contract_mismatches(result, line_bytes):
    if isinstance(result, list):
        result = {'isError': False, 'content': result}
    with pytest.raises(ValueError):
        BUILD.validate_waveform_response(result, line_bytes, vectorscope_contract=True)


def test_whole_waveform_envelope_checks_decoded_capacity(monkeypatch):
    result = whole_result()
    monkeypatch.setattr(BUILD, 'WAVEFORM_BYTES', BUILD.WAVEFORM_BYTES - 1)

    with pytest.raises(ValueError, match='decoded capacity'):
        BUILD.validate_waveform_response(result, vectorscope_contract=True)


@pytest.mark.parametrize('metadata', [{}, {'genzoroom.waveformContract': True},
                                      {'genzoroom.waveformContract': 1}, {'genzoroom.waveformContract': 3}])
def test_schema_marker_requires_integer_contract_two(metadata):
    with pytest.raises(ValueError, match='genzoroom.waveformContract mismatch'):
        BUILD.validate_schema_marker(metadata, 'genzoroom.waveformContract', 2)


def test_schema_marker_accepts_integer_contract_two():
    BUILD.validate_schema_marker({'genzoroom.waveformContract': 2}, 'genzoroom.waveformContract', 2)


def test_manifest_rejects_old_waveform_contract_one(tmp_path):
    spec = BUILD.manifest()
    spec['waveformContract'] = 1
    path = tmp_path / 'manifest.json'
    path.write_text(json.dumps(spec), encoding='utf-8')

    with pytest.raises(ValueError, match='invalid waveform contract'):
        BUILD.manifest(path)


def test_manifest_requires_vectorscope_contract_one(tmp_path):
    spec = BUILD.manifest()
    spec['vectorscopeContract'] = 2
    path = tmp_path / 'manifest.json'
    path.write_text(json.dumps(spec), encoding='utf-8')

    with pytest.raises(ValueError, match='invalid Vectorscope contract'):
        BUILD.manifest(path)


def test_receipt_records_waveform_contract_two(tmp_path):
    binary = tmp_path / 'lightcraft-cli.exe'
    binary.write_bytes(b'probe')
    receipt = BUILD.receipt(binary, BUILD.manifest())

    assert receipt['histogramContract'] == 1
    assert receipt['waveformContract'] == 2
    assert receipt['vectorscopeContract'] == 1
