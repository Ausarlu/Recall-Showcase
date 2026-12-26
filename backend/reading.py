"""Read-only English text / subtitle analyzer for the V1 Reading Catcher (08 阅读捕词).

Matches pasted articles, X posts, emails, or SRT/VTT subtitles against the user's
real V1 vocabulary & P-track phrases, classifying tokens into:
- phrase: matched a P-track (tier=5) phrase or expression
- learning: in V1 library and not yet A-level 4 (untested / learning / unstable / basic)
- stable: already A-level 4 or common function word
- unknown: not in V1 library (candidate new word to capture)
"""
from __future__ import annotations

import re
from typing import Any

STOPWORDS = {
    'a', 'an', 'the', 'and', 'or', 'but', 'if', 'then', 'else', 'when', 'while',
    'at', 'by', 'for', 'from', 'in', 'into', 'of', 'off', 'on', 'onto', 'out',
    'over', 'to', 'up', 'with', 'as', 'is', 'am', 'are', 'was', 'were', 'be',
    'been', 'being', 'have', 'has', 'had', 'do', 'does', 'did', 'will', 'would',
    'shall', 'should', 'can', 'could', 'may', 'might', 'must', 'i', 'me', 'my',
    'mine', 'myself', 'you', 'your', 'yours', 'yourself', 'he', 'him', 'his',
    'himself', 'she', 'her', 'hers', 'herself', 'it', 'its', 'itself', 'we',
    'us', 'our', 'ours', 'ourselves', 'they', 'them', 'their', 'theirs',
    'themselves', 'this', 'that', 'these', 'those', 'there', 'here', 'not',
    'no', 'yes', 'so', 'too', 'very', 'just', 'now', 'than', 'who', 'whom',
    'whose', 'which', 'what', 'where', 'why', 'how', 'all', 'any', 'both',
    'each', 'few', 'more', 'most', 'other', 'some', 'such', 'only', 'own',
    'same', 'about', 'after', 'before', 'between', 'through', 'during', 'above',
    'below', 'under', 'again', 'further', 'once', 'also', 'well', 'even',
    "don't", "doesn't", "didn't", "won't", "wouldn't", "can't", "couldn't",
    "shouldn't", "isn't", "aren't", "wasn't", "weren't", "haven't", "hasn't",
    "hadn't", "i'm", "i've", "i'll", "i'd", "you're", "you've", "you'll",
    "you'd", "he's", "she's", "it's", "we're", "we've", "we'll", "they're",
    "they've", "they'll", "that's", "there's", "what's", "let's",
}

IRREGULAR_LEMMAS = {
    'went': 'go', 'gone': 'go', 'came': 'come', 'took': 'take', 'taken': 'take',
    'made': 'make', 'gave': 'give', 'given': 'give', 'got': 'get', 'gotten': 'get',
    'found': 'find', 'thought': 'think', 'told': 'tell', 'became': 'become',
    'left': 'leave', 'felt': 'feel', 'brought': 'bring', 'began': 'begin',
    'begun': 'begin', 'kept': 'keep', 'held': 'hold', 'wrote': 'write',
    'written': 'write', 'stood': 'stand', 'heard': 'hear', 'meant': 'mean',
    'met': 'meet', 'ran': 'run', 'paid': 'pay', 'sat': 'sit', 'spoke': 'speak',
    'spoken': 'speak', 'led': 'lead', 'grew': 'grow', 'grown': 'grow',
    'lost': 'lose', 'fell': 'fall', 'fallen': 'fall', 'sent': 'send',
    'built': 'build', 'understood': 'understand', 'drew': 'draw', 'drawn': 'draw',
    'broke': 'break', 'broken': 'break', 'spent': 'spend', 'rose': 'rise',
    'risen': 'rise', 'drove': 'drive', 'driven': 'drive', 'bought': 'buy',
    'wore': 'wear', 'worn': 'wear', 'chose': 'choose', 'chosen': 'choose',
    'sold': 'sell', 'caught': 'catch', 'taught': 'teach', 'fought': 'fight',
    'sought': 'seek', 'stuck': 'stick', 'struck': 'strike', 'shook': 'shake',
    'shaken': 'shake', 'threw': 'throw', 'thrown': 'throw', 'knew': 'know',
    'known': 'know', 'saw': 'see', 'seen': 'see', 'shown': 'show', 'proven': 'prove',
    'better': 'good', 'best': 'good', 'worse': 'bad', 'worst': 'bad',
    'children': 'child', 'men': 'man', 'women': 'woman', 'people': 'person',
    'feet': 'foot', 'teeth': 'tooth', 'mice': 'mouse', 'criteria': 'criterion',
    'phenomena': 'phenomenon', 'analyses': 'analysis', 'crises': 'crisis',
}

