const $ = s=>document.querySelector(s)
const feed=$('#feed'), input=$('textarea'), sheet=$('dialog'), options=$('#options')
const icons={
 add:'M12 5v14M5 12h14',close:'M6 6l12 12M18 6L6 18',back:'M15 5l-7 7 7 7',
 recent:'M21 11.5c0 5-4 8.5-9 8.5a11 11 0 0 1-4-.8L3 21l1.2-5C.2 8.8 6 3 12 3c5 0 9 3.5 9 8.5ZM8 11.5h.1m3.9 0h.1m3.9 0h.1',
 contacts:'M15 8a4 4 0 1 1-8 0 4 4 0 1 1 8 0M3.5 20v-1c0-6 15-6 15 0v1M18 5q5 3 0 6M20 15q2 1 2 4',
 search:'M17 10a7 7 0 1 1-14 0 7 7 0 1 1 14 0M15 15l6 6',
 face:'M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0M8 10h.1m7.8 0h.1M8 15q4 4 8 0',
 send:'M12 19V5M5 12l7-7 7 7',pin:'M9 3h6l-1 7 4 5H6l4-5zM12 15v6',
 group:'M10 9a3 3 0 1 1-6 0 3 3 0 1 1 6 0M2 18q0-7 10-3M15 6q6 3 0 6M15 15q6 0 6 4',
}
const icon = name=>'<svg aria-hidden="true" viewBox="0 0 24 24"><path d="'+icons[name]+'"/></svg>'
const esc = s=>s.replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;')
const clock = t=>new Date(t).toTimeString().slice(0,5)
const avatar = p=>assets[p]?'<img class="avatar" alt="" src="'+assets[p]+'">':
  '<span class="avatar '+p+'">'+names[p].slice(-3)+'</span>'
const portrait = r=>r.roles.length===1?avatar(r.roles[0]):
  '<span class="stack">'+r.roles.slice(0,3).map(avatar).join('')+'</span>'
const key='xingyu.ux02.mock.v3'
let db, current
try { db=JSON.parse(sessionStorage.getItem(key)) } catch {}
db ??= initial()
function save(){try { sessionStorage.setItem(key,JSON.stringify(db)) } catch {}}
const audio = new Audio(assets.voice)
function stop(){
  audio.pause()
  audio.currentTime=0
  $('.playing')?.classList.remove('playing')
}
audio.onended=stop
$('#mark').src=assets.knot
for(const id of ['add','close','back','face','send'])
  $('#'+id).insertAdjacentHTML('afterbegin',icon(id))
