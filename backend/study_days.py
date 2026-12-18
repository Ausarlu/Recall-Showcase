"""Beijing calendar days with deduplicated foreground intervals."""
import json
from datetime import date, datetime, time, timedelta
from zoneinfo import ZoneInfo

KEY = 'study_days_v1'
BEIJING = ZoneInfo('Asia/Shanghai')
TARGET_MS = 30 * 60 * 1000
MAX_PULSE_MS = 15_000


def day_at(ms):
    return datetime.fromtimestamp(ms / 1000, BEIJING).date()


def historical_days(conn, cutoff=None):
    times = conn.execute("""
        SELECT DISTINCT json_extract(body, '$.submitted_at')
        FROM objects
        WHERE kind='question'
          AND json_extract(body, '$.status')='submitted'
          AND json_extract(body, '$.result') NOT IN ('unanswered', 'unmeasurable')
    """)
    days = set()
    for (value,) in times:
        if value:
            at = datetime.fromisoformat(value)
            if cutoff is None or at.timestamp() * 1000 <= cutoff:
                days.add(at.astimezone(BEIJING).date().isoformat())
    return sorted(days)


def read_activity(conn):
    row = conn.execute('SELECT value FROM metadata WHERE key=?', (KEY,)).fetchone()
    if row is None:
        return None
    activity = json.loads(row[0])
    if not isinstance(activity, dict):
        raise ValueError('学习天数记录无效')
    history, days = activity['history'], activity['days']
    if not isinstance(history, list) or not isinstance(days, dict):
        raise ValueError('学习天数记录无效')
    for day in [*history, *days]:
        if date.fromisoformat(day).isoformat() != day:
            raise ValueError('学习日期无效')
    for day, intervals in days.items():
        if intervals is None:
            continue
        if not isinstance(intervals, list):
            raise ValueError('学习时段记录无效')
        previous_end = 0
        for start, end in intervals:
            if (type(start) is not int or type(end) is not int
                    or not previous_end <= start < end
                    or day_at(start).isoformat() != day
                    or day_at(end - 1).isoformat() != day):
                raise ValueError('学习时段记录无效')
            previous_end = end
    return activity


def count_days(activity):
    return len(set(activity['history']) | {day for day, ranges in activity['days'].items() if ranges is None})


def add_interval(activity, start, end):
    while start < end:
        day = day_at(start)
        midnight = datetime.combine(day + timedelta(days=1), time.min, BEIJING)
        boundary = min(end, int(midnight.timestamp() * 1000))
        key = day.isoformat()
        ranges = activity['days'].get(key, [])
        if key not in activity['history'] and ranges is not None:
            merged = []
            for left, right in sorted([*ranges, [start, boundary]]):
                if merged and left <= merged[-1][1]:
                    merged[-1][1] = max(merged[-1][1], right)
                else:
                    merged.append([left, right])
            activity['days'][key] = None if sum(b - a for a, b in merged) >= TARGET_MS else merged
        start = boundary
