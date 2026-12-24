import json
from pathlib import Path

import pytest

from fetch_new_titles import REGIONS, normalize_title

ROOT = Path(__file__).resolve().parent.parent

SHARED_FIELDS = (str, int, str, (int, float), str, str, str, str, int, str, dict)
FORMATS = {
    'movies.json': (*SHARED_FIELDS, dict),
    'tvshows.json': (*SHARED_FIELDS, int, str, dict, (int, type(None))),
}


@pytest.fixture(params=FORMATS)
def data_file(request):
    rows = json.loads((ROOT / request.param).read_text(encoding='utf-8'))
    assert rows
    return rows, FORMATS[request.param]


def test_every_row_matches_the_format_the_app_reads(data_file):
    rows, fields = data_file
    bad = [
        row
        for row in rows
        if len(row) != len(fields)
        or not all(map(isinstance, row, fields))
        or not row[0]
    ]
    assert bad == []


def test_streaming_uses_known_regions(data_file):
    rows, _ = data_file
    assert {region for row in rows for region in row[10]} <= set(REGIONS)


def test_titles_are_unique_per_year(data_file):
    rows, _ = data_file
    keys = [(normalize_title(row[0]), row[1]) for row in rows]
    assert len(keys) == len(set(keys))