_SRT_TIME_RE = re.compile(r'^\s*\d{1,2}:\d{2}:\d{2}[,.]\d{3}\s*-->\s*\d{1,2}:\d{2}:\d{2}[,.]\d{3}.*$')
_VTT_TIME_RE = re.compile(r'^\s*\d{2}:\d{2}\.\d{3}\s*-->\s*\d{2}:\d{2}\.\d{3}.*$')
_TAG_RE = re.compile(r'<[^>]+>')
_TOKEN_RE = re.compile(r"https?://\S+|@\w+|#\w+|[A-Za-z]+(?:[-'’][A-Za-z]+)*|[^A-Za-z]+")
_SENT_SPLIT_RE = re.compile(r'(?<=[.!?。！？])\s+(?=[A-Z"\'“‘(\[])')


def clean_input_text(raw: str) -> str:
    text = (raw or '').replace('\r\n', '\n').replace('\r', '\n').strip()
    if not text:
        return ''
    if len(text) > 20000:
        text = text[:20000]
    lines = text.split('\n')
    is_subtitle = any(_SRT_TIME_RE.match(l) or _VTT_TIME_RE.match(l) or l.strip().upper() == 'WEBVTT' for l in lines[:25])
    if not is_subtitle:
        return re.sub(r'\n{3,}', '\n\n', text)
    cleaned_lines = []
    for line in lines:
        s = line.strip()
        if not s or s.upper().startswith('WEBVTT') or s.isdigit():
            continue
        if _SRT_TIME_RE.match(s) or _VTT_TIME_RE.match(s):
            continue
        s = _TAG_RE.sub('', s).strip()
        if s:
            cleaned_lines.append(s)
    return ' '.join(cleaned_lines)


def split_sentences(text: str) -> list[str]:
    sentences: list[str] = []
    for para in re.split(r'\n+', text):
        p = para.strip()
        if not p:
            continue
        parts = _SENT_SPLIT_RE.split(p)
        for part in parts:
            s = part.strip()
            if s:
                sentences.append(s)
    return sentences[:120]


def candidate_lemmas(token_lower: str) -> list[str]:
    cands = [token_lower]
    if token_lower in IRREGULAR_LEMMAS:
        cands.append(IRREGULAR_LEMMAS[token_lower])
    if token_lower.endswith("'s") or token_lower.endswith("’s"):
        cands.append(token_lower[:-2])
    if len(token_lower) > 4 and token_lower.endswith('ies'):
        cands.append(token_lower[:-3] + 'y')
    if len(token_lower) > 4 and token_lower.endswith('ied'):
        cands.append(token_lower[:-3] + 'y')
    if len(token_lower) > 3 and token_lower.endswith('es'):
        cands.append(token_lower[:-2])
        cands.append(token_lower[:-1])
    if len(token_lower) > 3 and token_lower.endswith('s') and not token_lower.endswith('ss'):
        cands.append(token_lower[:-1])
    if len(token_lower) > 4 and token_lower.endswith('ed'):
        base = token_lower[:-2]
        cands.append(base)
        cands.append(base + 'e')
        if len(base) >= 3 and base[-1] == base[-2]:
            cands.append(base[:-1])
    if len(token_lower) > 5 and token_lower.endswith('ing'):
        base = token_lower[:-3]
        cands.append(base)
        cands.append(base + 'e')
        if len(base) >= 3 and base[-1] == base[-2]:
            cands.append(base[:-1])
    if len(token_lower) > 4 and token_lower.endswith('er'):
        cands.append(token_lower[:-2])
        cands.append(token_lower[:-1])
    if len(token_lower) > 5 and token_lower.endswith('est'):
        cands.append(token_lower[:-3])
        cands.append(token_lower[:-2])
    return list(dict.fromkeys(c for c in cands if c))


