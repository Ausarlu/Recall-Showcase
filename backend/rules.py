"""Deterministic V1 rules. Dates belong to the original event, never replay time."""
from dataclasses import asdict, dataclass
from datetime import date, datetime, timedelta
import re
import unicodedata

RULE_VERSION = 2
INITIAL_VERSION = 1
ANSWER_VERSION = 3
LEVELS = {None: '未测', 1: '未掌握', 2: '不稳定', 3: '基本掌握', 4: '稳定掌握'}
DEFAULT_INTERVALS = [1, 3, 7, 14]
VALID_RESULTS = {'correct', 'wrong', 'unknown'}


@dataclass
class State:
    level: int | None = None
    review: bool = False
    wrong_day: str | None = None
    last_day: str | None = None
    promoted_day: str | None = None
    demoted_day: str | None = None
    auto_due: str | None = None
    manual_due: str | None = None
    stable_interval: int | None = None
    initial_correct_days: int | None = None
    relearn_on: str | None = None

    def json(self):
        value = {**asdict(self), 'name': LEVELS[self.level], 'due': self.manual_due or self.auto_due}
        # Old backups compare projections exactly; no new key on legacy states.
        if self.stable_interval is None:
            value.pop('stable_interval')
        if self.initial_correct_days is None:
            value.pop('initial_correct_days')
        if self.relearn_on is None:
            value.pop('relearn_on')
        return value


def normalize_answer(value):
    value = unicodedata.normalize('NFKC', str(value)).strip().casefold()
    return re.sub(r'[\s，。；、！？,.!?;]+', '', value)


def _matches_spaced_answers(part, accepted, max_length):
    # Only split at whitespace boundaries. Each span must be a full answer,
    # including accepted expressions that themselves contain spaces.
    tokens = [normalize_answer(token) for token in part.split()]
    if not tokens or not all(tokens):
        return False
    reachable = {0}
    for start in range(len(tokens)):
        if start not in reachable:
            continue
        phrase = ''
        for end in range(start, len(tokens)):
            phrase += tokens[end]
            if len(phrase) > max_length:
                break
            if phrase in accepted:
                reachable.add(end + 1)
    return len(tokens) in reachable


def score_a(answer, acceptable, answer_version=1):
    accepted = {normalize_answer(a) for a in acceptable} - {''}
    if answer_version in {2, 3}:
        parts = re.split(r'[，,；;、\n\r]+', unicodedata.normalize('NFKC', str(answer)))
        parts = [part for part in parts if part.strip()]
        max_length = max(map(len, accepted), default=0)
        return 'correct' if parts and all(
            normalize_answer(part) in accepted
            or (answer_version == 3 and _matches_spaced_answers(part, accepted, max_length))
            for part in parts
        ) else 'pending'
    return 'correct' if normalize_answer(answer) in accepted else 'pending'


def apply(state: State, event: dict, dimension: str):
    """Mutates state; invalid/practice evidence is an exact no-op."""
    if event.get('type') == 'stable_mark':
        if dimension == 'A':
            day = event['at'][:10]
            due = (date.fromisoformat(day) + timedelta(days=14)).isoformat()
            manual_due = state.manual_due
            state.__dict__.update(asdict(State(level=4, last_day=day, promoted_day=day,
                                                auto_due=due, manual_due=manual_due, stable_interval=14)))
        return state
    if event.get('type') == 'manual':
        if event.get('origin') == 'relearn' and dimension == 'A':
            state.__dict__.update(asdict(State(auto_due=event['due'], relearn_on=event['due'])))
            return state
        state.manual_due = event.get('due')
        return state
    result = event.get('result')
    if result not in VALID_RESULTS or event.get('kind') == 'practice' or event.get('audio_failed'):
        return state
    state.relearn_on = None
    if dimension == 'A' and event.get('rule_version', 1) == 2 and event.get('initial_version') == 1:
        return apply_initial(state, event)
    if dimension == 'A' and event.get('rule_version', 1) == 2:
        return apply_v2(state, event)
    day = event['day']
    date.fromisoformat(day)
    previous = State(**asdict(state))
    good = result == 'correct'
    certain = dimension == 'B' or event.get('confidence') == 'certain'
    due = state.manual_due or state.auto_due
    eligible = (event.get('kind') == 'review' and due is not None and day >= due
                and state.last_day is not None and day > state.last_day)
    intervals = event.get('intervals', DEFAULT_INTERVALS)
    if state.level is None:
        state.level = 2 if good else 1
        if good:
            state.promoted_day = day
        else:
            state.demoted_day = day
    elif good:
        if certain:
            state.review = False
            state.wrong_day = None
            if eligible and state.level < 4 and state.promoted_day != day:
                state.level += 1
                state.promoted_day = day
        else:
            state.wrong_day = None  # correct interrupts consecutive errors; does not clear review
            if state.level >= 3:
                state.review = True
    else:
        if state.level == 4:
            if state.wrong_day and day > state.wrong_day and state.demoted_day != day:
                state.level = 3
                state.review = False
                state.wrong_day = None
                state.demoted_day = day
            else:
                state.review = True
                state.wrong_day = state.wrong_day or day
        elif state.demoted_day != day:
            state.level = max(1, state.level - 1)
            state.review = False
            state.wrong_day = None
            state.demoted_day = day
    interval = 1 if state.review else intervals[state.level - 1]
    proposed = (date.fromisoformat(day) + timedelta(days=interval)).isoformat()
    if previous.last_day == day:
        # A same-day correct answer cannot postpone an existing schedule.
        may_shorten = not good or (state.review and not previous.review)
        state.auto_due = min(previous.auto_due, proposed) if may_shorten and previous.auto_due else previous.auto_due
        if previous.manual_due:
            state.auto_due = min(state.auto_due, previous.manual_due) if state.auto_due else previous.manual_due
    else:
        state.auto_due = proposed
    state.manual_due = None  # next ordinary effective grading consumes the current override
    state.last_day = day
    return state


