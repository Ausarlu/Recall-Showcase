"""Filter attempts before grouping; keep whole word groups together on each page."""
from datetime import datetime
from zoneinfo import ZoneInfo


def read_page(store, page, size, date, query, dimension, result, status):
    if page < 1 or size not in {20, 50, 100}:
        raise ValueError('历史分页参数无效')
    tz = ZoneInfo(store.settings()['timezone'])
    sessions = store.session_statuses()
    questions = store.effective_questions()
    query = query.strip().lower()
    matches = []
    for i, q in enumerate(questions):
        if dimension and q['dimension'] != dimension:
            continue
        if status and sessions[q['session_id']] != status:
            continue
        if result and (not q.get('graded') or q['effective'] != result):
            continue
        visible = q.get('graded') or q['dimension'] == 'A'
        word = q['snapshot']['word'] if visible else '待批改听音题'
        if query and query not in word.lower():
            continue
        at = datetime.fromisoformat(q.get('submitted_at') or q['created_at'])
        if at.tzinfo is None:
            at = at.replace(tzinfo=tz)
        if date and (q.get('day') or at.astimezone(tz).date().isoformat()) != date:
            continue
        key = ('word', q['word_id']) if visible else ('question', q['id'])
        matches.append((at, q.get('event_order', 0), i, key, q))
    groups = {}
    for _, _, _, key, q in sorted(matches, reverse=True):
        groups.setdefault(key, []).append(q)
    pages = max(1, (len(groups) + size - 1) // size)
    page = min(page, pages)
    chosen = list(groups.values())[(page-1)*size:page*size]
    ids = {q['id'] for group in chosen for q in group}
    scope = {q['word_id'] for group in chosen for q in group}
    rows = store.history(scope, questions=questions, statuses=sessions, include_ids=ids) if ids else []
    return dict(rows=rows, page=page, pages=pages, groups=len(groups), total=len(matches))
