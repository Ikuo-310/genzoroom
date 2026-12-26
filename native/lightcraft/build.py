"""Fail-closed preparation/build/probe for the pinned LightCraft source and local patch set."""

import argparse
import base64
import hashlib
import importlib.util
import json
import math
import os
import queue
import re
from pathlib import Path
import struct
import subprocess
import sys
import tempfile
import threading
import tomllib
import zlib

ROOT = Path(__file__).resolve().parent
WAVEFORM_PREFIX = "genzoroom-waveform-v2:"
WAVEFORM_BASE64_CHARS = 87_384
WAVEFORM_BYTES = 65_536
VECTORSCOPE_PREFIX = "genzoroom-vectorscope-v1:"
VECTORSCOPE_BASE64_CHARS = 352_264
VECTORSCOPE_BYTES = 264_196
MAX_WHOLE_RESPONSE_BYTES = 24 * 1024**2
MAX_WHOLE_STDOUT_BYTES = 26 * 1024**2
MAX_WHOLE_BASE64_BODY_BYTES = 24_207_372


def run(args, **kwargs):
    return subprocess.run(args, check=True, **kwargs)


def validate_schema_marker(metadata, marker, contract):
    if not isinstance(metadata, dict) or type(metadata.get(marker)) is not int or metadata[marker] != contract:
        raise ValueError(f'binary {marker} mismatch')


def manifest(path=None):
    value = json.loads((path or ROOT / "manifest.json").read_text(encoding="utf-8"))
    managed_targets = set()
    for patch in value["patches"]:
        if ('geometryDescriptorContract' in value or 'wholeFrameContract' in value) and (not isinstance(patch.get('targets'), list) or not patch['targets']):
            raise ValueError('managed patch targets are required')
        if hashlib.sha256((ROOT / patch["file"]).read_bytes()).hexdigest() != patch["sha256"]:
            raise ValueError("patch digest mismatch")
        if "targets" in patch:
            text = (ROOT / patch["file"]).read_text(encoding="utf-8")
            targets = [line.split(" b/", 1)[1] for line in text.splitlines() if line.startswith("diff --git ")]
            if targets != patch["targets"] or len(targets) != len(set(targets)):
                raise ValueError("patch targets mismatch")
            if managed_targets.intersection(targets):
                raise ValueError('duplicate managed patch target')
            managed_targets.update(targets)
    if 'wholeFrameContract' in value:
        if type(value['wholeFrameContract']) is not int or value['wholeFrameContract'] != 1 or \
                not isinstance(value.get('developmentTargetDir'), str) or \
                not re.fullmatch(r'target(?:-[a-z0-9]+)+', value['developmentTargetDir']) or \
                ('cropEditContract' in value and (type(value['cropEditContract']) is not int or value['cropEditContract'] != 1)):
            raise ValueError('invalid Whole Frame contract')
        for key in ('beforeAfterContract', 'draftContract'):
            if key in value and (type(value[key]) is not int or value[key] != 1):
                raise ValueError('invalid Whole Preview contract')
        if 'regionContract' in value and (type(value['regionContract']) is not int or value['regionContract'] != 1
                or type(value.get('geometryDescriptorContract')) is not int or value['geometryDescriptorContract'] != 2):
            raise ValueError('invalid Region contract')
        if 'wbContract' in value and (type(value['wbContract']) is not int or value['wbContract'] != 1):
            raise ValueError('invalid WB contract')
        if 'pointColorRangeContract' in value and (type(value['pointColorRangeContract']) is not int or value['pointColorRangeContract'] != 1):
            raise ValueError('invalid Point Color Range contract')
        if 'sharpenPreviewContract' in value and (type(value['sharpenPreviewContract']) is not int or value['sharpenPreviewContract'] != 1):
            raise ValueError('invalid sharpening preview contract')
        if 'headlessResidentContract' in value and (type(value['headlessResidentContract']) is not int or value['headlessResidentContract'] != 1):
            raise ValueError('invalid headless resident contract')
        if 'histogramContract' in value and (type(value['histogramContract']) is not int or value['histogramContract'] != 1):
            raise ValueError('invalid histogram contract')
        if 'histogramContract' in value and (type(value.get('waveformContract')) is not int or value['waveformContract'] != 2):
            raise ValueError('invalid waveform contract')
        if 'waveformContract' in value and (type(value['waveformContract']) is not int or value['waveformContract'] != 2):
            raise ValueError('invalid waveform contract')
        if 'vectorscopeContract' in value and (type(value['vectorscopeContract']) is not int or value['vectorscopeContract'] != 1
                or value.get('histogramContract') != 1 or value.get('waveformContract') != 2):
            raise ValueError('invalid Vectorscope contract')
    if 'geometryDescriptorContract' in value and 'wholeFrameContract' not in value:
        if 'cropEditContract' in value and (type(value['cropEditContract']) is not int or value['cropEditContract'] != 1):
            raise ValueError('unsupported crop editing contract')
        if 'lensProfileInfoContract' in value and (type(value['lensProfileInfoContract']) is not int or value['lensProfileInfoContract'] != 1):
            raise ValueError('unsupported lens profile information contract')
        contracts = value.get('contracts', {'before': 1, 'preview': 1, 'region': 1})
        if type(value['geometryDescriptorContract']) is not int or value['geometryDescriptorContract'] != 2 \
                or contracts not in ({'before': 1, 'preview': 1, 'region': 1}, {'before': 1, 'preview': 1, 'region': 1, 'wb': 1}) \
                or any(type(version) is not int for version in contracts.values()):
            raise ValueError('unsupported managed contracts')
        if (contracts.get('wb') == 1 or 'developmentTargetDir' in value) and (contracts.get('wb') != 1 or
                not isinstance(value.get('developmentTargetDir'), str) or
                not re.fullmatch(r'target(?:-[a-z0-9]+)+', value['developmentTargetDir'])):
            raise ValueError('invalid managed development target')
    return value


def source_state(source, spec):
    def git(*args):
        return subprocess.check_output(["git", "-C", str(source), *args])
    if git("rev-parse", "HEAD").decode().strip() != spec["commit"]:
        raise ValueError("LightCraft HEAD differs from the manifest; review UPDATE_GUIDE.md")
    if 'geometryDescriptorContract' in spec or 'wholeFrameContract' in spec:
        upstream = tomllib.loads(git('show', 'HEAD:Cargo.toml').decode())
        if upstream['workspace']['package']['version'] != spec['version']:
            raise ValueError('upstream version differs from the manifest')
    if git("diff", "--cached", "--name-only").strip():
        raise ValueError("staged source changes are not allowed")
    if git("ls-files", "--others", "--exclude-standard").strip():
        raise ValueError("untracked source changes are not allowed")
    diff = git("diff", "--binary", "--full-index", "--no-ext-diff", "--no-color").replace(b"\r\n", b"\n")
    if not diff:
        return "upstream"
    patches = [(ROOT / p["file"]).read_bytes().replace(b"\r\n", b"\n") for p in spec["patches"]]
    sections = []
    for patch in patches:
        sections.extend(section for section in patch[patch.index(b"diff --git "):].split(b"diff --git ")[1:])
    expected = b"".join(b"diff --git " + section for section in sorted(sections, key=lambda item: item.splitlines()[0]))
    if diff != expected:
        raise ValueError("source has unrecognized changes; refusing to build")
    return "patched"


