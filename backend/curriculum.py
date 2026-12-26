"""Optional course catalog in v1 metadata. Learning continues to use word IDs."""
import hashlib
import json
import re
import unicodedata
from collections import Counter

CATALOG_KEY = 'curriculum_catalog_v1'
# Canonical spelling for vocabulary, expressions and Latin-script proper names.
# Space, hyphen and apostrophe preserve boundaries; a period can follow a name token.
LATIN_LETTERS = r"[a-z\u00c0-\u00d6\u00d8-\u00f6\u00f8-\u024f]"
NAME_TOKEN = rf"{LATIN_LETTERS}+(?:[-']{LATIN_LETTERS}+)*\.?"
HEADWORD = re.compile(rf"(?=.{{1,100}}\Z){NAME_TOKEN}(?:(?: | & ){NAME_TOKEN}){{0,7}}")
BATCH_ID = re.compile(r'[a-z0-9][a-z0-9-]{2,47}')
SHA = re.compile(r'[0-9a-f]{64}')
ALIAS_ANCHORS = {'advisor': 'adviser', 'more': 'much', 'less': 'little',
                 'least': 'little', 'further': 'far'}
REVIEWED = 'reference_checked_model_reviewed'


def canonical(value):
    return json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(',', ':'))


def checksum(value):
    return hashlib.sha256(canonical(value).encode()).hexdigest()


def headword(value):
    value = unicodedata.normalize('NFKC', value).replace('’', "'")
    return ' '.join(value.casefold().split())


def spelling_key(value):
    return re.sub(r"[\s_\-'’‐‑–]", '', headword(value))


def lemma_id(lemma):
    return 'lemma:en:' + headword(lemma)


def validate_catalog(catalog, words):
    if type(catalog.get('schema')) is not int or catalog['schema'] != 1:
        raise ValueError('课程映射版本不兼容')
    entries, batches = catalog['entries'], catalog['batches']
    if not isinstance(entries, dict) or not isinstance(batches, dict):
        raise ValueError('课程映射结构无效')
    for wid, row in entries.items():
        if (not isinstance(row, dict) or wid not in words or not HEADWORD.fullmatch(row['word'])
                or not HEADWORD.fullmatch(row['lemma'])
                or row['lemma_id'] != lemma_id(row['lemma'])
                or type(row['tier']) is not int or row['tier'] not in range(1, 6)
                or row['status'] not in {REVIEWED, 'rule_supported', 'pending_review'}
                or not isinstance(row['source'], str) or not row['source'].strip()
                or not isinstance(row['version'], str) or not row['version'].strip()
                or not isinstance(row['tags'], list) or not row['tags']
                or not all(isinstance(t, str) and t.strip() for t in row['tags'])
                or len(set(row['tags'])) != len(row['tags'])
                or row['relation'] not in {'primary', 'spelling_variant', 'comparison'}):
            raise ValueError('课程映射字段或词条关联无效')
        forms = row.get('variant_forms', [])
        if (not isinstance(forms, list) or not all(isinstance(f, str) and HEADWORD.fullmatch(f)
                and f != row['word'] for f in forms) or len(set(forms)) != len(forms)):
            raise ValueError('课程词形变体无效')
    primaries = {}
    for row in entries.values():
        if row['relation'] == 'primary':
            if row['lemma_id'] in primaries or row['word'] != row['lemma']:
                raise ValueError('课程词元主条重复或不一致')
            primaries[row['lemma_id']] = row
    for row in entries.values():
        primary = primaries.get(row['lemma_id'])
        if (primary is None or row['tier'] != primary['tier']
                or (row['relation'] != 'primary' and (ALIAS_ANCHORS.get(row['word']) != row['lemma']
                    or row['relation'] != ('spelling_variant' if row['word'] == 'advisor' else 'comparison')))):
            raise ValueError('词元主条或别名关联无效')
    assigned_batch_ids = set()
    for name, receipt in batches.items():
        ids = receipt['word_ids']
        if (not BATCH_ID.fullmatch(name) or not SHA.fullmatch(receipt['package_sha256'])
                or not SHA.fullmatch(receipt['before_zip_sha256']) or not isinstance(ids, dict) or not 1 <= len(ids) <= 200
                or len(set(ids.values())) != len(ids) or assigned_batch_ids & set(ids.values())
                or any(wid not in entries or entries[wid]['lemma'] != lemma
                       or entries[wid]['relation'] != 'primary' or entries[wid]['version'] != name
                       for lemma, wid in ids.items())):
            raise ValueError('课程批次收据或词条身份无效')
        assigned_batch_ids.update(ids.values())
    return catalog


def read_catalog(conn, words=None):
    row = conn.execute('SELECT value FROM metadata WHERE key=?', (CATALOG_KEY,)).fetchone()
    if row is None:
        return {'schema': 1, 'entries': {}, 'batches': {}}
    if words is None:
        words = {wid: json.loads(body) for wid, body in conn.execute(
            "SELECT id,body FROM objects WHERE kind='word'")}
    value = json.loads(row[0])
    if not isinstance(value, dict):
        raise ValueError('课程映射结构无效')
    return validate_catalog(value, words)


def assignment(word, tier, tags, status, source, version, lemma=None, relation='primary'):
    word = headword(word)
    lemma = lemma or word
    return dict(word=word, lemma=lemma, lemma_id=lemma_id(lemma), tier=tier, tags=tags,
                status=status, source=source, version=version, relation=relation)


def summary(catalog):
    primary = [a for a in catalog['entries'].values() if a['relation'] == 'primary']
    return {'mapped_cards': len(catalog['entries']), 'lemma_count': len(primary),
            'tiers': dict(Counter(str(a['tier']) for a in primary)),
            'review_status': dict(Counter(a['status'] for a in primary))}
