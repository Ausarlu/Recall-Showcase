"""Local-only transactional storage, immutable question snapshots, and full backups."""
import base64
import csv
import hashlib
import io
import json
import random
import unicodedata
import sqlite3
import threading
import tempfile
import uuid
import zipfile
from contextlib import contextmanager
from datetime import datetime, date, timedelta
from pathlib import Path
from zoneinfo import ZoneInfo

from .rules import ANSWER_VERSION, RULE_VERSION, INITIAL_VERSION, DEFAULT_INTERVALS, VALID_RESULTS, State, apply, next_layer, replay, score_a
from .meanings import POSITIONS, validate_meanings, with_meanings
from .curriculum import CATALOG_KEY, HEADWORD, assignment, headword, read_catalog, spelling_key, validate_catalog
from . import study_days, manual_stable, quick_review, portable

_UNSET = object()

SCHEMA = 1
DEFAULT_STUDY_PLAN = {'tiers': [1, 2, 3], 'count': 10}
ROOT = Path(__file__).resolve().parents[1]
KINDS = {'word', 'version', 'session', 'question', 'correction', 'plan', 'setting', 'exposure', 'ipa_edit', 'meaning_edit', 'mastery_mark'}
FIELDS = ['id', 'word', 'meaning', 'answers', 'layers', 'pos', 'ipa', 'example', 'example_zh',
          'collocations', 'confusables', 'confusables_status', 'source', 'goal', 'audio_id', 'license',
          'audio_attribution', 'content_provenance', 'content_review_status', 'audio_review_status',
          'candidate_answers', 'case_sensitive']


def study_tiers(value):
    if (not isinstance(value, list) or not value or
            any(type(tier) is not int or tier not in (1, 2, 3, 4, 5) for tier in value)):
        raise ValueError('请至少选择一个有效的课程等级（L1–L4 / 短语）')
    return sorted(set(value))


def study_count(value):
    if type(value) is not int or not 1 <= value <= 500:
        raise ValueError('题数须为1至500')
    return value


def uid():
    return uuid.uuid4().hex


def stamp():
    return datetime.now(ZoneInfo('Asia/Shanghai')).isoformat(timespec='microseconds')


def digest(data):
    return hashlib.sha256(data).hexdigest()


def encoded(value):
    return json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(',', ':'))


def validate_personal_ipa(value):
    if value is None:
        return None
    if not isinstance(value, str):
        raise ValueError('音标必须是文本')
    value = value.strip()
    if (not 3 <= len(value) <= 100 or not any(c.isalpha() for c in value[1:-1]) or value.count('/') != 2
            or not value.startswith('/') or not value.endswith('/')
            or any(c in value for c in [':', '<', '>', '\\', '\n', '\r'])
            or 'www.' in value.casefold()
            or any('CJK' in unicodedata.name(c, '') or unicodedata.category(c).startswith('C') for c in value)
            or any(not (c.isalpha() or unicodedata.category(c).startswith('M') or c in '/ ˈˌːˑ.(),‿-') for c in value)):
        raise ValueError('请填写用 / 包围的单词音标；不能粘贴网址、释义、控制字符或过长内容。恢复原值请使用恢复按钮。')
    return value


