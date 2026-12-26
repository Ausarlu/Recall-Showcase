"""Local-only interactive showcase. No external files or accounts required."""
import json
from pathlib import Path
from tempfile import TemporaryDirectory

import uvicorn

from backend.app import create_app
from backend.curriculum import CATALOG_KEY, assignment, canonical, validate_catalog

# Each row is independent of the learner's library. Tiers illustrate the UI.
SAMPLES = """1|key|n.|kiː|钥匙|spare key|Keep a spare key in your bag.|包里放一把备用钥匙。
1|window|n.|ˈwɪndoʊ|窗户|open a window|Could you open the window a little?|能把窗户打开一点吗？
1|borrow|v.|ˈbɑroʊ|借入；借|borrow a pen|May I borrow your blue pen?|能借一下你的蓝笔吗？
1|quiet|adj.|ˈkwaɪət|安静的；安静|quiet street|Our street is quiet after nine.|九点以后我们这条街很安静。
1|ticket|n.|ˈtɪkɪt|票；车票|train ticket|I left my train ticket on the desk.|我把火车票落在书桌上了。
2|delay|v.|dɪˈleɪ|推迟；延迟|delay a decision|We delayed the decision until Friday.|我们把决定推迟到周五再做。
2|repair|v.|rɪˈper|修理；修复|repair a bike|We repaired two bikes this morning.|今天上午我们修了两辆自行车。
2|likely|adj.|ˈlaɪkli|可能的；很可能|be likely to|The last train is likely to be full.|末班车很可能会满座。
2|notice|v.|ˈnoʊtɪs|注意到；察觉|notice a change|Did you notice the new sign by the gate?|你注意到门口的新标牌了吗？
2|avoid|v.|əˈvɔɪd|避免；避开|avoid doing something|I leave early to avoid getting stuck in traffic.|我早出门以免堵车。
3|subtle|adj.|ˈsʌtəl|微妙的；细微的|subtle difference|There is a subtle difference between the two shades.|这两种色调有细微的差别。
3|infer|v.|ɪnˈfɝ|推断；推知|infer from|What can we infer from the blank rows?|从这些空白行中可以推断出什么？
3|coherent|adj.|koʊˈhɪrənt|连贯的；条理清晰的|coherent argument|She turned four notes into a coherent argument.|她把四条笔记整理成了一段条理清晰的论述。
3|ambiguous|adj.|æmˈbɪɡjuəs|模棱两可的；有歧义的|ambiguous wording|The wording on the label is ambiguous.|标签上的措辞有歧义。
3|scrutiny|n.|ˈskruːtəni|仔细审查；审视|under scrutiny|The figures came under scrutiny after the meeting.|会后，这些数字受到了仔细审查。
4|invoice|n.|ˈɪnvɔɪs|发票|issue an invoice|Please issue a separate invoice for shipping.|请为运费单独开一张发票。
4|refund|n.|ˈriːfʌnd|退款|full refund|We offered a full refund for the damaged lamp.|那盏灯损坏了，我们提出全额退款。
4|shipment|n.|ˈʃɪpmənt|一批货物；货物|track a shipment|The first shipment arrived before noon.|第一批货在中午之前送到了。
4|supplier|n.|səˈplaɪɚ|供应商|local supplier|A local supplier makes our boxes.|我们的包装盒由当地一家供应商生产。
4|milestone|n.|ˈmaɪlstoʊn|里程碑；阶段性目标|reach a milestone|The team reached its first milestone on Monday.|团队在周一达成了首个阶段性目标。
5|figure out|phr. v.||弄清楚；想出办法|figure something out|It took ten minutes to figure out the layout bug.|花十分钟才搞明白这个布局问题。
5|by no means|phr.||绝不；一点也不|by no means easy|Building fluency is by no means an overnight process.|练成流利度绝非一朝一夕之功。
5|follow up|phr. v.||跟进；后续联系|follow up with a client|Always follow up after sending a product sample.|寄出样品后务必及时跟进。
5|in the long run|phr.||从长远来看|pay off in the long run|Consistent daily review pays off in the long run.|每天坚持复习从长远来看回报巨大。
5|on the same page|phr.||达成共识；信息对齐|get on the same page|Let us recap so everyone stays on the same page.|咱们复述一下确保大家信息对齐。"""


def build(folder):
    lessons = {}
    app = create_app(Path(folder) / 'demo.sqlite3', lessons)
    store = app.state.store
    cards, tiers = [], {}
    for line in SAMPLES.splitlines():
        tier, word, pos, ipa, meaning, phrase, en, zh = line.split('|')
        tiers[word] = int(tier)
        cards.append(dict(word=word, pos=pos, ipa=f'/{ipa}/' if ipa else '', meaning=meaning,
                          answers=meaning.split('；'), collocations=[phrase],
                          example=en, example_zh=zh, source='Recall Demo',
                          layers=[min(3, int(tier))]))
    store.import_commit(json.dumps(cards))
    words = {w['id']: w for w in store.all('word')}
    if len(words) != len(cards) or len(tiers) != len(cards):
        raise ValueError('Invalid demo library')
    entries = {}
    for wid, w in words.items():
        word = w['word']
        entries[wid] = assignment(word, tiers[word], ['Demo'], 'rule_supported',
                                  'Recall Demo', 'sample-v1')
        if word == 'borrow':
            lessons[wid] = dict(word=word, depth=1, intro='想象笔从同事手里到了你手里。',
                                tip='借进来用 borrow，借出去用 lend。', items=[
                dict(pos='v.', name='向某人借', pattern='borrow something from someone',
                     why='from 后面是把东西借给你的人。', en='I borrowed a ruler from Lee.',
                     zh='我向李借了一把尺子。')])
        elif word == 'figure out':
            lessons[wid] = dict(word=word, depth=2, intro='动脑筋把一团乱麻理顺、想明白或算出答案。',
                                tip='可拆结构：figure it out（代词必须放中间）。', items=[
                dict(pos='phr. v.', name='想出解决办法', pattern='figure out how to + 动词',
                     why='比 solve 更自然口语，日常与职场高频。', en='We need to figure out how to simplify onboarding.',
                     zh='我们需要想办法简化新手引导流程。')])
    catalog = validate_catalog(dict(schema=1, entries=entries, batches={}), words)
    with store.tx():
        store.db.execute('INSERT INTO metadata VALUES (?, ?)', (CATALOG_KEY, canonical(catalog)))
    return app


if __name__ == '__main__':
    if not (Path(__file__).parent / 'frontend/dist/index.html').is_file():
        raise SystemExit('Build the frontend first. See README.md.')
    with TemporaryDirectory(prefix='recall-demo-') as folder:
        application = build(folder)
        try:
            uvicorn.run(application, host='127.0.0.1', port=8893, access_log=False)
        finally:
            application.state.store.db.close()
