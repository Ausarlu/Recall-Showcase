"""Explicit self-assessment metadata. No generated translation is answer evidence."""
ASSESSMENT = 'self_review'
ANSWER_VERSION = 4  # Protocol guard: older apps must reject self-review backups.


def validate_sessions(objects):
    sessions = objects.get('session', {})
    for session in sessions.values():
        if 'assessment' in session:
            if (session['assessment'] != ASSESSMENT or session.get('dimension') != 'A'
                    or session.get('kind') != 'review' or session.get('mode') != 'batch'
                    or session.get('answer_version') != ANSWER_VERSION):
                raise ValueError('快速复习会话类型无效')
    for q in objects.get('question', {}).values():
        assessment = q.get('assessment')
        session = sessions.get(q.get('session_id'), {})
        if assessment != session.get('assessment'):
            raise ValueError('快速复习题目与会话来源不一致')
        if assessment is not None:
            if (assessment != ASSESSMENT or q.get('dimension') != 'A'
                    or q.get('kind') not in {'review', 'practice'} or q.get('answer_version') != ANSWER_VERSION
                    or any(q.get(key) for key in ('draft', 'confidence', 'selection'))):
                raise ValueError('快速复习不能包含输入答案或其他维度证据')
            choice = q.get('self_choice')
            if choice not in {None, 'know', 'unknown'}:
                raise ValueError('快速复习选择无效')
            expected = {'know': 'correct', 'unknown': 'unknown', None: 'unanswered'}[choice]
            if (q.get('result') != expected or (choice is not None and q.get('status') != 'submitted')
                    or (q.get('status') == 'submitted' and choice is None)):
                raise ValueError('快速复习选择与原始结果不一致')
        elif 'self_choice' in q:
            raise ValueError('普通题目不能伪装快速复习选择')

    for change in objects.get('correction', {}).values():
        q = objects.get('question', {}).get(change.get('question_id'), {})
        if q.get('assessment') == ASSESSMENT and (not q.get('self_choice') or change.get('result') not in {'correct', 'unknown'}):
            raise ValueError('快速复习纠正不能制造未作答记录或输入评分')
