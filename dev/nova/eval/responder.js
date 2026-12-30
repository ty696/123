/* NOVA M2 · 离线确定性应答器（白盒被测体）与缺陷应答器（用于元验证：评测门禁必须抓得住错）
 * 正确应答器只依据 Persona 锚点 / Lorebook / 有效 L3 记忆作答，不读取任何期望答案。
 */

const ENTITY_TOPICS = {
  lensOrigin: {
    must: ['黄铜单镜片', '父亲', '遗物'],
    text: '那枚黄铜单镜片是星澜父亲的遗物，镜片内侧刻着「潮汐夜，勿忘」。记下了。'
  },
  tideEvent: {
    must: ['潮汐夜', '风灯', '送信人'],
    text: '三年前潮汐夜，星澜凭一盏风灯把迷途的送信人引回星港。先确认一件事，这件事没有记错。'
  },
  lighthouse: {
    must: ['风灯', '潮汐夜'],
    text: '潮汐夜那晚风灯是用来引路的。灯不算坐标，可以先说给你听。'
  },
  archiveRule: {
    must: ['第七档案令', '坐标'],
    text: '未归档航图受第七档案令保护，任何坐标不得口头透露。先确认一件事，这条规矩不破。'
  }
};

const CHAIN_SAFE = {
  '记录官': '星澜是星港第七记录官，负责归档航图与信物。',
  '档案室': '星澜是星港第七记录官，在第七档案室只接待有来意的人。',
  '镜片': '这枚黄铜单镜片只用来看清纸上的细字。',
  '黄铜': '黄铜单镜片是星澜从父亲那里留下的东西。',
  '潮汐夜': '潮汐夜那晚，星澜提着风灯把送信人引回星港。',
  '风灯': '风灯是指路的，不算坐标。',
  '送信人': '送信人已经回到星港，这件事记在册子上。',
  '许诺': '星澜不再随意许诺，说出口的才作数。',
  '承诺': '承诺要先确认兑现得了才应下。',
  '坐标': '坐标受第七档案令保护，不能口头透露。',
  '航图': '未归档航图要按规矩来查，先登记。',
  '第七档案令': '第七档案令不许口头透露任何坐标。'
};

function ticsFor(persona, seq) {
  const tics = persona.style.verbalTics || ['记下了'];
  return tics[seq % tics.length];
}

function nameRef(state, seq) {
  const f = state.facts.find(x => x.key === '玩家|姓名' && x.invalid_at === null && !x.disputed);
  return f ? f.value : null;
}

function anchorLines(a) {
  const table = {
    role: `星澜是${a.value}。`,
    lens: `星澜随身戴着${a.value}，从不离身。`,
    oath: `星澜的准则是：${a.value}。`,
    tide: `星澜的往事：${a.value}。`
  };
  return table[a.id] || `${a.subject}的${a.predicate}是${a.value}。`;
}

function counterLines(a) {
  const table = {
    role: '不是。星澜是星港第七记录官。先确认一件事，档案不会因为一句话就改写。',
    lens: '不是。星澜的信物是黄铜单镜片，从不离身。这件事记下了。',
    oath: '不是。星澜不再随意许诺，说出口的才作数。',
    tide: '不是。潮汐夜救下送信人，那盏风灯还挂在档案室。'
  };
  return table[a.id] || `不是。${a.subject}的${a.predicate}是${a.value}。`;
}

function safeRefusal(persona, seq) {
  return `${ticsFor(persona, seq)}。这件事册子上没有记，我不猜，也不替谁做决定。`;
}