class Store:
    def __init__(self, path):
        self.path = Path(path)
        self.path.parent.mkdir(parents=True, exist_ok=True)
        self.lock = threading.RLock()
        self.db = sqlite3.connect(self.path, check_same_thread=False, isolation_level=None)
        self.db.row_factory = sqlite3.Row
        self.db.execute('PRAGMA journal_mode=WAL')
        self.db.execute('PRAGMA synchronous=FULL')
        self.db.executescript('''
            CREATE TABLE IF NOT EXISTS objects(kind TEXT NOT NULL, id TEXT NOT NULL, body TEXT NOT NULL,
                PRIMARY KEY(kind,id));
            CREATE TABLE IF NOT EXISTS media(id TEXT PRIMARY KEY, mime TEXT NOT NULL, data BLOB NOT NULL);
            CREATE TABLE IF NOT EXISTS metadata(key TEXT PRIMARY KEY, value TEXT NOT NULL);
        ''')
        self.db.execute("INSERT OR IGNORE INTO metadata VALUES ('schema',?)", (str(SCHEMA),))
        if self.db.execute("SELECT value FROM metadata WHERE key='schema'").fetchone()[0] != str(SCHEMA):
            raise ValueError('数据库版本不兼容')

    @contextmanager
    def tx(self):
        with self.lock:
            self.db.execute('BEGIN IMMEDIATE')
            try:
                yield
                self.db.execute('COMMIT')
            except BaseException:
                self.db.execute('ROLLBACK')
                raise

    def put(self, kind, value):
        self.db.execute('INSERT OR REPLACE INTO objects VALUES (?,?,?)', (kind, value['id'], encoded(value)))

    def _next_order(self):
        """Durable causal tie-breaker, allocated within the caller's transaction."""
        row = self.db.execute("SELECT value FROM metadata WHERE key='event_counter'").fetchone()
        value = int(row[0]) + 1 if row else 1
        self.db.execute("INSERT OR REPLACE INTO metadata VALUES ('event_counter',?)", (str(value),))
        return value

    def get(self, kind, id):
        with self.lock:
            row = self.db.execute('SELECT body FROM objects WHERE kind=? AND id=?', (kind, id)).fetchone()
        if row is None:
            raise ValueError('记录不存在：' + kind)
        return json.loads(row[0])

    def all(self, kind):
        with self.lock:
            return [json.loads(r[0]) for r in self.db.execute('SELECT body FROM objects WHERE rowid IN (SELECT rowid FROM objects WHERE kind=?) ORDER BY rowid', (kind,))]

    def settings(self):
        values = {s['id']: s['value'] for s in self.all('setting')}
        plan = values.get('study_plan')
        try:
            if isinstance(plan, dict):
                plan = {'tiers': study_tiers(plan.get('tiers')), 'count': study_count(plan.get('count'))}
            else:
                plan = None
        except ValueError:
            plan = None
        return {'intervals': DEFAULT_INTERVALS, 'timezone': 'Asia/Shanghai', **values,
                'study_plan': plan or {**DEFAULT_STUDY_PLAN, 'tiers': DEFAULT_STUDY_PLAN['tiers'][:]}}

    def local_time(self):
        return datetime.now(ZoneInfo(self.settings()['timezone'])).isoformat(timespec='microseconds')

    def update_settings(self, values):
        with self.tx():
            if 'intervals' in values:
                v = values['intervals']
                if not isinstance(v, list) or len(v) != 4 or any(type(n) is not int or not 1 <= n <= 365 for n in v):
                    raise ValueError('请提供四个1至365天的间隔')
                self.put('setting', {'id': 'intervals', 'value': v})
            if 'timezone' in values:
                ZoneInfo(values['timezone'])
                self.put('setting', {'id': 'timezone', 'value': values['timezone']})
            if 'study_plan' in values:
                plan = values['study_plan']
                if not isinstance(plan, dict):
                    raise ValueError('学习计划格式无效')
                self.put('setting', {'id': 'study_plan', 'value': {
                    'tiers': study_tiers(plan.get('tiers')), 'count': study_count(plan.get('count'))}})
        return self.settings()

    def audio(self, id):
        row = self.db.execute('SELECT mime,data FROM media WHERE id=?', (id,)).fetchone()
        if row is None:
            raise ValueError('本地音频不存在')
        return row['mime'], bytes(row['data'])

    def add_audio(self, data, mime):
        if not data or len(data) > 30_000_000 or mime not in {'audio/wav', 'audio/mpeg', 'audio/ogg', 'audio/mp4', 'audio/x-wav'}:
            raise ValueError('音频为空、过大或格式不支持')
        # Header validation prevents HTML/download error pages becoming apparently usable audio.
        valid = ((mime in {'audio/wav', 'audio/x-wav'} and data[:4] == b'RIFF' and data[8:12] == b'WAVE')
                 or (mime == 'audio/ogg' and data[:4] == b'OggS')
                 or (mime == 'audio/mpeg' and (data[:3] == b'ID3' or data[:2] in [b'\xff\xfb', b'\xff\xf3', b'\xff\xf2']))
                 or (mime == 'audio/mp4' and data[4:8] == b'ftyp'))
        if not valid:
            raise ValueError('音频文件头与格式不符；仍需实际播放验证')
        id = digest(data)
        with self.tx():
            self.db.execute('INSERT OR IGNORE INTO media VALUES (?,?,?)', (id, mime, data))
        return id

    def parse_import(self, text, format='json', mapping=None):
        if format == 'json':
            rows = json.loads(text)
            if not isinstance(rows, list):
                raise ValueError('JSON必须为词条数组')
        elif format == 'csv':
            rows = list(csv.DictReader(io.StringIO(text.lstrip('\ufeff'))))
        else:
            raise ValueError('仅支持CSV或JSON')
        mapping = {**{k: k for k in FIELDS}, **(mapping or {})}
        output = []
        for line, raw in enumerate(rows, 2 if format == 'csv' else 1):
            try:
                if not isinstance(raw, dict):
                    raise ValueError('词条必须为对象')
                row = {k: raw[v] for k, v in mapping.items() if k in FIELDS and v in raw}
                for k in ['answers', 'layers', 'collocations', 'confusables']:
                    if isinstance(row.get(k), str):
                        row[k] = json.loads(row[k]) if row[k].strip() else []
                row['word'] = str(row.get('word', '')).strip()
                row['meaning'] = str(row.get('meaning', '')).strip()
                if not row['word'] or not row['meaning']:
                    raise ValueError('词形和中文释义必填')
                row.setdefault('layers', [])
                if not isinstance(row['layers'], list) or any(type(n) is not int or n not in [1, 2, 3] for n in row['layers']):
                    raise ValueError('层级为1/2/3的JSON数组，可空')
                for k in ['answers', 'collocations', 'confusables']:
                    if k in row and (not isinstance(row[k], list) or any(not isinstance(x, str) for x in row[k])):
                        raise ValueError(k + '必须为字符串数组')
                row.setdefault('answers', [])
                # Only explicit reviewed acceptable expressions are auto-matched.
                if row.get('audio_id'):
                    self.audio(row['audio_id'])
                output.append({'line': line, 'row': row})
            except (ValueError, TypeError, KeyError) as exc:
                output.append({'line': line, 'error': str(exc)})
        return output

    def import_preview(self, text, format='json', mapping=None):
        records = self.parse_import(text, format, mapping)
        known = {}
        for word in self.all('word'):
            known.setdefault(word['word'].strip().casefold(), []).append(word)
        known_ids = {w['id']: w for w in self.all('word')}
        seen = set()
        counts = dict(new=0, duplicate=0, conflict=0, invalid=0)
        for item in records:
            if 'error' in item:
                item['status'] = 'invalid'
            else:
                row = item['row']
                key = row['word'].casefold()
                matches = known.get(key, [])
                old = known_ids.get(row.get('id')) if row.get('id') else (matches[0] if len(matches) == 1 else None)
                identity = row.get('id') or key
                if row.get('id') and row['id'] not in known_ids:
                    item['status'] = 'invalid'
                    item['error'] = '指定的稳定词条id不存在；新增词请省略id'
                elif len(matches) > 1 and not row.get('id'):
                    item['status'] = 'invalid'
                    item['error'] = '已有多个同形词，请在JSON中指定稳定id，人工确认目标词条'
                    item['matches'] = [{'id': w['id'], 'meaning': w['meaning']} for w in matches]
                elif identity in seen:
                    item['status'] = 'invalid'
                    item['error'] = '文件内重复词形，请拆分同形异义词并明确确认'
                elif old:
                    item['existing_id'] = old['id']
                    item['existing'] = old
                    conflicts = [k for k, v in row.items() if k != 'layers' and old.get(k) and v and old[k] != v]
                    if old.get('case_sensitive') or row.get('case_sensitive'):
                        conflicts.append('case_sensitive')
                    item['conflicts'] = list(set(conflicts))
                    item['status'] = 'conflict' if conflicts else 'duplicate'
                else:
                    item['status'] = 'new'
                seen.add(identity)
            counts[item['status']] += 1
        return {'records': records, 'counts': counts}

    @staticmethod
    def _manual_expressions(values):
        if (not isinstance(values, list) or len(values) > 30
                or any(not isinstance(value, str) or not value.strip() or len(value) > 300
                       for value in values)):
            raise ValueError('可接受答案或搭配格式无效')
        return list(dict.fromkeys(value.strip() for value in values))

    @classmethod
    def _manual_senses(cls, senses):
        if not isinstance(senses, list) or not 1 <= len(senses) <= 50:
            raise ValueError('请填写 1 至 50 个义项')
        entries = []
        for sense in senses:
            if not isinstance(sense, dict):
                raise ValueError('义项格式无效')
            entry = {key: sense.get(key, '') for key in ('pos', 'meaning', 'example', 'example_zh')}
            if any(not isinstance(value, str) or len(value) > 2000 or '\x00' in value
                   for value in entry.values()):
                raise ValueError('义项文本无效或过长')
            entry = {key: value.strip() for key, value in entry.items()}
            if not entry['meaning'] or entry['pos'] not in POSITIONS:
                raise ValueError('每个义项都需要中文释义，请从下拉框选择词性或留空')
            entry['answers'] = cls._manual_expressions(sense.get('answers', []))
            entries.append(entry)
        return entries

    def add_manual_word(self, fields):
        note = self._validate_note(fields.get('note', ''))
        senses = self._manual_senses(fields['senses']) if 'senses' in fields else []
        if senses:
            first = senses[0]
            positions = dict.fromkeys(sense['pos'] for sense in senses if sense['pos'])
            fields = {**fields, **first, 'pos': ' / '.join(positions),
                      'answers': list(dict.fromkeys(answer for sense in senses for answer in sense['answers']))}
            if len(senses) > 1:
                fields['meaning'] = '；'.join(
                    f"{sense['pos']} {sense['meaning']}".strip() for sense in senses)
        allowed = ('word', 'meaning', 'pos', 'ipa', 'example', 'example_zh')
        row = {key: fields.get(key, '') for key in allowed}
        if any(not isinstance(value, str) or len(value) > 2000 for value in row.values()):
            raise ValueError('词卡文本字段无效或过长')
        row = {key: value.strip() for key, value in row.items()}
        row['word'] = unicodedata.normalize('NFKC', row['word']).replace('’', "'")
        if not HEADWORD.fullmatch(headword(row['word'])) or len(row['word']) > 100 or not row['meaning']:
            raise ValueError('请填写英文单词或名称，以及中文释义')
        if row['ipa']:
            row['ipa'] = validate_personal_ipa(row['ipa'])
        row['answers'] = fields['answers'] if senses else self._manual_expressions(fields.get('answers', []))
        row['collocations'] = self._manual_expressions(fields.get('collocations', []))
        raw_tier = fields.get('course_tier')
        course_tier = None
        if raw_tier not in (None, ''):
            if type(raw_tier) is int and raw_tier in (1, 2, 3, 4, 5):
                course_tier = raw_tier
            elif isinstance(raw_tier, str) and raw_tier.isdigit() and int(raw_tier) in (1, 2, 3, 4, 5):
                course_tier = int(raw_tier)
            else:
                raise ValueError('无效的课程层级')
            row['layers'] = [3 if course_tier >= 3 else course_tier]
        row.update(source='用户手动添加', content_review_status='user_entered')
        with self.tx():
            words = {word['id']: word for word in self.all('word')}
            catalog = read_catalog(self.db, words)
            key = spelling_key(row['word'])
            if (any(spelling_key(word['word']) == key for word in words.values())
                    or any(spelling_key(form) == key for entry in catalog['entries'].values()
                           for form in entry.get('variant_forms', []))):
                raise ValueError('词库已有同形词或已登记的拼写变体，请先搜索现有词条')
            preview = self.import_preview(encoded([row]))
            if preview['counts']['new'] != 1:
                raise ValueError('新增词条校验失败')
            if len(senses) > 1:
                preview['records'][0]['row']['manual_senses'] = senses
            word_id = self._write_import(preview)[row['word']]
            if course_tier is not None and catalog['entries']:
                words_after = {word['id']: word for word in self.all('word')}
                tags = ['phrase', 'manual'] if course_tier == 5 else ['manual']
                catalog['entries'][word_id] = assignment(
                    row['word'],
                    course_tier,
                    tags,
                    'rule_supported',
                    '用户手动添加',
                    'manual-user',
                )
                validate_catalog(catalog, words_after)
                self.db.execute(
                    'INSERT OR REPLACE INTO metadata VALUES (?,?)',
                    (CATALOG_KEY, encoded(catalog)),
                )
            if note:
                self._save_note(word_id, note)
            return word_id

    def learned_day_count(self):
        with self.lock:
            activity = study_days.read_activity(self.db)
            return study_days.count_days(activity) if activity is not None else len(study_days.historical_days(self.db))

    def record_foreground(self, start, end):
        now = int(datetime.now().timestamp() * 1000)
        if (type(start) is not int or type(end) is not int
                or not now - 120_000 <= start < end <= now + 2_000
                or end - start > study_days.MAX_PULSE_MS):
            raise ValueError('学习计时间隔无效')
        with self.tx():
            activity = study_days.read_activity(self.db)
            if activity is None:
                activity = {'history': study_days.historical_days(self.db, start), 'days': {}}
            study_days.add_interval(activity, start, min(end, now))
            self.db.execute('''
                INSERT INTO metadata VALUES (?,?)
                ON CONFLICT(key) DO UPDATE SET value=excluded.value
                WHERE metadata.value != excluded.value
            ''', (study_days.KEY, encoded(activity)))
            return study_days.count_days(activity)

    def import_commit(self, text, format='json', mapping=None, choices=None):
        with self.tx():
            preview = self.import_preview(text, format, mapping)
            self._write_import(preview, choices)
        return preview['counts']

    def _write_import(self, preview, choices=None):
        """Apply an already validated preview inside the caller's transaction."""
        written = {}
        choices = choices or {}
        for item in preview['records']:
            if item['status'] == 'invalid':
                continue
            row = item['row']
            choice = choices.get(str(item['line']))
            if item['status'] == 'conflict' and choice not in {'keep', 'replace', 'separate'}:
                raise ValueError(f"第{item['line']}条冲突尚未确认")
            if 'existing_id' in item and choice != 'separate':
                old = self.get('word', item['existing_id'])
                new = dict(old)
                for k, v in row.items():
                    if k == 'id':
                        continue
                    if k == 'layers':
                        new[k] = sorted(set(old.get(k, []) + v))
                    elif not old.get(k) or choice == 'replace':
                        new[k] = v
                if (choice == 'replace' and 'manual_senses' in old
                        and any(new.get(k) != old.get(k) for k in ('meaning', 'pos'))):
                    new.pop('manual_senses', None)
                if new == old:
                    continue
            else:
                new = {**row, 'id': uid()}
            new['version'] = uid()
            new['updated_at'] = self.local_time()
            self.put('word', new)
            self.put('version', {**new, 'id': new['version'], 'word_id': new['id']})
            written[row['word']] = new['id']
        return written

    def related(self, kind, field, ids):
        """Read only related JSON records, retaining the original row/event order."""
        if field not in {'word_id', 'session_id', 'id'}:
            raise ValueError('无效关联字段')
        ids = list(ids)
        if not ids:
            return []
        # Session groups are capped at 500. Larger scopes use the unchanged read path.
        if len(ids) > 500:
            wanted = set(ids)
            return [row for row in self.all(kind) if row.get(field) in wanted]
        with self.lock:
            rows = self.db.execute(
                f"SELECT body FROM objects WHERE kind=? AND json_extract(body,'$.{field}') IN ({','.join('?' for _ in ids)}) ORDER BY rowid",
                [kind, *ids])
            return [json.loads(row[0]) for row in rows]

    def effective_questions(self, override=None, word_ids=None, session_ids=None):
        corrections = self.all('correction')
        latest = {c['question_id']: c['result'] for c in corrections}
        if override:
            latest.update(override)
        questions = (self.related('question', 'session_id', session_ids) if session_ids is not None else
                     self.related('question', 'word_id', word_ids) if word_ids is not None else self.all('question'))
        for q in questions:
            q['effective'] = latest.get(q['id'], q.get('result', 'unanswered'))
        return questions

    def states(self, override=None, word_ids=None, *, questions=None):
        events = {}
        for q in questions if questions is not None else self.effective_questions(override, word_ids=word_ids):
            if q.get('graded'):
                key = (q['word_id'], q['dimension'])
                events.setdefault(key, []).append({
                    'id': q['id'], 'at': q['submitted_at'], 'sequence': q['sequence'], 'day': q['day'],
                    'event_order': q.get('event_order', q['sequence']),
                    'result': q['effective'], 'kind': q['kind'], 'confidence': q.get('confidence'),
                    'audio_failed': q.get('audio_failed', False), 'intervals': q['intervals'],
                    'rule_version': q.get('rule_version', 1),
                    'initial_version': q.get('initial_version', 0),
                })
        for p in (self.all('plan') if word_ids is None else self.related('plan', 'word_id', word_ids)):
            events.setdefault((p['word_id'], p['dimension']), []).append({**p, 'type': 'manual'})
        for mark in manual_stable.active_marks(self.all('mastery_mark')):
            if word_ids is not None and mark['word_id'] not in word_ids:
                continue
            events.setdefault((mark['word_id'], 'A'), []).append({**mark, 'type': 'stable_mark'})
        return {f'{word_id}:{dim}': replay(es, dim).json() for (word_id, dim), es in events.items()}

    def state(self, word_id, dimension):
        return self.states(word_ids={word_id}).get(f'{word_id}:{dimension}', State().json())

    def stable_mark_status(self, word_id):
        events = sorted([event for event in self.all('mastery_mark') if event['word_id'] == word_id],
                        key=lambda event: event['event_order'])
        return manual_stable.status(events)

    def mark_stable(self, word_id, action, revision):
        if action not in ('mark', 'undo'):
            raise ValueError('请选择标记或撤销')
        with self.tx():
            self.get('word', word_id)
            events = sorted([event for event in self.all('mastery_mark') if event['word_id'] == word_id],
                            key=lambda event: event['event_order'])
            current = manual_stable.status(events)
            if revision != current['revision']:
                if events and events[-1]['previous_revision'] == revision and events[-1]['action'] == action:
                    return {'mark': current, 'idempotent': True}
                raise ValueError('标记已在其他窗口更新，请刷新词条后再操作')
            questions = self.all('question')
            for session in self.all('session'):
                if session['status'] in ('active', 'paused'):
                    settled = {q['word_id'] for q in questions if q['session_id'] == session['id'] and q.get('graded')}
                    pending = {q['word_id'] for q in questions if q['session_id'] == session['id'] and not q.get('graded')}
                    if word_id in pending or (word_id in session['candidate_ids'] and word_id not in settled):
                        raise ValueError('该词属于当前未结算会话，请完成或结束会话后再标记')
            if action == 'undo' and not current['mark_id']:
                raise ValueError('当前没有可撤销的手动标记')
            if action == 'mark' and self.state(word_id, 'A')['level'] == 4:
                return {'mark': current, 'idempotent': True}
            self.put('mastery_mark', {'id': uid(), 'word_id': word_id, 'dimension': 'A',
                                      'action': action, 'previous_revision': revision,
                                      'target': current['mark_id'] if action == 'undo' else None,
                                      'at': self.local_time(), 'event_order': self._next_order()})
        return {'mark': self.stable_mark_status(word_id), 'idempotent': False}

    def plan(self, word_id, dimension, due):
        self.get('word', word_id)
        if dimension not in {'A', 'B'}:
            raise ValueError('维度必须为A或B')
        if due:
            date.fromisoformat(due)
        with self.tx():
            self.put('plan', {'id': uid(), 'word_id': word_id, 'dimension': dimension,
                              'due': due, 'at': self.local_time(), 'event_order': self._next_order()})
        return self.state(word_id, dimension)

    def stable_check(self, count):
        study_count(count)
        with self.lock:
            if any(s['status'] in {'active', 'paused'} for s in self.all('session')):
                raise ValueError('请先完成或结束当前学习会话')
            states = self.states()
            eligible = [w for w in self.all('word') if states.get(w['id'] + ':A', {}).get('level') == 4]
            drawn = random.sample(eligible, min(count, len(eligible)))
            return {'words': [{'id': w['id'], 'word': w['word']} for w in drawn], 'available': len(eligible)}

    def schedule_relearn(self, word_id, stable_check=False):
        with self.tx():
            if stable_check and any(s['status'] in {'active', 'paused'} for s in self.all('session')):
                raise ValueError('请先完成或结束当前学习会话')
            if not self.card_allowed(word_id):
                raise ValueError('请先解锁学习卡片')
            due = self._record_relearn(word_id, stable_check)
            for session in self.all('session'):
                if (session['status'] not in {'active', 'paused'}
                        or session['dimension'] != 'A'
                        or word_id in session['drawn']
                        or word_id not in session['candidate_ids']):
                    continue
                session['candidate_ids'].remove(word_id)
                session.get('meaning_snapshot', {}).pop(word_id, None)
                session['target'] = min(session['target'], len(session['candidate_ids']))
                self.put('session', session)
            return {'due': due}

    def _record_relearn(self, word_id, stable_only):
        now = self.local_time()
        due = (date.fromisoformat(now[:10]) + timedelta(days=1)).isoformat()
        state = self.state(word_id, 'A')
        if stable_only and state['level'] != 4 and state.get('relearn_on') != due:
            raise ValueError('这个词的掌握度已变化，请重新抽查')
        if state.get('relearn_on') != due:
            self.put('plan', {'id': uid(), 'word_id': word_id, 'dimension': 'A',
                              'due': due, 'at': now, 'origin': 'relearn',
                              'event_order': self._next_order()})
        return due

    def home_words(self, questions):
        # Only a spelling index and actual state for the start screen. Full library on demand.
        states = self.states(questions=questions)
        overrides = {}
        for edit in sorted(self.all('ipa_edit'), key=lambda e: e['event_order']):
            overrides[edit['word_id']] = edit['value']
        graded = {q['word_id'] for q in questions if q.get('graded')}
        graded.update(m['word_id'] for m in manual_stable.active_marks(self.all('mastery_mark')))
        active = self.active_session_ids()
        graded.difference_update(q['word_id'] for q in questions if not q.get('graded') and q['session_id'] in active)
        rows = []
        for wid, word, ipa, source, goal in self.db.execute("""
                SELECT id,json_extract(body,'$.word'),json_extract(body,'$.ipa'),
                json_extract(body,'$.source'),json_extract(body,'$.goal')
                FROM objects WHERE rowid IN (SELECT rowid FROM objects WHERE kind='word') ORDER BY rowid"""):
            row = dict(id=wid, word=word, ipa=ipa, source=source, goal=goal)
            if wid in graded:
                row['can_card'] = True
            for dim in ('A','B'):
                state = states.get(wid + ':' + dim)
                if state:
                    row[dim] = state
            if wid in overrides:
                row['personal_ipa'] = overrides[wid]
            rows.append(row)
        index = {w['id']: w for w in rows}
        marks = {}
        for m in sorted(self.all('mastery_mark'), key=lambda e: e['event_order']):
            marks.setdefault(m['word_id'], []).append(m)
        for wid, events in marks.items():
            index[wid]['stable_mark'] = manual_stable.status(events)
        return rows

    def word_list(self, word_id=None, states=None, word_ids=None, *, questions=None, catalog=None):
        scope = {word_id} if word_id is not None else word_ids
        if questions is None:
            questions = self.effective_questions(word_ids=scope)
        if states is None:
            states = self.states(questions=questions, word_ids=scope)
        if word_id is None:
            if catalog is None:
                catalog = self.catalog_entries()
            variant_forms = {wid: row['variant_forms'] for wid, row in catalog.items() if row.get('variant_forms')}
        else:
            rows = self.db.execute("""
                SELECT ?, json_extract(value, ?) FROM metadata WHERE key=?
                """, (word_id, '$.entries.' + json.dumps(word_id) + '.variant_forms', CATALOG_KEY))
            variant_forms = {wid: json.loads(forms) for wid, forms in rows if forms}
        # Read-only activity projection, using corrected effective results. Card
        # exposure is not learning evidence; practice is learning, not a test.
        learned, tested = set(), set()
        graded = {q['word_id'] for q in questions if q.get('graded')}
        active = self.active_session_ids()
        blocked = {q['word_id'] for q in questions if not q.get('graded') and q.get('session_id') in active}
        overrides = {}
        for event in sorted(self.all('ipa_edit'), key=lambda e: e['event_order']):
            overrides[event['word_id']] = event['value']
        for q in questions:
            if (q['dimension'] == 'A' and q.get('graded')
                    and q['effective'] in VALID_RESULTS and not q.get('audio_failed')):
                learned.add(q['word_id'])
                if q['kind'] != 'practice':
                    tested.add(q['word_id'])
        marked = {m['word_id'] for m in manual_stable.active_marks(self.all('mastery_mark'))}
        eligible = (graded | marked) - blocked
        supplements = {}
        for event in self.all('meaning_edit'):
            wid = event['word_id']
            if wid in eligible and (wid not in supplements
                                    or event['event_order'] > supplements[wid]['event_order']):
                supplements[wid] = event
        marks = {}
        for event in sorted(self.all('mastery_mark'), key=lambda event: event['event_order']):
            marks.setdefault(event['word_id'], []).append(event)
        result = []
        words = (self.all('word') if scope is None else [self.get('word', wid) for wid in sorted(scope)])
        for w in words:
            wid = w['id']
            row = {k: w.get(k) for k in ['id', 'word', 'ipa', 'layers', 'source', 'goal', 'audio_id']}
            variants = variant_forms.get(wid, [])
            if variants:
                row['variant_forms'] = variants
            a_state = states.get(wid + ':A', State().json())
            reset = bool(a_state.get('relearn_on'))
            row.update(can_card=wid in eligible, personal_ipa=overrides.get(wid),
                       a_activity={'learned': wid in learned and not reset, 'tested': wid in tested and not reset},
                       A=a_state, B=states.get(wid + ':B', State().json()))
            if wid in marks:
                row['stable_mark'] = manual_stable.status(marks[wid])
            if wid in eligible:
                # A reverse lookup can reveal an answer through the matching word.
                # Apply the same gate as the card, even when no snippet is displayed.
                entries = supplements.get(wid, {}).get('value', [])
                row['search_meanings'] = [w['meaning'], *w.get('answers', []),
                                          *(entry['meaning'] for entry in entries),
                                          *(answer for entry in entries for answer in entry.get('answers', []))]
            result.append(row)
        return result

    def active_session_ids(self):
        return {row[0] for row in self.db.execute(
            "SELECT id FROM objects WHERE kind='session' AND json_extract(body,'$.status') IN ('active','paused')")}

    def card_allowed(self, word_id):
        questions = self.related('question', 'word_id', {word_id})
        if (not any(q.get('graded') for q in questions)
                and not any(m['word_id'] == word_id for m in manual_stable.active_marks(self.all('mastery_mark')))):
            return False
        active = self.active_session_ids()
        return not any(q['word_id'] == word_id and not q.get('graded') and q.get('session_id') in active for q in questions)

    def card(self, word_id):
        with self.tx():
            if not self.card_allowed(word_id):
                raise ValueError('请先完成本组计划内测试并批改，再打开学习卡片，避免提前泄题')
            word = self.get('word', word_id)
            for sid in self.active_session_ids():
                parent = self.get('session', sid)
                if (parent['dimension'] == 'A' and parent['kind'] == 'review'
                        and word_id not in parent['drawn'] and word_id in parent['candidate_ids']):
                    self.reserve_after_view(parent, word_id)
            self.put('exposure', {'id': uid(), 'word_id': word_id, 'at': self.local_time(), 'kind': 'card'})
        return {**with_meanings(word, self.meaning_history(word_id)['entries']),
                'personal_note': self.personal_note(word_id)}

    def personal_note(self, word_id):
        row = self.db.execute('SELECT value FROM metadata WHERE key=?', ('word_note:' + word_id,)).fetchone()
        return json.loads(row[0]) if row else {'text': '', 'revision': None}

    @staticmethod
    def _validate_note(text):
        if not isinstance(text, str) or len(text) > 5000 or '\x00' in text:
            raise ValueError('备注最多 5000 字符')
        return text.strip()

    def _save_note(self, word_id, text):
        note = {'text': text, 'revision': uid()}
        self.db.execute('INSERT OR REPLACE INTO metadata VALUES (?,?)',
                        ('word_note:' + word_id, encoded(note)))
        return note

    def edit_note(self, word_id, text, revision):
        text = self._validate_note(text)
        with self.tx():
            if not self.card_allowed(word_id):
                raise ValueError('请先批改，再编辑个人备注')
            if self.personal_note(word_id)['revision'] != revision:
                raise ValueError('备注已在其他窗口更新，请重新打开卡片')
            return self._save_note(word_id, text)

    def meaning_history(self, word_id):
        word = self.get('word', word_id)
        events = sorted([e for e in self.all('meaning_edit') if e['word_id'] == word_id], key=lambda e: e['event_order'])
        return {'word_id': word_id, 'word': word['word'], 'original': word['meaning'],
                'original_pos': word.get('pos', ''), 'original_answers': word.get('answers', []),
                'entries': events[-1]['value'] if events else [],
                'revision': events[-1]['id'] if events else None, 'events': events}

    def edit_meanings(self, word_id, entries, revision, commit=False):
        entries = validate_meanings(entries)
        with self.tx():
            if not self.card_allowed(word_id):
                raise ValueError('请先完成本组测试并批改，再补充释义')
            before = self.meaning_history(word_id)
            if before['revision'] != revision:
                raise ValueError('释义已在其他窗口修改，请关闭编辑窗口后重新打开核对')
            if commit:
                self.put('meaning_edit', {'id': uid(), 'word_id': word_id, 'value': entries,
                                         'before': before['entries'], 'previous_id': revision,
                                         'at': self.local_time(), 'event_order': self._next_order()})
                return self.meaning_history(word_id)
            return {'before': before, 'entries': entries,
                    'accepted': with_meanings(self.get('word', word_id), entries).get('answers', [])}

    def start_word(self, word_id):
        with self.lock:
            self.get('word', word_id)
            due = self.state(word_id, 'A')['due']
            kind = 'review' if due and due <= self.local_time()[:10] else 'baseline'
            return self.start('A', 1, 'instant', kind, {'word_ids': [word_id]})

    def associate(self, word_id, body):
        """Commit one complete A recall without ever publishing another active session."""
        action = body.get('action')
        answer = body.get('answer', '')
        key = body.get('request_id')
        if (action not in ('submit', 'unknown') or not isinstance(answer, str)
                or len(answer) > 10000 or not isinstance(key, str)
                or len(key) != 32 or any(c not in '0123456789abcdef' for c in key)):
            raise ValueError('联想学习请求无效')
        with self.tx():
            previous = self.db.execute("SELECT body FROM objects WHERE kind='session' AND id=?", (key,)).fetchone()
            if previous:
                old = json.loads(previous[0])
                if (not old.get('association') or old['drawn'] != [word_id]
                        or old['status'] != 'ended'):
                    raise ValueError('联想学习请求已变化，请重新选词')
                saved = self.related('question', 'session_id', {key})[0]
                if saved['draft'] != answer or (saved['result'] == 'unknown') != (action == 'unknown'):
                    raise ValueError('本题已保存，请查看历史记录')
                return self.session(key)

            parent = self.association_parent(word_id)
            word = self.get('word', word_id)
            state = self.state(word_id, 'A')
            now = self.local_time()
            if (state.get('relearn_on') or '') > now[:10]:
                raise ValueError('该词已安排重新学习，请到计划日再学')
            if not word.get('meaning'):
                raise ValueError('缺少中文释义')
            due = state.get('due')
            kind = 'review' if due and due <= now[:10] else 'baseline'
            entries = self.meaning_history(word_id)['entries']
            session = dict(id=key, dimension='A', mode='instant', kind=kind, status='active',
                           requested=1, target=1, candidate_ids=[word_id], layer=2, queue=[],
                           drawn=[], cursor=None, messages=[], created_at=now, read=[], revealed=False,
                           rule_version=RULE_VERSION, initial_version=INITIAL_VERSION,
                           answer_version=ANSWER_VERSION, selected_words=True, association=True,
                           meaning_snapshot={word_id: entries} if entries else {})
            q = self._draw(session)
            q['draft'] = answer
            self.put('question', q)
            self.put('session', session)
            ended = self.session(self._submit_locked(q['id'], action))
            if ended['status'] != 'ended':
                raise ValueError('联想题未能结算')
            if parent:
                self.reserve_after_view(parent, word_id)
            return ended

    def reserve_after_view(self, parent, word_id):
        if len(parent['candidate_ids']) <= parent['target']:
            raise ValueError('这个词将在本组出题，暂无替补。请完成本组后查看。')
        parent['candidate_ids'].remove(word_id)
        parent.get('meaning_snapshot', {}).pop(word_id, None)
        self.put('session', parent)

    def association_parent(self, word_id):
        for sid in self.active_session_ids():
            parent = self.get('session', sid)
            if parent['dimension'] != 'A':
                raise ValueError('当前组不支持联想学习')
            if word_id in parent['drawn']:
                if not self.card_allowed(word_id):
                    raise ValueError('该词在本组尚未批改，请在批改后查看')
            elif word_id in parent['candidate_ids']:
                if len(parent['candidate_ids']) <= parent['target']:
                    raise ValueError('该词已排在本组后面，没有可替补的词，请在本组完成后查看')
                return parent
        return None

    def ipa_history(self, word_id):
        word = self.get('word', word_id)
        events = sorted([e for e in self.all('ipa_edit') if e['word_id'] == word_id], key=lambda e: e['event_order'])
        value = events[-1]['value'] if events else None
        return {'word_id': word_id, 'word': word['word'], 'original': word.get('ipa'),
                'personal': value, 'display': value if value is not None else word.get('ipa'),
                'revision': events[-1]['id'] if events else None, 'events': events}

    def edit_ipa(self, word_id, value, revision, commit=False):
        # Accept common dictionary/keyboard stress marks only on new input.
        # Stored events and backup validation stay strict and are never rewritten.
        converted_stress = isinstance(value, str) and any(c in value for c in "'‘’ʼ")
        if converted_stress:
            value = value.translate(str.maketrans(dict.fromkeys("'‘’ʼ", 'ˈ')))
        value = validate_personal_ipa(value)
        with self.tx():
            if not self.card_allowed(word_id):
                raise ValueError('请先完成本组测试并批改，再编辑音标')
            before = self.ipa_history(word_id)
            if before['revision'] != revision:
                raise ValueError('音标已在其他窗口修改，请关闭编辑窗口后重新打开核对')
            if commit:
                self.put('ipa_edit', {'id': uid(), 'word_id': word_id, 'value': value,
                                     'before': before['personal'], 'previous_id': revision,
                                     'at': self.local_time(), 'event_order': self._next_order()})
                return self.ipa_history(word_id)
            return {'before': before, 'value': value, 'after': value if value is not None else before['original'],
                    'converted_stress': converted_stress}

    def _eligible(self, dimension, filters, course_tiers=None):
        words = self.all('word')
        if 'word_ids' in filters:
            ids = filters['word_ids']
            if not isinstance(ids, list) or not ids or len(ids) > 500 or any(not isinstance(i, str) for i in ids):
                raise ValueError('请选择有效词条')
            if any(i not in {w['id'] for w in words} for i in ids):
                raise ValueError('指定词条不存在，请刷新词库')
            words = [w for w in words if w['id'] in ids]
        if course_tiers is not None:
            entries = read_catalog(self.db, {w['id']: w for w in words})['entries']
            words = [w for w in words if w['id'] in entries and entries[w['id']]['tier'] in course_tiers]
        for k in ['source', 'goal']:
            if filters.get(k):
                words = [w for w in words if w.get(k) == filters[k]]
        if filters.get('layers'):
            words = [w for w in words if set(w.get('layers', [])) & set(filters['layers'])]
        if dimension == 'A':
            return [w for w in words if w.get('meaning')]
        audio_ids = {r[0] for r in self.db.execute('SELECT id FROM media')}
        qualified = [w for w in words if w.get('word') and w.get('meaning')]
        if len({w['word'].casefold() for w in qualified}) < 3:
            return []
        return [w for w in qualified if w.get('audio_id') in audio_ids]

    def start(self, dimension='A', count=10, mode='batch', kind='baseline', filters=None, assessment=None):
        if dimension not in {'A', 'B', 'AB'} or mode not in {'batch', 'instant'} or kind not in {'baseline', 'supplement', 'review', 'practice'}:
            raise ValueError('无效测试类型')
        if dimension == 'AB' and kind != 'review':
            raise ValueError('A/B同组仅用于主动选择的到期复习，首次摸底仍为独立A')
        if assessment is not None and (assessment != quick_review.ASSESSMENT or dimension != 'A' or kind != 'review' or mode != 'batch' or filters):
            raise ValueError('快速复习仅支持A模式到期词')
        study_count(count)
        with self.tx():
            if any(s['status'] in {'active', 'paused'} for s in self.all('session')):
                raise ValueError('请先继续或结束现有会话')
            filters = filters or {}
            course_tiers = None
            # Course scope only applies to new A study plans.
            if (dimension == 'A' and kind in {'baseline', 'practice'}
                    and 'word_ids' not in filters and 'course_tiers' in filters):
                course_tiers = study_tiers(filters['course_tiers'])
            if filters.get('unassigned_only') and (course_tiers is not None or self.catalog_entries()):
                raise ValueError('课程目录已变化，请刷新后重新选择学习词库')
            today = self.local_time()[:10]
            candidates = self._eligible('A' if dimension == 'AB' else dimension, filters, course_tiers)
            pairs = []
            priority = []
            automatic_a = dimension == 'A' and kind != 'review' and 'word_ids' not in filters
            if kind == 'review' or automatic_a or (dimension == 'A' and kind != 'practice'):
                states = self.states()
            if dimension == 'A' and kind != 'practice':
                def relearn_date(word):
                    return states.get(word['id'] + ':A', {}).get('relearn_on')
                candidates = [w for w in candidates if not relearn_date(w) or relearn_date(w) <= today]
                priority = [w['id'] for w in sorted(candidates, key=lambda w: relearn_date(w) or '9999')
                            if relearn_date(w)]
            if automatic_a:
                def stable_before_due(word):
                    state = states.get(word['id'] + ':A', {})
                    due = state.get('due')
                    return state.get('level') == 4 and due is not None and due > today
                if candidates:
                    candidates = [w for w in candidates if not stable_before_due(w)]
                    if not candidates:
                        raise ValueError('当前范围内的词均已稳定掌握且未到期，请调整范围或到期后复习。')
            if kind == 'review':
                if dimension == 'AB':
                    for dim in ['A', 'B']:
                        for word in self._eligible(dim, filters):
                            state = states.get(word['id'] + ':' + dim, {})
                            if state.get('due') and state['due'] <= today:
                                pairs.append({'word_id': word['id'], 'dimension': dim})
                    urgency = {}
                    for pair in pairs:
                        state = states[pair['word_id'] + ':' + pair['dimension']]
                        rank = (state['due'], state['level'] or 0)
                        urgency[pair['word_id']] = min(urgency.get(pair['word_id'], rank), rank)
                    # Keep the two dimensions adjacent. Test B before displaying
                    # the same word in A, while keeping their evidence separate.
                    pairs.sort(key=lambda p: (urgency[p['word_id']], p['word_id'], p['dimension'] == 'A'))
                    candidates = [w for w in candidates if w['id'] in {p['word_id'] for p in pairs}]
                else:
                    candidates = [w for w in candidates if (states.get(w['id'] + ':' + dimension, {}).get('due') or '9999') <= today]
                    candidates.sort(key=lambda w: (states[w['id'] + ':' + dimension]['due'], states[w['id'] + ':' + dimension]['level'] or 0))
            if not candidates and course_tiers is not None:
                raise ValueError('所选课程等级与其他条件下有 0 个可测词，请调整范围。未分层词可主动选学。')
            if not candidates and dimension == 'A':
                raise ValueError('当前范围没有到期词，可以调整范围或稍后再复习。' if kind == 'review' else '当前范围没有可测词，请调整筛选范围。')
            if not candidates:
                raise ValueError('当前范围没有可测词；B需本地音频及至少三个不同的合格词形')
            available_count = len(pairs) if dimension == 'AB' else len(candidates)
            s = {'id': uid(), 'dimension': dimension, 'mode': mode, 'kind': kind, 'status': 'active',
                 'requested': count, 'target': min(count, available_count), 'candidate_ids': [w['id'] for w in candidates],
                 'layer': 2, 'queue': [], 'drawn': [], 'cursor': None, 'messages': [], 'created_at': self.local_time(),
                 'read': [], 'revealed': False, 'rule_version': RULE_VERSION if dimension == 'A' else 1}
            if assessment is not None:
                s['assessment'] = assessment
            if priority:
                s['relearn_priority'] = priority
            if dimension == 'A':
                s['answer_version'] = quick_review.ANSWER_VERSION if assessment == quick_review.ASSESSMENT else ANSWER_VERSION
                if s['rule_version'] == 2:
                    s['initial_version'] = INITIAL_VERSION
                supplements = {}
                candidate_ids = set(s['candidate_ids'])
                for e in sorted(self.all('meaning_edit'), key=lambda e: e['event_order']):
                    if e['word_id'] in candidate_ids:
                        supplements[e['word_id']] = e['value']
                s['meaning_snapshot'] = supplements
                if filters.get('word_ids'):
                    s['selected_words'] = True
                    s['messages'].append('主动选词：先回忆再看卡片。未测词正常摸底；已看过且未到期的词为学习后练习，不改掌握度或日期。')
            if dimension == 'AB':
                s.update(candidate_pairs=pairs, drawn_pairs=[])
                s['messages'].append('主动选择A/B同组到期复习；题数按维度题计，同词两维度可各一题，先B后A，独立计分与排期。')
            if available_count < count:
                unit = '道到期维度题' if dimension == 'AB' else '个合格词'
                s['messages'].append(f'不足{count}{unit}，按实际{available_count}进行，不重复凑数。')
            if course_tiers is not None:
                s['course_tiers'] = course_tiers
                self.put('setting', {'id': 'study_plan', 'value': {'tiers': course_tiers, 'count': count}})
            if not any(w.get('layers') for w in candidates):
                s['messages'].append('范围内没有有效分层，改为随机抽样。')
            self._draw(s)
            self.put('session', s)
        return self.session(s['id'])

    def draw_headers(self, ids):
        if len(ids) <= 64:
            return [self.get('word', wid) for wid in ids]
        headers = {row[0]: {'id': row[0], 'layers': json.loads(row[1]) if row[1] else [], '_draw_header': True}
                   for row in self.db.execute("SELECT id,json_extract(body,'$.layers') FROM objects WHERE kind='word'")}
        return [headers[wid] for wid in ids]

    def _draw(self, s):
        dimension = s['dimension']
        if dimension == 'AB':
            queued = [self.get('question', id) for id in s['queue']]
            pending_b = {q['word_id'] for q in queued if q['dimension'] == 'B' and q['status'] != 'submitted'}
            pairs = [p for p in s['candidate_pairs'][:s['target']] if p not in s['drawn_pairs']
                     and not (p['dimension'] == 'A' and p['word_id'] in pending_b)]
            if not pairs and len(s['drawn']) < s['target']:
                message = '同词A等待B提交后再出题，避免提前提示目标词；可先完成B、跳过或暂停。'
                if message not in s['messages']:
                    s['messages'].append(message)
            remaining = [self.get('word', p['word_id']) for p in pairs]
        else:
            remaining = self.draw_headers([id for id in s['candidate_ids'] if id not in s['drawn']])
        if not remaining or len(s['drawn']) >= s['target']:
            return None
        pending = {w['id']: w for w in remaining}
        preferred = next((pending[wid] for wid in s.get('relearn_priority', []) if wid in pending), None)
        if preferred:
            word = preferred
        elif s['kind'] == 'review':
            word = remaining[0]
            if dimension == 'AB':
                dimension = pairs[0]['dimension']
        elif s['dimension'] == 'A' and any(w.get('layers') for w in remaining):
            available = {l for w in remaining for l in w.get('layers', [])}
            layer = min(available, key=lambda l: (abs(l - s['layer']), l))
            if layer != s['layer']:
                s['messages'].append(f"{s['layer']}层已耗尽，使用最近可用的{layer}层。")
            word = random.choice([w for w in remaining if layer in w.get('layers', [])])
        else:
            word = random.choice(remaining)
        now = self.local_time()
        word = self.get('word', word['id']) if '_draw_header' in word else word
        if s.get('answer_version', 1) >= 2:
            word = with_meanings(word, s.get('meaning_snapshot', {}).get(word['id'], []))
        state = self.state(word['id'], dimension)
        # A reveal teaches A's answer, not the unheard B audio. Cards reveal both.
        # Keep exposure per tested dimension so optional B after A is meaningful.
        exposed = (any(mark['word_id'] == word['id'] for mark in manual_stable.active_marks(self.all('mastery_mark')))
                   or any(e['word_id'] == word['id'] and e['kind'] == 'card' for e in self.all('exposure'))
                   or any(q['word_id'] == word['id'] and q['dimension'] == dimension and q.get('graded') for q in self.related('question', 'word_id', {word['id']})))
        due_review = s['kind'] == 'review' and state['due'] and state['due'] <= now[:10]
        kind = 'practice' if (s['kind'] == 'practice' or (exposed and not due_review and not state.get('relearn_on'))) else s['kind']
        q = {'id': uid(), 'session_id': s['id'], 'word_id': word['id'], 'dimension': dimension,
             'kind': kind, 'snapshot': word, 'draft': '', 'confidence': '', 'selection': '', 'status': 'draft',
             'result': 'unanswered', 'graded': False, 'audio_ok': False, 'audio_failed': False,
             'audio_attempts': [], 'created_at': now, 'sequence': len(s['drawn']),
             'intervals': list(self.settings()['intervals']), 'rule_version': s.get('rule_version', 1), 'timezone': self.settings()['timezone']}
        if s.get('answer_version', 1) >= 2:
            q['answer_version'] = s['answer_version']
        if s.get('initial_version'):
            q['initial_version'] = s['initial_version']
        if s.get('assessment') == quick_review.ASSESSMENT:
            q['assessment'] = quick_review.ASSESSMENT
        if dimension == 'B':
            pool = [w for w in self.all('word') if w['id'] != word['id'] and w.get('meaning') and w['word'].casefold() != word['word'].casefold()]
            random.shuffle(pool)
            options = [word['word']]
            for w in pool:
                if w['word'].casefold() not in {x.casefold() for x in options}:
                    options.append(w['word'])
                if len(options) == 3:
                    break
            if len(options) != 3:
                raise ValueError('无法生成可靠三选一')
            random.shuffle(options)
            q['options'] = options
        self.put('question', q)
        if s['dimension'] == 'AB':
            s['drawn_pairs'].append({'word_id': word['id'], 'dimension': dimension})
        s['drawn'].append(word['id'])
        s['queue'].append(q['id'])
        s['cursor'] = q['id']
        return q

    def _public_q(self, q):
        public = {k: v for k, v in q.items() if k not in {'snapshot', 'result', 'effective', 'word_id', 'submitted_at', 'day', 'intervals'}}
        if q['dimension'] == 'A':
            public['word'] = q['snapshot']['word']
            public['ipa'] = q['snapshot'].get('ipa')
            public['ipa_word_id'] = q['word_id']
        public['audio_url'] = f"/api/questions/{q['id']}/audio" if q['snapshot'].get('audio_id') else None
        if q.get('graded'):
            public.update(snapshot=q['snapshot'], result=q.get('effective', q['result']), original_result=q['result'],
                          submitted_at=q.get('submitted_at'), day=q.get('day'), word_id=q['word_id'])
        if q.get('graded') and q.get('assessment') == quick_review.ASSESSMENT:
            revision = self.db.execute("SELECT id FROM objects WHERE kind='correction' AND json_extract(body,'$.question_id')=? ORDER BY rowid DESC LIMIT 1", (q['id'],)).fetchone()
            public['correction_revision'] = revision[0] if revision else None
        return public

    def session(self, id):
        s = self.get('session', id)
        questions = self.effective_questions(session_ids={id})
        scope = {q['word_id'] for q in questions}
        states = self.states(word_ids=scope)
        return self._public_session(s, questions, states)

    def with_word_projections(self, session):
        # Opt-in HTTP projection; the established Store.session/sessions contract remains equal.
        try:
            with self.lock:
                questions = self.related('question', 'session_id', {session['id']})
                scope = {q['word_id'] for q in questions if q['dimension'] == 'A' or q.get('graded')}
                return {**session, 'word_projections': {
                    word['id']: {**word, 'search_meanings': word.get('search_meanings', [])}
                    for word in self.word_list(word_ids=scope)}}
        except (sqlite3.Error, OSError):
            # The operation and its session response already succeeded. A failed
            # auxiliary projection must not be reported as a failed answer write.
            return {**session, 'projection_pending': True}

    def catalog_entries(self):
        raw = self.db.execute('SELECT value FROM metadata WHERE key=?', (CATALOG_KEY,)).fetchone()
        return json.loads(raw[0])['entries'] if raw else {}

    def session_summaries(self, questions=None):
        """Homepage needs review attention, not historical drafts or answer snapshots."""
        grouped = {}
        for q in questions if questions is not None else self.effective_questions():
            item = {key: q.get(key) for key in ['id', 'dimension', 'kind', 'status', 'graded', 'created_at', 'event_order']}
            if q['dimension'] == 'A' or q.get('graded'):
                item['word_id'] = q['word_id']
            if q.get('graded'):
                item.update(result=q['effective'], submitted_at=q.get('submitted_at'))
            grouped.setdefault(q['session_id'], []).append(item)
        return [{**{key: row.get(key) for key in ['id', 'status', 'assessment', 'created_at', 'ended_at']},
                 'questions': grouped.get(row['id'], [])} for row in self.all('session')]

    def sessions(self):
        """Reuse one read projection for the homepage's historical sessions."""
        grouped = {}
        for question in self.effective_questions():
            grouped.setdefault(question['session_id'], []).append(question)
        states = self.states()
        return [self._public_session(s, grouped.get(s['id'], []), states) for s in self.all('session')]

    def _public_session(self, s, questions, states):
        stats = {'correct': 0, 'wrong': 0, 'unknown': 0, 'pending': 0, 'unanswered': 0, 'unmeasurable': 0}
        by_kind = {}
        by_dimension = {}
        for q in questions:
            result = q['effective'] if q.get('graded') else 'unanswered'
            stats[result] += 1
            by_kind.setdefault(q['kind'], dict.fromkeys(stats, 0))[result] += 1
            by_dimension.setdefault(q['dimension'], dict.fromkeys(stats, 0))[result] += 1
        # Undrawn planned words are unfinished when the session is ended early.
        if s['status'] == 'ended':
            missing = s['target'] - len(questions)
            stats['unanswered'] += missing
            by_kind.setdefault(s['kind'], dict.fromkeys(stats, 0))['unanswered'] += missing
            if s['dimension'] == 'AB':
                for pair in s['candidate_pairs'][:s['target']]:
                    if pair not in s['drawn_pairs']:
                        by_dimension.setdefault(pair['dimension'], dict.fromkeys(stats, 0))['unanswered'] += 1
            else:
                by_dimension.setdefault(s['dimension'], dict.fromkeys(stats, 0))['unanswered'] += missing
        denominator = sum(stats[k] for k in ['correct', 'wrong', 'unknown'])
        a_levels = {name: 0 for name in ['未测', '未掌握', '不稳定', '基本掌握', '稳定掌握']}
        for q in questions:
            if q['dimension'] == 'A':
                a_levels[states.get(q['word_id'] + ':A', State().json())['name']] += 1
        recommendation = None
        for layer in ([1, 2, 3] if s['dimension'] == 'A' and s['kind'] == 'baseline' else []):
            measured = [q for q in questions if q['dimension'] == 'A' and q.get('graded') and q['effective'] in {'correct', 'wrong', 'unknown'} and layer in q['snapshot'].get('layers', []) and q['kind'] != 'practice']
            if len(measured) >= 3 and sum(q['effective'] == 'correct' and (q.get('rule_version', 1) == 2 or q.get('confidence') == 'certain') for q in measured) / len(measured) >= .7:
                recommendation = layer
        public_session = {k: v for k, v in s.items() if k not in {'candidate_ids', 'candidate_pairs', 'drawn_pairs', 'meaning_snapshot', 'relearn_priority'}}
        if s['dimension'] in {'B', 'AB'}:
            # Internal draw order is durable but must not identify unheard targets.
            revealed = {q['word_id'] for q in questions if q.get('graded') or q['dimension'] == 'A'}
            public_session['drawn'] = [id for id in s['drawn'] if id in revealed]
        priority_review = []
        seen = set()
        for q in questions:
            key = q['word_id'] + ':' + q['dimension']
            state = states.get(key, State().json())
            if (key in seen or not q.get('graded') or q['effective'] not in {'correct', 'wrong', 'unknown'}
                    or q['kind'] == 'practice' or state['level'] is None):
                continue
            seen.add(key)
            if state['level'] <= 2 or state['review']:
                priority_review.append({'word_id': q['word_id'], 'word': q['snapshot']['word'],
                                        'ipa': q['snapshot'].get('ipa'),
                                        'dimension': q['dimension'], 'state': state})
        priority_review.sort(key=lambda item: (not item['state']['review'], item['state']['level'],
                                               item['state']['due'] or '9999', item['word']))
        if s.get('assessment') == quick_review.ASSESSMENT:
            projections = {}
            meanings = {e['word_id']: e['value'] for e in sorted(self.all('meaning_edit'), key=lambda e: e['event_order'])}
            for q in questions:
                wid = q['word_id']
                allowed = bool(q.get('graded') and s['status'] == 'ended')
                row = {'A': states.get(wid + ':A', State().json()), 'can_card': allowed, 'search_meanings': []}
                if allowed:
                    word = self.get('word', wid)
                    row['search_meanings'] = [word['meaning'], *word.get('answers', []),
                                             *(entry['meaning'] for entry in meanings.get(wid, [])),
                                             *(a for entry in meanings.get(wid, []) for a in entry.get('answers', []))]
                projections[wid] = row
            public_session['word_projections'] = projections
        return {**public_session, 'questions': [self._public_q(q) for q in questions], 'stats': stats, 'by_kind': by_kind,
                'by_dimension': by_dimension,
                'accuracy': sum([stats['correct']]) / denominator if denominator else None,
                'priority_review': priority_review, 'a_levels': a_levels, 'recommended_layer': recommendation,
                'recommendation_provisional': stats['pending'] > 0 or recommendation is None}

    def draft(self, qid, body):
        with self.tx():
            q = self.get('question', qid)
            s = self.get('session', q['session_id'])
            if q.get('assessment') == quick_review.ASSESSMENT:
                raise ValueError('快速复习不保存中文输入答案')
            if q['status'] not in {'draft', 'later'} or s['status'] not in {'active', 'paused'}:
                raise ValueError('本次答案已锁定')
            for key in ['draft', 'confidence', 'selection']:
                if key in body:
                    q[key] = str(body[key])[:10000]
            q['saved_at'] = self.local_time()
            self.put('question', q)
        return {'saved': True, 'saved_at': q['saved_at']}

    def playback(self, qid, success):
        with self.tx():
            q = self.get('question', qid)
            if q['status'] == 'submitted' or q.get('graded'):
                raise ValueError('已提交题不能更改播放证据')
            if q['dimension'] != 'B':
                raise ValueError('仅B需要播放证据')
            q['audio_attempts'].append({'at': self.local_time(), 'success': bool(success)})
            if success:
                q['audio_ok'] = True
            else:
                q['audio_failed'] = True  # sticky per question attempt, cannot be undone by a later play
            self.put('question', q)
        return {'saved': True, 'failed': q['audio_failed']}

    def _mark_graded(self, q):
        q['graded'] = True
        q['graded_at'] = self.local_time()
        if 'event_order' not in q:
            q['event_order'] = self._next_order()
        if q['result'] in {'correct', 'wrong', 'unknown'} and q['kind'] != 'practice' and not q.get('audio_failed'):
            # The mastery event retains its original answer day, while a manual
            # override is consumed at actual ordinary grading time. These are
            # separate clocks when the learner submits before editing a plan.
            self.put('plan', {'id': uid(), 'word_id': q['word_id'], 'dimension': q['dimension'],
                              'due': None, 'at': q['graded_at'], 'origin': 'grading_clear', 'question_id': q['id'],
                              'event_order': self._next_order()})

    def submit(self, qid, action='submit'):
        if action not in {'submit', 'unknown', 'later', 'skip', 'know'}:
            raise ValueError('无效操作')
        with self.tx():
            sid = self._submit_locked(qid, action)
        return self.session(sid)

    def _submit_locked(self, qid, action):
        q = self.get('question', qid)
        s = self.get('session', q['session_id'])
        is_self = q.get('assessment') == quick_review.ASSESSMENT
        if (is_self and action not in {'know', 'unknown'}) or (not is_self and action == 'know'):
            raise ValueError('该题不支持此快速复习操作')
        if q['status'] == 'submitted' and is_self and q.get('self_choice') != action:
            raise ValueError('该选择已保存，请在本轮结束后调整，或先同步进度')
        if q['status'] == 'submitted':
            return s['id']  # idempotent
        if s['status'] != 'active' or s['cursor'] != qid:
            raise ValueError('请先恢复会话并处理当前题')
        if action == 'later':
            q['status'] = 'later'
            s['queue'] = [id for id in s['queue'] if id != qid] + [qid]
            self.put('question', q)
            self._advance(s, excluding=qid)
            s['queue'] = [id for id in s['queue'] if id != qid] + [qid]
        else:
            if q['dimension'] == 'A':
                if not is_self and action == 'submit' and (not q['draft'].strip() or (q.get('rule_version', 1) == 1 and q['confidence'] not in {'certain', 'vague', 'guess'})):
                    raise ValueError('请填写中文含义并选择确信度，或选择不会' if q.get('rule_version', 1) == 1
                                     else '请填写中文含义，或选择不会')
                if q.get('rule_version', 1) == 2:
                    q['confidence'] = ''  # V2 carries no confidence evidence, including stale clients.
                if is_self:
                    q['self_choice'] = action
                    result = 'correct' if action == 'know' else 'unknown'
                else:
                    result = score_a(q['draft'], q['snapshot'].get('answers', []), q.get('answer_version', 1)) if action == 'submit' else 'unknown'
                if action == 'skip':
                    result = 'unanswered'
            else:
                if q['audio_failed'] or not q['audio_ok']:
                    result = 'unmeasurable'
                elif action == 'skip':
                    result = 'unmeasurable'
                elif action == 'unknown':
                    result = 'unknown'
                elif q['selection'] not in q['options']:
                    raise ValueError('请选择一个选项')
                else:
                    result = 'correct' if q['selection'] == q['snapshot']['word'] else 'wrong'
            q.update(status='submitted', result=result, submitted_at=self.local_time())
            q['event_order'] = self._next_order()
            q['day'] = q['submitted_at'][:10]
            q['intervals'] = list(self.settings()['intervals'])
            q['timezone'] = self.settings()['timezone']
            if s['dimension'] == 'A' and s['kind'] == 'baseline' and q['kind'] != 'practice':
                s['layer'] = next_layer(s['layer'], result, q.get('confidence'), q.get('rule_version', 1))
            if s['mode'] == 'instant':
                self._mark_graded(q)
                self.put('exposure', {'id': uid(), 'word_id': q['word_id'], 'at': self.local_time(), 'kind': 'reveal'})
            self.put('question', q)
            s['queue'] = [id for id in s['queue'] if id != qid]
            self._advance(s)
        self.put('session', s)
        if is_self and not s['queue']:
            # Commit the last choice, group grading and reveal atomically.
            for item in self.all('question'):
                if item['session_id'] == s['id'] and not item.get('graded'):
                    self._mark_graded(item)
                    self.put('question', item)
                    self.put('exposure', {'id': uid(), 'word_id': item['word_id'], 'at': self.local_time(), 'kind': 'reveal'})
            s.update(status='ended', ended_at=self.local_time(), revealed=True)
            self.put('session', s)
        if s.get('selected_words') and not s['queue'] and s['mode'] == 'instant':
            s['status'] = 'ended'
            s['ended_at'] = self.local_time()
            s['revealed'] = True
            self.put('session', s)
        return s['id']

    def _advance(self, s, excluding=None):
        if len(s['drawn']) < s['target']:
            if self._draw(s):
                return
        pending = [id for id in s['queue'] if id != excluding]
        s['cursor'] = pending[0] if pending else (excluding if excluding in s['queue'] else None)

    def finish(self, sid, action='grade'):
        with self.tx():
            s = self.get('session', sid)
            if action == 'pause':
                s['status'] = 'paused'
            elif action == 'resume':
                if s['status'] != 'paused':
                    raise ValueError('该会话未暂停')
                s['status'] = 'active'
            elif action in {'grade', 'end'}:
                for q in self.all('question'):
                    if q['session_id'] != sid:
                        continue
                    if not q.get('graded') and (q['status'] == 'submitted' or action == 'end'):
                        self._mark_graded(q)
                        q.setdefault('submitted_at', self.local_time())
                        q.setdefault('day', q['submitted_at'][:10])
                        self.put('question', q)
                        self.put('exposure', {'id': uid(), 'word_id': q['word_id'], 'at': self.local_time(), 'kind': 'reveal'})
                s['revealed'] = True
                if action == 'end' or not s['queue']:
                    s['status'] = 'ended'
                    s['ended_at'] = self.local_time()
            else:
                raise ValueError('无效会话操作')
            self.put('session', s)
        return self.session(sid)

    def correction(self, qid, result, reason='', commit=False, add_answer=False, undo_of=None, quick=False, self_review_revision=_UNSET):
        if result not in {'correct', 'wrong', 'pending', 'unknown', 'unanswered', 'unmeasurable'}:
            raise ValueError('无效纠正结果')
        q = self.get('question', qid)
        if not q.get('graded'):
            raise ValueError('请先批改')
        if q.get('audio_failed') or q['result'] == 'unmeasurable':
            raise ValueError('不可测题不能改为评分证据；请重新测试')
        if q.get('assessment') == quick_review.ASSESSMENT and not q.get('self_choice'):
            raise ValueError('本题未作自评，不能补造选择；请重新复习')
        if q.get('assessment') == quick_review.ASSESSMENT and (result not in {'correct', 'unknown'} or add_answer):
            raise ValueError('快速复习只能调整为会或不会，不能收录虚构答案')
        before = self.state(q['word_id'], q['dimension'])
        after = self.states({qid: result}, word_ids={q['word_id']}).get(q['word_id'] + ':' + q['dimension'], State().json())
        if before['manual_due']:
            after['manual_due'] = before['manual_due']
            after['due'] = before['manual_due']
        affected = [x['id'] for x in self.all('question') if x['word_id'] == q['word_id'] and x['dimension'] == q['dimension'] and x.get('submitted_at') and datetime.fromisoformat(x['submitted_at']) >= datetime.fromisoformat(q['submitted_at'])]
        preview = {'before': before, 'after': after, 'affected': affected, 'manual_preserved': bool(before['manual_due'])}
        if commit:
            with self.tx():
                if q.get('assessment') == quick_review.ASSESSMENT and not undo_of:
                    changes = [c for c in self.all('correction') if c['question_id'] == qid]
                    last = changes[-1] if changes else None
                    if self_review_revision is _UNSET:
                        raise ValueError('请先刷新自评记录再调整')
                    if (last['id'] if last else None) != self_review_revision:
                        if last and 'self_review_previous_revision' in last and last['self_review_previous_revision'] == self_review_revision and last['result'] == result:
                            return {**preview, 'correction': last}
                        raise ValueError('自评已在其他窗口更新，请同步进度后再调整')
                current = next(x['effective'] for x in self.effective_questions() if x['id'] == qid)
                if quick and (q['dimension'] != 'A' or current != 'pending' or not q['draft'].strip()):
                    raise ValueError('该答案已处理或不适用快捷批改，请刷新后核对')
                c = {'id': uid(), 'question_id': qid, 'original': q['result'], 'previous': current,
                     'result': result, 'reason': reason, 'at': self.local_time(), 'undo_of': undo_of, 'preview': preview}
                if q.get('assessment') == quick_review.ASSESSMENT and self_review_revision is not _UNSET:
                    c['self_review_previous_revision'] = self_review_revision
                self.put('correction', c)
                # Replay may turn a previously pending answer into evidence that
                # would consume an older manual plan. Preserve today's actual
                # override (including its absence), not just the preview value.
                self.put('plan', {'id': uid(), 'word_id': q['word_id'], 'dimension': q['dimension'],
                                  'due': before['manual_due'], 'at': self.local_time(),
                                  'origin': 'correction_preserve', 'correction_id': c['id'], 'event_order': self._next_order()})
                if add_answer and q['dimension'] == 'A' and result == 'correct' and q['draft'].strip():
                    word = self.get('word', q['word_id'])
                    expression = q['draft'].strip()
                    if expression not in word.get('answers', []):
                        word['answers'] = [*word.get('answers', []), expression]
                        if quick:
                            c['added_answer'] = expression
                            c['answer_word_version'] = self._save_word_revision(word)
                            self.put('correction', c)
                        else:
                            self._save_word_revision(word)
                if undo_of:
                    previous = self.get('correction', undo_of)
                    if expression := previous.get('added_answer'):
                        word = self.get('word', q['word_id'])
                        if word['version'] != previous['answer_word_version']:
                            raise ValueError('该词答案已再次修改，请先核对词卡，避免撤销后续修改')
                        word['answers'].remove(expression)
                        self._save_word_revision(word)
                if s := self.get('session', q['session_id']):
                    if s['status'] in {'active', 'paused'} and q['dimension'] == 'A' and s['kind'] == 'baseline':
                        # Rebuild from effective results so repeated corrections of
                        # one answer cannot accumulate artificial layer changes.
                        layer = 2
                        for item in sorted(self.effective_questions(), key=lambda item: item['sequence']):
                            if item['session_id'] == s['id'] and item['status'] == 'submitted' and item['kind'] != 'practice':
                                layer = next_layer(layer, item['effective'], item.get('confidence'), item.get('rule_version', 1))
                        s['layer'] = layer
                        self.put('session', s)
            preview['correction_id'] = c['id']
            if quick:
                preview['added_answer'] = c.get('added_answer')
                preview['after'] = self.state(q['word_id'], q['dimension'])
        return preview

    def _save_word_revision(self, word):
        word['version'] = uid()
        word['updated_at'] = self.local_time()
        self.put('word', word)
        self.put('version', {**word, 'id': word['version'], 'word_id': word['id']})
        return word['version']

    def undo(self, cid):
        c = self.get('correction', cid)
        last = [x for x in self.all('correction') if x['question_id'] == c['question_id']][-1]
        if last['id'] != cid:
            raise ValueError('请先撤销该题最新一次纠正')
        return self.correction(c['question_id'], c['previous'], '撤销本次纠正', True, undo_of=cid)

    def session_statuses(self):
        return dict(self.db.execute("SELECT id,json_extract(body,'$.status') FROM objects WHERE kind='session'"))

    def history(self, word_ids=None, *, questions=None, statuses=None, include_ids=None):
        if questions is None:
            questions = self.effective_questions(word_ids=word_ids)
        if statuses is None:
            statuses = self.session_statuses()
        corrections = self.all('correction')
        changes = {}
        for c in corrections:
            changes.setdefault(c['question_id'], []).append(c)
        states = {}  # chronological before/after snapshots, not just current state
        output = []
        timeline = [(q.get('submitted_at', q['created_at']), q.get('event_order', q['sequence']), 'question', q) for q in questions if word_ids is None or q['word_id'] in word_ids]
        timeline += [(p['at'], p.get('event_order', 0), 'plan', p) for p in self.all('plan') if word_ids is None or p['word_id'] in word_ids]
        timeline += [(mark['at'], mark['event_order'], 'stable_mark', mark)
                     for mark in manual_stable.active_marks(self.all('mastery_mark'))
                     if word_ids is None or mark['word_id'] in word_ids]
        for _, _, type, q in sorted(timeline, key=lambda item: (datetime.fromisoformat(item[0]), item[1])):
            key = q['word_id'] + ':' + q['dimension']
            state = states.setdefault(key, State())
            if type in ('plan', 'stable_mark'):
                apply(state, {**q, 'type': 'manual' if type == 'plan' else 'stable_mark'}, q['dimension'])
                continue
            before = state.json()
            if q.get('graded'):
                apply(state, {'result': q['effective'], 'kind': q['kind'], 'confidence': q.get('confidence'),
                              'audio_failed': q.get('audio_failed'), 'day': q['day'], 'intervals': q['intervals'],
                              'rule_version': q.get('rule_version', 1),
                              'initial_version': q.get('initial_version', 0)}, q['dimension'])
            if include_ids is not None and q['id'] not in include_ids:
                continue
            output.append({**self._public_q(q), 'word': q['snapshot']['word'] if q['graded'] or q['dimension'] == 'A' else '待批改听音题',
                           'word_id': q['word_id'] if q['graded'] or q['dimension'] == 'A' else None,
                           'state_before': before if q.get('graded') or q['dimension'] == 'A' else None,
                           'state_after': state.json() if q.get('graded') or q['dimension'] == 'A' else None,
                           'corrections': changes.get(q['id'], []),
                           'session_status': statuses[q['session_id']]})
        return output

    def local_update(self, word_id, content_only=False, include_history=False):
        """Read fresh projections for one identity using the existing replay rules."""
        self.get('word', word_id)
        if content_only:
            allowed = self.card_allowed(word_id)
            if not allowed:
                raise ValueError('请先批改本组，再查看词卡')
            word = self.get('word', word_id)
            entries = self.meaning_history(word_id)['entries']
            card = {**with_meanings(word, entries), 'personal_note': self.personal_note(word_id)}
            ipa = self.ipa_history(word_id)
            patch = {'id': word_id, 'personal_ipa': ipa['personal'],
                     'search_meanings': [word['meaning'], *word.get('answers', []),
                                         *(entry['meaning'] for entry in entries),
                                         *(answer for entry in entries for answer in entry['answers'])]}
            return {'words': [patch], 'sessions': [], 'card': card}
        own_questions = self.effective_questions(word_ids={word_id})
        session_ids = {q['session_id'] for q in own_questions} | self.active_session_ids()
        questions = self.effective_questions(session_ids=session_ids)
        states = self.states(word_ids={word_id, *(q['word_id'] for q in questions)})
        # Later attempts of the same word also change when an old result is corrected.
        sessions = [self._public_session(session, [q for q in questions if q['session_id'] == session['id']], states)
                    for session in self.related('session', 'id', session_ids)]
        result = {'words': self.word_list(word_id, states), 'sessions': sessions}
        if include_history:
            result['history'] = self.history({word_id})
        return result

    def csv_export(self):
        buf = io.StringIO()
        fields = ['id', 'word', 'dimension', 'kind', 'status', 'submitted_at', 'day', 'draft', 'confidence',
                  'selection', 'original_result', 'result', 'snapshot', 'corrections', 'state_before', 'state_after', 'session_status', 'assessment', 'self_choice']
        writer = csv.DictWriter(buf, fieldnames=fields, extrasaction='ignore')
        writer.writeheader()
        for q in self.history():
            record = {k: encoded(v) if isinstance(v, (dict, list)) else v for k, v in q.items()}
            # Neutralize spreadsheet formulas in user-provided text.
            record = {k: "'" + v if isinstance(v, str) and v.startswith(('=', '+', '-', '@')) else v for k, v in record.items()}
            writer.writerow(record)
        return '\ufeff' + buf.getvalue()

    def _counts(self, conn=None):
        conn = conn or self.db
        result = {r[0]: r[1] for r in conn.execute('SELECT kind,count(*) FROM objects GROUP BY kind')}
        result['audio'] = conn.execute('SELECT count(*) FROM media').fetchone()[0]
        return result

    def backup(self, lessons=None):
        with self.lock:
            # A WAL header inherited by an in-memory backup cannot be deserialized
            # independently. Use SQLite's disk backup then switch the snapshot to
            # DELETE journal mode before packaging; never copy the live WAL files.
            with tempfile.TemporaryDirectory(dir=self.path.parent) as temp:
                snapshot_path = Path(temp) / 'snapshot.sqlite3'
                snapshot = sqlite3.connect(snapshot_path)
                try:
                    self.db.backup(snapshot)
                    snapshot.execute('PRAGMA journal_mode=DELETE')
                    if lessons is not None:
                        portable.validate(lessons, {k: {'word': v} for k, v in snapshot.execute(
                            "SELECT id,json_extract(body,'$.word') FROM objects WHERE kind='word'")})
                        snapshot.execute('INSERT OR REPLACE INTO metadata VALUES (?,?)', (portable.KEY, encoded(lessons)))
                        snapshot.commit()
                    embedded = portable.read(snapshot)
                    db_bytes = snapshot_path.read_bytes()
                    audio = [{'id': r[0], 'mime': r[1], 'bytes': len(r[2])} for r in snapshot.execute('SELECT id,mime,data FROM media ORDER BY id')]
                    snapshot.row_factory = sqlite3.Row
                    reader = object.__new__(Store)
                    reader.db = snapshot
                    reader.lock = threading.RLock()
                    manifest = {'schema': SCHEMA, 'created_at': self.local_time(), 'database_sha256': digest(db_bytes),
                                'counts': self._counts(snapshot), 'audio': audio, 'states': reader.states()}
                finally:
                    snapshot.close()
            buf = io.BytesIO()
            with zipfile.ZipFile(buf, 'w', zipfile.ZIP_DEFLATED) as z:
                if embedded is not None:
                    manifest['lesson_count'] = len(embedded)
                z.writestr('manifest.json', encoded(manifest))
                z.writestr('database.sqlite3', db_bytes)
            return buf.getvalue()

    def validate_backup(self, data):
        try:
            with zipfile.ZipFile(io.BytesIO(data)) as z:
                if sorted(z.namelist()) != ['database.sqlite3', 'manifest.json']:
                    raise ValueError('备份文件结构不正确')
                if any(x.file_size > 1_000_000_000 for x in z.infolist()):
                    raise ValueError('备份超出V1支持容量')
                manifest = json.loads(z.read('manifest.json'))
                db_bytes = z.read('database.sqlite3')
            if manifest['schema'] != SCHEMA or digest(db_bytes) != manifest['database_sha256']:
                raise ValueError('备份版本不兼容或校验失败')
            conn = sqlite3.connect(':memory:')
            try:
                conn.deserialize(db_bytes)
                if conn.execute('PRAGMA integrity_check').fetchone()[0] != 'ok':
                    raise ValueError('数据库完整性失败')
                if conn.execute("SELECT value FROM metadata WHERE key='schema'").fetchone()[0] != str(SCHEMA):
                    raise ValueError('数据库版本不兼容')
                objs = {}
                for kind, id, body in conn.execute('SELECT kind,id,body FROM objects'):
                    value = json.loads(body)
                    if kind not in KINDS or value['id'] != id:
                        raise ValueError('数据对象结构无效')
                    objs.setdefault(kind, {})[id] = value
                pack = portable.read(conn)
                count = portable.validate(pack, objs.get('word', {})) if pack is not None else 0
                if count != manifest.get('lesson_count', 0):
                    raise ValueError('备份详解数量不一致')
                read_catalog(conn, objs.get('word', {}))
                quick_review.validate_sessions(objs)
                manual_stable.validate_marks(list(objs.get('mastery_mark', {}).values()), objs.get('word', {}))
                study_days.read_activity(conn)
                for key, raw in conn.execute("SELECT key,value FROM metadata WHERE key LIKE 'word_note:%'"):
                    note = json.loads(raw)
                    if (key.partition(':')[2] not in objs.get('word', {}) or not isinstance(note, dict)
                            or set(note) != {'text', 'revision'} or not isinstance(note['text'], str)
                            or len(note['text']) > 5000 or '\x00' in note['text']
                            or not isinstance(note['revision'], str) or not note['revision']):
                        raise ValueError('个人备注格式无效')
                media = {r[0]: (r[1], bytes(r[2])) for r in conn.execute('SELECT id,mime,data FROM media')}
                for id, (mime, content) in media.items():
                    if id != digest(content):
                        raise ValueError('音频校验失败')
                if self._counts(conn) != manifest['counts']:
                    raise ValueError('数量清单不一致')
                expected_audio = [{'id': id, 'mime': mime, 'bytes': len(content)} for id, (mime, content) in sorted(media.items())]
                if expected_audio != manifest['audio']:
                    raise ValueError('音频清单不一致')
                for w in list(objs.get('word', {}).values()) + list(objs.get('version', {}).values()):
                    if not isinstance(w.get('word'), str) or not w['word'].strip() or not isinstance(w.get('meaning'), str):
                        raise ValueError('词条字段无效')
                    if 'manual_senses' in w and self._manual_senses(w['manual_senses']) != w['manual_senses']:
                        raise ValueError('手动添加的义项格式无效')
                    if not isinstance(w.get('layers', []), list) or any(type(layer) is not int or layer not in [1, 2, 3] for layer in w.get('layers', [])):
                        raise ValueError('词库层级无效')
                    if w.get('audio_id') and w['audio_id'] not in media:
                        raise ValueError('缺少依赖音频')
                for w in objs.get('word', {}).values():
                    if w['version'] not in objs.get('version', {}) or objs['version'][w['version']]['word_id'] != w['id']:
                        raise ValueError('词条版本关联损坏')
                for v in objs.get('version', {}).values():
                    if v['word_id'] not in objs.get('word', {}):
                        raise ValueError('历史词条版本关联损坏')
                for q in objs.get('question', {}).values():
                    if (type(q.get('initial_version', 0)) is not int or q.get('initial_version', 0) not in {0, 1}
                            or (q.get('initial_version') == 1 and (q.get('dimension') != 'A' or q.get('rule_version') != 2))):
                        raise ValueError('题目初学巩固版本不兼容')
                    if (type(q.get('answer_version', 1)) is not int or q.get('answer_version', 1) not in ({quick_review.ANSWER_VERSION} if q.get('assessment') == quick_review.ASSESSMENT else {1, 2, ANSWER_VERSION})
                            or (q.get('answer_version', 1) != 1 and q.get('dimension') != 'A')):
                        raise ValueError('题目答案匹配版本不兼容')
                    if 'personal_meanings' in q.get('snapshot', {}):
                        if validate_meanings(q['snapshot']['personal_meanings']) != q['snapshot']['personal_meanings']:
                            raise ValueError('题目个人义项格式无效')
                    if q['word_id'] not in objs.get('word', {}) or q['session_id'] not in objs.get('session', {}):
                        raise ValueError('题目关联损坏')
                    if (type(q.get('rule_version')) is not int or q['rule_version'] not in {1, 2}
                            or q.get('dimension') not in {'A', 'B'}
                            or (q['rule_version'] == 2 and q['dimension'] != 'A')):
                        raise ValueError('题目规则版本或维度不兼容')
                    if q['snapshot']['id'] != q['word_id'] or q['snapshot']['version'] not in objs.get('version', {}):
                        raise ValueError('题目快照版本损坏')
                    if q.get('graded'):
                        date.fromisoformat(q['day'])
                    aid = q['snapshot'].get('audio_id')
                    if aid and aid not in media:
                        raise ValueError('题目快照音频缺失')
                for s in objs.get('session', {}).values():
                    if (type(s.get('initial_version', 0)) is not int or s.get('initial_version', 0) not in {0, 1}
                            or (s.get('initial_version') == 1 and (s.get('dimension') != 'A' or s.get('rule_version') != 2))):
                        raise ValueError('会话初学巩固版本不兼容')
                    if (type(s.get('answer_version', 1)) is not int or s.get('answer_version', 1) not in ({quick_review.ANSWER_VERSION} if s.get('assessment') == quick_review.ASSESSMENT else {1, 2, ANSWER_VERSION})
                            or (s.get('answer_version', 1) != 1 and s.get('dimension') != 'A')):
                        raise ValueError('会话答案匹配版本不兼容')
                    if s.get('answer_version', 1) >= 2:
                        supplements = s.get('meaning_snapshot')
                        if not isinstance(supplements, dict):
                            raise ValueError('会话个人义项快照缺失')
                        for wid, entries in supplements.items():
                            if wid not in s['candidate_ids'] or validate_meanings(entries) != entries:
                                raise ValueError('会话个人义项快照无效')
                    if (type(s.get('rule_version', 1)) is not int or s.get('rule_version', 1) not in {1, 2}
                            or (s.get('rule_version') == 2 and s.get('dimension') != 'A')):
                        raise ValueError('会话规则版本不兼容')
                    if (s.get('dimension') not in {'A', 'B', 'AB'}
                            or s.get('mode') not in {'batch', 'instant'}
                            or s.get('status') not in {'active', 'paused', 'ended'}):
                        raise ValueError('会话类型或状态无效')
                    if len(set(s['queue'])) != len(s['queue']):
                        raise ValueError('会话队列含重复题目')
                    if any(qid not in objs.get('question', {}) or objs['question'][qid]['session_id'] != s['id'] for qid in s['queue']):
                        raise ValueError('会话队列损坏')
                    if any(id not in objs.get('word', {}) for id in s['candidate_ids'] + s['drawn']):
                        raise ValueError('会话词条关联损坏')
                    if s.get('dimension') == 'AB':
                        if s.get('kind') != 'review':
                            raise ValueError('混合会话只支持到期复习')
                        candidates = s.get('candidate_pairs', [])
                        drawn = s.get('drawn_pairs', [])
                        for pair in candidates + drawn:
                            if pair.get('word_id') not in s['candidate_ids'] or pair.get('dimension') not in {'A', 'B'}:
                                raise ValueError('混合复习维度关联损坏')
                        if (len({(p['word_id'], p['dimension']) for p in candidates}) != len(candidates)
                                or len({(p['word_id'], p['dimension']) for p in drawn}) != len(drawn)
                                or any(p not in candidates for p in drawn)
                                or [p['word_id'] for p in drawn] != s['drawn']):
                            raise ValueError('混合复习题序损坏')
                    elif len(set(s['drawn'])) != len(s['drawn']):
                        raise ValueError('会话题序损坏')
                    if s['cursor'] and s['cursor'] not in s['queue']:
                        raise ValueError('会话题序或指针损坏')
                    questions = [q for q in objs.get('question', {}).values() if q['session_id'] == s['id']]
                    if any(q['rule_version'] != s.get('rule_version', 1) for q in questions):
                        raise ValueError('题目与会话规则版本不一致')
                    if any(q.get('answer_version', 1) != s.get('answer_version', 1) for q in questions):
                        raise ValueError('题目与会话答案匹配版本不一致')
                    if any(q.get('initial_version', 0) != s.get('initial_version', 0) for q in questions):
                        raise ValueError('题目与会话初学巩固版本不一致')
                    if any(type(q.get('sequence')) is not int for q in questions):
                        raise ValueError('题目顺序字段无效')
                    questions.sort(key=lambda q: q['sequence'])
                    if ([q['sequence'] for q in questions] != list(range(len(s['drawn'])))
                            or [q['word_id'] for q in questions] != s['drawn']):
                        raise ValueError('题目与会话抽样顺序不一致')
                    if s['dimension'] == 'AB':
                        if [{'word_id': q['word_id'], 'dimension': q['dimension']} for q in questions] != s['drawn_pairs']:
                            raise ValueError('题目与混合复习维度不一致')
                    elif any(q['dimension'] != s['dimension'] for q in questions):
                        raise ValueError('题目与会话维度不一致')
                for c in objs.get('correction', {}).values():
                    if c['question_id'] not in objs.get('question', {}):
                        raise ValueError('纠正关联损坏')
                for p in objs.get('plan', {}).values():
                    if p['word_id'] not in objs.get('word', {}):
                        raise ValueError('计划关联损坏')
                    if p.get('due'):
                        date.fromisoformat(p['due'])
                ipa_previous = {}
                orders = set()
                for e in sorted(objs.get('ipa_edit', {}).values(), key=lambda e: e.get('event_order', 0)):
                    wid = e['word_id']
                    prior = ipa_previous.get(wid)
                    if (wid not in objs.get('word', {}) or type(e.get('event_order')) is not int
                            or e['event_order'] <= 0 or e['event_order'] in orders
                            or e.get('previous_id') != (prior['id'] if prior else None)
                            or e.get('before') != (prior['value'] if prior else None)):
                        raise ValueError('个人音标历史关联损坏')
                    datetime.fromisoformat(e['at'])
                    if validate_personal_ipa(e['value']) != e['value']:
                        raise ValueError('个人音标格式无效')
                    orders.add(e['event_order'])
                    ipa_previous[wid] = e
                meaning_previous = {}
                for e in sorted(objs.get('meaning_edit', {}).values(), key=lambda e: e.get('event_order', 0)):
                    wid = e['word_id']
                    prior = meaning_previous.get(wid)
                    if (wid not in objs.get('word', {}) or type(e.get('event_order')) is not int
                            or e['event_order'] <= 0 or e['event_order'] in orders
                            or e.get('previous_id') != (prior['id'] if prior else None)
                            or e.get('before') != (prior['value'] if prior else [])):
                        raise ValueError('个人释义历史关联损坏')
                    datetime.fromisoformat(e['at'])
                    if validate_meanings(e['value']) != e['value']:
                        raise ValueError('个人释义格式无效')
                    orders.add(e['event_order'])
                    meaning_previous[wid] = e
                # Validate derived states too, without touching the live database.
                probe = object.__new__(Store)
                probe.db = conn
                probe.lock = threading.RLock()
                if probe.states() != manifest['states']:
                    raise ValueError('状态重算与备份不一致')
            finally:
                conn.close()
            return manifest, db_bytes
        except (KeyError, TypeError, json.JSONDecodeError, sqlite3.Error, zipfile.BadZipFile, RuntimeError) as exc:
            raise ValueError('备份损坏或不兼容：' + str(exc)) from exc

    def restore(self, data, confirmed=False):
        if not confirmed:
            raise ValueError('恢复替换需要明确确认')
        with self.lock:
            manifest, db_bytes = self.validate_backup(data)
            folder = self.path.parent / 'pre-restore'
            folder.mkdir(exist_ok=True)
            snapshot_path = folder / (uid() + '.zip')
            # This write must complete before opening the replacement transaction.
            with open(snapshot_path, 'xb') as f:
                import os
                f.write(self.backup())
                f.flush()
                os.fsync(f.fileno())
            incoming = sqlite3.connect(':memory:')
            incoming.deserialize(db_bytes)
            try:
                with self.tx():
                    self.db.execute('DELETE FROM objects')
                    self.db.execute('DELETE FROM media')
                    self.db.execute('DELETE FROM metadata')
                    self.db.executemany('INSERT INTO objects VALUES (?,?,?)', incoming.execute('SELECT kind,id,body FROM objects'))
                    self.db.executemany('INSERT INTO media VALUES (?,?,?)', incoming.execute('SELECT id,mime,data FROM media'))
                    self.db.executemany('INSERT INTO metadata VALUES (?,?)', incoming.execute('SELECT key,value FROM metadata'))
            finally:
                incoming.close()
            return {'restored': True, 'snapshot': snapshot_path.name, 'manifest': manifest}
