/* 君子兰 v2 · 主交互逻辑 */
(function(){
  var $=function(id){return document.getElementById(id)};
  function imgSrc(p){var s=p.img||'';if(!s)return '';return /^(https?:|\/|upload\/)/.test(s)?s:'upload/'+s;}
  var state={brand:'全部',cat:'全部',q:'',sort:'default',gameAge:'全部',pbCat:'全部'};
  var LS_TASKS='jzl_tasks_v2', LS_SKILLS='jzl_skills_v2';

  /* 门店信息注入 */
  (function(){
    var S=window.SITE;
    $('declText').textContent=S.declaration;
    $('cName').textContent=S.name; $('cAddr').textContent=S.address; $('cHours').textContent=S.hours;
    $('cPhone').textContent=S.phone; $('cPhone').href='tel:'+S.phone.replace(/[^0-9+]/g,'');
    $('cEmail').textContent=S.emails.join(' / '); $('cMap').href=S.mapUrl; $('cDecl').textContent=S.declaration;
    $('pSort').value='default';
  })();

  /* 商品目录 */
  function unique(arr){return Array.from(new Set(arr))}
  function esc(s){return String(s==null?'':s).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;').replace(/'/g,'&#39;')}
  function srcOf(p){
    var src=imgSrc(p);
    if(!src)return '';
    return src.split('/').map(function(seg,i){return i===src.split('/').length-1?encodeURIComponent(seg):seg}).join('/');
  }
  function thumbOf(p){
    /* 卡片用 360×360 方形缩略图（由 upload/ 原图居中裁切生成，约 20KB），详情弹窗再看原图 */
    var src=imgSrc(p);
    if(!src)return '';
    var m=/^upload\/([^\/?#]+)$/.exec(src);
    return m ? 'assets/thumbs/'+encodeURIComponent(m[1]) : '';
  }
  function imgHTML(p){
    var alt=esc(p.name);
    var src=thumbOf(p)||srcOf(p);
    if(!src)return '<span class="ph">✿ '+esc(p.brand)+'</span>';
    return '<img src="'+src+'" alt="'+alt+'" width="360" height="360" loading="lazy" onerror="this.style.display=\'none\';this.parentNode.innerHTML=\'<span class=&quot;ph&quot;>✿ '+esc(p.brand)+'</span>\'">';
  }
  function renderChips(){
    var brands=['全部'].concat(unique((window.PRODUCTS||[]).map(function(p){return p.brand})));
    var cats=['全部'].concat(unique((window.PRODUCTS||[]).map(function(p){return p.cat})));
    $('brandChips').innerHTML=brands.map(function(b){return '<button class="chip'+(state.brand===b?' active':'')+'" data-b="'+b+'">'+b+'</button>'}).join('');
    $('catChips').innerHTML=cats.map(function(c){return '<button class="chip'+(state.cat===c?' active':'')+'" data-c="'+c+'">'+c+'</button>'}).join('');
    $('brandChips').querySelectorAll('button').forEach(function(b){b.onclick=function(){state.brand=b.dataset.b;renderChips();renderProducts()}});
    $('catChips').querySelectorAll('button').forEach(function(b){b.onclick=function(){state.cat=b.dataset.c;renderChips();renderProducts()}});
  }
  /* 商品详情弹窗（照老站：卡片方图 → 点开看完整大图，点图再全屏放大） */
  var detailList=[], detailIdx=-1;
  function openDetail(i){
    var p=detailList[i]; if(!p)return;
    detailIdx=i;
    var src=srcOf(p);
    $('pdTitle').textContent=p.name;
    $('pdSub').textContent='【'+(p.brand||'')+'】 '+(p.desc||'');
    var main=$('pdMain');
    main.innerHTML=src
      ? '<img src="'+src+'" alt="'+esc(p.name)+'"><span class="pd-zoom">点击看大图</span>'
      : '<span class="pd-empty">暂无图片</span>';
    main.onclick=function(){if(src)openLightbox(src)};
    $('pDetail').classList.add('show');
    $('pDetail').setAttribute('aria-hidden','false');
    document.body.style.overflow='hidden';
  }
  function closeDetail(){
    $('pDetail').classList.remove('show');
    $('pDetail').setAttribute('aria-hidden','true');
    document.body.style.overflow='';
    detailIdx=-1;
  }
  function openLightbox(src){
    if(!src)return;
    $('pLightboxImg').src=src;
    $('pLightbox').classList.add('show');
    $('pLightbox').setAttribute('aria-hidden','false');
  }
  function closeLightbox(){
    $('pLightbox').classList.remove('show');
    $('pLightbox').setAttribute('aria-hidden','true');
    $('pLightboxImg').src='';
  }

  /* 商品目录：恢复老站布局——按品牌分组 + 方形实拍图网格（手机 2 列 / 平板 3 列 / 桌面 4 列） */
  function renderProducts(){
    var q=(state.q||'').trim().toLowerCase();
    var list=(window.PRODUCTS||[]).filter(function(p){
      if(state.brand!=='全部'&&p.brand!==state.brand)return false;
      if(state.cat!=='全部'&&p.cat!==state.cat)return false;
      if(q&&(p.name+' '+p.desc+' '+p.brand+' '+p.cat).toLowerCase().indexOf(q)<0)return false;
      return true;
    });
    if(state.sort==='brand')list.sort(function(a,b){return a.brand.localeCompare(b.brand,'zh')});
    if(state.sort==='name')list.sort(function(a,b){return a.name.localeCompare(b.name,'zh')});
    detailList=list;
    $('catalogMeta').textContent='共找到 '+list.length+' 款产品'+(state.brand!=='全部'?' · 品牌：'+state.brand:'')+(state.cat!=='全部'?' · 分类：'+state.cat:'')+' · 批发价面议';
    var grid=$('productGrid');
    if(!list.length){grid.innerHTML='<div class="empty">没有匹配的产品，换个关键词或点「全部」重试～</div>';return}
    var groups=[], map={};
    list.forEach(function(p){
      var b=p.brand||'其他';
      if(!map[b]){map[b]=[];groups.push(b)}
      map[b].push(p);
    });
    var h='';
    groups.forEach(function(b){
      h+='<div class="brand-block"><div class="brand-title"><span>'+esc(b)+'</span><span class="bt-count">'+map[b].length+' 款</span></div><div class="product-list">';
      map[b].forEach(function(p){
        var i=list.indexOf(p);
        h+='<article class="product-card" data-i="'+i+'" tabindex="0" role="button" aria-label="查看 '+esc(p.name)+' 详情">'+
           '<div class="product-img">'+imgHTML(p)+'</div>'+
           '<div class="product-info"><div class="p-title">'+esc(p.name)+'</div><div class="p-sub">'+esc(p.desc||'')+'</div><div class="p-price">批发价面议</div></div></article>';
      });
      h+='</div></div>';
    });
    grid.innerHTML=h;
    grid.querySelectorAll('.product-card').forEach(function(c){
      c.onclick=function(){openDetail(+c.dataset.i)};
      c.onkeydown=function(e){if(e.key==='Enter'||e.key===' '){e.preventDefault();openDetail(+c.dataset.i)}};
    });
  }
  $('pSearch').addEventListener('input',function(){state.q=this.value;renderProducts()});
  $('pSort').addEventListener('change',function(){state.sort=this.value;renderProducts()});
  /* 详情弹窗事件：关闭按钮 / 点遮罩 / 咨询 / 大图与 Esc */
  (function(){
    var modal=$('pDetail'), lb=$('pLightbox');
    if(modal){
      modal.addEventListener('click',function(e){if(e.target===modal)closeDetail()});
      $('pdClose').onclick=closeDetail;
      $('pdAsk').onclick=function(){
        if(detailIdx<0)return;
        var p=detailList[detailIdx];
        var name=p.name; closeDetail();
        window.AIChat.open('这款产品怎么批发？'+name);
      };
    }
    if(lb){
      lb.addEventListener('click',function(e){if(e.target===lb||e.target.id==='pLightboxImg')closeLightbox()});
      $('plbClose').onclick=closeLightbox;
    }
    document.addEventListener('keydown',function(e){
      if(e.key!=='Escape')return;
      if(lb&&lb.classList.contains('show')){closeLightbox();return}
      if(modal&&modal.classList.contains('show'))closeDetail();
    });
  })();

  /* 全部品牌墙（原站品牌完整保留） */
  (function(){
    var brands=unique((window.PRODUCTS||[]).map(function(p){return p.brand}));
    $('brandWall').innerHTML=brands.map(function(b){
      return '<button class="chip" data-wb="'+b+'">'+b+'</button>';
    }).join('');
    $('brandWall').querySelectorAll('button').forEach(function(b){
      b.onclick=function(){state.brand=b.dataset.wb;state.cat='全部';state.q='';$('pSearch').value='';renderChips();renderProducts();document.getElementById('catalog').scrollIntoView({behavior:'smooth'})};
    });
  })();

  /* 旧版小游戏入口已下线：游戏实验室现有 STRIKE ZONE（/games/strike-zone/）与 LOOM-0（/games/loom0/play/），见页面静态区块 */

  /* AI 工作台 Tabs */
  $('aiTabs').querySelectorAll('.tab').forEach(function(t){
    t.onclick=function(){
      $('aiTabs').querySelectorAll('.tab').forEach(function(x){x.classList.remove('active')});
      document.querySelectorAll('.panel').forEach(function(p){p.classList.remove('active')});
      t.classList.add('active'); $('panel-'+t.dataset.tab).classList.add('active');
    };
  });

  /* 任务台 */
  var TASK_TPL={
    wholesale:[
      {t:'从 AI 客服线索表导出今日新询盘，按「批发意向」排序',w:'AI',who:'ai'},
      {t:'挑出 3 家未回访发廊，用生成器写个性化 3 天/7 天跟进消息',w:'AI',who:'ai'},
      {t:'人工审核话术与价格口径，确认后发送或电话回访',w:'人',who:'human'},
      {t:'记录 1 条客户异议与标准回答，补进客服知识库',w:'人',who:'human'}
    ],
    content:[
      {t:'生成本周 3 条同城选题（护发知识 / 门店实拍 / 发廊日常）',w:'AI',who:'ai'},
      {t:'用文案生成器产出 30 秒口播脚本与封面文案初稿',w:'AI',who:'ai'},
      {t:'人工补真实产品细节并实拍 1 条，发布后仅引导「到店看货」',w:'人',who:'human'},
      {t:'记录播放、咨询与到店数，挑出表现最好的 1 条复用',w:'人',who:'human'}
    ],
    private:[
      {t:'整理本周活跃客户与 30 天未到店客户名单',w:'AI',who:'ai'},
      {t:'生成 1 条护理知识分享 + 1 个互动话题',w:'AI',who:'ai'},
      {t:'人工审核后发群，不做线上零售与夸大功效',w:'人',who:'human'},
      {t:'对 2 位老客做一对一回访，邀约到店体验',w:'人',who:'human'}
    ],
    store:[
      {t:'汇总近 7 天咨询最多的 5 款产品，建议陈列优先级',w:'AI',who:'ai'},
      {t:'为每款主推品写 1 张到店介绍卡（规格 + 适用发质）',w:'AI',who:'ai'},
      {t:'人工核对实物库存与价签，整理样品区',w:'人',who:'human'},
      {t:'拍摄 1 组门店陈列实拍，用于同城内容素材',w:'人',who:'human'}
    ]
  };
  function readJSON(k,def){try{return JSON.parse(localStorage.getItem(k)||JSON.stringify(def))}catch(e){return typeof def==='string'?JSON.parse(def):def}}
  function writeJSON(k,v){try{localStorage.setItem(k,JSON.stringify(v))}catch(e){}}
  function renderTasks(){
    var goal=$('taskGoal').value, time=$('taskTime').value;
    var arr=TASK_TPL[goal].slice();
    if(time==='30')arr=arr.slice(0,3);
    if(time==='120')arr=arr.concat([{t:'额外：复盘本周线索转化率，写下 1 条下周改进动作',w:'AI',who:'ai'}]);
    var done=readJSON(LS_TASKS,{}); var key=goal+'_'+time;
    $('taskList').innerHTML=arr.map(function(x,i){
      var id=key+'_'+i, ck=done[id]?'checked':'';
      return '<li class="'+(done[id]?'done':'')+'"><input type="checkbox" data-id="'+id+'" '+ck+'><span>'+x.t+'</span><span class="who who-'+x.who+'">'+(x.w==='AI'?'AI 可做':'人工验收')+'</span></li>';
    }).join('');
    $('taskList').querySelectorAll('input').forEach(function(c){
      c.onchange=function(){var d=readJSON(LS_TASKS,{});d[c.dataset.id]=c.checked;writeJSON(LS_TASKS,d);c.parentNode.classList.toggle('done',c.checked)};
    });
  }
  $('genTasks').onclick=renderTasks;
  $('taskGoal').onchange=renderTasks; $('taskTime').onchange=renderTasks;

  /* 大模型配置 */
  function loadCfg(){var c=window.AIChat.cfg();$('cfgBase').value=c.base||'';$('cfgKey').value=c.key||'';$('cfgModel').value=c.model||''}
  $('saveCfg').onclick=function(){
    writeJSON('jzl_ai_cfg_v2',{base:$('cfgBase').value.trim(),key:$('cfgKey').value.trim(),model:$('cfgModel').value.trim()});
    $('aiModeLabel').textContent=$('cfgBase').value.trim()&&$('cfgKey').value.trim()?'在线 · 已接入大模型':'在线 · 门店知识库问答（本地）';
    alert('已保存在本机浏览器');
  };
  $('clearCfg').onclick=function(){localStorage.removeItem('jzl_ai_cfg_v2');loadCfg();$('aiModeLabel').textContent='在线 · 门店知识库问答（本地）';alert('已清除本地密钥')};

  /* 变现玩法库 */
  function renderPlaybooks(){
    var cats=['全部'].concat(unique((window.PLAYBOOKS||[]).map(function(p){return p.cat})));
    $('pbFilters').innerHTML=cats.map(function(c){return '<button class="chip'+(state.pbCat===c?' active':'')+'" data-p="'+c+'">'+c+'</button>'}).join('');
    $('pbFilters').querySelectorAll('button').forEach(function(b){b.onclick=function(){state.pbCat=b.dataset.p;renderPlaybooks()}});
    var list=(window.PLAYBOOKS||[]).filter(function(p){return state.pbCat==='全部'||p.cat===state.pbCat});
    $('playbookGrid').innerHTML=list.map(function(p){
      return '<article class="playbook"><div class="pb-top"><h4>'+p.title+'</h4><span class="pb-level">'+p.level+'</span></div>'+
        '<span class="pb-src">参考：'+p.src+'</span><p>'+p.summary+'</p>'+
        '<ul>'+p.steps.map(function(s){return '<li>'+s+'</li>'}).join('')+'</ul>'+
        '<div class="pb-risk">⚠ '+p.risk+'</div></article>';
    }).join('');
  }

  /* 文案生成器 */
  (function(){
    var sel=$('cwProduct');
    sel.innerHTML=(window.PRODUCTS||[]).map(function(p){return '<option value="'+p.name.replace(/"/g,'&quot;')+'">['+p.brand+'] '+p.name+'</option>'}).join('');
  })();
  function genCopy(){
    var scene=$('cwScene').value, name=$('cwProduct').value, tone=$('cwTone').value;
    var p=(window.PRODUCTS||[]).find(function(x){return x.name===name})||{name:name,brand:'帝辇',desc:'专业沙龙护理'};
    var spec=p.desc.split('｜')[0].trim(), feat=p.desc.split('｜').slice(1).join(' ').trim()||'门店热销，稳定好用';
    var S=window.SITE;
    var t=tone==='亲切'?'老板们来店里看货都说这款顺手，':tone==='简洁'?'':(S.shortName+'选品建议：');
    var out='';
    if(scene==='moments') out='【'+p.brand+' · '+p.name+'】\n'+t+'规格 '+spec+'，'+feat+'。\n专为发廊日常作业挑选，洗护稳定、顾客接受度高。\n📍 批发价面议，欢迎到 '+S.address+' 看实物，营业 '+S.hours+'。\n📞 '+S.phone+'（线上不零售，实体门店专供）';
    else if(scene==='video') out='【30 秒口播脚本 · '+p.name+'】\n0-3s 钩子：「发廊选洗发水，最怕什么？顾客用完说干、说塌。」\n3-15s 痛点+产品：「看看这款 '+p.name+'，'+spec+'，'+feat+'，沙龙里用起来省事。」\n15-25s 信任：「我们在曲靖做美发用品批发，'+p.brand+' 是门店主推线，到店可以看实物、比一比。」\n25-30s 行动：「发廊老板想配货，来麒麟区君子兰看货，或打 '+S.phone+'，批发价面议。」\n（口播请如实描述，不使用绝对化功效词；画面标注「到店看货」）';
    else if(scene==='note') out='标题｜曲靖发廊老板选品笔记：'+p.brand+' 这款'+spec+'为什么回头客多\n\n正文｜\n最近到店试货，聊得最多的是「'+p.name+'」。\n规格：'+spec+'\n特点：'+feat+'\n适合：注重洗护稳定性与顾客体验的沙龙门店\n\n选品小建议：洗护看发质匹配，烫染看固色与修护搭配，大桶装更适合高频使用。\n📍 只看货不网购：'+S.address+'（'+S.hours+'）\n#曲靖美发 #发廊选品 #君子兰美发用品';
    else if(scene==='b2b') out='【发廊合作跟进消息】\n老板您好，我是曲靖君子兰美发用品的。上次聊到您店里洗护用量，给您推荐 '+p.brand+' 的「'+p.name+'」（'+spec+'，'+feat+'），发廊用起来比较稳。\n我们只做实体门店批发，价格按拿货量面议，方便的话您哪天到店看下实物？地址 '+S.address+'，营业 '+S.hours+'。\n电话 '+S.phone+'，不打扰您，有需要随时说～';
    else out='【社群护理知识分享】\n今日小知识：烫染后怎么选修护？\n看成分与发质匹配，比如「'+p.name+'」（'+spec+'，'+feat+'）适合作为沙龙护理搭配。\n小贴士：洗护别只看香型，先看头皮与发尾的不同需求，定期做蛋白或水光护理更稳。\n想看实物或配货的朋友可以到店交流，群里不零售、不倒卖，只聊选品与护理 🤝';
    $('cwOutput').textContent=out;
  }
  $('genCopy').onclick=genCopy;
  $('copyOut').onclick=function(){
    var txt=$('cwOutput').textContent;
    if(navigator.clipboard)navigator.clipboard.writeText(txt).then(function(){alert('已复制')});
    else{var ta=document.createElement('textarea');ta.value=txt;document.body.appendChild(ta);ta.select();document.execCommand('copy');ta.remove();alert('已复制')}
  };

  /* 线索表 */
  function renderLeads(){
    var list=window.AIChat.getLeads(), body=$('leadBody');
    if(!list.length){body.innerHTML='<tr><td colspan="6" style="color:var(--muted);text-align:center;padding:22px">暂无线索 —— 在右下角 AI 客服中咨询批发即可自动留资</td></tr>';return}
    body.innerHTML=list.map(function(l,i){
      return '<tr><td>'+esc(l.name)+'</td><td>'+esc(l.phone)+'</td><td>'+esc(l.type)+'</td><td>'+esc(l.intent)+'</td><td>'+esc(l.source)+'</td><td><select data-i="'+i+'" style="border:1px solid var(--line);border-radius:6px;padding:3px 5px;font-size:12px">'+
        ['待回访','已联系','已到店','已成交','暂不跟进'].map(function(s){return '<option'+(l.status===s?' selected':'')+'>'+s+'</option>'}).join('')+'</select></td></tr>';
    }).join('');
    body.querySelectorAll('select').forEach(function(sel){
      sel.onchange=function(){var all=window.AIChat.getLeads();all[+sel.dataset.i].status=sel.value;localStorage.setItem('jzl_leads_v2',JSON.stringify(all))};
    });
  }
  function esc(s){return String(s||'').replace(/[&<>"]/g,function(c){return {'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]})}
  window.refreshLeads=renderLeads;
  $('addLead').onclick=function(){
    var n=$('mLName').value.trim(),p=$('mLPhone').value.trim();if(!n||!p){alert('请填写称呼与电话');return}
    window.AIChat.addLead({name:n,phone:p,type:$('mLType').value.trim()||'未填写',intent:$('mLIntent').value,status:'待回访'});
    ['mLName','mLPhone','mLType'].forEach(function(id){$(id).value=''});renderLeads();
  };
  $('exportLeads').onclick=function(){
    var list=window.AIChat.getLeads();
    if(!list.length){alert('暂无线索可导出');return}
    var cols=['name','phone','type','intent','source','status','time'], head=['称呼','电话','门店类型','意向','来源','状态','时间'];
    var csv='\ufeff'+[head.join(',')].concat(list.map(function(l){return cols.map(function(c){return '"'+String(l[c]||'').replace(/"/g,'""')+'"'}).join(',')})).join('\n');
    var a=document.createElement('a');a.href=URL.createObjectURL(new Blob([csv],{type:'text/csv;charset=utf-8'}));
    a.download='君子兰询盘线索_'+new Date().toISOString().slice(0,10)+'.csv';a.click();
  };

  /* 技能养成 */
  function renderSkills(){
    var done=readJSON(LS_SKILLS,{});
    $('skillGrid').innerHTML=(window.SKILLS||[]).map(function(s,i){
      var pct=Math.round((done[i]||0)/3*100);
      return '<div class="skill-card"><div style="display:flex;justify-content:space-between;align-items:center;gap:8px"><h4>'+s.name+'</h4><button class="chip" data-s="'+i+'">＋ 打卡</button></div>'+
        '<p>'+s.why+'<br><span style="color:var(--gold-dark)">'+s.res+'</span></p>'+
        '<div class="progress"><i style="width:'+pct+'%"></i></div><span class="mini-note">已打卡 '+(done[i]||0)+'/3 次</span></div>';
    }).join('');
    $('skillGrid').querySelectorAll('button[data-s]').forEach(function(b){
      b.onclick=function(){var d=readJSON(LS_SKILLS,{}),k=b.dataset.s;d[k]=Math.min(3,(d[k]||0)+1);writeJSON(LS_SKILLS,d);renderSkills()};
    });
  }
  $('genSkillCard').onclick=function(){
    var done=readJSON(LS_SKILLS,{}), pool=(window.SKILLS||[]).map(function(s,i){return {s:s,i:i}}).filter(function(x){return (done[x.i]||0)<3});
    if(!pool.length){$('skillToday').innerHTML='🎉 10 项技能已全部完成 3 次打卡！可以自行复盘并定下一轮目标。';return}
    var pick=pool[Math.floor(Math.random()*pool.length)];
    $('skillToday').innerHTML='<b>今日微任务：'+pick.s.name+'</b><br>'+pick.s.task+'<br><span style="color:var(--muted)">资料方向：'+pick.s.res+'</span>';
  };

  /* 选品痛点诊断（点症状直接给方案） */
  var DIAG=[
    {key:'dandruff',label:'头皮屑多、头痒',tag:'症状 · 去屑止痒',title:'先分「控油去屑」还是「舒缓止痒」',
     intro:'油屑选含二硫化硒或净油配方，干屑头痒优先草本舒缓；建议洗护搭配头皮精华，连续使用 2–4 周观察。',
     match:function(p){return /去屑|止痒|二硫化硒|净油/.test(p.name+p.desc)},
     tip:'搭配建议：洗护 + 头皮精华，发廊可做头皮护理项目提升客单。'},
    {key:'oily',label:'出油快、发根塌',tag:'症状 · 控油蓬松',title:'控油不等于洗得越勤越好',
     intro:'选温和控油 + 蓬松型洗发水，护发素只涂发尾；发廊大桶装适合高频洗头场景。',
     match:function(p){return /控油|蓬松|净油/.test(p.name+p.desc)},
     tip:'搭配建议：控油洗发 + 蓬松弹力素，避免头皮过度清洁。'},
    {key:'damage',label:'烫染后干枯毛躁',tag:'症状 · 修护锁水',title:'烫染后重点是蛋白补强与锁水',
     intro:'蛋白霜/发膜做周期护理，免洗精油抚平毛躁；大桶蛋白护理适合发廊配套服务。',
     match:function(p){return /修护|蛋白|焕活|发膜|精油|果酸|柔顺|水润/.test(p.name+p.desc)},
     tip:'搭配建议：蛋白护理 + 免洗精油，按发质调整停留时间。'},
    {key:'hairloss',label:'断发、掉发多',tag:'症状 · 强韧健发',title:'先强韧发根，再谈护理',
     intro:'关注草本健发、姜汁养发与头皮护理精华；客观说明功效，不做医疗化承诺。',
     match:function(p){return /防脱|防断|健发|姜汁|强韧/.test(p.name+p.desc)},
     tip:'搭配建议：健发洗发 + 头皮喷雾精华，建议到店看实物与成分。'},
    {key:'bulk',label:'发廊大桶装配货',tag:'场景 · 大容量',title:'高频用量的大桶装选择',
     intro:'帝辇、滇草源、护手宝等均有 4L / 4.2L 发廊装，适合洗头位多的门店降本。',
     match:function(p){return p.cat==='大容量'||/4\.2L|4L|1L/.test(p.desc)},
     tip:'搭配建议：大桶洗护 + 小瓶精油/发膜做零售搭配，价格均面议。'},
    {key:'style',label:'造型定型与工具',tag:'场景 · 造型工具',title:'定型强度与工具怎么挑',
     intro:'干胶强定型、发蜡做纹理、弹力素护卷；电吹风看功率与无刷电机，电推剪看静音与续航。',
     match:function(p){return p.cat==='工具'||/定型|干胶|发蜡|发泥|弹力素|啫喱/.test(p.name+p.desc)},
     tip:'搭配建议：到店可现场试手感与风温，工具类是发廊高频耗材。'},
    {key:'star',label:'主推爆款怎么选',tag:'场景 · 主推品牌',title:'帝辇 + 滇草源，门店最稳的两条线',
     intro:'帝辇主打氨基酸洗护与蛋白修护，滇草源主打植萃洗护与头皮养护，先各挑 2–3 款试卖再放量。',
     match:function(p){return p.brand==='帝辇'||p.brand==='滇草源'},
     tip:'搭配建议：先小批量试单，看顾客反馈与复购再定长期配货结构。'},
    {key:'policy',label:'担心线上违规拿货',tag:'合规 · 批发政策',title:'只走线下门店批发，不线上成交',
     intro:'全线产品严禁网络上架、电商销售、私域倒卖、线上零售。看货、选品、报价、售后全部在实体门店人工完成。',
     match:function(){return false},
     tip:'到店流程：电话确认 → 到店看实物 → 面议报价 → 建立长期补货联系。'}
  ];
  function renderDiag(){
    $('diagChips').innerHTML=DIAG.map(function(d,i){return '<button class="chip'+(i===0?' active':'')+'" data-d="'+i+'">'+d.label+'</button>'}).join('');
    function show(i){
      var d=DIAG[i],items=(window.PRODUCTS||[]).filter(d.match).slice(0,4);
      var html='<div class="diag-head"><span class="diag-tag">'+d.tag+'</span><button class="btn btn-ghost btn-sm" id="diagAsk">问 AI 客服详情</button></div>'+
        '<h3>'+d.title+'</h3><p>'+d.intro+'</p>';
      if(items.length)html+='<div class="diag-list">'+items.map(function(p){
        return '<div class="diag-item"><b>'+p.name+'</b><span>'+p.brand+' · '+p.desc.split('｜')[0].trim()+'</span></div>';
      }).join('')+'</div>';
      html+='<div class="diag-tip"><span>💡 '+d.tip+'</span><span style="color:var(--muted);font-size:12px">批发价面议 · 到店看货</span></div>';
      $('diagBox').innerHTML=html;
      $('diagAsk').onclick=function(){window.AIChat.open(d.label+'，门店推荐哪些产品？')};
      $('diagChips').querySelectorAll('button').forEach(function(b){b.classList.toggle('active',+b.dataset.d===i)});
    }
    $('diagChips').querySelectorAll('button').forEach(function(b){b.onclick=function(){show(+b.dataset.d)}});
    show(0);
    // 常备推荐滚动条（静态真实数据，不伪造实时交易）
    var names=(window.PRODUCTS||[]).filter(function(p,i){return i%11===0}).slice(0,10).map(function(p){return p.brand+' · '+p.name});
    var line=names.concat(names).map(function(n){return '<span>'+n+'</span>'}).join('');
    $('tickerTrack').innerHTML=line;
  }

  /* 到店进货清单 */
  function renderVisit(){
    var boxes=$('visitChecklist').querySelectorAll('input'),done=0;
    try{var saved=JSON.parse(localStorage.getItem('jzl_visit_v2')||'[]');boxes.forEach(function(b,i){b.checked=!!saved[i];if(b.checked)done++})}catch(e){}
    function upd(){done=0;var arr=[];boxes.forEach(function(b,i){arr.push(b.checked);if(b.checked)done++});
      try{localStorage.setItem('jzl_visit_v2',JSON.stringify(arr))}catch(e){}
      $('visitProgress').style.width=(done/boxes.length*100)+'%';
      $('visitText').textContent=done+' / '+boxes.length+' 已完成'+(done===boxes.length?'，到店前准备齐了':'');
    }
    boxes.forEach(function(b){b.onchange=upd});upd();
  }

  /* FAQ 折叠 */
  var FAQS=[
    ['所有产品都支持线上购买或快递吗？','不支持。全线产品严禁网络上架、电商销售、私域倒卖、线上零售。所有看货、报价与合作均在实体门店人工完成。'],
    ['批发价怎么算？能在线报个价吗？','价格按品牌、规格、单次拿货量与长期合作方式确定，统一「批发价面议」。可在右下角 AI 客服留资或拨打 135-7742-0308 由店内专人回访。'],
    ['门店在哪里、几点营业？','云南省曲靖市麒麟区，周一至周日 9:00–20:00。页面「门店联系」区有一键高德导航。'],
    ['主推哪些品牌？','帝辇、滇草源为主推，云草舒（含面贴系列）为特色；完整保留原站 30+ 合作品牌与 119 款单品，可在品牌墙或商品目录里筛选。'],
    ['游戏乐园现在能玩吗？','能玩。「AI 游戏实验室」是独立页面（https://myjzl.com/games/ ），两款自研游戏：① STRIKE ZONE「6D 城市反恐精英枪战」：6 关剧情战役、180 秒连杀冲榜、同屏双人 1v1，电脑键鼠 / 手机横屏摇杆都能玩，地址 https://myjzl.com/games/strike-zone/ ；② LOOM-0「量子织机」：30 关稳定子量子解谜，支持每日挑战、玩家工坊造关与分享码，地址 https://myjzl.com/games/loom0/play/ 。两款都浏览器打开即玩、无需下载，进度保存在本机。'],
    ['AI 客服是真人吗？会收验证码吗？','是 AI 助手，基于门店商品与政策知识库自动应答，也可由店主配置自己的大模型。我们不收集密码、验证码或银行卡信息；涉及报价与合作一律转人工。'],
    ['AI 智能体工作台真能「自动赚钱」吗？','不承诺自动躺赚。它把获客应答、文案初稿、线索整理、每日任务与技能打卡自动化，人负责选品、报价、关系与验收；所有方法均遵守「严禁线上零售」声明。']
  ];
  function renderFAQ(){
    $('faqList').innerHTML=FAQS.map(function(f,i){
      return '<div class="faq-item"><button class="faq-q" type="button">'+f[0]+'<span class="arrow">+</span></button><div class="faq-a"><div class="faq-a-in">'+f[1]+'</div></div></div>';
    }).join('');
    var items=$('faqList').querySelectorAll('.faq-item');
    items.forEach(function(it){
      it.querySelector('.faq-q').onclick=function(){
        var open=it.classList.contains('open');
        items.forEach(function(z){z.classList.remove('open');z.querySelector('.faq-a').style.maxHeight='0px'});
        if(!open){it.classList.add('open');it.querySelector('.faq-a').style.maxHeight=it.querySelector('.faq-a-in').scrollHeight+'px'}
      };
    });
  }

  /* 移动端菜单 */
  $('menuBtn').onclick=function(){$('nav').classList.toggle('open')};
  $('nav').querySelectorAll('a').forEach(function(a){a.onclick=function(){$('nav').classList.remove('open')}});

  /* 初始化 */
  renderChips(); renderProducts(); renderPlaybooks(); renderTasks(); renderLeads(); renderSkills(); loadCfg();
  renderDiag(); renderVisit(); renderFAQ(); genCopy();
})();
