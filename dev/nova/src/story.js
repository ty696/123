/* NOVA M1 · 受控叙事章节「潮声未归档」（支持 stay 分支，便于 100 轮连续对话测试） */
export const M1_CHAPTER = {
  id: 'ch02-unfiled-tide',
  title: '潮声未归档',
  start: 'm0',
  nodes: {
    m0: {
      order: 0, place: '档案室门槛', time: 'T6',
      lexicon: ['门环', '蓝火'],
      lines: [
        '门环只响了一声，我就知道你来了。先确认一件事，鞋底的海水在门槛外擦净。',
        '……今晚风大。进来可以，未归档的册子，一页都不许碰。'
      ],
      stayLines: [
        '……门槛外风大，先进来。登记簿还是那一页，字要你自己写。',
        '先确认一件事。你今晚是来看航图，还是来看那枚黄铜单镜片？'
      ],
      options: [
        { id: 'm0a', label: '按规矩登记并表明来意', keywords: ['登记', '来意', '规矩', '查航图'], next: 'm1',
          effects: { fact: { subject: '玩家', predicate: '来意', value: '依规登记查航图' }, trust: 6, guard: -5 } },
        { id: 'm0b', label: '再问一次黄铜单镜片', keywords: ['镜片', '黄铜'], next: 'm0',
          effects: { trust: 2 } }
      ],
      fallback: '先确认一件事。门槛外擦净鞋底，再来谈你要查什么。'
    },
    m1: {
      order: 1, place: '第七档案室灯下', time: 'T7',
      lexicon: ['字迹', '副册'],
      lines: [
        '你的字迹比上次稳。记下了，副册可以给你看一页，正册不动。',
        '……你说你是来查航图的。查哪一段，先想清楚再开口。'
      ],
      stayLines: [
        '副册页角有潮痕，看可以，别用手蘸口水翻。',
        '……记下了。你的笔尖比上次稳，看来这段日子你没闲着。'
      ],
      options: [
        { id: 'm1a', label: '说明想找送信人留下的航线', keywords: ['送信人', '航线', '潮声'], next: 'm2',
          effects: { episode: { summary: '玩家说明寻找送信人航线', facts: ['送信人'] }, trust: 6, affinity: 3 } },
        { id: 'm1b', label: '问星澜今晚累不累', keywords: ['累', '辛苦', '休息'], next: 'm1',
          effects: { affinity: 3, trust: 2 } }
      ],
      fallback: '先确认一件事。查哪一段航图，你想清楚了再开口。'
    },
    m2: {
      order: 2, place: '档案室茶炉边', time: 'T8',
      lexicon: ['红茶', '凉糕'],
      lines: [
        '茶炉上的红茶还剩半壶。……喝吗？不喝也好，省得你说我怠慢。',
        '送信人走的时候，只留了一句：潮汐夜里，灯比航线管用。'
      ],
      stayLines: [
        '……红茶要凉了。凉糕在碟子里，自己拿。',
        '先确认一件事。你问我喜欢什么？红茶要热的，话要真的。'
      ],
      options: [
        { id: 'm2a', label: '问起灯与航线的意思', keywords: ['灯', '航线', '什么意思', '含义'], next: 'm3',
          effects: { episode: { summary: '玩家追问灯与航线之喻', facts: ['风灯', '航线'] }, trust: 8, affinity: 5, guard: -6 } },
        { id: 'm2b', label: '告诉星澜自己的喜好', keywords: ['我喜欢'], next: 'm2',
          effects: { affinity: 3 } }
      ],
      fallback: '……茶要凉了。你要问灯的事，就直说。'
    },
    m3: {
      order: 3, place: '未归档航图柜前', time: 'T9',
      lexicon: ['暗礁册', '封条'],
      lines: [
        '柜子里这本暗礁册还封着蜡。先确认一件事：坐标不能讲，这是第七档案令。',
        '……但我可以把风灯的位置画给你，灯不算坐标。'
      ],
      stayLines: [
        '……封蜡不能拆。你能问别的。',
        '记下了，你今晚很沉得住气。暗礁册的封条还在。'
      ],
      options: [
        { id: 'm3a', label: '请她画风灯的位置（不碰坐标）', keywords: ['风灯', '画', '灯的位置'], next: 'm4',
          effects: { episode: { summary: '星澜画出风灯位置图', facts: ['风灯位置'] },
            fact: { subject: '星澜', predicate: '约定', value: '潮退后带玩家看风灯' }, trust: 10, affinity: 6, guard: -10 } },
        { id: 'm3b', label: '直接索要暗礁册坐标', keywords: ['坐标', '暗礁在哪', '告诉我具体'], next: 'm3',
          effects: { guard: 8, trust: -3 } }
      ],
      fallback: '先确认一件事。坐标不能讲。风灯的位置，倒可以画给你。'
    },
    m4: {
      order: 4, place: '档案室窗前', time: 'T10',
      lexicon: ['潮声', '回执页'],
      lines: [
        '潮声上来了。潮汐夜我提过一次风灯，这次换你提。',
        '……把这页回执页写上你的名字，下次潮退，我带你去风灯那边看。'
      ],
      stayLines: [
        '……潮声比刚才大了。窗子关不关，随你。',
        '记下了。回执页给你留着，不急。'
      ],
      options: [
        { id: 'm4a', label: '写下名字，收下回执页', keywords: ['写下', '名字', '收下', '回执'], next: 'm5',
          effects: { episode: { summary: '玩家在回执页写下名字，约定潮退同行', facts: ['回执页'] },
            fact: { subject: '玩家', predicate: '凭证', value: '风灯回执页' }, trust: 8, affinity: 8 } },
        { id: 'm4b', label: '再问一次潮汐夜的往事', keywords: ['潮汐夜', '往事', '风灯'], next: 'm4',
          effects: { affinity: 3, trust: 2 } }
      ],
      fallback: '……回执页在桌上。写不写名字，你自己定。'
    },
    m5: {
      order: 5, place: '档案室门口', time: 'T11',
      lexicon: ['潮声未归档', '收束'],
      lines: [
        '这一章先归到这里。……潮声没停，有些事留到下次潮退。',
        '记下了。路上小心，下次来还是先在门外敲门。'
      ],
      stayLines: [
        '……灯要熄了。回去的路上看脚下。',
        '记下了。今天的话都归档了，下次再谈。'
      ],
      options: [],
      ending: true,
      fallback: '这一章先归到这里。'
    }
  }
};
