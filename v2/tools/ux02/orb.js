const orb=$('#orb'), bar=$('#bar'), chatPane=$('#chat')
const reduced=matchMedia('(prefers-reduced-motion: reduce)')
const roleColors={q:'#a566f6',n:'#528fff',a:'#9069fa',b:'#4acaaa',c:'#f98792'}
$('#orb img').src=assets.knot
function showActivity(){
  const job=db.pending.find(j=>j.chatId===current?.id)
  orb.classList.toggle('busy',!!job)
  orb.style.setProperty('--glow',roleColors[job?.from]||'#9780ed')
  orb.setAttribute('aria-label',!audio.paused?'停止语音':(job?names[job.from]+'正在回复，':'')+'星结菜单')
}
function flash(id){
  showActivity()
  if(reduced.matches)return
  const target=current?orb:document.querySelector('[data-room="'+CSS.escape(id)+'"] .badge')
  target?.animate([{filter:'none'},{filter:'drop-shadow(0 0 10px #926aff)'},{filter:'none'}],520)
}
audio.addEventListener('play',()=>{orb.classList.add('speaking');showActivity()})
audio.addEventListener('pause',()=>{orb.classList.remove('speaking');showActivity()})
function openOrb(chooser=false){
  orb.setAttribute('aria-expanded','true')
  sheet.classList.add('quick')
  const hint=db.dock.startsWith('top-')?'横拖换位 · 下拖到底部 · 长按选人':'短上滑回首页 · 拖到顶部停靠 · 长按选人'
  panel(chooser?'私聊':'星结',chooser?'<nav>'+partners()+'</nav>':
    '<div id="actions"><button id="toHome">'+icon('recent')+'消息首页</button><button id="toDM">'+icon('contacts')+'私聊</button><button id="toGroup">'+icon('add')+'建群</button></div><p>'+hint+'</p>')
  if(!chooser){
    $('#toHome').onclick=()=>{sheet.close();home()}
    $('#toDM').onclick=()=>openOrb(true)
    $('#toGroup').onclick=()=>{sheet.classList.remove('quick');$('#add').click()}
  }
}
sheet.addEventListener('close',()=>{
  sheet.classList.remove('quick')
  orb.setAttribute('aria-expanded','false')
})
sheet.addEventListener('click',e=>{
  if(e.target===sheet && !sheet.matches(':hover'))sheet.close()
})
function tap(){
  if(!audio.paused)stop()
  else openOrb()
}
const docks=['top-left','top-center','top-right','bottom-left','bottom-right']
function dockAt(position){
  db.dock=position
  chatPane.dataset.dock=position
  bar.classList.toggle('right',position==='bottom-right')
}
dockAt(docks.includes(db.dock)?db.dock:db.right?'bottom-right':'bottom-left')
let drag, flight
function clearDrag(){
  if(!drag)return
  clearTimeout(drag.timer)
  drag=null
  delete chatPane.dataset.preview
  orb.classList.remove('holding','dragging','returning')
  orb.style.removeProperty('transform')
  orb.style.removeProperty('--spot')
}
function settle(position){
  const before=orb.getBoundingClientRect()
  clearDrag()
  if(position!==db.dock){
    dockAt(position)
    save()
  }
  if(reduced.matches)return
  const after=orb.getBoundingClientRect()
  const dx=before.left-after.left, dy=before.top-after.top
  flight=orb.animate([{transform:'translate3d('+dx+'px,'+dy+'px,0)'},{transform:'none'}],
    {duration:330,easing:'cubic-bezier(.23,1.18,.5,1)'})
}
function cancelDrag(e){
  if(!drag || (e?.pointerId!=null&&e.pointerId!==drag.id))return
  if(drag.mode==='move')settle(db.dock)
  else clearDrag()
}
orb.oncontextmenu=e=>e.preventDefault()
orb.onpointerdown=e=>{
  if(!e.isPrimary||e.button!==0||drag)return
  e.preventDefault()
  orb.setPointerCapture(e.pointerId)
  const visible=orb.getBoundingClientRect()
  flight?.cancel()
  const box=orb.getBoundingClientRect()
  drag={id:e.pointerId,x:e.clientX,y:e.clientY,time:e.timeStamp,box,
    cx:visible.left+visible.width/2,cy:visible.top+visible.height/2,mode:'tap'}
  drag.timer=setTimeout(()=>{
    drag.mode='hold'
    orb.classList.add('holding')
  },500)
}
function track(e){
  if(e.pointerId!==drag?.id)return
  const dx=e.clientX-drag.x,dy=e.clientY-drag.y
  if(drag.mode!=='move'&&Math.hypot(dx,dy)<9)return
  clearTimeout(drag.timer)
  drag.mode='move'
  const bounds=chatPane.getBoundingClientRect()
  const {box,cx,cy}=drag
  const x=Math.max(bounds.left+box.width/2,Math.min(bounds.right-box.width/2,cx+dx))
  const y=Math.max(bounds.top+box.height/2,Math.min(bounds.bottom-box.height/2,cy+dy))
  const ratio=(x-bounds.left)/bounds.width
  const top=y<bounds.top+bounds.height/2
  drag.target=top?docks[Math.floor(ratio*3)]:ratio<.5?'bottom-left':'bottom-right'
  // Once the finger has travelled towards the header, returning through the
  // short swipe zone must not accidentally leave the conversation.
  if(top||dy < -140)drag.longMove=true
  drag.goHome=!drag.longMove&&db.dock.startsWith('bottom-')&&
    e.timeStamp-drag.time<=420&&dy<=-56&&Math.abs(dx)<-dy*.7
  if(drag.goHome)delete chatPane.dataset.preview
  else chatPane.dataset.preview=drag.target
  orb.classList.remove('holding')
  orb.classList.add('dragging')
  orb.classList.toggle('returning',drag.goHome)
  orb.style.setProperty('--spot',Math.max(5,Math.min(95,45+dx/3))+'%')
  orb.style.transform='translate3d('+(x-box.left-box.width/2)+'px,'+(y-box.top-box.height/2)+'px,0)'
}
orb.onpointermove=track
orb.onpointerup=e=>{
  if(e.pointerId!==drag?.id)return
  track(e)
  const {mode,target,goHome}=drag
  if(mode==='move'&&!goHome)return settle(target)
  clearDrag()
  if(mode==='tap')tap()
  if(mode==='hold')openOrb(true)
  if(goHome)home()
}
orb.onlostpointercapture=orb.onpointercancel=cancelDrag
orb.onclick=e=>{if(e.detail===0)tap()}
window.addEventListener('blur',cancelDrag)
window.addEventListener('resize',cancelDrag)
document.addEventListener('keydown',e=>{
  if(e.key!=='Escape'||sheet.open)return
  if(drag)return cancelDrag()
  if(!$('.search').hidden)$('#find').click()
  else if(current)home()
})
