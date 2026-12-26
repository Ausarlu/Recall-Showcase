"""Read-only, on-demand course progress. No question/history payload leaves this view."""
from .manual_stable import active_marks
from .dashboard_activity import activity, leaderboard


def empty_counts():
    return {'total': 0, 'levels': [0, 0, 0, 0, 0], 'manual_stable': 0}


class Dashboard:
    def __init__(self, store):
        self.store = store
        self.revision = None
        self.value = None
        self.details = None

    def read(self):
        store = self.store
        with store.lock:
            # total_changes covers this connection; data_version covers external imports.
            revision = (id(store.db), store.db.total_changes,
                        store.db.execute('PRAGMA data_version').fetchone()[0], store.local_time()[:10])
            if revision == self.revision:
                return self.value
            store.db.execute('BEGIN')
            try:
                words = {row[0]: row[1] for row in store.db.execute("SELECT id,json_extract(body,'$.word') FROM objects WHERE kind='word'")}
                entries = store.catalog_entries()
                questions = store.effective_questions()
                states = store.states(questions=questions)
                marked = {row['word_id'] for row in active_marks(store.all('mastery_mark'))}
                tiers = {n: empty_counts() for n in range(1, 5)}
                total, unassigned, phrases = empty_counts(), empty_counts(), empty_counts()
                excluded = 0
                seen = set()
                for wid in words:
                    entry = entries.get(wid)
                    if entry and entry['relation'] != 'primary':
                        excluded += 1
                        continue
                    if entry:
                        if entry['lemma_id'] in seen or (entry['tier'] not in tiers and entry['tier'] != 5):
                            raise ValueError('课程主词元或层级存在冲突，请先核查课程目录')
                        seen.add(entry['lemma_id'])
                    level = states.get(wid + ':A', {}).get('level') or 0
                    if level not in range(5):
                        raise ValueError('A 掌握度状态无效')
                    if entry and entry['tier'] == 5:
                        phrases['total'] += 1
                        phrases['levels'][level] += 1
                        if level == 4 and wid in marked:
                            phrases['manual_stable'] += 1
                        continue
                    group = tiers[entry['tier']] if entry else unassigned
                    for counts in (group, total):
                        counts['total'] += 1
                        counts['levels'][level] += 1
                        if level == 4 and wid in marked:
                            counts['manual_stable'] += 1
                day = store.local_time()[:10]
                rows, today = activity(questions, day, store.settings()['timezone'])
                graded = {q['word_id'] for q in questions if q.get('graded')}
                active = {s['id'] for s in store.all('session') if s['status'] in {'active', 'paused'}}
                blocked = {q['word_id'] for q in questions if not q.get('graded') and q['session_id'] in active}
                details = {'words': words, 'entries': entries, 'states': states, 'rows': rows,
                           'allowed': (graded | marked) - blocked, 'day': day}
                value = {'today': today, 'total': total, 'tiers': [{'tier': n, **counts} for n, counts in tiers.items()],
                         'phrases': phrases, 'unassigned': unassigned, 'excluded_cards': excluded}
            finally:
                store.db.execute('ROLLBACK')
            self.value, self.revision, self.details = value, revision, details
            return value

    def members(self, tier='all', primary=True):
        with self.store.lock:
            self.read()
            if tier not in {'all', 'unassigned', '1', '2', '3', '4', '5'}:
                raise ValueError('无效的课程等级')
            entries = self.details['entries']
            ids = []
            for wid in self.details['words']:
                entry = entries.get(wid)
                if primary and entry and entry['relation'] != 'primary':
                    continue
                if tier == 'all' and primary and entry and entry['tier'] == 5:
                    continue
                if tier == 'unassigned' and entry:
                    continue
                if tier.isdigit() and (not entry or entry['tier'] != int(tier)):
                    continue
                ids.append(wid)
            return {'ids': sorted(ids), 'tier': tier, 'primary': primary,
                    'projections': {wid: {'A': self.details['states'].get(wid + ':A', {'level': None, 'due': None, 'name': '未测'}),
                                          'can_card': wid in self.details['allowed'],
                                          **({} if wid in self.details['allowed'] else {'search_meanings': []})} for wid in ids}}

    def rankings(self, metric='wrong', scope='stable', period='all', limit=10):
        with self.store.lock:
            self.read()
            d = self.details
            return leaderboard(d['rows'], d['words'], d['states'], d['allowed'],
                               metric, scope, period, limit, d['day'])
