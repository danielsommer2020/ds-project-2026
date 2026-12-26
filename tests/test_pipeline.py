import asyncio
import json
import subprocess
import sys
import time
from datetime import date, timedelta
from pathlib import Path

import pytest

import dedupe_database
import fetch_new_titles
import fetch_streaming
import fetch_tv_streaming

ROOT = Path(__file__).resolve().parent.parent


def movie(title, year=1994, **fields):
    return {'title': title, 'year': year, **fields}


def show(title, year=2008, plot='', tmdb_id=None):
    return [
        title,
        year,
        'Drama',
        9.0,
        '',
        '',
        plot,
        '',
        45,
        '',
        {},
        5,
        'Ended',
        {},
        tmdb_id,
    ]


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


def test_dedupe_treats_accents_as_equal():
    assert dedupe_database.dedupe_movies([movie('Leon'), movie('Léon')])[1] == 1
    assert dedupe_database.dedupe_shows([show('Elite'), show('Élite')])[1] == 1


def test_dedupe_uses_the_tmdb_id_when_names_or_years_differ():
    movies = [
        movie('Juror No. 2', 2024, tmdb_id=1),
        movie('Juror #2', 2024, tmdb_id=1),
        movie('The Wolf of Wall Street', 2013, tmdb_id=2),
        movie('The Wolf of Wall Street', 2014, tmdb_id=2),
    ]
    kept, removed = dedupe_database.dedupe_movies(movies)
    assert (kept, removed) == ([movies[0], movies[2]], 2)


@pytest.mark.parametrize('title', ['Léon', ' LEON ', 'leon'])
def test_normalize_title_ignores_case_accents_and_spacing(title):
    assert fetch_new_titles.normalize_title(title) == 'leon'


@pytest.mark.parametrize(
    ('genre_ids', 'expected'),
    [
        ([878, 28], 'Sci-Fi'),
        ([18, 53], 'Thriller'),
        ([36], 'History'),
        ([18, 28, 37], 'Western'),
        ([37, 16], 'Animation'),
        ([878, 37], 'Sci-Fi'),
        ([999999], 'Drama'),
        ([], 'Drama'),
    ],
)
def test_map_genre_picks_the_highest_priority_genre(genre_ids, expected):
    assert fetch_new_titles.map_genre(genre_ids, fetch_new_titles.GENRE_MAP) == expected


def test_movie_is_stale_only_after_the_refresh_window():
    day = 86400
    fresh = movie('Heat', tmdb_id=1, streaming={}, streaming_updated=time.time() - day)
    old = movie(
        'Heat', tmdb_id=1, streaming={}, streaming_updated=time.time() - 7 * day
    )
    assert not fetch_streaming.is_stale(fresh)
    assert fetch_streaming.is_stale(old)


def tmdb_page(title, tmdb_id, **fields):
    return {
        'id': tmdb_id,
        'title': title,
        'release_date': '1969-06-12',
        'vote_average': 7.0,
        'vote_count': 900,
        'poster_path': '/p.jpg',
        'genre_ids': [37],
        'genres': [{'id': 37}],
        **fields,
    }


def fake_tmdb(monkeypatch, module, answers):
    """Answers requests from a dict of path -> page. Returns the list of requests made."""
    asked = []

    async def fetch(_session, url, params=None, retries=4):
        path = url.removeprefix(fetch_streaming.BASE)
        asked.append((path, params or {}))
        answer = answers.get(path, {})
        return answer(params) if callable(answer) else answer

    monkeypatch.setattr(module, 'fetch', fetch)
    return asked


def test_streaming_refresh_updates_the_film_and_files_westerns(monkeypatch):
    details = tmdb_page('True Grit', 7, overview='A girl hires a marshal.')
    details['watch/providers'] = {'results': {'AU': {'flatrate': [{'provider_id': 8}]}}}
    details['release_dates'] = {
        'results': [{'iso_3166_1': 'AU', 'release_dates': [{'certification': 'PG'}]}]
    }
    fake_tmdb(
        monkeypatch,
        fetch_streaming,
        {'/movie/7': details},
    )
    film = movie('True Grit', 1969, genre='Action', plot='A girl', tmdb_id=7)
    assert asyncio.run(fetch_streaming.process_movie(None, film, asyncio.Semaphore()))
    assert film['genre'] == 'Western'
    assert film['plot'] == 'A girl hires a marshal.'
    assert film['poster'].endswith('/p.jpg')
    assert (film['streaming'], film['ratings']) == ({'AU': [8]}, {'AU': 'PG'})
    assert film['votes'] == 900


