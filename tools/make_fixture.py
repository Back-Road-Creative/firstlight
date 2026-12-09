#!/usr/bin/env python3
"""Build a synthetic Health Connect export for tests and demos.

    python3 tools/make_fixture.py test/fixture/health_connect_export.db

Nothing here comes from a real person. The tables use Health Connect's own layout
(tools/schema.sql), filled with 60 made-up nights from a fixed random seed, so the
contents are identical on every run (the bytes can differ between SQLite versions). The story the data tells, by night number (0-59):

    night 18       a short night (4.3 h in bed)
    night 30       one raised night with no cause (tag it "Alcohol" in tests)
    nights 44-45   two raised nights in a row (an illness)
    night 40       time zone moves from UTC-5 to UTC+0 (travel)
    night 52       a broken night: 80 minutes awake after midnight
    every night    one blood-oxygen reading; steps from a phone and a watch;
                   distance and active calories from the watch; the time each record
                   was written to Health Connect (last_modified_time)
    workouts       every 7th day, 45 minutes at a heart rate 55 bpm above the day's
    some days      an afternoon nap (every 6th day), a weigh-in with body fat (every 9th)

The extras use their own random generator (rnd2), so adding them left the original
nights, heart rates and steps exactly as they were.
"""
import os, random, sqlite3, sys, uuid
from datetime import datetime, timedelta, timezone

HERE = os.path.dirname(os.path.abspath(__file__))
OUT = sys.argv[1] if len(sys.argv) > 1 else os.path.join(HERE, '..', 'test', 'fixture', 'health_connect_export.db')
START = datetime(2026, 1, 5, tzinfo=timezone.utc)   # first evening (date only matters)
NIGHTS = 60
rnd = random.Random(20260105)
rnd2 = random.Random(52)   # extras only, so the original data is unchanged

def ms(dt): return int(dt.timestamp() * 1000)

os.makedirs(os.path.dirname(os.path.abspath(OUT)), exist_ok=True)
if os.path.exists(OUT): os.remove(OUT)
db = sqlite3.connect(OUT)
db.executescript(open(os.path.join(HERE, 'schema.sql')).read())
apps = [(1, 'com.sec.android.app.shealth', 'Samsung Health'), (2, 'com.android.healthconnect.phone', None)]
db.executemany('insert into application_info_table (row_id, package_name, app_name) values (?,?,?)', apps)

def rid(): return uuid.UUID(int=rnd.getrandbits(128)).bytes
def rid2(): return uuid.UUID(int=rnd2.getrandbits(128)).bytes

hr_parent = 0
def add_hr(t0, t1, base, wobble):
    """One heart-rate reading a minute between t0 and t1."""
    global hr_parent
    db.execute('insert into heart_rate_record_table (uuid, app_info_id, start_time, end_time, start_zone_offset, end_zone_offset, local_date) values (?,?,?,?,?,?,?)',
               (rid(), 1, ms(t0), ms(t1), 0, 0, 0))
    hr_parent = db.execute('select last_insert_rowid()').fetchone()[0]
    t = t0; rows = []
    while t < t1:
        rows.append((hr_parent, max(40, round(base + rnd.gauss(0, wobble))), ms(t)))
        t += timedelta(minutes=1)
    db.executemany('insert into heart_rate_record_series_table values (?,?,?)', rows)

