"""Independent, reversible A mastery declarations. No answer evidence is invented."""
from datetime import datetime


def active_marks(events):
    undone = {event['target'] for event in events if event['action'] == 'undo'}
    return [event for event in events if event['action'] == 'mark' and event['id'] not in undone]


def status(events):
    active = active_marks(events)
    return {'revision': events[-1]['id'] if events else None,
            'mark_id': active[-1]['id'] if active else None,
            'at': active[-1]['at'] if active else None}


def validate_marks(events, words):
    revisions = {}
    active = {}
    seen_orders = set()
    fields = {'id', 'word_id', 'dimension', 'action', 'at', 'event_order', 'previous_revision', 'target'}
    for event in sorted(events, key=lambda value: value.get('event_order', 0)):
        wid = event.get('word_id')
        if (set(event) != fields or wid not in words or event['dimension'] != 'A'
                or event['action'] not in ('mark', 'undo')
                or type(event['event_order']) is not int or event['event_order'] <= 0
                or event['event_order'] in seen_orders
                or event['previous_revision'] != revisions.get(wid)):
            raise ValueError('手动稳定标记的身份、修订链或顺序无效')
        datetime.fromisoformat(event['at'])
        if event['action'] == 'undo':
            if not active.get(wid) or active[wid][-1] != event['target']:
                raise ValueError('手动稳定标记撤销目标无效')
            active[wid].pop()
        else:
            if event['target'] is not None:
                raise ValueError('手动稳定标记目标无效')
            active.setdefault(wid, []).append(event['id'])
        seen_orders.add(event['event_order'])
        revisions[wid] = event['id']
