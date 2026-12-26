#!/usr/bin/env python3
"""
MovieMatch — Weekly New Titles Fetcher
---------------------------------------
Every run brings in, skipping anything already in the database:
  1. Everything in wanted_films.txt and wanted_shows.txt, and the WANTED lists below
  2. Every highly rated title from 1960 to 1985, and every highly rated western
  3. Up to 150 movies + 100 TV shows: the past year first, then the best known
"Highly rated" is a TMDB score of 7.0+ from at least 300 people.
Streaming data, age ratings and creators are filled in by the two scripts run next.

Run:     python3 fetch_new_titles.py
Outputs: movie_database_streaming.json (updated)
         tvshows.json (updated)
Then:    python3 fetch_streaming.py
         python3 fetch_tv_streaming.py
         python3 rebuild_app.py movie_database_streaming.json
         python3 rebuild_tv.py
"""

import asyncio, aiohttp, json, time, sys, os, unicodedata
from pathlib import Path
from datetime import date, datetime, timedelta, timezone

API_KEY    = os.environ.get('TMDB_API_KEY', '12fcc24f6de2c9f3ddeec1aad8ba2146')
BASE       = 'https://api.themoviedb.org/3'
REGIONS    = ['AU','US','GB','NZ','CA']
ANIME_LANGUAGES = {'ja','zh','cn','ko'}
LANGUAGES  = ['en','es','fr','ko','ja']   # English, Spanish, French, Korean, Japanese
NEW_MOVIES = 150
NEW_SHOWS  = 100
CONCURRENT = 10
FIRST_YEAR = 1920  # the app's year filter starts here

HIGHLY_RATED = {'vote_average.gte': 7, 'vote_count.gte': 300}
CLASSIC_YEARS = ('1960-01-01', '1985-12-31')
CLASSIC_SHOW_VOTES = 100  # shows this old get fewer votes than films do
# TV genres with few big hits. Smaller ones count too, so that each has plenty to choose from
SMALL_TV_GENRES = {
    'Western':     {'with_genres': 37, 'vote_average.gte': 6, 'vote_count.gte': 20},
    'Documentary': {'with_genres': 99, 'vote_count.gte': 100},
    'Family':      {'with_genres': '10751|10762', 'vote_average.gte': 6.5, 'vote_count.gte': 50},
}

# Always brought in, whatever they score. Add a TMDB id to bring in more.
WANTED_FILMS       = Path(__file__).with_name('wanted_films.txt')
WANTED_SHOWS       = Path(__file__).with_name('wanted_shows.txt')
WANTED_COLLECTIONS = {
    645: 'James Bond', 84: 'Indiana Jones', 10: 'Star Wars', 133830: 'Star Wars: Ewoks',
    302331: 'LEGO Star Wars', 1004630: 'LEGO Star Wars specials',
}
# Films they acted in or directed, scoring WANTED_PEOPLE_RATING or more
WANTED_PEOPLE = {4165: 'John Wayne', 190: 'Clint Eastwood'}
WANTED_PEOPLE_RATING = 6.0
WANTED_PEOPLE_VOTES  = 50

MOVIE_DB   = 'movie_database_streaming.json' \
             if Path('movie_database_streaming.json').exists() \
             else 'movie_database_full.json'
TV_DB      = 'tvshows.json'

GENRE_MAP = {
    28:'Action', 12:'Adventure', 16:'Animation', 35:'Comedy',
    80:'Thriller', 99:'Documentary', 18:'Drama', 10751:'Family',
    14:'Fantasy', 36:'History', 27:'Horror', 10402:'Comedy',
    9648:'Thriller', 10749:'Romance', 878:'Sci-Fi', 10770:'Drama',
    53:'Thriller', 10752:'Action', 37:'Western'
}
TV_GENRE_MAP = {
    10759:'Action', 16:'Animation', 35:'Comedy', 80:'Thriller',
    99:'Documentary', 18:'Drama', 10751:'Family', 10762:'Family',
    9648:'Thriller', 10763:'Documentary', 10764:'Reality',
    10765:'Sci-Fi', 10766:'Drama', 10767:'Comedy', 10768:'Drama',
    37:'Western'
}