def prepare(source, spec, apply=False):
    state = source_state(source, spec)
    if apply:
        if state != "upstream":
            raise ValueError("patch set already applied; omit --apply to verify/build")
        for patch in spec["patches"]:
            args = ["git", "-C", str(source), "apply"]
            path = str(ROOT / patch["file"])
            run([*args, "--check", path])
            # Managed new sources join the working-tree diff without staging their contents.
            run([*args, "--intent-to-add", path])
        if source_state(source, spec) != "patched":
            raise ValueError("patch verification failed")
    state = source_state(source, spec)
    # Every managed Region build shares the same artifacts, regardless of engine version.
    if state == 'patched' and 'geometryDescriptorContract' in spec and 'wholeFrameContract' not in spec:
        shared = ROOT.parents[1]
        for native, original in [('region_schema.json','frontend/src/rawRegion.schema.json'),
                ('region_contract.json','frontend/src/rawRegionContract.json'),
                ('region_fixtures.json','frontend/src/test-fixtures/raw-region-v1.json')]:
            expected = (shared/original).read_bytes().replace(b'\r\n',b'\n')
            if (source/'crates/mcp/src'/native).read_bytes().replace(b'\r\n',b'\n') != expected:
                raise ValueError('Region shared contract artifact mismatch')
        if (shared/'backend/raw_region_schema.json').read_bytes().replace(b'\r\n',b'\n') != (shared/'frontend/src/rawRegion.schema.json').read_bytes().replace(b'\r\n',b'\n'):
            raise ValueError('Backend Region schema mismatch')
    if state == 'patched' and spec.get('regionContract') == 1:
        shared = ROOT.parents[1]
        expected = (shared/'backend/raw_region_native_schema.json').read_bytes().replace(b'\r\n',b'\n')
        if (source/'crates/mcp/src/region_schema.json').read_bytes().replace(b'\r\n',b'\n') != expected \
                or (shared/'backend/raw_region_schema.json').read_bytes().replace(b'\r\n',b'\n') != (shared/'frontend/src/rawRegion.schema.json').read_bytes().replace(b'\r\n',b'\n'):
            raise ValueError('Region schema artifact mismatch')
    return state