$('.search').insertAdjacentHTML('afterbegin',icon('search'))
const query=$('input[type=search]')
const badge=n=>n?'<b class="badge">'+(n>99?'99+':n)+'</b>':''
function contact(p,check=false){
  return '<'+(check?'label':'button')+' class="row" data-person="'+p+'">'+avatar(p)+
    '<span class="copy"><strong>'+names[p]+'</strong><small>'+
    (p==='q'?'ChatGPT':p==='n'?'Gemini':'模拟成员 · 型号待核实')+'</small></span>'+
    (check?'<input type="checkbox" value="'+p+'">':'')+'</'+(check?'label':'button')+'>'
}
function list(){
  const q=query.value.trim().toLowerCase()
  const rooms=Object.values(db.rooms)
  const matches=s=>s.toLowerCase().includes(q)
  const latest=r=>r.messages.at(-1)?.time??r.created
  const html=rooms.filter(r=>matches(r.name)||r.roles.some(p=>matches(names[p])))
      .sort((a,b)=>(b.id==='home')-(a.id==='home')||latest(b)-latest(a))
      .map(r=>{
        const m=r.messages.at(-1),group=r.roles.length>1
        const prefix=group&&m&&m.from!=='me'?names[m.from]+' · ':''
        const text=!m?'一起聊点什么吧':m.kind==='voice'?'[语音] 2″':m.kind==='text'?m.text:'[表情]'
        return '<button class="row" data-room="'+r.id+'">'+portrait(r)+
          '<span class="copy"><strong><span>'+esc(r.name)+'</span>'+(r.id==='home'?icon('pin'):group?icon('group'):'')+
          '</strong><small>'+(r.draft?'<em>[草稿]</em> '+esc(r.draft):prefix+esc(text))+
          '</small></span><span class="meta">'+clock(latest(r))+badge(r.unread)+'</span></button>'
      }).join('')
  $('#list').innerHTML=html||'<p>没有找到匹配的会话或联系人</p>'
}
function home(){
  const previous=current
  const start=previous && headerPortrait()?.getBoundingClientRect()
  stop()
  if(current){current.top=atEnd()?null:feed.scrollTop;save()}
  current=null
  $('#chat').hidden=true
  $('#inbox').hidden=false
  query.value=''
  search(false)
  list()
  if(start)flyPortrait(start,roomPortrait(previous.id))
}
function roomPortrait(id){
  return document.querySelector('[data-room="'+CSS.escape(id)+'"]')?.firstElementChild
}
function headerPortrait(){
  return ($('#centerPortrait').offsetWidth ? $('#centerPortrait') : $('#title')).firstElementChild
}
function flyPortrait(start,to){
  if(!start?.width||!to||matchMedia('(prefers-reduced-motion: reduce)').matches)return
  const end=to.getBoundingClientRect()
  if(!end.width||end.top>innerHeight||end.bottom<0)return
  const ghost=to.cloneNode(true)
  ghost.setAttribute('aria-hidden','true')
  Object.assign(ghost.style,{position:'fixed',left:end.left+'px',top:end.top+'px',
    pointerEvents:'none',zIndex:10,transformOrigin:'top left'})
  document.body.append(ghost)
  to.animate([{opacity:0},{opacity:0,offset:.72},{opacity:1}],350)
  const flight=ghost.animate([
    {transform:'translate('+(start.left-end.left)+'px,'+(start.top-end.top)+'px) scale('+start.width/ghost.offsetWidth+')'},
    {transform:'scale('+end.width/ghost.offsetWidth+')'}
  ],{duration:350,easing:'cubic-bezier(.22,.76,.3,1)'})
  flight.finished.finally(()=>ghost.remove())
}
function dm(p){
  const id='dm-'+p
  db.rooms[id]??=room(id,names[p],[p])
  enter(id)
}
function pick(e){
  const p=e.target.closest('button[data-person]')?.dataset.person
  if(p)dm(p)
}
$('#list').onclick=e=>{
  const id=e.target.closest('[data-room]')?.dataset.room
  if(id)enter(id)
  else pick(e)
}
function partners(){
  return Object.keys(names).map(p=>'<button data-person="'+p+'" aria-label="私聊'+names[p]+'">'+avatar(p)+'<span>'+names[p]+'</span></button>').join('')
}
$('#friends').innerHTML=partners()
$('#friends').onclick=pick
function search(show){
  $('.search').hidden=!show
  $('#friends').hidden=show
  $('#find').innerHTML=icon(show?'close':'search')
  if(show)query.focus()
  else query.value=''
}
$('#find').onclick=()=>{search($('.search').hidden);list()}
query.oninput=list
$('#back').onclick=()=>home()
$('#close').onclick=()=>sheet.close()
function panel(title,html){
  $('h2').textContent=title
  options.innerHTML=html
  sheet.showModal()
}
$('#add').onclick=()=>{
  panel('发起群聊','<input id="groupName" maxlength="30" placeholder="群名称（选填）" aria-label="群名称">'+
    Object.keys(names).map(p=>contact(p,true)).join('')+'<button class="primary" disabled>至少选择两位成员</button>')
  const selected=()=>Array.from(options.querySelectorAll(':checked'),el=>el.value)
  const go=$('.primary')
  options.onchange=()=>{
    const count=selected().length+1
    go.disabled=count<3
    go.textContent=go.disabled?'至少选择两位成员':'创建 '+count+' 人群'
  }
  go.onclick=()=>{
    const roles=selected(),id='group-'+crypto.randomUUID()
    db.rooms[id]=room(id,$('#groupName').value.trim()||roles.map(p=>names[p]).join('、'),roles)
    enter(id)
  }
}
sheet.onclose=()=>{options.onchange=null}
$('#title').onclick=()=>panel('会话成员 · 含我 '+(current.roles.length+1)+' 人',
  '<p>点头像单聊 · 仅本地模拟</p>'+current.roles.map(p=>contact(p)).join(''))
$('#centerPortrait').onclick=$('#title').onclick
options.onclick=pick
function network(){
  document.querySelectorAll('.net').forEach(b=>{
    b.textContent=db.online?'预览':'断网'
    b.classList.toggle('offline',!db.online)
    b.onclick=()=>{
      panel('本地预览','<p>所有成员和消息均为模拟，语音为示例音。<br>断网时可写草稿，重连后补收回复。</p><button class="primary">'+(db.online?'模拟断网':'恢复连接')+'</button>')
      $('.primary').onclick=()=>{
        sheet.close()
        db.online=!db.online
        if(db.online)replay()
        network()
        save()
      }
    }
  })
  updateInput()
}

