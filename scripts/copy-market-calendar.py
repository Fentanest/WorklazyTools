"""Copy a published calendar only after every manifest file passes SHA-256."""
import hashlib
from http.client import HTTPException
import json
from pathlib import Path
import re
import shutil
import sys
import tempfile
from urllib.parse import urlsplit
from urllib.request import Request, urlopen

PUBLISHED_URL = 'https://worklazy.net/data/market-calendar/v2/'
LICENSES = 'LIBRARY-LICENSES.txt'
LICENSES_SHA = 'LIBRARY-LICENSES.txt.sha256'
LICENSES_LIMIT = 512 * 1024


def file_names(manifest: dict) -> list[str]:
    if manifest['schema_version'] != 2 or not manifest['files']:
        raise ValueError('Unsupported manifest')
    names = []
    for entry in manifest['files']:
        year = entry['year']
        name = f'calendar-{year}.json'
        if type(year) is not int or not 1985 <= year <= 9999 or entry['path'] != name or name in names:
            raise ValueError('Invalid calendar path')
        names.append(name)
    return names


def optional_licenses(source: Path) -> dict[str, bytes]:
    """Library licence notice; hidden unless its checksum verifies."""
    if not (source / LICENSES).exists() and not (source / LICENSES_SHA).exists():
        return {}
    try:
        raw = (source / LICENSES).read_bytes()
        checksum = (source / LICENSES_SHA).read_text().strip()
        parts = checksum.split()
        # Accept a bare digest and the sha256sum "<digest>  LIBRARY-LICENSES.txt" form only.
        if (len(raw) > LICENSES_LIMIT or len(parts) not in (1, 2)
                or (len(parts) == 2 and parts[1] != LICENSES)
                or not re.fullmatch('[0-9a-f]{64}', parts[0])
                or hashlib.sha256(raw).hexdigest() != parts[0]):
            raise ValueError('Licence notice hash mismatch')
        raw.decode('utf-8')
        return {LICENSES: raw, LICENSES_SHA: (checksum + '\n').encode('utf-8')}
    except (OSError, ValueError) as error:
        print(f'::warning::Optional historical notice hidden: {type(error).__name__}', file=sys.stderr)
        return {}


def copy_calendar(source: Path, target: Path) -> None:
    manifest_bytes = (source / 'manifest.json').read_bytes()
    manifest = json.loads(manifest_bytes)
    payloads = {}
    for name, entry in zip(file_names(manifest), manifest['files']):
        payload = (source / name).read_bytes()
        if hashlib.sha256(payload).hexdigest() != entry['sha256']:
            raise ValueError('Calendar hash mismatch')
        payloads[name] = payload
    payloads.update(optional_licenses(source))
    target.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=target.parent) as temporary:
        stage = Path(temporary) / 'v2'
        stage.mkdir()
        for name, payload in payloads.items():
            (stage / name).write_bytes(payload)
        (stage / 'manifest.json').write_bytes(manifest_bytes)
        if target.exists():
            shutil.rmtree(target)
        stage.rename(target)


def download(name: str, limit: int) -> bytes:
    request = Request(PUBLISHED_URL + name, headers={'Cache-Control': 'no-cache'})
    with urlopen(request, timeout=30) as response:
        resolved = urlsplit(response.geturl())
        if resolved.scheme != 'https' or resolved.hostname != 'worklazy.net':
            raise ValueError('Published calendar redirected away from worklazy.net')
        payload = response.read(limit + 1)
    if len(payload) > limit:
        raise ValueError('Published calendar exceeds the size limit')
    return payload


def prepare_calendar(source: Path, target: Path) -> str:
    """A failed checkout/copy must retain the deployed publication, not the data branch."""
    try:
        copy_calendar(source, target)
        return 'copied'
    except (OSError, ValueError, KeyError, TypeError) as error:
        print(f'::warning::Market calendar copy failed: {error}; restoring deployed copy.', file=sys.stderr)
    try:
        # Stage the entire deployed publication before touching the new dist.
        with tempfile.TemporaryDirectory() as temporary:
            stage = Path(temporary)
            manifest = download('manifest.json', 262_144)
            (stage / 'manifest.json').write_bytes(manifest)
            for name in file_names(json.loads(manifest)):
                (stage / name).write_bytes(download(name, 20_000_000))
            # Old deployments may have no optional licence pair; retain their verified calendar.
            try:
                checksum = download(LICENSES_SHA, 256)
                notice = download(LICENSES, LICENSES_LIMIT)
                (stage / LICENSES_SHA).write_bytes(checksum)
                (stage / LICENSES).write_bytes(notice)
            except (OSError, ValueError, HTTPException):
                pass
            copy_calendar(stage, target)
        return 'restored-published'
    except (OSError, ValueError, KeyError, TypeError, HTTPException) as error:
        print(f'::warning::Published market calendar unavailable: {error}; calendar has no new data.', file=sys.stderr)
        return 'unavailable'


if __name__ == '__main__':
    source, target = Path(sys.argv[1]), Path(sys.argv[2])
    if '--fallback-published' in sys.argv[3:]:
        print(json.dumps({'market_calendar': prepare_calendar(source, target)}))
    else:
        copy_calendar(source, target)
