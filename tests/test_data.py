import json
from collections import Counter
from pathlib import Path

import pytest

from fetch_new_titles import REGIONS, normalize_title

ROOT = Path(__file__).resolve().parent.parent

SHARED_FIELDS = (str, int, str, (int, float), str, str, str, str, int, str, dict)
FORMATS = {
    'movies.json': (*SHARED_FIELDS, dict, int),
    'tvshows.json': (*SHARED_FIELDS, int, str, dict, int, int),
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


def repeated(values):
    return [value for value, times in Counter(values).items() if times > 1]


def test_no_title_is_in_the_library_twice():
    movies = json.loads(
        (ROOT / 'movie_database_streaming.json').read_text(encoding='utf-8')
    )
    shows = json.loads((ROOT / 'tvshows.json').read_text(encoding='utf-8'))
    assert all(movie['tmdb_id'] for movie in movies)
    assert repeated(movie['tmdb_id'] for movie in movies) == []
    assert repeated(show[14] for show in shows) == []
    assert repeated(movie['poster'] for movie in movies if movie['poster']) == []
    assert repeated(show[7] for show in shows if show[7]) == []


def test_no_director_has_the_same_film_listed_under_two_years():
    movies = json.loads((ROOT / 'movies.json').read_text(encoding='utf-8'))
    years: dict[tuple[str, str], list[int]] = {}
    for title, year, _, _, director, *_ in movies:
        name = ''.join(c for c in normalize_title(title) if c.isalnum())
        years.setdefault((name, director.split(',')[0]), []).append(year)
    assert [k for k, v in years.items() if len(v) > 1 and max(v) - min(v) <= 5] == []