# ── Helpers ────────────────────────────────────────────────────────────────
def normalize_title(title):
    if not title: return ''
    nfkd = unicodedata.normalize('NFKD', title)
    return ''.join(c for c in nfkd if not unicodedata.combining(c)).lower().strip()
async def fetch(session, path, params=None, retries=4):
    p = {'api_key': API_KEY, 'language': 'en-US'}
    if params: p.update(params)
    for attempt in range(retries):
        try:
            async with session.get(f'{BASE}{path}', params=p,
                                   timeout=aiohttp.ClientTimeout(total=15)) as r:
                if r.status == 429:
                    wait = int(r.headers.get('Retry-After', 10))
                    await asyncio.sleep(wait); continue
                if r.ok: return await r.json()
        except asyncio.TimeoutError:
            await asyncio.sleep(2*(attempt+1))
        except Exception:
            await asyncio.sleep(1)
    return {}

def map_genre(genre_ids, genre_map):
    PRIORITY = ['Sci-Fi','Action','Thriller','Drama','Animation',
                'Documentary','Family','Reality','Romance','Comedy','Adventure','Horror']
    mapped = [genre_map[gid] for gid in genre_ids if gid in genre_map]
    if 'Western' in mapped and not {'Sci-Fi','Animation'} & set(mapped): return 'Western'
    for p in PRIORITY:
        if p in mapped: return p
    return mapped[0] if mapped else 'Drama'

NOT_CARTOONS = {1850}  # TMDB tags the sitcom Caroline in the City as animated

def own_category(details, genre_map):
    """'Anime', 'Animation' or 'Western' for a title that belongs there, whatever else it is."""
    genre_ids = [g['id'] for g in details.get('genres', [])]
    if 16 in genre_ids and details.get('id') not in NOT_CARTOONS:
        return 'Anime' if details.get('original_language') in ANIME_LANGUAGES else 'Animation'
    return 'Western' if map_genre(genre_ids, genre_map) == 'Western' else None

class Known:
    """The titles already in the database, by TMDB id and by title + year."""
    def __init__(self, titles):
        self.ids, self.names = set(), set()
        for title, year, tmdb_id in titles: self.add(title, year, tmdb_id)

    def add(self, title, year, tmdb_id):
        self.names.add((normalize_title(title), str(year)))
        if tmdb_id: self.ids.add(tmdb_id)

    def has(self, title, year, tmdb_id):
        return tmdb_id in self.ids or (normalize_title(title), str(year)) in self.names

def released(item):
    return item.get('release_date') or item.get('first_air_date') or ''

def take_new(items, known, limit=None):
    """The items not in the database yet, up to the limit. Marks them as known."""
    new = []
    for item in items:
        if limit is not None and len(new) >= limit: break
        title, day = item.get('title') or item.get('name'), released(item)
        if not title or not item.get('poster_path'): continue
        if not f'{FIRST_YEAR}' <= day <= date.today().isoformat(): continue
        if known.has(title, day[:4], item['id']): continue
        known.add(title, day[:4], item['id'])
        new.append(item['id'])
    return new

# ── Where titles come from ─────────────────────────────────────────────────
async def discover(session, media, filters):
    """Every highly rated match on TMDB, best known first."""
    params = {**HIGHLY_RATED, 'with_original_language': '|'.join(LANGUAGES),
              'sort_by': 'vote_count.desc', **filters}
    first = await fetch(session, f'/discover/{media}', {**params, 'page': 1})
    pages = range(2, min(first.get('total_pages', 0), 500) + 1)
    rest  = await asyncio.gather(*[
        fetch(session, f'/discover/{media}', {**params, 'page': page}) for page in pages])
    return [item for data in [first, *rest] for item in data.get('results', [])]