def apply_v2(state: State, event: dict):
    """A-only rules; immutable event version keeps historical replay unchanged."""
    day = event['day']
    date.fromisoformat(day)
    previous = State(**asdict(state))
    good = event['result'] == 'correct'
    due = state.manual_due or state.auto_due
    eligible = (event.get('kind') == 'review' and due is not None and day >= due
                and state.last_day is not None and day > state.last_day)
    if state.level is None:
        state.level = 2 if good else 1
        if good:
            state.promoted_day = day
        else:
            state.demoted_day = day
    elif good:
        if eligible:
            if state.level < 4 and state.promoted_day != day:
                state.level += 1
                state.promoted_day = day
                if state.level == 4:
                    state.stable_interval = 14
            elif state.level == 4:
                state.stable_interval = (state.stable_interval or 14) + 1
    elif state.level == 4:
        state.level = 1
        state.demoted_day = day
    elif state.demoted_day != day:
        state.level = max(1, state.level - 1)
        state.demoted_day = day
    state.review = False
    state.wrong_day = None
    if state.level < 4:
        state.stable_interval = None
    interval = ((state.stable_interval or 14) if state.level == 4
                else event.get('intervals', DEFAULT_INTERVALS)[state.level - 1])
    proposed = (date.fromisoformat(day) + timedelta(days=interval)).isoformat()
    if previous.last_day == day:
        # Preserve same-day anti-cramming and manual-plan protection.
        state.auto_due = min(previous.auto_due, proposed) if not good and previous.auto_due else previous.auto_due
        if previous.manual_due:
            state.auto_due = min(state.auto_due, previous.manual_due) if state.auto_due else previous.manual_due
    else:
        state.auto_due = proposed
    state.manual_due = None
    state.last_day = day
    return state


def apply_initial(state: State, event: dict):
    """Three correct learning days for newly measured A words, with durable replay.

    Existing measured words never enter this phase. Missed days preserve the
    count; an effective error resets it, and same-day practice cannot rebuild it.
    """
    if state.initial_correct_days is None:
        if state.level is not None:
            return apply_v2(state, event)
        state.initial_correct_days = 0
    if state.initial_correct_days >= 3:
        return apply_v2(state, event)
    day = event['day']
    date.fromisoformat(day)
    previous = State(**asdict(state))
    good = event['result'] == 'correct'
    due = state.manual_due or state.auto_due
    eligible = (state.last_day is None or (
        event.get('kind') == 'review' and due is not None and day >= due and day > state.last_day))
    if good:
        if not eligible:
            return state
        state.initial_correct_days += 1
        if state.level != 2:
            state.promoted_day = day
        state.level = 2
    else:
        state.initial_correct_days = 0
        state.level = 1
        state.demoted_day = day
    state.review = False
    state.wrong_day = None
    state.stable_interval = None
    interval = 3 if state.initial_correct_days == 3 else 1
    proposed = (date.fromisoformat(day) + timedelta(days=interval)).isoformat()
    if previous.last_day == day:
        state.auto_due = min(previous.auto_due, proposed) if previous.auto_due else proposed
        if previous.manual_due:
            state.auto_due = min(state.auto_due, previous.manual_due)
    else:
        state.auto_due = proposed
    state.manual_due = None
    state.last_day = day
    return state


def replay(events, dimension, preserve_manual=None):
    state = State()
    for event in sorted(events, key=lambda e: (datetime.fromisoformat(e['at']), e.get('event_order', e.get('sequence', 0)), e.get('id', ''))):
        apply(state, event, dimension)
    if preserve_manual is not None:
        state.manual_due = preserve_manual
    return state


def next_layer(current, result, confidence, rule_version=1):
    if result in {'wrong', 'unknown'}:
        return max(1, current - 1)
    if result == 'correct' and (rule_version == 2 or confidence == 'certain'):
        return min(3, current + 1)
    return current
