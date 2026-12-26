"""Personal, versioned meaning supplements; never rewrite the imported word."""
import unicodedata
from .rules import normalize_answer

POSITIONS = {'', 'n.', 'v.', 'adj.', 'adv.', 'phr. v.', 'phr.', 'pron.', 'prep.', 'conj.', 'det.', 'interj.', '其他'}


def clean_text(value, limit):
    if (not isinstance(value, str) or not value.strip() or len(value) > limit
            or any(unicodedata.category(c).startswith('C') for c in value)
            or any(s in value.casefold() for s in ['http://', 'https://', 'www.', '<', '>'])):
        raise ValueError('请填写简短的释义或答案表达，不能粘贴网址、控制字符或整页内容')
    return value.strip()


def validate_meanings(value):
    if not isinstance(value, list) or len(value) > 50:
        raise ValueError('个人义项须为列表，最多50项')
    result = []
    for item in value:
        if not isinstance(item, dict) or set(item) != {'pos', 'meaning', 'answers', 'enabled'}:
            raise ValueError('个人义项字段不完整')
        if not isinstance(item['pos'], str) or item['pos'] not in POSITIONS or type(item['enabled']) is not bool:
            raise ValueError('请选择有效词性和批改开关')
        answers = item['answers']
        if not isinstance(answers, list) or not 1 <= len(answers) <= 30:
            raise ValueError('每个义项需要1至30个可接受表达')
        answers = list(dict.fromkeys(clean_text(a, 100) for a in answers))
        if any(not normalize_answer(a) for a in answers):
            raise ValueError('可接受表达不能只有标点或空格')
        result.append({'pos': item['pos'], 'meaning': clean_text(item['meaning'], 200),
                       'answers': answers, 'enabled': item['enabled']})
    return result


def with_meanings(word, entries):
    if not entries:
        return dict(word)
    return {**word, 'original_meaning': word['meaning'], 'personal_meanings': entries,
            'meaning': word['meaning'] + '\n' + '\n'.join(
                f"个人补充 {e['pos']} {e['meaning']}" for e in entries),
            'answers': list(dict.fromkeys(word.get('answers', []) + [
                a for e in entries if e['enabled'] for a in e['answers']]))}
