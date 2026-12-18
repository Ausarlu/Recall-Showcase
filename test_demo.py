from fastapi.testclient import TestClient
from demo import build


def test_showcase(tmp_path, monkeypatch):
    forbidden = tmp_path / 'unrelated.db'
    monkeypatch.setenv('VOCAB_DB', str(forbidden))
    app = build(tmp_path)
    store = app.state.store
    with TestClient(app) as client:
        boot = client.get('/api/bootstrap?compact=true').json()
        assert len(boot['words']) == 20 and not boot['sessions']
        assert [r['total'] for r in client.get('/api/dashboard').json()['tiers']] == [5] * 4
        words = {w['id']: w for w in store.all('word')}
        wid = next(k for k, w in words.items() if w['word'] == 'borrow')
        url = '/api/words/' + wid + '/lesson'
        assert client.get(url).status_code != 200
        s = client.post('/api/sessions', json={'count': 10, 'filters': {'course_tiers': [1, 2]}}).json()
        for _ in range(10):
            qid = s['cursor']
            q = store.get('question', qid)
            text = words[q['word_id']]['answers'][0]
            path = '/api/questions/' + qid
            assert client.put(path + '/draft', json={'draft': text}).status_code == 200
            s = client.post(path + '/submit', json={'action': 'submit'}).json()
        result = client.post('/api/sessions/' + s['id'] + '/action', json={'action': 'grade'}).json()
        assert result['status'] == 'ended'
        assert len(store.effective_questions()) == 10
        assert all(q['effective'] == 'correct' for q in store.effective_questions())
        assert client.get(url).json()['word'] == 'borrow'
        assert not forbidden.exists()
    store.db.close()
