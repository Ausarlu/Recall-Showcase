"""A-only activity projections. Each submitted, graded question is evidence once."""
from datetime import date, datetime, timedelta, time
from zoneinfo import ZoneInfo

RESULTS = {'correct', 'wrong', 'unknown', 'pending'}


def question_day(question, timezone):
    day = question.get('day')
    try:
        if day:
            return date.fromisoformat(day).isoformat()
        at = datetime.fromisoformat(question['submitted_at'])
        if at.tzinfo is None:
            at = at.replace(tzinfo=ZoneInfo(question.get('timezone') or timezone))
        return at.astimezone(ZoneInfo(timezone)).date().isoformat()
    except (KeyError, TypeError, ValueError):
        return None  # Never invent a historical date.


def activity(questions, today, timezone):
    rows, seen = [], set()
    for q in questions:
        if (q['id'] in seen or q.get('dimension') != 'A' or not q.get('graded')
                or q.get('status') != 'submitted' or q.get('result') not in RESULTS):
            continue
        seen.add(q['id'])
        rows.append({**q, '_day': question_day(q, timezone)})
    first = {}
    for q in rows:
        if q.get('kind') != 'practice' and q['_day']:
            wid = q['word_id']
            first[wid] = min(first.get(wid, q['_day']), q['_day'])
    new, review, other = set(), set(), set()
    for q in rows:
        if q['_day'] != today:
            continue
        wid = q['word_id']
        if q.get('kind') == 'review':
            review.add(wid)
        elif q.get('kind') in {'baseline', 'supplement'} and first.get(wid) == today:
            new.add(wid)
        else:
            other.add(wid)
    return rows, {'day': today, 'new': len(new), 'review': len(review),
                  'total': len(new | review), 'self_review': len({q['word_id'] for q in rows if q['_day'] == today and q.get('assessment') == 'self_review'}), 'other': len(other - (new | review)),
                  'refresh_after': int(datetime.combine(date.fromisoformat(today) + timedelta(days=1), time.min, ZoneInfo(timezone)).timestamp() * 1000)}


def leaderboard(rows, words, states, allowed, metric, scope, period, limit, today):
    if (metric not in {'wrong', 'unknown', 'learning', 'pending'}
            or scope not in {'stable', 'all', 'unstable'} or period not in {'all', '30'}
            or limit not in (10, 20)):
        raise ValueError('无效的榜单筛选条件')
    cutoff = (date.fromisoformat(today) - timedelta(days=29)).isoformat()
    grouped = {}
    for q in rows:
        wid = q['word_id']
        if wid not in words or (period == '30' and not (q['_day'] and cutoff <= q['_day'] <= today)):
            continue
        level = states.get(wid + ':A', {}).get('level')
        if (scope == 'stable' and level != 4) or (scope == 'unstable' and level == 4):
            continue
        row = grouped.setdefault(wid, {'id': wid, 'word': words[wid], 'level': level,
                                     'wrong': 0, 'unknown': 0, 'learning': 0, 'pending': 0, 'self_review': 0,
                                     'last_day': None, 'last_pending_result': None, 'can_card': wid in allowed})
        row['learning'] += 1
        row['self_review'] += q.get('assessment') == 'self_review'
        row['wrong'] += q.get('effective', q['result']) == 'wrong'
        row['unknown'] += q['result'] == 'unknown'  # Original action, not a later correction.
        if q['result'] == 'pending':
            row['pending'] += 1
            order = (q['_day'] or '', q.get('event_order', q.get('sequence', 0)), q['id'])
            if order >= row.get('_last_pending', ('', -1, '')):
                row['_last_pending'] = order
                row['last_pending_result'] = q.get('effective', q['result'])
        if q['_day']:
            row['last_day'] = max(row['last_day'] or '', q['_day'])
    ranked = sorted((r for r in grouped.values() if r[metric] > 0),
                    key=lambda r: (-r[metric], -r['learning'], r['word'].casefold(), r['id']))
    result = [{k: v for k, v in r.items() if not k.startswith('_')} for r in ranked[:limit]]
    return {'items': result, 'matched': len(ranked), 'metric': metric, 'scope': scope,
            'period': period, 'limit': limit, 'day': today}