function bubble(m){
  const mine=m.from==='me'
  const body=m.kind==='text'?'<div class="bubble">'+esc(m.text)+'</div>':
    m.kind==='voice'?'<button class="bubble voice" aria-label="播放语音">▶ &nbsp; ııΙıΙΙııΙı &nbsp; 2″</button><details><summary>原文</summary>'+esc(m.text)+'</details>':
    '<img class="sticker" src="'+assets[m.kind]+'" alt="'+esc(m.text)+'">'
  return '<article data-seq="'+m.seq+'" class="'+(mine?'mine':'')+'">'+
    (mine?'':'<button data-person="'+m.from+'" aria-label="私聊'+names[m.from]+'">'+avatar(m.from)+'</button>')+
    '<div>'+(mine?'':'<small>'+names[m.from]+'</small>')+body+'</div></article>'
}
feed.onclick=async e=>{
  pick(e)
  const v=e.target.closest('.voice')
  if(!v)return
  const playing=v.classList.contains('playing')
  stop()
  if(!playing){
    v.classList.add('playing')
    try{await audio.play()}catch{stop();v.textContent='播放失败，点此重试'}
  }
}
function atEnd(){return feed.scrollHeight-feed.clientHeight-feed.scrollTop<8}
function readState(){
  if(!current)return
  if(atEnd()&&!document.hidden){
    current.top=null
    current.unread=0
  }else current.top=feed.scrollTop
  $('#jump').hidden=!current.unread
  $('#jump').textContent=current.unread+' 条新消息 ↓'
  save()
}
function bottom(){feed.scrollTop=feed.scrollHeight;readState()}
feed.onscroll=readState
$('#jump').onclick=bottom
document.onvisibilitychange=readState
// The keyboard resizes the scrollport. Keep the reader's position unless pinned.
new ResizeObserver(()=>{
  if(current && current.top===null && !atEnd()) bottom()
}).observe(feed)
function enter(id){
  const start=!current&&($('#friends [data-person="'+id.slice(3)+'"]')?.contains(document.activeElement)
    ?document.activeElement.firstElementChild:roomPortrait(id))?.getBoundingClientRect()
  if(sheet.open)sheet.close()
  if(current)home()
  current=db.rooms[id]
  $('#inbox').hidden=true
  $('#chat').hidden=false
  $('#stickers').hidden=true
  $('#title').innerHTML=portrait(current)+'<span>'+esc(current.name)+(current.roles.length>1?' ('+(current.roles.length+1)+')':'')+'</span>'
  $('#centerPortrait').innerHTML=portrait(current)
  $('#title').title=current.name
  input.value=current.draft
  feed.innerHTML='<p>本地模拟 · '+(current.messages.length?clock(current.messages[0].time):'新会话')+'</p>'+current.messages.map(bubble).join('')
  updateInput()
  feed.scrollTop=current.top??feed.scrollHeight
  readState()
  showActivity()
  flyPortrait(start,headerPortrait())
}
function deliver(m){
  const r=db.rooms[m.chatId]
  if(!db.online||!receive(r,m))return
  if(r===current){
    const follow=atEnd()
    const next=Array.from(feed.querySelectorAll('article')).find(el=>Number(el.dataset.seq)>m.seq)
    if(next)next.insertAdjacentHTML('beforebegin',bubble(m))
    else feed.insertAdjacentHTML('beforeend',bubble(m))
    if(follow)bottom()
    else readState()
  }else if(!current)list()
  if(m.from!=='me')flash(m.chatId)
  save()
}
function replay(){
  for(const r of Object.values(db.rooms)){
    // Include the last acknowledged message to exercise duplicate delivery.
    for(const m of (db.logs[r.id]||[]).slice(Math.max(0,r.lastSeq-1)))deliver(m)
  }
}
function schedule(job){
  setTimeout(()=>{
    db.pending.splice(db.pending.indexOf(job),1)
    deliver(append(db,job.chatId,job.from,job.text))
    showActivity()
    save()
  },Math.max(0,job.due-Date.now()))
}
function send(kind='text',text=input.value.trim()){
  if(!current||!text||!db.online)return
  const {id,roles}=current
  if(kind==='text')input.value=current.draft=''
  $('#stickers').hidden=true
  updateInput()
  deliver(append(db,id,'me',text,kind))
  bottom()
  const from=roles[(current.messages.filter(m=>m.from==='me').length-1)%roles.length]
  const job={chatId:id,from,text:({q:'好呀，算我一个～',n:'我在听呢，慢慢说。',a:'我想到了一个小点子。',b:'要不要一起试试看？',c:'好，我先记下来。'})[from],due:Date.now()+2000}
  db.pending.push(job)
  showActivity()
  schedule(job)
  save()
}
function updateInput(){
  input.style.height='auto'
  input.style.height=Math.min(112,input.scrollHeight)+'px'
  $('#send').disabled=!db.online||!input.value.trim()
  input.placeholder=db.online?'说点什么…':'断网中，可以写草稿'
  $('#face').disabled=!db.online
  if(!db.online)$('#stickers').hidden=true
}
input.oninput=()=>{
  const follow=atEnd()
  current.draft=input.value
  updateInput()
  if(follow)bottom()
  save()
}
input.onkeydown=e=>{
  if(e.key==='Enter'&&!e.shiftKey&&!e.isComposing){e.preventDefault();send()}
}
$('#send').onclick=()=>send()
$('#face').onclick=()=>{
  const follow=atEnd()
  $('#stickers').hidden=!$('#stickers').hidden
  if(follow)bottom()
}
for(const [kind,title] of [['heart','比心'],['blanket','裹被子']]){
  const b=document.createElement('button')
  b.innerHTML='<img class="sticker" src="'+assets[kind]+'" alt="'+title+'">'
  b.onclick=()=>send(kind,title)
  $('#stickers').append(b)
}
home()
network()
db.pending.forEach(schedule)