def between(media, start, end):
    field = 'primary_release_date' if media == 'movie' else 'first_air_date'
    return {f'{field}.gte': start, f'{field}.lte': end}

async def weekly_picks(session, media):
    today = date.today()
    past_year = between(media, str(today - timedelta(days=365)), str(today))
    return await discover(session, media, past_year) + await discover(session, media, {})

async def person_films(session, person_id):
    credits = await fetch(session, f'/person/{person_id}/movie_credits')
    # Leaves out cameos, old footage and documentaries about them
    roles = [c for c in credits.get('cast', [])
             if not any(word in (c.get('character') or '').lower()
                        for word in ('uncredited', 'archive', 'self'))]
    directed = [c for c in credits.get('crew', []) if c.get('job') == 'Director']
    return [c for c in roles + directed
            if c.get('vote_average', 0) >= WANTED_PEOPLE_RATING
            and c.get('vote_count', 0) >= WANTED_PEOPLE_VOTES
            and 99 not in c.get('genre_ids', [])]

def listed(file):
    lines = file.read_text(encoding='utf-8').splitlines()
    return [int(n) for line in lines for n in line.split('#')[0].split()]

async def fetch_missing(session, media, ids, known):
    pages = await asyncio.gather(*[
        fetch(session, f'/{media}/{tmdb_id}') for tmdb_id in ids if tmdb_id not in known.ids])
    return [page for page in pages if page]

async def wanted_movies(session, known):
    films = await fetch_missing(session, 'movie', listed(WANTED_FILMS), known)
    for collection_id in WANTED_COLLECTIONS:
        films += (await fetch(session, f'/collection/{collection_id}')).get('parts', [])
    for person_id in WANTED_PEOPLE:
        films += await person_films(session, person_id)
    films += await discover(session, 'movie', between('movie', *CLASSIC_YEARS))
    # Many of the best westerns are Italian
    films += await discover(session, 'movie', {
        'with_genres': 37, 'with_original_language': '|'.join([*LANGUAGES, 'it'])})
    films += await discover(session, 'movie', {'with_genres': 16, 'with_original_language': 'ja'})
    return films

async def small_genre_shows(session):
    shows = []
    for genre, filters in SMALL_TV_GENRES.items():
        # A show with several genres is filed under one of them, so only keep those filed here
        shows += [show for show in await discover(session, 'tv', filters)
                  if map_genre(show.get('genre_ids', []), TV_GENRE_MAP) == genre]
    return shows

async def wanted_shows(session, known):
    shows = await fetch_missing(session, 'tv', listed(WANTED_SHOWS), known)
    shows += await discover(session, 'tv', {
        **between('tv', *CLASSIC_YEARS), 'vote_count.gte': CLASSIC_SHOW_VOTES})
    return shows + await small_genre_shows(session)

# ── Database entries ───────────────────────────────────────────────────────
def refresh_images(details, poster, trailer):
    """TMDB's current poster, and the saved trailer if it is one of this title's videos."""
    videos = [v for v in details.get('videos', {}).get('results', []) if v.get('site') == 'YouTube']
    if trailer not in [v['key'] for v in videos]:
        trailer = next((v['key'] for v in videos if v.get('type') == 'Trailer'), '')
    if details.get('poster_path'):
        poster = f"https://image.tmdb.org/t/p/w500{details['poster_path']}"
    return poster, trailer

def refresh_plot(details, plot):
    """TMDB's full summary, or the saved one if TMDB has none."""
    return (details.get('overview') or '').strip() or plot

def shared_fields(details, genre_map):
    people = details.get('credits', {})
    poster, trailer = refresh_images(details, '', '')
    return {
        'title':  (details.get('title') or details['name']).strip(),
        'year':   int(released(details)[:4]),
        'genre':  own_category(details, genre_map)
                  or map_genre([g['id'] for g in details.get('genres', [])], genre_map),
        'rating': round(float(details.get('vote_average', 0)), 1),
        'votes':  details.get('vote_count', 0),
        'cast':   ', '.join(c['name'] for c in people.get('cast', [])[:5]),
        'plot':   refresh_plot(details, ''),
        'poster': poster,
        'trailer': trailer,
    }

