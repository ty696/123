/* 君子兰 v2 · AI 客服智能问答（本地知识库 + 可选大模型 + 线索采集） */
(function(){
  var KEY_CFG='jzl_ai_cfg_v2', KEY_LEADS='jzl_leads_v2';
  var msgs=[], ctx={lastBrand:null,lastCat:null,lastProducts:[]}, busy=false;
  var $=function(id){return document.getElementById(id)};

  function cfg(){try{return JSON.parse(localStorage.getItem(KEY_CFG)||'{}')}catch(e){return{}}}
  function getLeads(){try{return JSON.parse(localStorage.getItem(KEY_LEADS)||'[]')}catch(e){return[]}}
  function saveLeads(a){try{localStorage.setItem(KEY_LEADS,JSON.stringify(a))}catch(e){}}
  function addLead(o){
    var list=getLeads(); o.time=new Date().toLocaleString('zh-CN'); o.source=o.source||'AI 客服';
    list.unshift(o); saveLeads(list);
    if(window.refreshLeads) window.refreshLeads();
  }
  function norm(s){return (s||'').toLowerCase().replace(/[\s，。！？、,.!?·\-_]/g,'')}
  function now(){return new Date().toLocaleTimeString('zh-CN',{hour:'2-digit',minute:'2-digit'})}

  function findProducts(q,brand,cat){
    var n=norm(q), all=window.PRODUCTS||[];
    var out=all.filter(function(p){
      if(brand&&p.brand!==brand)return false;
      if(cat&&p.cat!==cat)return false;
      if(!n)return true;
      var hay=norm(p.name+' '+p.desc+' '+p.brand+' '+p.cat);
      return hay.indexOf(n)>-1 || n.split('').filter(function(c){return hay.indexOf(c)>-1}).length>=Math.min(n.length,2);
    });
    if(!out.length&&n){
      var toks=n.match(/[\u4e00-\u9fa5]{2,}|[a-z0-9]+/g)||[n];
      out=all.filter(function(p){
        var hay=norm(p.name+' '+p.desc+' '+p.brand+' '+p.cat);
        return toks.some(function(t){return hay.indexOf(t)>-1});
      });
    }
    return out;
  }
  function listProducts(arr){
    if(!arr.length)return null;
    ctx.lastProducts=arr.slice(0,6);
    var top=arr.slice(0,6).map(function(p,i){return (i+1)+'. '+p.name+'（'+p.desc.split('｜')[0].trim()+'）'}).join('\n');
    return '门店目前在售相关产品 '+arr.length+' 款，先为您列出前 '+Math.min(arr.length,6)+' 款：\n'+top+
      '\n\n全部为实体门店批发，价格面议。可以说「看第 1 款详情」或留下联系方式，店内专人帮您配货与报价 🤝';
  }

  function localAnswer(q){
    var raw=q||'', n=norm(raw);
    var S=window.SITE;
    // 品牌识别
    var brands=window.SITE.mainBrands.concat(['金曼丽','欣洋娜','妍美汐','裕萱','迪洛斯','章华','奢香','丝易柔','君子兰','两方面','水慕柔','利威尔','美扬','云草舒面贴']);
    var hitBrand=null;
    brands.forEach(function(b){if(!hitBrand&&n.indexOf(norm(b))>-1)hitBrand=b});
    if(hitBrand)ctx.lastBrand=hitBrand;

    // 门店 / 地址 / 导航 / 营业 / 电话
    if(/地址|在哪|位置|导航|营业|几点|开门|电话|联系|高德|来找你/.test(n)){
      return S.name+'\n📍 '+S.address+'\n🕒 '+S.hours+'\n📞 '+S.phone+'\n✉ '+S.emails.join(' / ')+
        '\n\n一键导航：'+S.mapUrl+'\n到店前可电话确认所需品牌与规格，欢迎来看实物。';
    }
    // 线上零售 / 政策 / 价格 / 批发
    if(/线上|电商|淘宝|拼多多|网购|快递|包邮|零售|倒卖|上架/.test(n)){
      return '⚠ 门店声明：'+S.declaration+'\n\n我们只做实体门店批发与到店看货，不线上成交、不零售寄送。如需配货，请到店或留资后由店内专人对接。';
    }
    if(/批发|进货|价格|多少钱|报价|代理|合作|拿货|起订|优惠|供货/.test(n)){
      showLeadForm(true);
      var b=ctx.lastBrand?('您刚才问的「'+ctx.lastBrand+'」系列，'):'';
      return b+'门店全部产品均为「批发价面议」，根据品牌、品类、单次拿货量与长期合作方式确定，不在线公开报价。\n'+
        '✅ 到店看实物与选品\n✅ 按发廊规模搭配洗护/烫染/造型方案\n✅ 支持长期稳定供货\n\n请在下方留下称呼、电话与门店类型，我们会尽快回访；也可直接拨打 '+S.phone+'。';
    }
    // 郑重声明
    if(/声明|授权|侵权|正品/.test(n)){
      return '⚠ 郑重声明：'+S.declaration+'\n\n所有产品均为门店专供渠道，请通过线下门店合作，避免线上违规销售风险。';
    }
    // 游戏实验室（独立页面 myjzl.com/games/）
    if(/游戏|玩|适合小孩|小朋友|孩子|老人|长辈|亲子|双人|减压|推荐游戏|织机|loom/i.test(n)){
      return '🎮 「AI 游戏实验室」是独立页面，两款自研游戏在线玩：\n'+
        '▶ 实验室入口：https://myjzl.com/games/\n\n'+
        '🔫 STRIKE ZONE · 6D 城市反恐精英枪战\n'+
        '▶ 开战：https://myjzl.com/games/strike-zone/\n'+
        '• 三种玩法：6 关剧情战役（三星解锁）· 180 秒连杀冲榜 · 同屏双人 1v1\n'+
        '• M4A1 / 重机枪 / 沙漠之鹰 / 军刀，手雷·闪光·烟雾，爆头与连杀计分\n'+
        '• 手机横屏摇杆 + 开火键滑动转视角 + 可选辅助瞄准与陀螺仪瞄准\n\n'+
        '⚛ LOOM-0 · 量子织机\n'+
        '▶ 直接玩：https://myjzl.com/games/loom0/play/\n'+
        '• 30 关稳定子量子解谜 · 每日挑战 · 玩家工坊造关分享 · 离线可玩\n\n'+
        '两款游戏浏览器打开即玩、无需下载；进度都保存在你自己的浏览器本机。\n'+
        '需要美发用品批发，随时回主页看「主推产品」和 119 款完整目录～';
    }
    // AI 变现 / 智能体 / 赚钱技能
    if(/赚钱|变现|智能体|ai|人工智能|自动|获客|技能|副业|算法|大模型/.test(n)){
      return '「AI 智能体变现工作台」在页面中段，按「不吹稳赚、只讲可验证方法」的原则设计：\n'+
        '🤖 智能体任务台：按今日重心生成 AI + 人协作清单，并可接入你自己的大模型\n'+
        '📚 变现玩法库：8 套参考 Salesforce / HubSpot / 美业成熟经验的合规打法\n'+
        '✍️ 文案生成器：一键生成朋友圈、短视频脚本、同城图文与 B2B 跟进消息\n'+
        '📇 线索与技能成长：客服留资自动入库 + 10 项技能每日微任务\n\n'+
        '严格遵循本店「严禁线上零售」声明，聚焦 B2B 批发获客与到店转化；所有对外内容与报价都需人工验收，不承诺自动躺赚。';
    }
    // 主推品牌 / 品牌文化
    if(/主推|品牌文化|有哪些品牌|什么品牌|推荐品牌/.test(n)){
      return '门店主推：帝辇（主推）、滇草源（主推）、云草舒（含面贴系列）；另有忠哗会、魅丽源溯、新靓琪、金曼丽、欣洋娜、妍美汐、裕萱、章华等 30+ 品牌。\n'+
        '帝辇主打氨基酸洗护与蛋白修护，滇草源主打植萃洗护与头皮养护，云草舒主打草本舒缓与面贴。\n\n想看某个品牌的全部单品？直接说品牌名，例如「帝辇有什么」。';
    }
    // 商品列表 / 详情
    var brandOnly=ctx.lastBrand&&(/有什么|有哪些|全部|列表|单品|产品/.test(n));
    if(hitBrand||brandOnly||/产品|商品|洗发|护发|洗护|去屑|控油|防脱|精油|发膜|弹力素|染发|黑油|烫发|吹风|电推|沐浴|面贴|护肤|大桶|4\.2l|修护|蛋白|造型/.test(n)){
      var b=hitBrand||(brandOnly?ctx.lastBrand:null);
      var cat=null;
      if(/面贴|护肤/.test(n))cat='面贴';
      else if(/烫发/.test(n))cat='烫发';
      else if(/染发|黑油|色膏/.test(n))cat='染发';
      else if(/吹风|电推|夹板|剪刀|工具/.test(n))cat='工具';
      else if(/大桶|4\.2l/.test(n))cat='大容量';
      var query=n;
      if(b)query=query.replace(norm(b),'');
      if(/^(有什么|有哪些|全部|列表|单品|产品|系列|的|吗|呢|吧|＋|\+)*$/.test(query))query='';
      var res=findProducts(query,b,cat);
      // 泛词如「洗发水」命中过宽时保留
      if(res.length){
        if(b)ctx.lastBrand=b;
        return listProducts(res);
      }
      if(b) return '「'+b+'」系列暂未检索到匹配单品，您可以说具体功效（如「去屑」「精油」）或直接到店查看全系。';
    }
    if(/第\s*[1-6]\s*款|详情|规格/.test(n)&&ctx.lastProducts.length){
      var m=n.match(/[1-6]/), idx=m?parseInt(m[0],10)-1:0, p=ctx.lastProducts[idx];
      if(p)return p.name+'\n规格与说明：'+p.desc+'\n所属品牌：'+p.brand+'｜分类：'+p.cat+'\n\n批发价面议，欢迎到店看实物。需要留资让店内联系您吗？';
    }
    if(/你好|您好|hi|hello|在吗|干嘛的|能做什么/.test(n)){
      return '您好！我是君子兰美发用品的 AI 助手 👋\n我可以帮您：\n• 检索 119 款洗护/烫染/造型产品与规格\n• 介绍品牌、门店地址、营业时间与导航\n• 解答批发政策与「严禁线上零售」声明\n• 介绍自研游戏 LOOM-0 怎么玩\n• 引导 AI 智能体变现工作台与留资询盘\n\n直接问就行，例如「去屑洗发水有哪些？」';
    }
    return '这个问题我暂时没在门店知识库里找到确切答案。您可以换个说法，例如：\n• 「帝辇有哪些洗发水」\n• 「门店地址和营业时间」\n• 「可以线上买吗」\n• 「游戏实验室在做什么」\n\n需要人工报价或合作洽谈，请留下联系方式，或拨打 '+S.phone+'。';
  }

  function callLLM(q){
    var c=cfg();
    if(!c.base||!c.key)return Promise.resolve(null);
    var S=window.SITE;
    var sys='你是「'+S.name+'」的 AI 客服。严格规则：1)只做实体门店批发与到店引导，绝不提供线上购买、网购、快递、零售报价；2)价格一律「批发价面议」；3)声明：'+S.declaration+'；4)门店地址 '+S.address+'，营业时间 '+S.hours+'，电话 '+S.phone+'；5)回答简洁、亲切、中文；6)不得编造不存在的商品或功效；7)涉及报价、合作、合同一律引导留资或拨打门店电话。可基于以下商品目录回答：'+
      (window.PRODUCTS||[]).slice(0,119).map(function(p){return p.name+'|'+p.desc+'|'+p.brand}).join('；');
    var url=c.base.replace(/\/$/,'')+'/chat/completions';
    return fetch(url,{method:'POST',headers:{'Content-Type':'application/json','Authorization':'Bearer '+c.key},
      body:JSON.stringify({model:c.model||'gpt-4o-mini',messages:[{role:'system',content:sys},{role:'user',content:q}],temperature:0.3,max_tokens:600})})
      .then(function(r){if(!r.ok)throw new Error('HTTP '+r.status);return r.json()})
      .then(function(d){return d&&d.choices&&d.choices[0]&&d.choices[0].message&&d.choices[0].message.content||null})
      .catch(function(){return null});
  }

  function push(role,text,html){
    msgs.push({role:role,text:text});
    var box=$('aiMsgs'), el=document.createElement('div');
    el.className='msg '+role;
    var b=document.createElement('div'); b.className='bubble';
    if(html)b.innerHTML=html; else b.textContent=text;
    var t=document.createElement('div'); t.className='time'; t.textContent=now();
    el.appendChild(b); el.appendChild(t); box.appendChild(el);
    box.scrollTop=box.scrollHeight;
  }
  function typing(on){
    var old=$('aiTyping'); if(old)old.remove();
    if(on){var d=document.createElement('div');d.id='aiTyping';d.className='msg bot';d.innerHTML='<div class="bubble"><span class="typing"><i></i><i></i><i></i></span></div>';$('aiMsgs').appendChild(d);$('aiMsgs').scrollTop=$('aiMsgs').scrollHeight}
  }
  function showLeadForm(show){
    var el=$('leadInline'); if(el)el.classList.toggle('show',!!show);
  }
  function renderChips(){
    var box=$('aiChips'); box.innerHTML='';
    (window.FAQ_SEEDS||[]).slice(0,5).forEach(function(q){
      var b=document.createElement('button');b.className='chip-q';b.textContent=q;
      b.onclick=function(){ask(q)};box.appendChild(b);
    });
  }
  function ask(q){
    q=(q||'').trim(); if(!q||busy)return;
    push('user',q); $('aiText').value=''; busy=true; typing(true);
    var c=cfg();
    callLLM(q).then(function(ans){
      typing(false); busy=false;
      push('bot',ans||localAnswer(q));
      if(/批发|进货|价格|报价|合作|代理|留资/.test(q))showLeadForm(true);
    });
  }
  function init(){
    var c=cfg();
    $('aiModeLabel').textContent=c.base&&c.key?'在线 · 已接入大模型':'在线 · 门店知识库问答（本地）';
    renderChips();
    if(!msgs.length)push('bot','您好！我是君子兰 AI 助手 ✦\n可以帮您查 119 款商品、主推品牌、门店导航、批发政策，也能介绍游戏实验室与 AI 变现工作台。\n\n请问想了解什么？');
    $('aiFab').onclick=function(){var p=$('aiPanel');p.classList.toggle('open');if(p.classList.contains('open'))$('aiText').focus()};
    $('aiClose').onclick=function(){$('aiPanel').classList.remove('open');showLeadForm(false)};
    $('aiClear').onclick=function(){msgs=[];$('aiMsgs').innerHTML='';push('bot','对话已清空，请问有什么可以帮您？');showLeadForm(false)};
    $('aiSend').onclick=function(){ask($('aiText').value)};
    $('aiText').addEventListener('keydown',function(e){if(e.key==='Enter')ask(this.value)});
    $('ldCancel').onclick=function(){showLeadForm(false)};
    $('ldSubmit').onclick=function(){
      var name=$('ldName').value.trim(),phone=$('ldPhone').value.trim(),type=$('ldType').value.trim();
      if(!name||!phone){alert('请填写称呼与联系电话');return}
      addLead({name:name,phone:phone,type:type||'未填写',intent:'批发进货',status:'待回访'});
      $('ldName').value='';$('ldPhone').value='';$('ldType').value='';showLeadForm(false);
      push('bot','已收到您的询盘信息 ✅ 店内专人会在营业时间（'+window.SITE.hours+'）内联系您。急单也可直接拨打 '+window.SITE.phone+'。');
    };
  }
  window.AIChat={open:function(pre){$('aiPanel').classList.add('open');if(pre)ask(pre);else $('aiText').focus()},close:function(){$('aiPanel').classList.remove('open')},ask:ask,addLead:addLead,getLeads:getLeads,cfg:cfg};
  if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',init);else init();
})();
