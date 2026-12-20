import json
import pytest
from backend.store import Store, uid
from backend.app import create_app
from fastapi.testclient import TestClient


@pytest.fixture
def store(tmp_path):
    s = Store(tmp_path/'sample.db')
    s.local_time = lambda: '2026-11-01T12:00:00+08:00'
    s.import_commit(json.dumps([dict(word=w, meaning='示例', answers=['示例'], layers=[1])
                                for w in ('one','two','three','four')]))
    yield s
    s.db.close()


def answer():
    return dict(action='submit', answer='示例', request_id=uid())


@pytest.mark.parametrize('kind', ['baseline','practice','review','self_review'])
def test_associate(store, tmp_path, kind):
    s = store
    if kind in ('review','self_review'):
        for w in s.all('word'):
            s.associate(w['id'],answer())
        s.local_time = lambda: '2026-11-02T12:00:00+08:00'
    quick = kind == 'self_review'
    a = s.start(count=2, kind='review' if quick else kind, assessment='self_review' if quick else None)
    if not quick:
        s.draft(a['cursor'], dict(draft='保留'))
    q = s.get('question', a['cursor'])
    with pytest.raises(ValueError, match='尚未批改'):
        s.associate(q['word_id'], answer())
    other = next(w['id'] for w in s.all('word') if w['id']!=q['word_id'])
    payload = answer()
    b = s.associate(other, payload)
    assert b['status']=='ended' and b['stats']['correct']==1
    assert b['kind']==('review' if kind in ('review','self_review') else 'baseline')
    assert s.associate(other,payload)['id']==b['id']
    assert s.active_session_ids()=={a['id']}
    assert s.get('question',a['cursor'])==q
    assert s.session(a['id'])['target']==2
    assert other not in s.get('session',a['id'])['candidate_ids']
    before=s.state(other,'A')
    s.finish(a['id'],'pause')
    assert s.associate(other,dict(answer(),action='unknown',answer=''))['questions'][0]['kind']=='practice'
    assert before==s.state(other,'A')
    restored=Store(tmp_path/'restored.db')
    restored.restore(s.backup(),confirmed=True)
    assert restored.get('question',a['cursor'])==q
    restored.finish(a['id'],'resume')
    next_group=restored.submit(a['cursor'],'unknown')
    assert next_group['cursor'] and other not in next_group['drawn']
    restored.db.close()


def test_no_spare_or_bad_submission(store):
    s=store
    a=s.start(count=4)
    other=next(w['id'] for w in s.all('word') if w['id'] not in a['drawn'])
    with pytest.raises(ValueError,match='替补'):
        s.associate(other,answer())
    s.finish(a['id'],'end')
    counts=s._counts()
    with pytest.raises(ValueError):
        s.associate(other,dict(answer(),answer=''))
    assert s._counts()==counts


def test_api(tmp_path):
    app=create_app(tmp_path/'api.db')
    s=app.state.store
    s.import_commit('[{"word":"road","meaning":"路","answers":["路"]}]')
    wid=s.all('word')[0]['id']
    with TestClient(app) as c:
        payload=dict(answer(),answer='路')
        url='/api/words/'+wid+'/associate'
        for _ in range(2):
            response=c.post(url,json=payload)
            assert response.json()['word_projections'][wid]['can_card']
        assert len(s.all('question'))==1
        assert c.post(url,json=dict(payload,answer='街道')).status_code==400
    s.db.close()


@pytest.mark.parametrize('quick', [False, True])
@pytest.mark.parametrize('count', [2, 4])
def test_review_card_spare(store, quick, count):
    for w in store.all('word'):
        store.associate(w['id'], answer())
    store.local_time = lambda: '2026-11-02T12:00:00+08:00'
    a = store.start(count=count, kind='review', assessment='self_review' if quick else None)
    a = store.get('session', a['id'])
    wid = next(i for i in a['candidate_ids'] if i not in a['drawn'])
    store.finish(a['id'], 'pause')
    if count == 4:
        with pytest.raises(ValueError, match='替补'):
            store.card(wid)
    else:
        store.card(wid)
    after = store.get('session', a['id'])
    assert (wid in after['candidate_ids']) == (count == 4)
    assert after['cursor'] == a['cursor'] and after['target'] == count


def test_receipt_history_and_home(tmp_path):
    app = create_app(tmp_path/'history.db')
    s = app.state.store
    s.import_commit(json.dumps([dict(word='road'+chr(97+i), meaning='路', answers=['路']) for i in range(21)]))
    with TestClient(app) as c:
        for w in s.all('word'):
            payload = dict(answer(), answer='路')
            s.associate(w['id'], payload)
        key = payload['request_id']
        assert c.get('/api/association-receipt/'+key).json()['session']['id'] == key
        assert c.get('/api/association-receipt/'+uid()).json()['session'] is None
        s.associate(w['id'], dict(answer(), action='unknown', answer=''))
        url = '/api/history/page?size=20&query=ROAD'
        first = c.get(url).json()
        second = c.get(url+'&page=2').json()
        assert first['groups'] == 21 and first['total'] == 22
        assert {r['id']:r for r in first['rows']+second['rows']} == {r['id']:r for r in s.history()}
        assert c.get(url+'&result=unknown&status=ended').json()['total'] == 1
        home = c.get('/api/bootstrap?home=true').json()
        assert home['light'] and len(home['words']) == len(c.get('/api/library').json()) == 21
    s.db.close()


def test_portable(store, tmp_path):
    from backend import portable
    w = store.all('word')[0]
    item = dict.fromkeys(['pos','name','pattern','why','en','zh'], 'test')
    pack = {w['id']:dict(word=w['word'], depth=1, intro='', tip='', items=[item])}
    other = Store(tmp_path/'copy.db')
    data = store.backup(lessons=pack)
    assert portable.read(store.db) is None
    result = other.restore(data, True)
    assert portable.read(other.db) == pack
    other.restore((other.path.parent/'pre-restore'/result['snapshot']).read_bytes(), True)
    assert portable.read(other.db) is None
    with pytest.raises(ValueError):
        store.backup(lessons={'bad':pack[w['id']]})
    other.db.close()