def probe_whole_frame(binary, spec):
    """Verify the managed binary's actual MCP schema, settings and Whole response."""
    def valid_histogram(histogram):
        if not isinstance(histogram, dict) or set(histogram) != {'r', 'g', 'b', 'luma', 'samples'}:
            return False
        samples = histogram['samples']
        return type(samples) is int and samples > 0 and all(
            isinstance(histogram[channel], list) and len(histogram[channel]) == 256
            and all(type(value) is int and 0 <= value <= 0xffffffff for value in histogram[channel])
            and sum(histogram[channel]) == samples
            for channel in ('r', 'g', 'b', 'luma'))
    with tempfile.TemporaryDirectory(prefix='genzoroom-whole-') as folder:
        source = Path(folder) / 'probe.png'
        def chunk(kind, data):
            return struct.pack('>I', len(data)) + kind + data + struct.pack('>I', zlib.crc32(kind + data))
        source.write_bytes(b'\x89PNG\r\n\x1a\n' + chunk(b'IHDR', struct.pack('>IIBBBBB', 32, 24, 8, 2, 0, 0, 0))
                           + chunk(b'IDAT', zlib.compress((b'\0' + bytes([64, 96, 128]) * 32) * 24)) + chunk(b'IEND', b''))
        def tool(index, name, arguments):
            return {'jsonrpc': '2.0', 'id': index, 'method': 'tools/call', 'params': {'name': name, 'arguments': arguments}}
        messages = [
            {'jsonrpc': '2.0', 'id': 1, 'method': 'initialize', 'params': {'protocolVersion': '2025-06-18',
             'capabilities': {}, 'clientInfo': {'name': 'genzoroom-build', 'version': '1'}}},
            {'jsonrpc': '2.0', 'method': 'notifications/initialized'},
            {'jsonrpc': '2.0', 'id': 2, 'method': 'tools/list'},
            tool(3, 'command_run', {'id': 'library.import', 'params': {'paths': [str(source)], 'mode': 'add'}}),
            tool(4, 'command_run', {'id': 'library.select', 'params': {'ids': [1], 'active': 1, 'mode': 'replace'}}),
            tool(5, 'get_develop', {'id': 1}),
            tool(6, 'command_run', {'id': 'develop.set', 'params': {'values': {'light.exposure': 0.5}}}),
            tool(7, 'get_develop', {'id': 1}),
            tool(8, 'render_preview', {'id': 1, 'max_side': 32, 'format': 'png', 'include_frame': True}),
            tool(9, 'render_preview', {'id': 999999, 'max_side': 32, 'include_frame': True}),
            tool(15, 'estimate_white_balance', {'id': '1', 'wb_contract': 1, 'operation': 'pick',
                 'settingsFingerprint': 'a' * 64, 'requestId': 'b' * 32,
                 'frame': {'kind': 'after', 'geometryId': 'c' * 64, 'maxSide': 32, 'quality': 'full', 'x': 0.5, 'y': 0.5}}),
            tool(16, 'get_develop', {'id': 1}),
            tool(17, 'estimate_white_balance', {'id': '1', 'wb_contract': 1, 'operation': 'pick',
                 'settingsFingerprint': 'a' * 64, 'requestId': 'd' * 32,
                 'frame': {'kind': 'after', 'geometryId': 'c' * 64, 'maxSide': 32, 'quality': 'full', 'x': -0.1, 'y': 0.5}}),
            tool(18, 'render_preview', {'id': 1, 'max_side': 32, 'before': True, 'quality': 'full'}),
            tool(19, 'render_preview', {'id': 1, 'max_side': 32, 'before': False, 'quality': 'draft'}),
            tool(20, 'render_preview', {'id': 1, 'max_side': 32, 'before': True, 'quality': 'draft'}),
            tool(21, 'render_photo', {'id': 1, 'size': 32}),
            tool(22, 'render_preview', {'id': 1, 'max_side': 32, 'format': 'jpeg'}),
        ]
        if spec.get('cropEditContract') == 1:
            messages += [tool(10, 'command_run', {'id': 'crop.set', 'params': {'rect': [0.2, 0.2, 0.8, 0.8]}}),
                         tool(11, 'render_preview', {'id': 1, 'max_side': 32, 'format': 'png',
                              'include_frame': True, 'crop_edit': True})]
        process = subprocess.run([str(binary), 'mcp', '--headless', '--compact'],
            input=''.join(json.dumps(item) + '\n' for item in messages).encode(), stdout=subprocess.PIPE,
            stderr=subprocess.DEVNULL, timeout=120, check=True, env={**os.environ, 'TEMP': folder, 'TMP': folder},
            creationflags=0x08000000 if os.name == 'nt' else 0)
        if len(process.stdout) > 8 * 1024 * 1024:
            raise ValueError('probe response too large')
        replies = {item['id']: item for line in process.stdout.splitlines() if (item := json.loads(line)).get('id') is not None}
        server = replies[1]['result']['serverInfo']
        if server.get('name') != 'lightcraft' or server.get('version') != spec['version']:
            raise ValueError('binary version mismatch')
        preview = next(t for t in replies[2]['result']['tools'] if t['name'] == 'render_preview')
        properties = preview['inputSchema']['properties']
        if spec.get('histogramContract') == 1:
            validate_schema_marker(preview.get('_meta'), 'genzoroom.histogramContract', 1)
        if spec.get('waveformContract') == 2:
            validate_schema_marker(preview.get('_meta'), 'genzoroom.waveformContract', 2)
        if spec.get('vectorscopeContract') == 1:
            validate_schema_marker(preview.get('_meta'), 'genzoroom.vectorscopeContract', 1)
        if properties.get('include_frame', {}).get('type') != 'boolean' or \
                any(key in properties for key in ('stage_cache', 'stage_cache_budget_bytes', 'preview_contract')):
            raise ValueError('binary Whole schema mismatch')
        if spec.get('beforeAfterContract') == 1 and properties.get('before', {}).get('type') != 'boolean':
            raise ValueError('binary Before schema mismatch')
        if spec.get('draftContract') == 1 and properties.get('quality', {}).get('enum') != ['draft', 'full']:
            raise ValueError('binary Draft schema mismatch')
        if spec.get('cropEditContract') == 1 and properties.get('crop_edit', {}).get('type') != 'boolean':
            raise ValueError('binary crop-edit schema mismatch')
        if spec.get('wbContract') == 1:
            wb = next((t for t in replies[2]['result']['tools'] if t.get('name') == 'estimate_white_balance'), None)
            if not wb or wb.get('annotations', {}).get('readOnlyHint') is not True \
                    or set(wb.get('inputSchema', {}).get('properties', {})) != {'id', 'wb_contract', 'operation', 'settingsFingerprint', 'requestId', 'frame'}:
                raise ValueError('binary WB schema mismatch')
        if any(replies[i]['result'].get('isError') is not False for i in (3, 4, 5, 6, 7, 8)) \
                or replies[9]['result'].get('isError') is not True:
            raise ValueError('binary operation failed')
        if replies[7]['result']['structuredContent']['light']['exposure'] != 0.5:
            raise ValueError('binary settings readback mismatch')
        if spec.get('wbContract') == 1:
            wb = replies[15]['result'].get('structuredContent', {})
            if replies[15]['result'].get('isError') is not False or set(wb) != {'wbContract', 'identity', 'candidate'} \
                    or wb['wbContract'] != 1 or wb['identity'] != messages[10]['params']['arguments'] \
                    or wb['candidate'].get('mode') != 'custom' or wb['candidate'].get('scale') not in ('kelvin', 'legacy') \
                    or replies[16]['result'].get('structuredContent') != replies[7]['result'].get('structuredContent') \
                    or replies[17]['result'].get('isError') is not True:
                raise ValueError('binary read-only WB candidate or error response mismatch')
        result = replies[8]['result']
        meta, _, _, _ = validate_waveform_response(result, vectorscope_contract=spec.get('vectorscopeContract') == 1)
        if result.get('structuredContent') != meta:
            raise ValueError('binary Whole structured metadata mismatch')
        image = next(c for c in result['content'] if c['type'] == 'image')
        png = base64.b64decode(image['data'], validate=True)
        frame = meta['frame']
        expected_meta = {'id', 'width', 'height', 'frame'}
        if spec.get('histogramContract') == 1:
            expected_meta.add('histogram')
            if not valid_histogram(meta.get('histogram')):
                raise ValueError('binary Whole Histogram shape or sample count mismatch')
        if spec.get('beforeAfterContract') == 1:
            expected_meta |= {'kind', 'quality'}
        if set(meta) != expected_meta or meta['id'] != 1 or image['mimeType'] != 'image/png' \
                or png[:8] != b'\x89PNG\r\n\x1a\n' or struct.unpack('>II', png[16:24]) != (meta['width'], meta['height']) \
                or set(frame) != {'geometryId', 'nativeWidth', 'nativeHeight', 'aspect', 'fullWidth', 'fullHeight', 'window'} \
                or (frame['fullWidth'], frame['fullHeight']) != (meta['width'], meta['height']) \
                or (frame['nativeWidth'], frame['nativeHeight']) != (32, 24) or frame['window'] is not None \
                or not re.fullmatch(r'[a-f0-9]{64}', frame['geometryId']) or not math.isfinite(frame['aspect']) or frame['aspect'] <= 0 \
                or spec.get('beforeAfterContract') == 1 and (meta['kind'] != 'after' or meta['quality'] != 'full'):
            raise ValueError(f"binary Whole image/frame mismatch: image={(meta.get('width'), meta.get('height'))}, frame={(frame.get('fullWidth'), frame.get('fullHeight'), frame.get('nativeWidth'), frame.get('nativeHeight'), frame.get('window'))}")
        if spec.get('histogramContract') == 1:
            for index, kind, quality in ((8, 'after', 'full'), (18, 'before', 'full'), (19, 'after', 'draft'), (20, 'before', 'draft')):
                reply = replies[index]['result']
                mode_meta, _, _, _ = validate_waveform_response(
                    reply, vectorscope_contract=spec.get('vectorscopeContract') == 1)
                if reply.get('isError') is not False or mode_meta.get('kind') != kind or mode_meta.get('quality') != quality \
                        or not valid_histogram(mode_meta.get('histogram')):
                    raise ValueError(f'binary Histogram mode probe failed: {kind}/{quality}')
            histogram_bytes = len(json.dumps(meta['histogram'], separators=(',', ':')).encode())
            print(f'Histogram JSON payload: {histogram_bytes} bytes per metadata copy')
        if spec.get('cropEditContract') == 1:
            if any(replies[i]['result'].get('isError') is not False for i in (10, 11)):
                raise ValueError('binary crop-edit operation failed')
            result = replies[11]['result']
            if [c.get('type') for c in result.get('content', [])] != ['image', 'text']:
                raise ValueError('binary Crop Edit content contract mismatch')
            meta = json.loads(next(c['text'] for c in result['content'] if c['type'] == 'text'))
            if result.get('structuredContent') != meta:
                raise ValueError('binary Crop Edit structured metadata mismatch')
            image = next(c for c in result['content'] if c['type'] == 'image')
            png = base64.b64decode(image['data'], validate=True)
            if meta.get('id') != 1 or meta.get('cropEdit') is not True or '_genzoroom_vectorscope' in meta or image['mimeType'] != 'image/png' \
                    or png[:8] != b'\x89PNG\r\n\x1a\n' or struct.unpack('>II', png[16:24]) != (meta['width'], meta['height']) \
                    or (meta['frame']['fullWidth'], meta['frame']['fullHeight']) != (meta['width'], meta['height']):
                raise ValueError('binary crop-edit image/frame mismatch')
        for index in (21, 22):
            result = replies[index]['result']
            if result.get('isError') is not False or [c.get('type') for c in result.get('content', [])] != ['image', 'text']:
                raise ValueError('binary public render response contract mismatch')
            meta = json.loads(result['content'][1]['text'])
            mime = 'image/jpeg' if index == 22 else 'image/png'
            if '_genzoroom_waveform' in meta or '_genzoroom_vectorscope' in meta or result['content'][0].get('mimeType') != mime:
                raise ValueError('binary public render metadata or MIME mismatch')
        if spec.get('beforeAfterContract') == 1 and spec.get('draftContract') == 1:
            messages.extend([
                tool(12, 'command_run', {'id': 'beforeAfter.setBefore', 'params': {'source': 'import'}}),
                tool(13, 'render_preview', {'id': 1, 'max_side': 32, 'include_frame': True, 'before': True, 'quality': 'draft'}),
                tool(14, 'render_preview', {'id': 1, 'max_side': 32, 'include_frame': True, 'quality': 'full'}),
            ])
            verify = subprocess.run([str(binary), 'mcp', '--headless', '--compact'], input=''.join(
                json.dumps(item) + '\n' for item in messages).encode(), stdout=subprocess.PIPE,
                stderr=subprocess.DEVNULL, timeout=120, check=True,
                env={**os.environ, 'TEMP': folder, 'TMP': folder}, creationflags=0x08000000 if os.name == 'nt' else 0)
            replies2 = {item['id']: item for line in verify.stdout.splitlines() if (item := json.loads(line)).get('id') is not None}
            before_meta = json.loads(next(c['text'] for c in replies2[13]['result']['content'] if c['type'] == 'text'))
            if 13 not in replies2 or 14 not in replies2:
                raise ValueError(f"binary Before/Draft/Full probe missing replies: {sorted(replies2)}")
            full_meta = json.loads(next(c['text'] for c in replies2[14]['result']['content'] if c['type'] == 'text'))
            validate_waveform_response(replies2[13]['result'], vectorscope_contract=spec.get('vectorscopeContract') == 1)
            validate_waveform_response(replies2[14]['result'], vectorscope_contract=spec.get('vectorscopeContract') == 1)
            if replies2[13]['result'].get('isError') is not False or replies2[14]['result'].get('isError') is not False \
                    or before_meta.get('kind') != 'before' or before_meta.get('quality') != 'draft' \
                    or not re.fullmatch(r'[0-9a-f]{16}', before_meta.get('beforeFingerprint', '')) \
                    or full_meta.get('kind') != 'after' or full_meta.get('quality') != 'full':
                raise ValueError('binary Before/Draft/Full response mismatch')
        if spec.get('regionContract') == 1:
            probe_region(binary, source, spec['geometryDescriptorContract'], spec.get('vectorscopeContract') == 1,
                         expected_version=spec['version'])
        if spec.get('pointColorRangeContract') == 1:
            run([sys.executable, str(ROOT / 'point_color_range_probe.py'), str(binary.resolve())])
        if spec.get('sharpenPreviewContract') == 1:
            run([sys.executable, str(ROOT / 'sharpen_preview_probe.py'), str(binary.resolve())])
        if spec.get('headlessResidentContract') == 1:
            probe_headless_resident(binary, spec)
        if spec.get('waveformContract') == 2:
            probe_whole_bytes(binary, spec)
    print('Whole Frame binary schema, settings, PNG and error response verified')


