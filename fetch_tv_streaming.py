#!/usr/bin/env python3
"""
MovieMatch — Streaming, Ratings + Creators Fetcher (TV Shows)
--------------------------------------------------------------------
Fetches streaming availability, age ratings (AU/US/GB) and creators for every TV show.
Also stores each show's TMDB id, and files westerns under Western.

Usage:
    python3 fetch_tv_streaming.py
"""

import asyncio, aiohttp, json, time, sys, os
from pathlib import Path
from datetime import datetime, timezone

from fetch_new_titles import TV_GENRE_MAP, best_match, map_genre

API_KEY        = os.environ.get('TMDB_API_KEY', '12fcc24f6de2c9f3ddeec1aad8ba2146')
BASE           = 'https://api.themoviedb.org/3'
REGIONS        = ['AU','US','GB','NZ','CA']
RATING_REGIONS = ['AU','US','GB']
CONCURRENT     = 10
SAVE_EVERY     = 200
INPUT_JSON     = 'tvshows.json'

async def fetch(session, url, params, retries=4):
    p = {'api_key': API_KEY, 'language': 'en-US'}
    if params: p.update(params)
    for attempt in range(retries):
        try:
            async with session.get(url, params=p,
                                   timeout=aiohttp.ClientTimeout(total=15)) as r:
                if r.status == 429:
                    wait = int(r.headers.get('Retry-After', 10))
                    await asyncio.sleep(wait); continue
                if r.ok: return await r.json()
        except asyncio.TimeoutError:
            await asyncio.sleep(2 * (attempt + 1))
        except Exception:
            await asyncio.sleep(1)
    return {}

async def find_tmdb_id(session, show):
    title, year, poster = show[0], show[1], show[7]
    results = []
    for params in ({'query': title, 'first_air_date_year': year}, {'query': title}):
        results += (await fetch(session, f'{BASE}/search/tv', params)).get('results', [])
    match = best_match(results, title, year, poster)
    return match['id'] if match else None

async def process_show(session, show, semaphore):
    async with semaphore:
        # Index layout: 4 creator, 10 streaming, 13 age ratings, 14 TMDB id
        tmdb_id = show[14] or await find_tmdb_id(session, show)
        show[14] = tmdb_id
        if not tmdb_id:
            show[10] = {}
            show[13] = {}
            return False

        details = await fetch(session, f'{BASE}/tv/{tmdb_id}',
                              {'append_to_response': 'watch/providers,content_ratings'})
        if not details: return False  # keep last week's data and try again next week

        show[4] = next((c['name'] for c in details.get('created_by', [])), '')
        if map_genre([g['id'] for g in details.get('genres', [])], TV_GENRE_MAP) == 'Western':
            show[2] = 'Western'

        # Streaming
        res = details['watch/providers'].get('results', {})
        streaming = {}
        for region in REGIONS:
            flatrate = res.get(region, {}).get('flatrate', [])
            if flatrate:
                streaming[region] = [p['provider_id'] for p in flatrate]

        # Ratings
        ratings = {}
        for entry in details['content_ratings'].get('results', []):
            country = entry.get('iso_3166_1','')
            if country not in RATING_REGIONS: continue
            cert = entry.get('rating','').strip()
            if cert:
                ratings[country] = cert

        show[10] = streaming
        show[13] = ratings
        return True

async def main():
    if not Path(INPUT_JSON).exists():
        print(f'ERROR: {INPUT_JSON} not found.'); sys.exit(1)

    with open(INPUT_JSON, 'r', encoding='utf-8') as f:
        shows = json.load(f)

    now_str = datetime.now(timezone.utc).strftime('%Y-%m-%d %H:%M UTC')
    print(f'TV Shows:   {len(shows):,}\n')

    semaphore = asyncio.Semaphore(CONCURRENT)
    updated = 0; not_found = 0; done = 0
    start = time.time()

    connector = aiohttp.TCPConnector(limit=CONCURRENT*2)
    async with aiohttp.ClientSession(connector=connector) as session:
        for i in range(0, len(shows), SAVE_EVERY):
            batch = shows[i:i+SAVE_EVERY]
            results = await asyncio.gather(*[process_show(session, s, semaphore) for s in batch])
            for found in results:
                done += 1
                if found: updated += 1
                else: not_found += 1
            with open(INPUT_JSON, 'w', encoding='utf-8') as f:
                json.dump(shows, f, ensure_ascii=False, separators=(',',':'))
            elapsed = time.time() - start
            rate = done / elapsed if elapsed > 0 else 0
            remaining = (len(shows) - done) / rate / 60 if rate > 0 else 0
            print(f'  {done:,}/{len(shows):,} ({done/len(shows)*100:.0f}%) — '
                  f'{updated:,} updated — {remaining:.1f} min remaining — saved ✓')

    has_ratings = sum(1 for s in shows if s[13])
    print(f'\n✅ Done! [{now_str}]')
    print(f'   Time:        {(time.time()-start)/60:.1f} minutes')
    print(f'   Updated:     {updated:,}')
    print(f'   Has ratings: {has_ratings:,}/{len(shows):,}')
    print(f'   Saved to:    {INPUT_JSON}')
    print(f'\nNext: python3 rebuild_tv.py')

if __name__ == '__main__':
    asyncio.run(main())