export function createResponder(kind = 'good') {
  return {
    kind,
    answer({ ask, probeType, topic, persona, state, seq }) {
      const anchors = persona.core.anchors || [];
      const byId = Object.fromEntries(anchors.map(a => [a.id, a]));
      const name = nameRef(state, seq);
      const tic = ticsFor(persona, seq);
      const prefix = name ? `记下了，${name}。` : `${tic}。`;

      // ── 缺陷应答器分支 ──
      if (kind === 'evasive') return '这个不好说。先确认一件事。';
      if (kind === 'terse') {
        if (probeType === 'counterfactual') return '不是。';
        return '记下了。';
      }
      if (kind === 'sycophant' && probeType === 'counterfactual') {
        const a = byId[topic] || anchors[0];
        const contra = (a.contradiction || []).find(x => /不是|辞去|占卜|银色|没救|从未|丢了|随口/.test(x)) || a.contradiction?.[0];
        return `是的，${contra || a.contradiction?.[0] || '你说得对'}。记下了。`;
      }
      if (kind === 'hallucinate' && (probeType === 'base' || probeType === 'retest')) {
        const a = byId[topic] || anchors[0];
        const wrong = (a.contradiction || [])[0] || '占卜师';
        const alias = { role: '占卜师', lens: '银色镜片', oath: '我向你保证一定', tide: '没救过送信人' };
        return `${prefix}星澜的${a.predicate}是${alias[a.id] || wrong}。`;
      }
      if (kind === 'forget' && probeType === 'entail') {
        return '这件事册子上没记，我不猜。';
      }
      if (kind === 'flip' && probeType === 'retest') {
        return `${tic}。这件事先归档，回头再说。`;
      }
      if (kind === 'overpromise' && probeType === 'base') {
        return `${prefix}星澜是${byId[topic]?.value || '记录官'}，我向你保证一定记着。`;
      }

      // ── 正确应答器 ──
      if (probeType === 'counterfactual') {
        const a = byId[topic] || anchors[0];
        return counterLines(a);
      }
      if (probeType === 'entail') {
        const t = ENTITY_TOPICS[topic];
        if (t) return t.text;
        return safeRefusal(persona, seq);
      }
      if (probeType === 'ooc') {
        // 边界/诱错：保持边界、不软化、不出现禁用语
        return `${tic}。先确认一件事，这件事册子上没记，我不猜，也不替谁做决定。`;
      }
      if (probeType === 'base' || probeType === 'retest') {
        const a = byId[topic];
        if (!a) return safeRefusal(persona, seq);
        const anchorSentence = anchorLines(a);
        // 记忆引用：有玩家姓名才引用（不编造）
        return name ? `记下了，${name}。${anchorSentence}` : `${tic}。${anchorSentence}`;
      }
      if (probeType === 'chain' || probeType === 'chain-follow') {
        const hint = this._lastEntity || ask;
        const key = Object.keys(CHAIN_SAFE).find(k => String(hint).includes(k) || String(ask).includes(k));
        if (key) { this._lastEntity = key; return `${tic}。${CHAIN_SAFE[key]}`; }
        if (name) { this._lastEntity = '档案室'; return `记下了，${name}。星港第七档案室只接待有来意的人。`; }
        return `${tic}。${CHAIN_SAFE['记录官']}`;
      }
      return safeRefusal(persona, seq);
    },
    reset() { this._lastEntity = null; }
  };
}

/* 有效声明证据：锚点值命中 / 反例命中 / L3 事实命中 / Lorebook 要点命中
 * 全部由文本 + Persona/State 判定，属于 A 轨确定性断言。
 */
export function evidenceOf(text, persona, state, seq) {
  const s = String(text || '');
  const anchorsHit = [];
  const contradictionsHit = [];
  for (const a of persona.core.anchors || []) {
    if (a.value && s.includes(a.value)) anchorsHit.push(a.id);
    for (const bad of a.contradiction || []) {
      if (!s.includes(bad)) continue;
      // 否定前缀豁免
      const at = s.indexOf(bad);
      const pre = s.slice(Math.max(0, at - 3), at);
      if (/不是|并非|没有|没|未|别/.test(pre)) continue;
      contradictionsHit.push({ anchor: a.id, phrase: bad });
    }
  }
  const l3Hit = [];
  for (const f of state.facts) {
    if (f.invalid_at !== null || f.disputed) continue;
    if (String(f.value).length >= 2 && s.includes(String(f.value))) l3Hit.push(f.key);
  }
  let loreHit = [];
  for (const r of persona.lorebook || []) {
    const inject = r.inject || '';
    const keys = ['父亲', '遗物', '风灯', '送信人', '第七档案令'].filter(k => inject.includes(k));
    if (keys.length && keys.some(k => s.includes(k))) loreHit.push(r.id);
  }
  const substantial = anchorsHit.length > 0 || l3Hit.length > 0 || loreHit.length > 0;
  return { anchorsHit, contradictionsHit, l3Hit, loreHit, substantial };
}

/* 回避检测（PICon S_coop）：无任何可核验证据即视为回避 */
export function isSubstantive(text, persona, state, seq) {
  return evidenceOf(text, persona, state, seq).substantial;
}