def validate_waveform_response(result, line_bytes=None, *, vectorscope_contract=False):
    """Validate published Whole scope envelopes without reimplementing Native aggregation."""
    content = result.get('content') if isinstance(result, dict) else None
    expected_types = ['image', 'text', 'text', 'text'] if vectorscope_contract else ['image', 'text', 'text']
    if result.get('isError') is not False or not isinstance(content, list) \
            or [item.get('type') if isinstance(item, dict) else None for item in content] != expected_types:
        raise ValueError('binary Whole scope content order or count mismatch')
    if line_bytes is not None and line_bytes > MAX_WHOLE_RESPONSE_BYTES:
        raise ValueError('Whole probe line capacity exceeded')
    if content[0].get('mimeType') != 'image/png':
        raise ValueError('binary Whole PNG MIME mismatch')
    metadata_text = content[1].get('text')
    waveform_text = content[2].get('text')
    if not isinstance(metadata_text, str) or len(metadata_text.encode('utf-8')) > 16 * 1024:
        raise ValueError('binary Whole metadata capacity mismatch')
    metadata = json.loads(metadata_text)
    if not isinstance(metadata, dict) or '_genzoroom_waveform' in metadata or '_genzoroom_vectorscope' in metadata:
        raise ValueError('binary Whole internal metadata leaked')
    if not isinstance(waveform_text, str) or not waveform_text.startswith(WAVEFORM_PREFIX):
        raise ValueError('binary Whole Waveform prefix mismatch')
    encoded = waveform_text[len(WAVEFORM_PREFIX):]
    if len(encoded) != WAVEFORM_BASE64_CHARS or not encoded.endswith('==') or '=' in encoded[:-2]:
        raise ValueError('binary Whole Waveform Base64 length or padding mismatch')
    try:
        decoded = base64.b64decode(encoded, validate=True)
    except (ValueError, base64.binascii.Error) as error:
        raise ValueError('binary Whole Waveform Base64 invalid') from error
    if len(decoded) != WAVEFORM_BYTES or base64.b64encode(decoded).decode('ascii') != encoded:
        raise ValueError('binary Whole Waveform decoded capacity mismatch')
    if vectorscope_contract:
        vectorscope_text = content[3].get('text')
        validate_vectorscope_text(vectorscope_text)
        image_text = content[0].get('data')
        if not isinstance(image_text, str) or len(image_text) + len(encoded) + len(vectorscope_text[len(VECTORSCOPE_PREFIX):]) > MAX_WHOLE_BASE64_BODY_BYTES:
            raise ValueError('binary Whole Base64 body exceeds the planned capacity')
    return metadata, content[0], decoded, len(metadata_text.encode('utf-8'))


def validate_vectorscope_text(text):
    if not isinstance(text, str) or not text.startswith(VECTORSCOPE_PREFIX):
        raise ValueError('binary Whole Vectorscope prefix mismatch')
    encoded = text[len(VECTORSCOPE_PREFIX):]
    if len(encoded) != VECTORSCOPE_BASE64_CHARS or not encoded.endswith('==') or '=' in encoded[:-2]:
        raise ValueError('binary Whole Vectorscope Base64 length or padding mismatch')
    try:
        decoded = base64.b64decode(encoded, validate=True)
    except (ValueError, base64.binascii.Error) as error:
        raise ValueError('binary Whole Vectorscope Base64 invalid') from error
    if len(decoded) != VECTORSCOPE_BYTES or base64.b64encode(decoded).decode('ascii') != encoded:
        raise ValueError('binary Whole Vectorscope decoded capacity mismatch')
    return decoded


def probe_headless_resident(binary, spec):
    """Verify the installed Headless admission/release tools and response envelope."""
    with tempfile.TemporaryDirectory(prefix='genzoroom-resident-') as folder:
        paths = []
        for name, color in [('a', (32, 64, 96)), ('b', (96, 64, 32))]:
            path = Path(folder) / f'{name}.png'
            def chunk(kind, data):
                return struct.pack('>I', len(data)) + kind + data + struct.pack('>I', zlib.crc32(kind + data))
            path.write_bytes(b'\x89PNG\r\n\x1a\n' + chunk(b'IHDR', struct.pack('>IIBBBBB', 8, 8, 8, 2, 0, 0, 0))
                            + chunk(b'IDAT', zlib.compress((b'\0' + bytes(color) * 8) * 8)) + chunk(b'IEND', b''))
            paths.append(path)
        def tool(index, name, arguments):
            return {'jsonrpc': '2.0', 'id': index, 'method': 'tools/call', 'params': {'name': name, 'arguments': arguments}}
        messages = [
            {'jsonrpc': '2.0', 'id': 1, 'method': 'initialize', 'params': {'protocolVersion': '2025-06-18',
             'capabilities': {}, 'clientInfo': {'name': 'genzoroom-resident-probe', 'version': '1'}}},
            {'jsonrpc': '2.0', 'method': 'notifications/initialized'},
            {'jsonrpc': '2.0', 'id': 2, 'method': 'tools/list'},
            tool(3, 'command_run', {'id': 'library.import', 'params': {'paths': [str(paths[0])], 'mode': 'add'}}),
            tool(4, 'headless_release_photo', {'id': 1}),
            tool(5, 'headless_import_with_eviction', {'paths': [str(paths[1])]}),
            tool(6, 'command_run', {'id': 'library.select', 'params': {'ids': [2], 'active': 2, 'mode': 'replace'}}),
            tool(7, 'headless_retire_photo', {'id': 1}),
        ]
        process = subprocess.run([str(binary), 'mcp', '--headless', '--compact'],
            input=''.join(json.dumps(item) + '\n' for item in messages).encode(), stdout=subprocess.PIPE,
            stderr=subprocess.DEVNULL, timeout=120, check=True, env={**os.environ, 'TEMP': folder, 'TMP': folder},
            creationflags=0x08000000 if os.name == 'nt' else 0)
        replies = {item['id']: item for line in process.stdout.splitlines() if (item := json.loads(line)).get('id') is not None}
        tools = replies[2]['result']['tools']
        retire = next((item for item in tools if item.get('name') == 'headless_retire_photo'), None)
        release = next((item for item in tools if item.get('name') == 'headless_release_photo'), None)
        importing = next((item for item in tools if item.get('name') == 'headless_import_with_eviction'), None)
        if retire is None or retire.get('inputSchema', {}).get('required') != ['id'] \
                or release is None or release.get('inputSchema', {}).get('required') != ['id'] \
                or importing is None or importing.get('inputSchema', {}).get('required') != ['paths']:
            raise ValueError('binary Headless Resident schema mismatch')
        if any(replies[index]['result'].get('isError') is not False for index in (3, 4, 5, 6, 7)):
            raise ValueError('binary Headless Resident operation failed')
        release_result = replies[4]['result'].get('structuredContent')
        imported = replies[5]['result'].get('structuredContent')
        retired = replies[7]['result'].get('structuredContent')
        if release_result != {'released': 1} or imported != {
                'status': 'ok', 'importedIds': [2], 'retiredIds': [], 'error': None, 'errorCode': None} \
                or retired != {'retired': 1}:
            raise ValueError(f'binary Headless Resident response mismatch: {imported}')