for n in range(NIGHTS):
    off = -5 * 3600 if n < 40 else 0
    tz = timezone(timedelta(seconds=off))
    day = (START + timedelta(days=n)).date()
    # evening local time 22:00-23:30, wake 06:15-07:45
    bed = datetime(day.year, day.month, day.day, 22, 0, tzinfo=tz) + timedelta(minutes=rnd.randint(0, 90))
    hours = rnd.uniform(7.6, 9.0)
    if n == 18: hours = 4.3
    wake = bed + timedelta(hours=hours)
    night_hr = 57 + rnd.gauss(0, 2.5)
    if n == 30: night_hr += 12
    if n in (44, 45): night_hr += 11 if n == 44 else 16

    cur = db.execute('insert into sleep_session_record_table (uuid, app_info_id, start_time, start_zone_offset, end_time, end_zone_offset, local_date) values (?,?,?,?,?,?,?)',
                     (rid(), 1, ms(bed), off, ms(wake), off, (wake + timedelta(seconds=off)).date().toordinal() - 719163))
    sid = cur.lastrowid
    # stages in 30-minute blocks: awake 1, light 4, deep 5, REM 6
    t = bed; stages = []
    while t < wake:
        nxt = min(wake, t + timedelta(minutes=30))
        stages.append((sid, ms(t), ms(nxt), rnd.choices([1, 4, 5, 6], [8, 55, 15, 22])[0]))
        t = nxt
    if n == 52:   # awake from 2 h to 3 h 20 min after bedtime
        a, b = ms(bed + timedelta(hours=2)), ms(bed + timedelta(hours=3, minutes=20))
        stages = [(x[0], x[1], x[2], 1 if x[1] < b and x[2] > a else x[3]) for x in stages]
    db.executemany('insert into sleep_stages_table values (?,?,?,?)', stages)
    add_hr(bed, wake, night_hr, 3)
    # daytime heart rate until the next bedtime
    add_hr(wake, wake + timedelta(hours=14), 74, 8)
    db.execute('insert into oxygen_saturation_record_table (uuid, app_info_id, time, zone_offset, local_date, percentage) values (?,?,?,?,?,?)',
               (rid(), 1, ms(bed + timedelta(hours=3)), off, 0, round(rnd.uniform(94.5, 97.5), 1)))
    # steps by hour, from the watch app and (fewer) from the phone
    local_date = (wake + timedelta(seconds=off)).date().toordinal() - 719163
    target = rnd.randint(7000, 14000) if n != 44 else 2500
    for h in range(12):
        t0 = wake + timedelta(hours=1 + h); cnt = target // 12
        for app, share in ((1, 1.0), (2, 0.7)):
            db.execute('insert into steps_record_table (uuid, app_info_id, start_time, start_zone_offset, end_time, end_zone_offset, local_date, count) values (?,?,?,?,?,?,?,?)',
                       (rid(), app, ms(t0), off, ms(t0 + timedelta(minutes=59)), off, local_date, int(cnt * share)))
    if n % 9 == 0:
        db.execute('insert into weight_record_table (uuid, app_info_id, time, zone_offset, local_date, weight) values (?,?,?,?,?,?)',
                   (rid(), 1, ms(wake + timedelta(minutes=20)), off, local_date, 81000 + rnd.randint(-800, 800)))
        db.execute('insert into body_fat_record_table (uuid, app_info_id, time, zone_offset, local_date, percentage) values (?,?,?,?,?,?)',
                   (rid2(), 1, ms(wake + timedelta(minutes=20)), off, local_date, round(rnd2.uniform(21.0, 23.0), 1)))
    # distance (metres) and active calories (Health Connect stores small calories) by hour, watch only
    for h in range(12):
        t0 = wake + timedelta(hours=1 + h); cnt = target // 12
        db.execute('insert into distance_record_table (uuid, app_info_id, start_time, start_zone_offset, end_time, end_zone_offset, local_date, distance) values (?,?,?,?,?,?,?,?)',
                   (rid2(), 1, ms(t0), off, ms(t0 + timedelta(minutes=59)), off, local_date, round(cnt * 0.75, 1)))
        db.execute('insert into active_calories_burned_record_table (uuid, app_info_id, start_time, start_zone_offset, end_time, end_zone_offset, local_date, energy) values (?,?,?,?,?,?,?,?)',
                   (rid2(), 1, ms(t0), off, ms(t0 + timedelta(minutes=59)), off, local_date, round(cnt * 40 + rnd2.uniform(0, 3000))))
    if n % 6 == 2:   # a 25-50 minute afternoon nap
        ns = wake + timedelta(hours=7); ne = ns + timedelta(minutes=rnd2.randint(25, 50))
        cur2 = db.execute('insert into sleep_session_record_table (uuid, app_info_id, start_time, start_zone_offset, end_time, end_zone_offset, local_date) values (?,?,?,?,?,?,?)',
                          (rid2(), 1, ms(ns), off, ms(ne), off, local_date))
        db.execute('insert into sleep_stages_table values (?,?,?,?)', (cur2.lastrowid, ms(ns), ms(ne), 4))
    if n % 7 == 3:
        s = wake + timedelta(hours=9)
        db.execute('insert into exercise_session_record_table (uuid, app_info_id, start_time, start_zone_offset, end_time, end_zone_offset, local_date, exercise_type) values (?,?,?,?,?,?,?,?)',
                   (rid(), 1, ms(s), off, ms(s + timedelta(minutes=45)), off, local_date, 79))

# When each record was written to Health Connect: sleep and blood oxygen soon after waking,
# heart rate in hourly batches, steps and calories every few minutes. No random numbers, so
# everything above is unchanged.
for t, col, lag in (('sleep_session_record_table', 'end_time', 5), ('heart_rate_record_table', 'end_time', 60),
                    ('steps_record_table', 'end_time', 10), ('distance_record_table', 'end_time', 10),
                    ('active_calories_burned_record_table', 'end_time', 10), ('exercise_session_record_table', 'end_time', 10),
                    ('weight_record_table', 'time', 1), ('body_fat_record_table', 'time', 1)):
    db.execute(f'update {t} set last_modified_time = {col} + {lag * 60000}')
db.execute('''update oxygen_saturation_record_table set last_modified_time =
              (select s.end_time + 300000 from sleep_session_record_table s where s.start_time <= time and s.end_time >= time)''')
# workouts raise the heart rate (moderate to vigorous effort)
db.execute('''update heart_rate_record_series_table set beats_per_minute = beats_per_minute + 55
              where exists (select 1 from exercise_session_record_table e where epoch_millis between e.start_time and e.end_time)''')

db.commit(); db.execute('vacuum'); db.close()
print('wrote', OUT)