def analyze_text(raw_text: str, words_map: dict[str, dict], entries: dict[str, dict],
                 states: dict[str, dict], allowed_ids: set[str]) -> dict[str, Any]:
    cleaned = clean_input_text(raw_text)
    if not cleaned:
        raise ValueError('请先粘贴一段英文文章、帖子或字幕')

    # Build lookup tables
    single_lookup: dict[str, str] = {}
    phrase_lookup: dict[tuple[str, ...], str] = {}
    max_phrase_len = 1

    for wid, w in words_map.items():
        sp = (w.get('word') or '').strip().replace('’', "'").casefold()
        if not sp:
            continue
        entry = entries.get(wid) or {}
        if ' ' in sp:
            parts = tuple(sp.split())
            phrase_lookup[parts] = wid
            if len(parts) > max_phrase_len:
                max_phrase_len = len(parts)
        else:
            single_lookup.setdefault(sp, wid)
        for vf in entry.get('variant_forms', []):
            v = vf.strip().replace('’', "'").casefold()
            if v and ' ' not in v:
                single_lookup.setdefault(v, wid)

    sentences_raw = split_sentences(cleaned)
    sentences_out = []
    seen_learning: dict[str, dict] = {}
    seen_phrases: dict[str, dict] = {}
    seen_unknown: dict[str, dict] = {}
    total_words = 0

    for sent in sentences_raw:
        raw_tokens = _TOKEN_RE.findall(sent)
        # Identify word-like token indices for multi-word phrase scanning
        word_positions = []
        for idx, tok in enumerate(raw_tokens):
            if tok and tok[0].isalpha() and not tok.startswith(('http://', 'https://')):
                word_positions.append((idx, tok.replace('’', "'").casefold()))

        tokens_out = []
        i = 0
        while i < len(raw_tokens):
            tok = raw_tokens[i]
            # Skip non-word punctuation/spaces/URLs/@handles/#tags
            if not (tok and tok[0].isalpha() and not tok.startswith(('http://', 'https://'))):
                tokens_out.append({'text': tok, 'kind': 'plain'})
                i += 1
                continue

            # Try longest P-track / multi-word phrase match starting at i
            matched_phrase = None
            if max_phrase_len > 1:
                # Collect up to max_phrase_len consecutive word tokens separated only by single spaces
                span_words = [tok.replace('’', "'").casefold()]
                span_end = i
                cursor = i
                while len(span_words) < max_phrase_len and cursor + 2 < len(raw_tokens):
                    sep = raw_tokens[cursor + 1]
                    nxt = raw_tokens[cursor + 2]
                    if sep.strip() == '' and nxt and nxt[0].isalpha():
                        span_words.append(nxt.replace('’', "'").casefold())
                        cursor += 2
                        span_end = cursor
                    else:
                        break
                for length in range(len(span_words), 1, -1):
                    sub = span_words[:length]
                    # Also try lemmatizing the first verb in a phrasal verb (e.g. figured out -> figure out)
                    first_cands = candidate_lemmas(sub[0])
                    found_wid = None
                    for fc in first_cands:
                        cand_tuple = (fc, *sub[1:])
                        if cand_tuple in phrase_lookup:
                            found_wid = phrase_lookup[cand_tuple]
                            break
                    if found_wid:
                        end_idx = i + (length - 1) * 2
                        matched_phrase = (end_idx, found_wid)
                        break

            if matched_phrase:
                end_idx, wid = matched_phrase
                surface = ''.join(raw_tokens[i:end_idx + 1])
                w = words_map[wid]
                st = states.get(wid + ':A', {})
                lvl = st.get('level') or 0
                is_p = (entries.get(wid) or {}).get('tier') == 5
                kind = 'phrase' if is_p else ('stable' if lvl == 4 else 'learning')
                total_words += len(surface.split())
                tokens_out.append({
                    'text': surface,
                    'kind': kind,
                    'word_id': wid,
                    'lemma': w['word'],
                    'meaning': w.get('meaning') or '',
                    'ipa': w.get('ipa') or '',
                    'level': lvl,
                    'can_card': wid in allowed_ids,
                })
                if is_p and wid not in seen_phrases:
                    seen_phrases[wid] = {
                        'word_id': wid, 'word': w['word'], 'meaning': w.get('meaning') or '',
                        'level': lvl, 'can_card': wid in allowed_ids, 'sentence': sent,
                    }
                elif not is_p and lvl < 4 and wid not in seen_learning:
                    seen_learning[wid] = {
                        'word_id': wid, 'word': w['word'], 'meaning': w.get('meaning') or '',
                        'ipa': w.get('ipa') or '', 'level': lvl, 'can_card': wid in allowed_ids, 'sentence': sent,
                    }
                i = end_idx + 1
                continue

            # Single word match
            total_words += 1
            lower = tok.replace('’', "'").casefold()
            if lower in STOPWORDS or len(lower) <= 1:
                tokens_out.append({'text': tok, 'kind': 'plain'})
                i += 1
                continue

            wid = None
            for cand in candidate_lemmas(lower):
                if cand in single_lookup:
                    wid = single_lookup[cand]
                    break

            if wid:
                w = words_map[wid]
                st = states.get(wid + ':A', {})
                lvl = st.get('level') or 0
                if lvl == 4:
                    tokens_out.append({
                        'text': tok,
                        'kind': 'stable',
                        'word_id': wid,
                        'lemma': w['word'],
                        'can_card': wid in allowed_ids,
                    })
                else:
                    tokens_out.append({
                        'text': tok,
                        'kind': 'learning',
                        'word_id': wid,
                        'lemma': w['word'],
                        'meaning': w.get('meaning') or '',
                        'ipa': w.get('ipa') or '',
                        'level': lvl,
                        'can_card': wid in allowed_ids,
                    })
                    if wid not in seen_learning:
                        seen_learning[wid] = {
                            'word_id': wid, 'word': w['word'], 'meaning': w.get('meaning') or '',
                            'ipa': w.get('ipa') or '', 'level': lvl, 'can_card': wid in allowed_ids, 'sentence': sent,
                        }
            else:
                tokens_out.append({
                    'text': tok,
                    'kind': 'unknown',
                    'lemma': lower,
                })
                if lower not in seen_unknown:
                    seen_unknown[lower] = {'word': tok, 'lemma': lower, 'sentence': sent}
            i += 1

        sentences_out.append({'text': sent, 'tokens': tokens_out})

    return {
        'stats': {
            'sentences': len(sentences_out),
            'total_words': total_words,
            'learning_count': len(seen_learning),
            'phrase_count': len(seen_phrases),
            'unknown_count': len(seen_unknown),
        },
        'sentences': sentences_out,
        'learning_words': list(seen_learning.values()),
        'phrases': list(seen_phrases.values()),
        'unknown_words': list(seen_unknown.values()),
    }
