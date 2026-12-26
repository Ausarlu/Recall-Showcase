import io
from datetime import datetime
import json
import logging
import os
import secrets
import threading
import sqlite3
from pathlib import Path

from fastapi import FastAPI, File, Request, UploadFile
from fastapi.responses import JSONResponse, Response, FileResponse
from fastapi.staticfiles import StaticFiles

from .store import ROOT, Store
from .rules import RULE_VERSION
from .dashboard import Dashboard
from . import history_page, portable, pronounce as pronounce_service, reading as reading_service


def create_app(path=None, demo_lessons=None):
    app = FastAPI(docs_url=None, redoc_url=None, openapi_url=None, telemetry={
        'tracing': False, 'metrics': False, 'logs': False, 'operation_spans': False, 'auto_configure': False,
    })
    store = Store(path or os.environ.get('VOCAB_DB', str(ROOT / 'data' / 'learning.sqlite3')))
    app.state.store = store
    dashboard = Dashboard(store)
    pending_restores = {}
    # Private release asset, independent of imports and user backups.
    if demo_lessons is not None:
        lessons = demo_lessons
    else:
        try:
            lessons = json.loads((ROOT / 'data' / 'lessons' / 'v1.json').read_text(encoding='utf-8'))
            if not isinstance(lessons, dict):
                raise ValueError('Invalid lesson pack')
        except (OSError, ValueError):
            logging.getLogger(__name__).warning('未加载单词详解，原学习功能可继续使用')
            lessons = {}

    installed_lessons = lessons

    def refresh_lessons():
        nonlocal lessons
        lessons = portable.read(store.db) or installed_lessons

    refresh_lessons()

    def lesson_for(word):
        item = lessons.get(word['id'])
        if isinstance(item, dict) and item.get('word') == word['word'].casefold():
            return item

    # Local requests share one serialization boundary, including backup and restore.

    @app.middleware('http')
    async def local_boundary(request: Request, call_next):
        host = request.headers.get('host', '').split(':')[0]
        origin = request.headers.get('origin')
        if host not in {'127.0.0.1', 'localhost', 'testserver'}:
            return JSONResponse({'detail': '仅允许本机访问'}, status_code=403)
        if origin and origin not in {f'http://{request.headers.get("host")}', f'https://{request.headers.get("host")}'}:
            return JSONResponse({'detail': '不接受跨站请求'}, status_code=403)
        response = await call_next(request)
        response.headers['X-Content-Type-Options'] = 'nosniff'
        response.headers['Referrer-Policy'] = 'no-referrer'
        response.headers['Cache-Control'] = 'no-store'
        response.headers['Content-Security-Policy'] = "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; media-src 'self' blob:; connect-src 'self'; frame-ancestors 'none'"
        return response

    @app.exception_handler(ValueError)
    async def value_error(request, exc):
        return JSONResponse({'detail': str(exc)}, status_code=400)

    @app.exception_handler(KeyError)
    async def missing_field(request, exc):
        return JSONResponse({'detail': '缺少必填字段：' + str(exc)}, status_code=400)

    @app.exception_handler(sqlite3.Error)
    @app.exception_handler(OSError)
    async def save_error(request, exc):
        return JSONResponse({'detail': '保存或读取失败，请保留当前页面并导出可恢复数据。'}, status_code=507)

    @app.get('/api/bootstrap')
    def bootstrap(compact: bool = False, home: bool = False):
        compact = compact or home
        with store.lock:
            questions = store.effective_questions() if compact else None
            sessions = store.session_summaries(questions) if compact else store.sessions()
            catalog = store.catalog_entries()
            active = next((s for s in reversed(sessions) if s['status'] in {'active', 'paused'}), None)
            if compact and active:
                active = store.with_word_projections(store.session(active['id']))
            report = ROOT / 'data-validation' / 'QUALITY_REPORT.md'
            if home:
                words = store.home_words(questions)
                # Mirror reviewAttention: only the latest non-practice attempt per word matters.
                latest = {}
                for session in sessions:
                    for q in session['questions']:
                        if q['dimension'] != 'A' or q['kind'] == 'practice':
                            continue
                        wid = q['word_id']
                        order = (datetime.fromisoformat(q.get('submitted_at') or q['created_at']).timestamp(),
                                 q.get('event_order') or 0)
                        if wid not in latest or order >= latest[wid][0]:
                            latest[wid] = order, q
                for session in sessions:
                    session['questions'] = [q for q in session['questions']
                                            if q.get('word_id') in latest and latest[q['word_id']][1] is q]
            else:
                words = store.word_list(questions=questions, catalog=catalog)
            return JSONResponse({'settings': store.settings(), 'has_course_catalog': bool(catalog),
                    'light': home, 'words': words, 'sessions': sessions, 'active': active,
                    'data_validation': report.read_text() if report.exists() else '真实词库和音源仍在验证，不代表已验收。'})

    @app.get('/api/dashboard')
    def course_dashboard():
        return dashboard.read()

    @app.get('/api/dashboard/members')
    def dashboard_members(tier: str = 'all', primary: bool = True):
        return dashboard.members(tier, primary)

    @app.get('/api/dashboard/rankings')
    def dashboard_rankings(metric: str = 'wrong', scope: str = 'stable', period: str = 'all', limit: int = 10):
        return dashboard.rankings(metric, scope, period, limit)

    @app.get('/api/health')
    def health():
        return {'application': 'english-vocabulary-v1', 'schema': 1, 'rule_version': RULE_VERSION,
                'initial_version': 1}

    @app.put('/api/settings')
    def settings(body: dict):
        return store.update_settings(body)

    @app.get('/api/study-days')
    def study_day_count():
        return {'days': store.learned_day_count()}

    @app.post('/api/study-days')
    def study_day_pulse(body: dict):
        return {'days': store.record_foreground(body.get('start'), body.get('end'))}

    @app.post('/api/words/manual')
    def add_manual_word(body: dict):
        return {'id': store.add_manual_word(body)}

    @app.post('/api/import/preview')
    def import_preview(body: dict):
        with store.lock:
            return store.import_preview(body['text'], body.get('format', 'json'), body.get('mapping'))

    @app.post('/api/import/commit')
    def import_commit(body: dict):
        return store.import_commit(body['text'], body.get('format', 'json'), body.get('mapping'), body.get('choices'))

    @app.post('/api/audio')
    def upload_audio(file: UploadFile = File(...)):
        mime = file.content_type or ''
        suffix = Path(file.filename or '').suffix.lower()
        if mime not in {'audio/wav', 'audio/x-wav', 'audio/mpeg', 'audio/ogg', 'audio/mp4'}:
            mime = {'.wav': 'audio/wav', '.mp3': 'audio/mpeg', '.ogg': 'audio/ogg', '.m4a': 'audio/mp4'}.get(suffix, '')
        data = file.file.read(30_000_001)
        return {'id': store.add_audio(data, mime), 'mime': mime, 'name': file.filename}

    @app.get('/api/audio/{id}')
    def audio(id: str):
        with store.lock:
            mime, data = store.audio(id)
            return Response(data, media_type=mime, headers={'Accept-Ranges': 'bytes'})

    def learning_update(operation, *args, **kwargs):
        with store.lock:
            return store.with_word_projections(operation(*args, **kwargs))

    @app.post('/api/sessions')
    def start(body: dict):
        return learning_update(store.start, body.get('dimension', 'A'), body.get('count', 10), body.get('mode', 'batch'),
                               body.get('kind', 'baseline'), body.get('filters'))

    @app.get('/api/sessions/{id}')
    def session(id: str):
        with store.lock:
            return learning_update(store.session, id)

    @app.post('/api/sessions/{id}/action')
    def action(id: str, body: dict):
        if body.get('read_word_id'):
            store.card(body['read_word_id'])
            with store.tx():
                s = store.get('session', id)
                if body['read_word_id'] not in s['read']:
                    s['read'].append(body['read_word_id'])
                store.put('session', s)
            return learning_update(store.session, id)
        return learning_update(store.finish, id, body.get('action', 'grade'))

    @app.put('/api/questions/{id}/draft')
    def draft(id: str, body: dict):
        return store.draft(id, body)

    @app.post('/api/questions/{id}/submit')
    def submit(id: str, body: dict):
        return learning_update(store.submit, id, body.get('action', 'submit'))

    @app.post('/api/questions/{id}/playback')
    def playback(id: str, body: dict):
        return store.playback(id, body.get('success', False))

    @app.get('/api/questions/{id}/audio')
    def question_audio(id: str):
        with store.lock:
            q = store.get('question', id)
            mime, data = store.audio(q['snapshot'].get('audio_id', ''))
            return Response(data, media_type=mime)

    @app.get('/api/quick-review/active')
    def quick_review_active():
        with store.lock:
            active = next((s for s in store.all('session') if s.get('assessment') == 'self_review' and s['status'] in {'active', 'paused'}), None)
            return {'session': store.with_word_projections(store.session(active['id'])) if active else None}

    @app.post('/api/quick-review')
    def quick_review_start(body: dict):
        return learning_update(store.start, 'A', body.get('count', 10), 'batch', 'review', assessment='self_review')

    @app.post('/api/stable-check')
    def stable_check(body: dict):
        return store.stable_check(body['count'])

    @app.post('/api/stable-check/{id}/relearn')
    def stable_check_relearn(id: str):
        return store.schedule_relearn(id, stable_check=True)

    @app.post('/api/words/{id}/relearn')
    def relearn(id: str):
        return store.schedule_relearn(id)

    @app.get('/api/words/{id}/card')
    def card(id: str):
        with store.lock:
            card = store.card(id)
            item = lesson_for(card)
            if item:
                card['lesson_depth'] = item['depth']
            return card

    @app.get('/api/words/{id}/lesson')
    def lesson(id: str):
        with store.lock:
            if not store.card_allowed(id):
                raise ValueError('请先完成本组计划内测试并批改，再看详解。')
            item = lesson_for(store.get('word', id))
            if not item:
                raise ValueError('无可用详解')
            return item

    @app.get('/api/words/{id}/ipa')
    def ipa_history(id: str):
        with store.lock:
            if not store.card_allowed(id):
                raise ValueError('请先完成本组测试并批改，再编辑音标')
            return store.ipa_history(id)

    @app.post('/api/words/{id}/ipa')
    def edit_ipa(id: str, body: dict):
        if 'expected_revision' not in body or 'ipa' not in body or type(body.get('commit', False)) is not bool:
            raise ValueError('请先加载音标记录并预览修改')
        return store.edit_ipa(id, body['ipa'], body['expected_revision'], body.get('commit', False))

    @app.get('/api/words/{id}/meanings')
    def meaning_history(id: str):
        with store.lock:
            if not store.card_allowed(id):
                raise ValueError('请先完成本组测试并批改，再补充释义')
            return store.meaning_history(id)

    @app.post('/api/words/{id}/meanings')
    def edit_meanings(id: str, body: dict):
        if 'expected_revision' not in body or 'entries' not in body or type(body.get('commit', False)) is not bool:
            raise ValueError('请先加载个人释义并预览修改')
        return store.edit_meanings(id, body['entries'], body['expected_revision'], body.get('commit', False))

    @app.put('/api/words/{id}/note')
    def edit_note(id: str, body: dict):
        return store.edit_note(id, body['text'], body['expected_revision'])

    @app.get('/api/words/{id}/associate')
    def association_check(id: str):
        with store.lock:
            store.association_parent(id)
            store.get('word', id)
            state = store.state(id, 'A')
            if (state.get('relearn_on') or '') > store.local_time()[:10]:
                raise ValueError('该词已安排重新学习，请到计划日再学')
            return {'ready': True}

    @app.get('/api/association-receipt/{key}')
    def association_receipt(key: str):
        with store.lock:
            row = store.db.execute("SELECT body FROM objects WHERE kind='session' AND id=?", (key,)).fetchone()
            if not row or not json.loads(row[0]).get('association'):
                return {'session': None}
            return {'session': store.with_word_projections(store.session(key))}

    @app.post('/api/words/{id}/associate')
    def associate(id: str, body: dict):
        return learning_update(store.associate, id, body)

    @app.post('/api/words/{id}/learn')
    def learn_word(id: str):
        return learning_update(store.start_word, id)

    @app.post('/api/plan')
    def plan(body: dict):
        return store.plan(body['word_id'], body['dimension'], body.get('due'))

    @app.post('/api/words/{id}/stable-mark')
    def stable_mark(id: str, body: dict):
        if 'expected_revision' not in body:
            raise ValueError('请先加载当前词条状态')
        return store.mark_stable(id, body.get('action'), body['expected_revision'])

    @app.get('/api/local-update/{word_id}')
    def local_update(word_id: str, content_only: bool = False, include_history: bool = False):
        with store.lock:
            return store.local_update(word_id, content_only, include_history)

    @app.get('/api/library')
    def library():
        with store.lock:
            return JSONResponse(store.word_list())

    @app.get('/api/history/page')
    def history_slice(page: int = 1, size: int = 50, date: str = '', query: str = '',
                      dimension: str = '', result: str = '', status: str = ''):
        with store.lock:
            return JSONResponse(history_page.read_page(store, page, size, date, query, dimension, result, status))

    @app.get('/api/history')
    def history():
        with store.lock:
            return store.history()

    @app.get('/api/export/history.csv')
    def history_csv():
        with store.lock:
            return Response(store.csv_export(), media_type='text/csv; charset=utf-8',
                            headers={'Content-Disposition': 'attachment; filename="vocabulary-history.csv"'})

    @app.post('/api/questions/{id}/correction')
    def correction(id: str, body: dict):
        with store.lock:
            return store.correction(id, body['result'], body.get('reason', ''), body.get('commit', False), body.get('add_answer', False), **({'self_review_revision': body['expected_revision']} if 'expected_revision' in body else {}))

    @app.post('/api/questions/{id}/quick-correction')
    def quick_correction(id: str, body: dict):
        add = body.get('add_answer', False)
        if type(add) is not bool:
            raise ValueError('请选择有效批改操作')
        with store.lock:
            return store.correction(id, 'correct', commit=True, add_answer=add, quick=True)

    @app.post('/api/corrections/{id}/undo')
    def undo(id: str):
        with store.lock:
            return store.undo(id)

    @app.get('/api/pronounce/status')
    def pronounce_status():
        return pronounce_service.status()

    @app.get('/api/ipa/lookup')
    def lookup_us_ipa(word: str = ''):
        import re, urllib.parse, httpx
        cleaned = ' '.join((word or '').strip().split())
        if not cleaned or len(cleaned) > 100:
            raise ValueError('请输入有效英文单词')
        url = 'https://dict.youdao.com/jsonapi?q=' + urllib.parse.quote(cleaned)
        try:
            with httpx.Client(timeout=4.0, follow_redirects=True) as client:
                resp = client.get(url, headers={'User-Agent': 'Mozilla/5.0'})
            if resp.status_code != 200:
                return {'word': cleaned, 'ipa': '', 'found': False}
            data = resp.json()
            ec_list = data.get('ec', {}).get('word', [])
            ec = ec_list[0] if isinstance(ec_list, list) and ec_list else (ec_list if isinstance(ec_list, dict) else {})
            phrase = (ec.get('return-phrase', {}).get('l', {}).get('i') or '').strip()
            us_raw = (ec.get('usphone') or '').strip()
            if phrase.casefold() != cleaned.casefold() or not us_raw:
                return {'word': cleaned, 'ipa': '', 'found': False}
            primary = re.split(r'[;；,，]', us_raw)[0].strip().strip('/[] ').replace("'", 'ˈ')
            if not primary or any(c in primary for c in 'ɹɚɝɛɫ<>') or re.search(r'[\u4e00-\u9fff]', primary):
                return {'word': cleaned, 'ipa': '', 'found': False}
            return {'word': cleaned, 'ipa': f'/{primary}/', 'found': True}
        except Exception:
            return {'word': cleaned, 'ipa': '', 'found': False}

    @app.get('/api/pronounce')
    def pronounce_audio(text: str = '', kind: str = 'word', voice: str = '', speed: float | None = None):
        try:
            data, media_type, source = pronounce_service.pronounce(text, kind, voice=voice, speed=speed)
        except ValueError as exc:
            return JSONResponse({'detail': str(exc)}, status_code=400)
        except RuntimeError as exc:
            return JSONResponse({'detail': str(exc)}, status_code=503)
        return Response(
            data,
            media_type=media_type,
            headers={
                'X-Pronounce-Source': source,
                'Cache-Control': 'private, max-age=86400',
            },
        )

    @app.get('/api/listening/playlist')
    def listening_playlist(scope: str = 'recent', limit: int = 20):
        if scope not in {'recent', 'weak', 'phrases', 'stable'}:
            raise ValueError('无效的听力范围')
        limit = max(1, min(50, int(limit)))
        with store.lock:
            words_map = {w['id']: w for w in store.all('word')}
            entries = store.catalog_entries()
            questions = store.effective_questions()
            states = store.states(questions=questions)
            graded_ids = {q['word_id'] for q in questions if q.get('graded')}
            active_sids = {s['id'] for s in store.all('session') if s['status'] in {'active', 'paused'}}
            blocked_ids = {q['word_id'] for q in questions if not q.get('graded') and q['session_id'] in active_sids}
            allowed = graded_ids - blocked_ids

            def card_examples(w):
                out = []
                seen_en = set()
                if (w.get('example') or '').strip():
                    en = w['example'].strip()
                    seen_en.add(en.casefold())
                    out.append({'en': en, 'zh': (w.get('example_zh') or '').strip(), 'source': '词卡例句'})
                for ms in (w.get('manual_senses') or []):
                    en = (ms.get('example') or '').strip()
                    if en and en.casefold() not in seen_en:
                        seen_en.add(en.casefold())
                        out.append({'en': en, 'zh': (ms.get('example_zh') or '').strip(), 'source': '多义例句'})
                lesson = lesson_for(w)
                if lesson:
                    for item in (lesson.get('items') or []):
                        en = (item.get('en') or '').strip()
                        if en and en.casefold() not in seen_en:
                            seen_en.add(en.casefold())
                            out.append({'en': en, 'zh': (item.get('zh') or '').strip(), 'source': '详解例句'})
                        if len(out) >= 3:
                            break
                return out

            ordered_ids = []
            meta_tag = {}
            if scope == 'recent':
                # Sort graded questions newest first so recently studied/reviewed words come first
                graded_qs = [q for q in questions if q.get('graded') and q.get('word_id') in words_map and q['word_id'] not in blocked_ids]
                graded_qs.sort(key=lambda q: (q.get('submitted_at') or q.get('created_at') or '', q.get('event_order') or 0), reverse=True)
                seen_w = set()
                for q in graded_qs:
                    wid = q['word_id']
                    if wid in seen_w:
                        continue
                    seen_w.add(wid)
                    ordered_ids.append(wid)
                    day_str = (q.get('day') or (q.get('submitted_at') or '')[:10])
                    res_label = '曾答错/不会' if q.get('effective') in {'wrong', 'unknown'} else '最近学过'
                    meta_tag[wid] = f'{res_label} · {day_str}' if day_str else res_label
            elif scope == 'weak':
                err_counts = {}
                for q in questions:
                    if q.get('graded') and q.get('effective') in {'wrong', 'unknown'} and q.get('word_id') in words_map and q['word_id'] not in blocked_ids:
                        wid = q['word_id']
                        err_counts[wid] = err_counts.get(wid, 0) + 1
                ordered_ids = sorted(err_counts.keys(), key=lambda wid: err_counts[wid], reverse=True)
                for wid in ordered_ids:
                    meta_tag[wid] = f'错/不会 {err_counts[wid]} 次'
            elif scope == 'phrases':
                ordered_ids = [wid for wid, e in entries.items() if e.get('tier') == 5 and wid in words_map and wid not in blocked_ids]
                ordered_ids.sort(key=lambda wid: (0 if (states.get(wid + ':A', {}).get('level') or 0) > 0 else 1, words_map[wid]['word'].casefold()))
                for wid in ordered_ids:
                    meta_tag[wid] = 'P 轨短语与表达'
            else:  # stable
                ordered_ids = [wid for wid in words_map if states.get(wid + ':A', {}).get('level') == 4 and wid not in blocked_ids]
                ordered_ids.sort(key=lambda wid: states.get(wid + ':A', {}).get('last_day') or '', reverse=True)
                for wid in ordered_ids:
                    meta_tag[wid] = 'A 稳定掌握'

            items = []
            for wid in ordered_ids:
                w = words_map[wid]
                exs = card_examples(w)
                if not exs:
                    continue
                primary = exs[0]
                items.append({
                    'word_id': wid,
                    'word': w['word'],
                    'ipa': w.get('ipa') or '',
                    'pos': w.get('pos') or '',
                    'meaning': w.get('meaning') or '',
                    'en': primary['en'],
                    'zh': primary['zh'],
                    'example_source': primary['source'],
                    'extra_examples': exs[1:],
                    'tag': meta_tag.get(wid, ''),
                    'can_card': wid in allowed,
                })
                if len(items) >= limit:
                    break
            return {'scope': scope, 'total_available': len(ordered_ids), 'items': items}

    @app.post('/api/reading/analyze')
    def analyze_reading(body: dict):
        raw_text = str(body.get('text') or '')
        with store.lock:
            words_map = {w['id']: w for w in store.all('word')}
            entries = store.catalog_entries()
            questions = store.effective_questions()
            states = store.states(questions=questions)
            graded_ids = {q['word_id'] for q in questions if q.get('graded')}
            active_sids = {s['id'] for s in store.all('session') if s['status'] in {'active', 'paused'}}
            blocked_ids = {q['word_id'] for q in questions if not q.get('graded') and q['session_id'] in active_sids}
            allowed = graded_ids - blocked_ids
            return reading_service.analyze_text(raw_text, words_map, entries, states, allowed)

    @app.get('/api/backup')
    def backup(migration: bool = False):
        with store.lock:
            if migration and not lessons:
                raise ValueError('未找到可用的单词详解，仍可导出普通学习备份')
            data = store.backup(lessons=lessons) if migration else store.backup()
        name = 'vocabulary-migration.zip' if migration else 'vocabulary-backup.zip'
        with store.tx():
            store.put('setting', {'id': 'last_backup_at', 'value': store.local_time()})
        return Response(data, media_type='application/zip', headers={'Content-Disposition': f'attachment; filename="{name}"' })

    @app.post('/api/restore/preview')
    def restore_preview(file: UploadFile = File(...)):
        data = file.file.read(1_000_000_001)
        if len(data) > 1_000_000_000:
            raise ValueError('备份超出V1支持容量')
        with store.lock:
            manifest, _ = store.validate_backup(data)
            token = secrets.token_hex(24)
            # Keep just the most recent preview; previewing never changes learning data.
            pending_restores.clear()
            pending_restores[token] = data
            return {'token': token, 'manifest': manifest}

    @app.post('/api/restore/commit')
    def restore_commit(body: dict):
        with store.lock:
            data = pending_restores.get(body.get('token'))
            if data is None:
                raise ValueError('恢复预览已失效，请重新选择备份')
            result = store.restore(data, body.get('confirmed') is True)
            refresh_lessons()
            pending_restores.clear()
            return result

    @app.post('/api/restore/undo')
    def restore_undo(body: dict):
        name = str(body.get('snapshot', ''))
        if Path(name).name != name or not name.endswith('.zip'):
            raise ValueError('快照名称不正确')
        path = store.path.parent / 'pre-restore' / name
        if not path.is_file():
            raise ValueError('恢复前快照不存在')
        with store.lock:
            result = store.restore(path.read_bytes(), body.get('confirmed') is True)
            refresh_lessons()
            return result

    dist = ROOT / 'frontend' / 'dist'
    if dist.exists():
        app.mount('/', StaticFiles(directory=dist, html=True), name='frontend')
    else:
        @app.get('/')
        def not_built():
            return {'detail': '前端尚未构建，请见运行说明。'}
    return app