@pytest.mark.parametrize(
    ('language', 'genre_ids', 'category'),
    [
        ('ja', [16, 10765], 'Anime'),
        ('zh', [10759, 16], 'Anime'),
        ('en', [16, 10751], 'Animation'),
        ('en', [10759, 16, 10765], 'Animation'),
        ('en', [16, 37], 'Animation'),
        ('ja', [18], None),
        ('en', [37], 'Western'),
    ],
)
def test_some_titles_get_their_own_category(language, genre_ids, category):
    details = {
        'original_language': language,
        'genres': [{'id': genre_id} for genre_id in genre_ids],
    }
    assert (
        fetch_new_titles.own_category(details, fetch_new_titles.TV_GENRE_MAP)
        == category
    )


def test_refresh_images_drops_a_poster_and_trailer_from_another_film():
    details = {
        'poster_path': '/wild.jpg',
        'videos': {
            'results': [
                {'site': 'YouTube', 'type': 'Clip', 'key': 'clip'},
                {'site': 'YouTube', 'type': 'Trailer', 'key': 'trailer'},
            ]
        },
    }
    poster = 'https://image.tmdb.org/t/p/w500/wild.jpg'
    refresh = fetch_new_titles.refresh_images
    assert refresh(details, '/into-the-wild.jpg', 'other') == (poster, 'trailer')
    assert refresh(details, poster, 'clip') == (poster, 'clip')
    assert refresh({}, poster, 'other') == (poster, '')


def test_a_cut_summary_becomes_the_full_one_and_an_empty_one_changes_nothing():
    full = 'A long summary. ' * 30
    refresh = fetch_new_titles.refresh_plot
    assert refresh({'overview': f'{full} '}, full[:220]) == full.strip()
    assert refresh({'overview': ''}, 'Saved.') == refresh({}, 'Saved.') == 'Saved.'


def test_a_failed_request_keeps_the_streaming_data_already_saved(monkeypatch):
    fake_tmdb(monkeypatch, fetch_streaming, {})
    fake_tmdb(monkeypatch, fetch_tv_streaming, {})
    film = movie('Heat', tmdb_id=1, streaming={'AU': [8]})
    series = show('Lost', tmdb_id=2)
    series[10] = {'AU': [337]}
    asyncio.run(fetch_streaming.process_movie(None, film, asyncio.Semaphore()))
    asyncio.run(fetch_tv_streaming.process_show(None, series, asyncio.Semaphore()))
    assert (film['streaming'], series[10]) == ({'AU': [8]}, {'AU': [337]})


def test_tv_refresh_fills_in_the_creator_and_keeps_the_known_id(monkeypatch):
    details = {
        'overview': 'A chemistry teacher.',
        'vote_count': 17000,
        'created_by': [{'name': 'Vince Gilligan'}, {'name': 'Someone Else'}],
        'genres': [{'id': 18}],
        'watch/providers': {'results': {'AU': {'flatrate': [{'provider_id': 21}]}}},
        'content_ratings': {'results': [{'iso_3166_1': 'AU', 'rating': 'MA15+'}]},
    }
    asked = fake_tmdb(monkeypatch, fetch_tv_streaming, {'/tv/1396': details})
    series = show('Breaking Bad', tmdb_id=1396)
    asyncio.run(fetch_tv_streaming.process_show(None, series, asyncio.Semaphore()))
    assert (series[4], series[6], series[10], series[13]) == (
        'Vince Gilligan',
        'A chemistry teacher.',
        {'AU': [21]},
        {'AU': 'MA15+'},
    )
    assert series[15:] == [17000]
    assert [path for path, _ in asked] == ['/tv/1396']


def test_take_new_skips_what_the_database_has_or_the_app_would_not_show():
    known = fetch_new_titles.Known([('Léon', 1994, None), ('Juror No. 2', 2024, 5)])
    tomorrow = str(date.today() + timedelta(days=1))
    items = [
        tmdb_page('Leon', 1, release_date='1994-09-14'),
        tmdb_page('Juror #2', 5, release_date='2024-10-30'),
        tmdb_page('Too Old', 2, release_date='1919-03-02'),
        tmdb_page('Untitled James Bond Film', 3, release_date=tomorrow),
        tmdb_page('No Date', 4, release_date=''),
        tmdb_page('No Poster', 6, poster_path=None),
        tmdb_page('Rio Bravo', 7, release_date='1959-03-17'),
        tmdb_page('Rio Bravo', 7, release_date='1959-03-17'),
        tmdb_page('Hondo', 8, release_date='1953-11-27'),
        tmdb_page('Big Jake', 9, release_date='1971-05-26'),
    ]
    assert fetch_new_titles.take_new(items, known, limit=2) == [7, 8]


def test_the_wanted_lists_are_readable_and_have_no_repeats():
    films = fetch_new_titles.listed(fetch_new_titles.WANTED_FILMS)
    shows = fetch_new_titles.listed(fetch_new_titles.WANTED_SHOWS)
    assert len(films) == len(set(films)) == 331
    assert len(shows) == len(set(shows)) == 36


