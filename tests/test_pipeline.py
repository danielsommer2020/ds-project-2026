import json
import subprocess
import sys
import time
from pathlib import Path

import pytest

import dedupe_database
import fetch_new_titles
import fetch_streaming
import fetch_tv_streaming

ROOT = Path(__file__).resolve().parent.parent


def movie(title, year=1994, **fields):
    return {'title': title, 'year': year, **fields}


def show(title, year=2008, plot=''):
    return [title, year, 'Drama', 9.0, '', '', plot, '', 45, '', {}, 5, 'Ended', {}]


def run_script(script, cwd, *args):
    subprocess.run(
        [sys.executable, ROOT / script, *args], cwd=cwd, check=True, capture_output=True
    )


def test_dedupe_movies_keeps_the_more_complete_entry():
    sparse = movie('Heat', 1995)
    full = movie('heat ', 1995, plot='A heist.', director='Michael Mann')
    assert dedupe_database.dedupe_movies([sparse, full]) == ([full], 1)


def test_dedupe_movies_keeps_remakes_from_different_years():
    movies = [movie('Dune', 1984), movie('Dune', 2021)]
    assert dedupe_database.dedupe_movies(movies) == (movies, 0)


def test_dedupe_shows_keeps_the_more_complete_entry():
    sparse = show('Lost', 2004)
    full = show('LOST', 2004, plot='A plane crash.')
    assert dedupe_database.dedupe_shows([sparse, full]) == ([full], 1)


@pytest.mark.xfail(strict=True, reason='dedupe_movies never calls normalize_title')
def test_dedupe_movies_treats_accents_as_equal():
    _, removed = dedupe_database.dedupe_movies([movie('Leon'), movie('Léon')])
    assert removed == 1


@pytest.mark.parametrize('title', ['Léon', ' LEON ', 'leon'])
def test_normalize_title_ignores_case_accents_and_spacing(title):
    assert fetch_new_titles.normalize_title(title) == 'leon'


@pytest.mark.parametrize(
    ('genre_ids', 'expected'),
    [
        ([878, 28], 'Sci-Fi'),
        ([18, 53], 'Thriller'),
        ([36], 'History'),
        ([999999], 'Drama'),
        ([], 'Drama'),
    ],
)
def test_map_genre_picks_the_highest_priority_genre(genre_ids, expected):
    assert fetch_new_titles.map_genre(genre_ids, fetch_new_titles.GENRE_MAP) == expected


def test_movie_is_stale_only_after_the_refresh_window():
    day = 86400
    fresh = movie('Heat', streaming={}, streaming_updated=time.time() - day)
    old = movie('Heat', streaming={}, streaming_updated=time.time() - 7 * day)
    assert not fetch_streaming.is_stale(fresh)
    assert fetch_streaming.is_stale(old)


@pytest.mark.xfail(
    strict=True,
    raises=TypeError,
    reason='saved shows hold age ratings at index 13, where is_stale expects a timestamp',
)
def test_saved_show_with_ratings_can_be_checked_for_staleness():
    saved = show('Breaking Bad')
    saved[13] = {'AU': 'MA15+'}
    fetch_tv_streaming.is_stale(saved)


def test_rebuild_app_writes_the_twelve_field_movie_format(tmp_path):
    source = movie(
        'Heat ',
        1995,
        genre='Thriller',
        rating=8.26,
        director='Michael Mann',
        cast='A,B,C,D,E,F',
        plot='x' * 300,
        poster='p.jpg',
        runtime=170,
        trailer='abc',
        streaming={'AU': [8]},
        ratings={'AU': 'MA15+'},
    )
    (tmp_path / 'db.json').write_text(json.dumps([source]), encoding='utf-8')
    (tmp_path / 'index.html').write_text('/*LOADED_ASYNC*/', encoding='utf-8')
    run_script('rebuild_app.py', tmp_path, 'db.json', 'index.html')
    assert json.loads((tmp_path / 'movies.json').read_text(encoding='utf-8')) == [
        [
            'Heat',
            1995,
            'Thriller',
            8.3,
            'Michael Mann',
            'A, B, C, D, E',
            'x' * 220,
            'p.jpg',
            170,
            'abc',
            {'AU': [8]},
            {'AU': 'MA15+'},
        ]
    ]


def test_rebuild_tv_pads_short_rows_to_fourteen_fields(tmp_path):
    complete = show('Lost', 2004)
    tv_file = tmp_path / 'tvshows.json'
    tv_file.write_text(json.dumps([complete, complete[:12]]), encoding='utf-8')
    run_script('rebuild_tv.py', tmp_path)
    assert json.loads(tv_file.read_text(encoding='utf-8')) == [
        complete,
        [*complete[:12], None, {}],
    ]