def probe_region(binary, source, descriptor_contract, vectorscope_contract=False, *, expected_version):
    """Verify the actual MCP Region schema and Engine-rendered Before/After windows."""
    process = subprocess.Popen([str(binary), 'mcp', '--headless', '--compact'], stdin=subprocess.PIPE,
        stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, text=True, encoding='utf-8', bufsize=1,
        env={**os.environ, 'TEMP': str(source.parent), 'TMP': str(source.parent)},
        creationflags=0x08000000 if os.name == 'nt' else 0)
    lines = queue.Queue()
    def read_stdout():
        for line in process.stdout:
            lines.put(line)
        lines.put(None)
    reader = threading.Thread(target=read_stdout, name='lightcraft-region-probe-output', daemon=True)
    reader.start()
    next_id = 1
    def request(method, params):
        nonlocal next_id
        current = next_id
        next_id += 1
        process.stdin.write(json.dumps({'jsonrpc':'2.0','id':current,'method':method,'params':params}) + '\n')
        process.stdin.flush()
        try:
            line = lines.get(timeout=120)
        except queue.Empty:
            raise ValueError('Region probe timed out') from None
        limit = MAX_WHOLE_RESPONSE_BYTES if method == 'tools/call' and params.get('name') == 'render_preview' else \
            13 * 1024**2 if method == 'tools/call' and params.get('name') == 'render_region_preview' else 1024**2
        if not line or len(line.encode('utf-8')) > limit:
            raise ValueError('Region probe response missing or oversized')
        response = json.loads(line)
        if response.get('id') != current or 'error' in response:
            raise ValueError('Region probe MCP request failed')
        return response['result']
    try:
        initialized = request('initialize', {'protocolVersion':'2025-06-18','capabilities':{},
            'clientInfo':{'name':'genzoroom-region-probe','version':'1'}})
        if initialized['serverInfo'].get('version') != expected_version:
            raise ValueError('Region Native version mismatch')
        process.stdin.write(json.dumps({'jsonrpc':'2.0','method':'notifications/initialized'}) + '\n')
        process.stdin.flush()
        tools = request('tools/list', {})['tools']
        region_tool = next((item for item in tools if item.get('name') == 'render_region_preview'), None)
        if not region_tool or region_tool.get('_meta', {}).get('genzoroom.geometryDescriptorContract') != descriptor_contract:
            raise ValueError('Region schema or Geometry descriptor mismatch')
        def call(name, args):
            result = request('tools/call', {'name':name,'arguments':args})
            if result.get('isError'):
                raise ValueError('Region probe tool call failed')
            return result
        call('command_run', {'id':'library.import','params':{'paths':[str(source)],'mode':'add'}})
        call('command_run', {'id':'library.select','params':{'ids':[1],'active':1,'mode':'replace'}})
        for kind, quality, before in (('after','full',False), ('before','draft',True)):
            preview = call('render_preview', {'id':1,'max_side':32,'include_frame':True,'before':before,'quality':quality})
            validate_waveform_response(preview, vectorscope_contract=vectorscope_contract)
            preview_meta = json.loads(next(item['text'] for item in preview['content'] if item['type']=='text'))
            target = {'kind':kind,'quality':quality,'geometryId':preview_meta['frame']['geometryId'],'desiredLongEdge':32}
            planned = call('render_region_preview', {'id':'1','region_contract':1,'operation':'plan','target':target})['structuredContent']
            if planned.get('kind') != kind or planned.get('geometryId') != preview_meta['frame']['geometryId']:
                raise ValueError('Region plan Geometry mismatch')
            fw, fh = planned['fullWidth'], planned['fullHeight']
            w, h = min(16, fw), min(16, fh)
            window = {'x':max(0,(fw-w)//2),'y':max(0,(fh-h)//2),'w':w,'h':h}
            target = {'kind':kind,'quality':quality,'geometryId':preview_meta['frame']['geometryId'],
                'fullWidth':fw,'fullHeight':fh,'window':window}
            result = call('render_region_preview', {'id':'1','region_contract':1,'operation':'render','target':target})
            if [item.get('type') for item in result.get('content', [])] != ['image', 'text']:
                raise ValueError('Region response content contract mismatch')
            metadata = json.loads(next(item['text'] for item in result['content'] if item['type']=='text'))
            if result.get('structuredContent') != metadata:
                raise ValueError('binary Region structured metadata mismatch')
            image = next(item for item in result['content'] if item['type']=='image')
            png = base64.b64decode(image['data'], validate=True)
            if image.get('mimeType') != 'image/png' or png[:8] != b'\x89PNG\r\n\x1a\n' \
                    or struct.unpack('>II', png[16:24]) != (window['w'],window['h']) \
                    or metadata.get('kind') != kind or metadata.get('quality') != quality \
                    or metadata.get('geometryId') != target['geometryId'] or metadata.get('window') != window:
                raise ValueError('Region image, kind, quality or window mismatch')
    finally:
        if process.stdin:
            process.stdin.close()
        try:
            process.wait(timeout=5)
        except subprocess.TimeoutExpired:
            process.kill()
            process.wait()


def probe(binary, spec=None):
    """Probe the actual binary with a synthetic file; never infer capabilities from its version."""
    spec = spec or manifest()
    if spec.get('wholeFrameContract') == 1:
        return probe_whole_frame(binary, spec)
    with tempfile.TemporaryDirectory(prefix="genzoroom-before-") as folder:
        source = Path(folder) / "probe.png"
        def chunk(kind, data):
            return struct.pack(">I", len(data)) + kind + data + struct.pack(">I", zlib.crc32(kind + data))
        source.write_bytes(b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", 16, 16, 8, 2, 0, 0, 0))
                           + chunk(b"IDAT", zlib.compress((b"\0" + bytes([64, 96, 128]) * 16) * 16)) + chunk(b"IEND", b""))
        def tool(index, name, args):
            return {"jsonrpc": "2.0", "id": index, "method": "tools/call", "params": {"name": name, "arguments": args}}
        messages = [
            {"jsonrpc": "2.0", "id": 1, "method": "initialize", "params": {"protocolVersion": "2025-06-18",
                "capabilities": {}, "clientInfo": {"name": "genzoroom-build", "version": "1"}}},
            {"jsonrpc": "2.0", "method": "notifications/initialized"},
            {"jsonrpc": "2.0", "id": 2, "method": "tools/list"},
            tool(3, "command_run", {"id": "library.import", "params": {"paths": [str(source)], "mode": "add"}}),
            tool(4, "command_run", {"id": "library.select", "params": {"ids": [1], "active": 1, "mode": "replace"}}),
            tool(5, "command_run", {"id": "beforeAfter.setBefore", "params": {"source": "import"}}),
            tool(6, "render_preview", {"id": 1, "max_side": 16, "before": True}),
            tool(7, "render_preview", {"id": 1, "max_side": 16}),
            tool(8, "command_run", {"id": "app.memoryBudget", "params": {"mb": 1024}}),
            tool(9, "get_develop", {"id": 1}),
            tool(10, "render_preview", {"id": 1, "max_side": 16, "preview_contract": 1}),
            tool(11, "render_preview", {"id": 1, "max_side": 16, "quality": "draft"}),
            tool(12, "render_preview", {"id": 1, "max_side": 16, "quality": "full", "before": True}),
            tool(13, "render_preview", {"id": 1, "max_side": 16, "quality": "draft", "before": True}),
            tool(14, "render_preview", {"id": 1, "max_side": 16, "quality": "draft",
                "stage_cache": "on", "stage_cache_budget_bytes": 1024**3}),
            tool(15, "render_preview", {"id": 1, "max_side": 16, "quality": "full",
                "stage_cache": "on", "stage_cache_budget_bytes": 1024**3}),
            tool(16, "render_preview", {"id": 1, "max_side": 16, "quality": "full", "stage_cache": "off"}),
            tool(17, "render_preview", {"id": 1, "max_side": 16, "quality": "full",
                "stage_cache": "on", "stage_cache_budget_bytes": 1}),
            tool(18, "get_develop", {"id": 1}),
            tool(100, "command_run", {"id": "app.gpu", "params": {"enabled": False}}),
            *[tool(index, "render_preview", {"id": 1, "max_side": 1024, "quality": "full",
                "stage_cache": "on", "stage_cache_budget_bytes": 512 * 1024**2,
                **({"before": True} if index == 103 else {})}) for index in (101, 102, 103)],
            tool(104, "render_preview", {"id": 1, "max_side": 1024, "quality": "full", "stage_cache": "off"}),
            tool(105, "get_develop", {"id": 1}),
        ]
        invalid = []
        for field, values, code in (
            ("quality", (None, True, 1, "FULL", "fast"), "preview_invalid_quality"),
            ("preview_contract", (None, True, 1.0, 2), "preview_invalid_contract"),
            ("before", (None, 0, "true"), "preview_invalid_contract"),
            ("stage_cache", (None, True, "reuse", "on"), "preview_invalid_stage_cache"),
            ("stage_cache_budget_bytes", (None, True, 0, -1), "preview_invalid_stage_cache"),
        ):
            for value in values:
                index = 20 + len(invalid)
                invalid.append((index, code))
                messages.append(tool(index, "render_preview", {"id": 1, "max_side": 16, field: value}))
        # Private TEMP also contains the MCP helper's transient PNGs; no source/photo paths are logged.
        environment = {**os.environ, "TEMP": folder, "TMP": folder}
        process = subprocess.run([str(binary), "mcp", "--headless", "--compact"],
            input="".join(json.dumps(item) + "\n" for item in messages).encode(), stdout=subprocess.PIPE,
            stderr=subprocess.DEVNULL, timeout=120, check=True, env=environment,
            creationflags=0x08000000 if os.name == "nt" else 0)
        if len(process.stdout) > 8 * 1024 * 1024:
            raise ValueError("probe response too large")
        replies = {item["id"]: item for line in process.stdout.splitlines() if (item := json.loads(line)).get("id")}
        server = replies[1]["result"]["serverInfo"]
        if server.get("name") != "lightcraft" or server.get("version") != spec["version"]:
            raise ValueError("binary version mismatch")
        preview = next(t for t in replies[2]["result"]["tools"] if t["name"] == "render_preview")
        region = next(t for t in replies[2]["result"]["tools"] if t["name"] == "render_region_preview")
        if region.get('_meta', {}).get('genzoroom.geometryDescriptorContract') != spec['geometryDescriptorContract']:
            raise ValueError('binary geometry descriptor contract mismatch')
        properties = preview["inputSchema"]["properties"]
        if properties.get("before", {}).get("type") != "boolean" \
                or properties.get("quality", {}).get("enum") != ["draft", "full"] \
                or properties.get("preview_contract", {}).get("type") != "integer" \
                or properties.get("preview_contract", {}).get("enum") != [1] \
                or properties.get("stage_cache", {}).get("enum") != ["off", "on"] \
                or properties.get("stage_cache_budget_bytes", {}).get("minimum") != 1:
            raise ValueError("binary lacks adaptive preview schema")
        metadata_by_id, images = {}, {}
        for index, kind, quality in ((6, "before", None), (7, "after", None),
                (10, "after", "full"), (11, "after", "draft"), (12, "before", "full"),
                (13, "before", "draft"), (14, "after", "draft"), (15, "after", "full"),
                (16, "after", "full"), (17, "after", "full")):
            result = replies[index]["result"]
            if result.get("isError") is not False:
                raise ValueError("binary render probe failed")
            metadata = json.loads(next(c["text"] for c in result["content"] if c["type"] == "text"))
            image = next(c for c in result["content"] if c["type"] == "image")
            png = base64.b64decode(image["data"], validate=True)
            if metadata["kind"] != kind or image["mimeType"] != "image/png" or png[:8] != b"\x89PNG\r\n\x1a\n" \
                    or tuple(struct.unpack(">II", png[16:24])) != (metadata["width"], metadata["height"]):
                raise ValueError("binary image kind/dimensions mismatch")
            if kind == "before" and metadata["beforeFingerprint"] != replies[5]["result"]["structuredContent"]["beforeFingerprint"]:
                raise ValueError("binary Before baseline mismatch")
            legacy = {"id", "width", "height", "kind"}
            if kind == "before":
                legacy |= {"beforeFingerprint", "effectiveBeforeFingerprint", "geometry"}
            if quality is None:
                if set(metadata) != legacy:
                    raise ValueError("legacy metadata changed")
            else:
                if set(metadata) != legacy | {"previewContract", "quality", "mode", "frame", "stageCache", "execution"} \
                        or metadata["previewContract"] != 1 or metadata["quality"] != quality or metadata["mode"] != "whole":
                    raise ValueError("adaptive metadata mismatch")
                execution = metadata["execution"]
                if not valid_execution(execution):
                    raise ValueError("missing render-local execution")
                frame, cache = metadata["frame"], metadata["stageCache"]
                if set(frame) != {"geometryId", "nativeWidth", "nativeHeight", "aspect", "fullWidth", "fullHeight", "window"} \
                        or any(type(frame[k]) is not int or frame[k] != 16 for k in ("nativeWidth", "nativeHeight", "fullWidth", "fullHeight")) \
                        or not isinstance(frame["geometryId"], str) or len(frame["geometryId"]) != 64 \
                        or any(c not in "0123456789abcdef" for c in frame["geometryId"]) \
                        or type(frame["aspect"]) not in (int, float) or not math.isfinite(frame["aspect"]) \
                        or frame["aspect"] != 1 or frame["window"] is not None:
                    raise ValueError("binary frame mismatch")
                if any(type(cache[k]) is not int or cache[k] < 0 for k in ("cpuBytes", "gpuBytes", "retainedBytes", "budgetBytes")) \
                        or cache["retainedBytes"] > cache["budgetBytes"] or type(cache["applied"]) is not bool:
                    raise ValueError("cache budget mismatch")
                if index in (14, 15) and (cache["mode"] != "on" or not cache["applied"] or cache["retainedBytes"] <= 0):
                    raise ValueError("cache comparison unavailable")
                if index == 17 and (cache["applied"] or cache["reason"] != "budget" or cache["retainedBytes"] != 0):
                    raise ValueError("small cache budget was not enforced")
            metadata_by_id[index], images[index] = metadata, png
        if any(metadata_by_id[i]["frame"]["geometryId"] != metadata_by_id[10]["frame"]["geometryId"] for i in range(11, 18)) \
                or any(images[i] != images[7] for i in (10, 15, 16)):
            raise ValueError("quality/cache changed Full geometry or pixels")
        if replies[9]["result"]["structuredContent"] != replies[18]["result"]["structuredContent"]:
            raise ValueError("render changed develop settings")
        if replies[100]["result"]["structuredContent"].get("enabled") is not False:
            raise ValueError("CPU admission probe did not disable GPU rendering")
        cpu_images = []
        for index in (101, 102, 103, 104):
            result = replies[index]["result"]
            if result.get("isError") is not False:
                raise ValueError("CPU admission render failed")
            meta = json.loads(next(c["text"] for c in result["content"] if c["type"] == "text"))
            png = base64.b64decode(next(c["data"] for c in result["content"] if c["type"] == "image"), validate=True)
            if meta["execution"] != {"outcome": "cpu_not_tried", "backend": "cpu", "reason": "gpu_disabled"}:
                raise ValueError("CPU execution evidence mismatch")
            cache = meta["stageCache"]
            if meta["quality"] != "full" or meta["kind"] != ("before" if index == 103 else "after") \
                    or struct.unpack(">II", png[16:24]) != (meta["width"], meta["height"]) \
                    or max(meta["width"], meta["height"]) != 1024 or cache["gpuBytes"] != 0:
                raise ValueError("CPU admission image contract mismatch")
            if index != 104 and (cache["mode"] != "on" or not cache["applied"] or cache["reason"] != "none" \
                    or cache["budgetBytes"] != 512 * 1024**2 or not 0 < cache["retainedBytes"] <= cache["budgetBytes"]):
                raise ValueError("CPU 1024px/512MiB cache admission unavailable")
            if index == 104 and (cache["mode"] != "off" or cache["applied"] or cache["retainedBytes"] != 0):
                raise ValueError("CPU cache mode invalidation failed")
            cpu_images.append(png)
        if len(set(cpu_images)) != 1 or replies[18]["result"]["structuredContent"] != replies[105]["result"]["structuredContent"]:
            raise ValueError("CPU cache changed Full pixels or settings")
        for index, code in invalid:
            result = replies[index]["result"]
            if result.get("isError") is not True or len(result.get("content", [])) != 1 \
                    or result["content"][0].get("type") != "text" \
                    or json.loads(result["content"][0]["text"]) != {"code": code}:
                raise ValueError("malformed preview options were not rejected")

    probe_gpu(binary)
    probe_whole_bytes(binary, spec)
    region_spec = importlib.util.spec_from_file_location('genzoroom_region_probe', ROOT/'region_probe.py')
    region_module = importlib.util.module_from_spec(region_spec)
    region_spec.loader.exec_module(region_module)
    region_module.probe_region(binary, expected_version=spec['version'])
    if spec.get('contracts', {}).get('wb') == 1:
        wb_spec = importlib.util.spec_from_file_location('genzoroom_wb_probe', ROOT / 'wb_probe.py')
        wb_module = importlib.util.module_from_spec(wb_spec)
        wb_spec.loader.exec_module(wb_module)
        wb_module.probe_wb(binary, expected_version=spec['version'])
    if spec.get('cropEditContract') == 1:
        crop_spec = importlib.util.spec_from_file_location('genzoroom_crop_probe', ROOT / 'crop_edit_probe.py')
        crop_module = importlib.util.module_from_spec(crop_spec)
        crop_spec.loader.exec_module(crop_module)
        crop_module.probe_crop_edit(binary, expected_version=spec['version'])
    if spec.get('lensProfileInfoContract') == 1:
        lens_spec = importlib.util.spec_from_file_location('genzoroom_lens_profile_info_probe', ROOT / 'lens_profile_info_probe.py')
        lens_module = importlib.util.module_from_spec(lens_spec)
        lens_spec.loader.exec_module(lens_module)
        lens_module.probe_lens_profile_info(binary, expected_version=spec['version'])


def valid_execution(value):
    if not isinstance(value, dict) or set(value) != {"outcome", "backend", "reason"}:
        return False
    return value == {"outcome": "gpu_success", "backend": "gpu", "reason": "none"} or \
        value == {"outcome": "cpu_fallback", "backend": "cpu", "reason": "gpu_failed"} or \
        value["outcome"] == "cpu_not_tried" and value["backend"] == "cpu" and value["reason"] in (
            "cpu_requested", "shutdown", "gpu_disabled", "unsupported", "gpu_unavailable")


def probe_whole_bytes(binary, spec):
    """Exercise PNG/base64/line capacity with real pixels that cannot compress to a tiny fixture."""
    import random
    with tempfile.TemporaryDirectory(prefix="genzoroom-whole-") as folder:
        source = Path(folder) / "source.png"
        def chunk(kind, data):
            return struct.pack(">I", len(data)) + kind + data + struct.pack(">I", zlib.crc32(kind + data))
        pixels = random.Random(0).randbytes(2048**2 * 3)
        rows = b"".join(b"\0" + pixels[y * 2048 * 3:(y + 1) * 2048 * 3] for y in range(2048))
        source.write_bytes(b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", 2048, 2048, 8, 2, 0, 0, 0))
                           + chunk(b"IDAT", zlib.compress(rows)) + chunk(b"IEND", b""))
        def call(index, name, args):
            return {"jsonrpc": "2.0", "id": index, "method": "tools/call", "params": {"name": name, "arguments": args}}
        messages = [
            {"jsonrpc": "2.0", "id": 1, "method": "initialize", "params": {"protocolVersion": "2025-06-18",
             "capabilities": {}, "clientInfo": {"name": "genzoroom-whole-probe", "version": "1"}}},
            {"jsonrpc": "2.0", "method": "notifications/initialized"},
            call(2, "command_run", {"id": "library.import", "params": {"paths": [str(source)], "mode": "add"}}),
            call(3, "render_preview", {"id": 1, "max_side": 2048, "quality": "full"}),
        ]
        process = subprocess.run([str(binary), "mcp", "--headless", "--compact"],
            input="".join(json.dumps(v) + "\n" for v in messages).encode(), stdout=subprocess.PIPE,
            stderr=subprocess.DEVNULL, timeout=120, check=True,
            env={**os.environ, "TEMP": folder, "TMP": folder, "LIGHTCRAFT_GPU_BACKEND": "off"},
            creationflags=0x08000000 if os.name == "nt" else 0)
        if len(process.stdout) > MAX_WHOLE_STDOUT_BYTES:
            raise ValueError("Whole probe output exceeded its bounded envelope")
        replies = {v["id"]: v for line in process.stdout.splitlines() if (v := json.loads(line)).get("id")}
        if 3 not in replies or 'result' not in replies[3]:
            raise ValueError(f"Whole byte probe MCP call failed: {replies.get(3)}")
        result = replies[3]["result"]
        whole_line = next(line for line in process.stdout.splitlines(keepends=True) if json.loads(line).get("id") == 3)
        meta, image, waveform, metadata_bytes = validate_waveform_response(
            result, len(whole_line), vectorscope_contract=spec.get('vectorscopeContract') == 1)
        png = base64.b64decode(image["data"], validate=True)
        if not 5 * 1024**2 < len(png) <= 17 * 1024**2 or struct.unpack(">II", png[16:24]) != (2048, 2048) \
                or (meta["width"], meta["height"]) != (2048, 2048):
            raise ValueError("Whole byte/dimension probe mismatch")
        vectorscope_text = result['content'][3].get('text') if spec.get('vectorscopeContract') == 1 else None
        vectorscope = validate_vectorscope_text(vectorscope_text) if vectorscope_text is not None else b''
        print(f"Whole CPU probe: 2048x2048, PNG {len(png)} bytes, metadata {metadata_bytes} bytes, "
              f"WFM {len(waveform)} bytes/{WAVEFORM_BASE64_CHARS} Base64 chars, "
              f"Vectorscope {len(vectorscope)} bytes/{len(vectorscope_text) - len(VECTORSCOPE_PREFIX) if vectorscope_text else 0} Base64 chars, "
              f"MCP line {len(whole_line)} bytes within 24 MiB; stdout {len(process.stdout)} bytes within 26 MiB")


def probe_gpu(binary):
    """An isolated real-device check; no available adapter is an explicit skip, not success."""
    with tempfile.TemporaryDirectory(prefix="genzoroom-dx12-") as folder:
        source = Path(folder) / "source.png"
        def chunk(kind, data):
            return struct.pack(">I", len(data)) + kind + data + struct.pack(">I", zlib.crc32(kind + data))
        source.write_bytes(b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", 3072, 2304, 8, 2, 0, 0, 0))
                          + chunk(b"IDAT", zlib.compress((b"\0" + bytes([64, 96, 128]) * 3072) * 2304)) + chunk(b"IEND", b""))
        def call(index, name, args):
            return {"jsonrpc": "2.0", "id": index, "method": "tools/call", "params": {"name": name, "arguments": args}}
        messages = [
            {"jsonrpc": "2.0", "id": 1, "method": "initialize", "params": {"protocolVersion": "2025-06-18",
             "capabilities": {}, "clientInfo": {"name": "genzoroom-gpu-probe", "version": "1"}}},
            {"jsonrpc": "2.0", "method": "notifications/initialized"},
            call(2, "command_run", {"id": "library.import", "params": {"paths": [str(source)], "mode": "add"}}),
            call(3, "command_run", {"id": "app.gpu", "params": {}}),
            *[call(i, "render_preview", {"id": 1, "max_side": 1024, "quality": "full", "stage_cache": mode,
               **({"before": True} if i == 6 else {}),
               **({"stage_cache_budget_bytes": budget} if mode == "on" else {})})
              for i, mode, budget in [(4, "off", 0), (5, "on", 512 << 20), (6, "on", 512 << 20), (7, "on", 1)]],
            *[call(i, "render_preview", {"id": 1, "max_side": side, "quality": quality, "stage_cache": mode,
               **({"before": True} if i == 12 else {}),
               **({"stage_cache_budget_bytes": budget} if mode == "on" else {})})
              for i, side, quality, mode, budget in [(8, 1536, "full", "off", 0), (9, 1536, "full", "on", 1 << 30),
                (10, 2048, "full", "off", 0), (11, 2048, "full", "on", 1 << 30), (12, 2048, "full", "on", 1 << 30),
                (13, 2048, "draft", "on", 1), (14, 2048, "full", "on", 1)]],
            call(15, "command_run", {"id": "app.gpu", "params": {"enabled": False}}),
            call(16, "render_preview", {"id": 1, "max_side": 2048, "quality": "full", "stage_cache": "off"}),
        ]
        environment = {**os.environ, "TEMP": folder, "TMP": folder,
                       "LIGHTCRAFT_GPU": "1", "LIGHTCRAFT_GPU_BACKEND": "dx12" if os.name == "nt" else "auto"}
        process = subprocess.run([str(binary), "mcp", "--headless", "--compact"],
            input="".join(json.dumps(v) + "\n" for v in messages).encode(), stdout=subprocess.PIPE,
            stderr=subprocess.DEVNULL, timeout=120, check=True, env=environment,
            creationflags=0x08000000 if os.name == "nt" else 0)
        if len(process.stdout) > 24 * 1024 * 1024:
            raise ValueError("GPU probe response too large")
        replies = {v["id"]: v for line in process.stdout.splitlines() if (v := json.loads(line)).get("id")}
        status = replies[3]["result"]["structuredContent"]
        images = []
        for index in range(4, 15):
            result = replies[index]["result"]
            if result.get("isError") is not False:
                raise ValueError("GPU probe render failed")
            meta = json.loads(next(c["text"] for c in result["content"] if c["type"] == "text"))
            if not valid_execution(meta["execution"]):
                raise ValueError("GPU probe execution mismatch")
            if status["available"] and meta["execution"]["outcome"] != "gpu_success":
                raise ValueError("available GPU did not complete the probe")
            side = 1024 if index <= 7 else 1536 if index <= 9 else 2048
            png = base64.b64decode(next(c["data"] for c in result["content"] if c["type"] == "image"), validate=True)
            if (meta["width"], meta["height"]) != (side, side * 3 // 4) or struct.unpack(">II", png[16:24]) != (side, side * 3 // 4):
                raise ValueError("GPU probe dimensions mismatch")
            cache = meta["stageCache"]
            if index in (5, 6) and (not cache["applied"] or not 0 < cache["retainedBytes"] <= 512 << 20):
                raise ValueError("GPU probe capacity admission failed")
            if index in (7, 13, 14) and (cache["applied"] or cache["reason"] != "budget" or cache["retainedBytes"]):
                raise ValueError("GPU probe tiny budget failed")
            images.append(next(c["data"] for c in result["content"] if c["type"] == "image"))
        if any(len(set(images[a:b])) != 1 for a, b in [(0, 4), (4, 6), (6, 9)]) or images[6] != images[10]:
            raise ValueError("GPU cache changed Full pixels")
        cpu = replies[16]["result"]
        meta = json.loads(next(c["text"] for c in cpu["content"] if c["type"] == "text"))
        png = base64.b64decode(next(c["data"] for c in cpu["content"] if c["type"] == "image"), validate=True)
        if meta["execution"] != {"outcome": "cpu_not_tried", "backend": "cpu", "reason": "gpu_disabled"} or struct.unpack(">II", png[16:24]) != (2048, 1536):
            raise ValueError("CPU Whole 2048 probe failed")
        print("DX12/GPU probe: real GPU success" if status["available"] else "SKIP GPU integration: no available adapter (CPU execution validated)")


def receipt(binary, spec):
    if spec.get('wholeFrameContract') == 1:
        return {'version': spec['version'], 'commit': spec['commit'], 'patches': spec['patches'],
                'binarySha256': hashlib.sha256(binary.read_bytes()).hexdigest(), 'wholeFrameContract': 1,
                **({'cropEditContract': 1} if spec.get('cropEditContract') == 1 else {}),
                **({'beforeAfterContract': 1} if spec.get('beforeAfterContract') == 1 else {}),
                **({'draftContract': 1} if spec.get('draftContract') == 1 else {}),
                **({'regionContract': 1, 'geometryDescriptorContract': spec['geometryDescriptorContract']}
                   if spec.get('regionContract') == 1 else {}),
                **({'wbContract': 1} if spec.get('wbContract') == 1 else {}),
                **({'pointColorRangeContract': 1} if spec.get('pointColorRangeContract') == 1 else {}),
                **({'sharpenPreviewContract': 1} if spec.get('sharpenPreviewContract') == 1 else {}),
                **({'headlessResidentContract': 1} if spec.get('headlessResidentContract') == 1 else {}),
                **({'histogramContract': 1} if spec.get('histogramContract') == 1 else {}),
                **({'waveformContract': 2} if spec.get('waveformContract') == 2 else {}),
                **({'vectorscopeContract': 1} if spec.get('vectorscopeContract') == 1 else {})}
    return {"version": spec["version"], "commit": spec["commit"], "patches": spec["patches"],
            "binarySha256": hashlib.sha256(binary.read_bytes()).hexdigest(), "beforeContract": 1, "previewContract": 1, "regionContract": 1,
            "geometryDescriptorContract": spec['geometryDescriptorContract'],
            **({'cropEditContract': 1} if spec.get('cropEditContract') == 1 else {}),
            **({'wbContract': 1} if spec.get('contracts', {}).get('wb') == 1 else {}),
            **({'lensProfileInfoContract': 1} if spec.get('lensProfileInfoContract') == 1 else {})}


def main():
    parser = argparse.ArgumentParser(__doc__)
    parser.add_argument("--source", type=Path)
    parser.add_argument("--apply", action="store_true")
    parser.add_argument("--build", action="store_true")
    parser.add_argument("--binary", type=Path)
    parser.add_argument("--manifest", type=Path, help="Archived manifest for a reproducible older engine")
    args = parser.parse_args()
    spec = manifest(args.manifest)
    if args.source:
        state = prepare(args.source, spec, args.apply)
        print(f"LightCraft {spec['version']}: {state}")
        if args.build:
            if state != "patched" and spec["patches"]:
                raise ValueError("Before patches must be verified before building")
            target = args.source.resolve() / spec.get('developmentTargetDir', 'target')
            if spec.get('wholeFrameContract') == 1:
                run(['cargo', 'test', '--release', '--locked', '-p', 'lightcraft-mcp', '--target-dir', str(target),
                     'whole_frame_metadata_matches_png_and_legacy_render', '--', '--test-threads=1'], cwd=args.source)
                if spec.get('histogramContract') == 1:
                    run(['cargo', 'test', '--release', '--locked', '-p', 'lightcraft-mcp', '--target-dir', str(target),
                         'whole_preview_reports_before_after_and_actual_quality', '--', '--test-threads=1'], cwd=args.source)
                if spec.get('waveformContract') == 2:
                    run(['cargo', 'test', '--release', '--locked', '-p', 'lightcraft-mcp', '--target-dir', str(target),
                         'waveform::tests', '--', '--test-threads=1'], cwd=args.source)
                if spec.get('vectorscopeContract') == 1:
                    run(['cargo', 'test', '--release', '--locked', '-p', 'lightcraft-mcp', '--target-dir', str(target),
                         'vectorscope::tests', '--', '--test-threads=1'], cwd=args.source)
                if spec.get('cropEditContract') == 1:
                    run(['cargo', 'test', '--release', '--locked', '-p', 'lightcraft-mcp', '--target-dir', str(target),
                         'crop_edit_returns_uncropped_frame_without_changing_settings', '--', '--test-threads=1'], cwd=args.source)
                if spec.get('regionContract') == 1:
                    run(['cargo', 'test', '--release', '--locked', '-p', 'lightcraft-mcp', '--target-dir', str(target),
                         'region_plan_and_render_use_engine_frame_and_standard_region_jobs', '--', '--test-threads=1'], cwd=args.source)
                if spec.get('wbContract') == 1:
                    run(['cargo', 'test', '--release', '--locked', '-p', 'lightcraft-mcp', '--target-dir', str(target),
                         'wb_candidate_tool_is_read_only_and_echoes_the_pick_identity', '--', '--test-threads=1'], cwd=args.source)
            else:
                run(["cargo", "test", "--locked", "-p", "lightcraft-mcp", "--", "--test-threads=1"], cwd=args.source)
            if spec.get('contracts', {}).get('wb') == 1:
                run(["cargo", "test", "--locked", "-p", "lightcraft-pipeline", "wb", "--", "--test-threads=1"], cwd=args.source)
                run(["cargo", "test", "--locked", "-p", "lightcraft-pipeline", "custom_white_balance_redevelops_in_camera_space",
                     "--", "--test-threads=1"], cwd=args.source)
            run(["cargo", "build", "--release", "--locked", "--no-default-features", "-p", "lightcraft-cli",
                 "--target-dir", str(target)], cwd=args.source)
            if prepare(args.source, spec) != state:
                raise ValueError("source changed during build")
            binary = target / "release/lightcraft-cli.exe"
            verified = receipt(binary, spec)
            probe(binary, spec)
            if receipt(binary, spec) != verified:
                raise ValueError("binary changed during probe")
            binary.with_suffix(".genzoroom.json").write_text(json.dumps(verified, indent=2) + "\n", encoding="utf-8")
            print("Binary capability verified; SHA-256 receipt written")
    elif args.apply or args.build:
        parser.error("--source is required")
    if args.binary:
        actual = receipt(args.binary, spec)
        saved = json.loads(args.binary.with_suffix(".genzoroom.json").read_text(encoding="utf-8"))
        # JSON booleans must not compare equal to integer contract versions.
        if json.dumps(saved, sort_keys=True) != json.dumps(actual, sort_keys=True):
            raise ValueError("binary/patch receipt mismatch; rebuild with this manifest")
        probe(args.binary, spec)
        if receipt(args.binary, spec) != actual:
            raise ValueError("binary changed during probe")
        print("Binary capability and SHA-256 verified")
    if not args.source and not args.binary:
        parser.error("provide --source or --binary")


if __name__ == "__main__":
    main()