def test_wanted_films_already_in_the_database_are_not_asked_for(monkeypatch):
    asked = fake_tmdb(monkeypatch, fetch_new_titles, {'/movie/2': {'id': 2}})
    known = fetch_new_titles.Known([('Heat', 1995, 1)])
    found = asyncio.run(fetch_new_titles.fetch_missing(None, 'movie', [1, 2, 3], known))
    assert (found, [path for path, _ in asked]) == (
        [{'id': 2}],
        ['/movie/2', '/movie/3'],
    )


def test_person_films_leaves_out_cameos_documentaries_and_low_scores(monkeypatch):
    def role(title, character, **fields):
        return tmdb_page(title, 1, character=character, **fields)

    credits = {
        'cast': [
            role('Hang Em High', 'Jed', vote_average=6.0),
            role('Casper', 'Clint Eastwood (uncredited)'),
            role('Ennio', 'Self'),
            role('The Rookie', 'Nick', vote_average=5.9),
            role('Rare Film', 'Man', vote_count=49),
            role('A Documentary', 'Narrator', genre_ids=[99]),
        ],
        'crew': [
            tmdb_page('Breezy', 2, job='Director'),
            tmdb_page('Produced Only', 3, job='Producer'),
        ],
    }
    fake_tmdb(monkeypatch, fetch_new_titles, {'/person/190/movie_credits': credits})
    films = asyncio.run(fetch_new_titles.person_films(None, 190))
    assert [film['title'] for film in films] == ['Hang Em High', 'Breezy']


def test_discover_reads_every_page_and_asks_only_for_highly_rated(monkeypatch):
    def page(params):
        return {'results': [{'id': params['page']}], 'total_pages': 3}

    asked = fake_tmdb(monkeypatch, fetch_new_titles, {'/discover/movie': page})
    found = asyncio.run(fetch_new_titles.discover(None, 'movie', {}))
    assert [item['id'] for item in found] == [1, 2, 3]
    assert {(p['vote_average.gte'], p['vote_count.gte']) for _, p in asked} == {
        (7, 300)
    }


def test_small_tv_genres_only_bring_in_shows_filed_there(monkeypatch):
    def page(params):
        western = {'id': 1, 'genre_ids': [37, 18]}
        crime_documentary = {'id': 2, 'genre_ids': [99, 80]}
        family_comedy = {'id': 3, 'genre_ids': [35, 10751]}
        found = {
            37: [western],
            99: [crime_documentary],
            '10751|10762': [family_comedy, crime_documentary],
        }
        return {'results': found[params['with_genres']], 'total_pages': 1}

    fake_tmdb(monkeypatch, fetch_new_titles, {'/discover/tv': page})
    shows = asyncio.run(fetch_new_titles.small_genre_shows(None))
    assert [show['id'] for show in shows] == [1, 3]


def test_a_sitcom_tagged_as_animated_is_not_a_cartoon():
    details = {
        'id': 1850,
        'original_language': 'en',
        'genres': [{'id': 35}, {'id': 16}],
    }
    assert fetch_new_titles.own_category(details, fetch_new_titles.TV_GENRE_MAP) is None


def test_a_new_show_has_every_field_the_app_reads():
    details = {
        'id': 1964,
        'name': 'The Jeffersons',
        'first_air_date': '1975-01-18',
        'vote_average': 7.328,
        'vote_count': 310,
        'poster_path': '/j.jpg',
        'genres': [{'id': 35}],
        'created_by': [{'name': 'Don Nicholl'}],
        'credits': {'cast': [{'name': 'Sherman Hemsley'}]},
        'number_of_seasons': 11,
        'status': 'Ended',
    }
    assert fetch_new_titles.show_entry(details) == [
        'The Jeffersons', 1975, 'Comedy', 7.3, 'Don Nicholl', 'Sherman Hemsley', '',
        'https://image.tmdb.org/t/p/w500/j.jpg', 0, '', {}, 11, 'Ended', {}, 1964, 310,
    ]  # fmt: skip


def test_rebuild_app_writes_the_thirteen_field_movie_format(tmp_path):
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
        votes=7400,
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
            'x' * 300,
            'p.jpg',
            170,
            'abc',
            {'AU': [8]},
            {'AU': 'MA15+'},
            7400,
        ]
    ]


def test_rebuild_tv_pads_short_rows_to_sixteen_fields(tmp_path):
    complete = show('Lost', 2004, tmdb_id=4607)
    tv_file = tmp_path / 'tvshows.json'
    tv_file.write_text(json.dumps([complete, complete[:12]]), encoding='utf-8')
    run_script('rebuild_tv.py', tmp_path)
    assert json.loads(tv_file.read_text(encoding='utf-8')) == [
        [*complete, 0],
        [*complete[:12], None, {}, None, 0],
    ]
