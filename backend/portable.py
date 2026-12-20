"""An optional lesson pack travels inside the SQLite snapshot, never in a second write."""
import json

KEY = 'portable_lessons_v1'


def read(db):
    row = db.execute('SELECT value FROM metadata WHERE key=?', (KEY,)).fetchone()
    return json.loads(row[0]) if row else None


def validate(pack, words):
    if not isinstance(pack, dict) or not pack or len(pack) > len(words):
        raise ValueError('详解包为空或数量错误')
    for wid, entry in pack.items():
        if (wid not in words or not isinstance(entry, dict)
                or entry.get('word') != words[wid]['word'].casefold()
                or type(entry.get('depth')) is not int or entry['depth'] not in (1, 2, 3)
                or not all(isinstance(entry.get(k), str) for k in ('intro', 'tip'))
                or not isinstance(entry.get('items'), list) or not entry['items']):
            raise ValueError('详解格式或词条关联无效')
        for item in entry['items']:
            if not isinstance(item, dict) or not all(isinstance(item.get(k), str)
                    for k in ('pos','name','pattern','why','en','zh')):
                raise ValueError('详解场景无效')
    return len(pack)