def movie_entry(details):
    crew = details.get('credits', {}).get('crew', [])
    return {
        **shared_fields(details, GENRE_MAP),
        'tmdb_id':  details['id'],   # for spotting duplicates — never shown to users
        'director': next((c['name'] for c in crew if c.get('job') == 'Director'), ''),
        'runtime':  details.get('runtime') or 0,
    }

def show_entry(details):
    m = shared_fields(details, TV_GENRE_MAP)
    runtimes = details.get('episode_run_time') or [0]
    creator = next((c['name'] for c in details.get('created_by', [])), '')
    return [
        m['title'], m['year'], m['genre'], m['rating'], creator, m['cast'], m['plot'],
        m['poster'], runtimes[0], m['trailer'], {}, details.get('number_of_seasons') or 0,
        details.get('status') or '', {}, details['id'], m['votes'],
    ]

async def load_entries(session, media, ids, make_entry):
    details = await asyncio.gather(*[
        fetch(session, f'/{media}/{tmdb_id}', {'append_to_response': 'credits,videos'})
        for tmdb_id in ids])
    # A page that did not load is picked up next week
    return [make_entry(d) for d in details if d]

# ── Main ───────────────────────────────────────────────────────────────────
async def main():
    now_str = datetime.now(timezone.utc).strftime('%Y-%m-%d %H:%M UTC')
    start   = time.time()
    print(f'MovieMatch — Weekly New Titles Fetch [{now_str}]\n')

    if not Path(MOVIE_DB).exists():
        print(f'ERROR: {MOVIE_DB} not found.'); sys.exit(1)
    if not Path(TV_DB).exists():
        print(f'ERROR: {TV_DB} not found.'); sys.exit(1)

    with open(MOVIE_DB, 'r', encoding='utf-8') as f: movies = json.load(f)
    with open(TV_DB,    'r', encoding='utf-8') as f: shows  = json.load(f)

    print(f'Existing: {len(movies):,} movies, {len(shows):,} TV shows')

    known_movies = Known((m.get('title'), m.get('year'), m.get('tmdb_id')) for m in movies)
    known_shows  = Known((s[0], s[1], s[14]) for s in shows)

    # The connector's limit keeps this to CONCURRENT requests at a time
    async with aiohttp.ClientSession(connector=aiohttp.TCPConnector(limit=CONCURRENT)) as session:
        movie_ids = take_new(await wanted_movies(session, known_movies), known_movies)
        show_ids  = take_new(await wanted_shows(session, known_shows), known_shows)
        print(f'Wanted and classics: {len(movie_ids)} movies, {len(show_ids)} TV shows')

        weekly_movies = take_new(await weekly_picks(session, 'movie'), known_movies, NEW_MOVIES)
        weekly_shows  = take_new(await weekly_picks(session, 'tv'), known_shows, NEW_SHOWS)
        print(f'This week:           {len(weekly_movies)} movies, {len(weekly_shows)} TV shows')

        new_movies = await load_entries(session, 'movie', movie_ids + weekly_movies, movie_entry)
        new_shows  = await load_entries(session, 'tv', show_ids + weekly_shows, show_entry)

    movies.extend(new_movies)
    shows.extend(new_shows)

    with open(MOVIE_DB, 'w', encoding='utf-8') as f:
        json.dump(movies, f, ensure_ascii=False, indent=2)
    with open(TV_DB, 'w', encoding='utf-8') as f:
        json.dump(shows, f, ensure_ascii=False, separators=(',',':'))

    elapsed = (time.time() - start) / 60
    print(f'✅ Done! [{now_str}]')
    print(f'   Time:        {elapsed:.1f} minutes')
    print(f'   New movies:  {len(new_movies)} added → total {len(movies):,}')
    print(f'   New shows:   {len(new_shows)} added → total {len(shows):,}')

if __name__ == '__main__':
    asyncio.run(main())