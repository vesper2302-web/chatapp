Object.defineProperty(window,'localStorage',{value:sessionStorage});
const mode=location.search.slice(1), sleep=ms=>new Promise(r=>setTimeout(r,ms)), $=s=>document.getElementById(s), q=s=>document.querySelector(s);
const send=window.fetch.bind(window), errors=[], checks={}, posts=[], received=[], roles=[{id:'a',name:'甲',site:'chatgpt',state:'ready'},{id:'b',name:'乙',site:'gemini',state:'ready'}];
const total=['history','resume','arrival'].includes(mode)?48:6;
const msg=(n,content)=>({id:'m'+n,seq:n,type:n%2?'user':'assistant',roleId:n%2?undefined:'a',roleName:n%2?undefined:'甲',content:content||'模拟对话第 '+n+' 条，今天吃什么好呢？',createdAt:Date.now()-(total-n)*5200});
const list=Array.from({length:total},(_,i)=>msg(i+1));
if(mode==='timeout'){const real=window.setTimeout;window.setTimeout=(fn,ms,...args)=>real(fn,ms===90000?150:ms,...args)}
if(['recover','night'].includes(mode))Object.assign(list.at(-1),{status:'error',content:'⚠️ 未检测到回复 Gemini DOM: responses=0'});
if(mode==='longPress')list.at(-1).content='这是一条超过一屏的回复。'.repeat(120);
const others=roles.map(r=>({...r,id:'other'+r.id,name:mode==='differentRoles'?'新'+r.name:r.name}));
const storeFixture={rolesById:Object.fromEntries([...roles,...others].map(r=>[r.id,{...r,chatId:roles.includes(r)?'one':'two'}]))};
if(mode==='voice')for(const n of [4,6])list[n-1].voice={state:'ready',explicit:true};
if(mode==='preview')list.at(-1).attachments=[{id:'photo',type:'image',fileName:'sample.png',mimeType:'image/png'}];
let socket, delayed=false, disconnected=false, postPending=false, historyLoads=0;
window.addEventListener('error',e=>errors.push(e.message));
window.addEventListener('unhandledrejection',e=>errors.push(String(e.reason)));
window.prompt=()=>''; window.WebSocket=class {constructor(){socket=this}close(){}send(){}};
function wave(){
 const bytes=new Uint8Array(44+48000*4),v=new DataView(bytes.buffer);
 for(const [k,s] of [[0,'RIFF'],[8,'WAVEfmt '],[36,'data']])bytes.set(new TextEncoder().encode(s),k);
 for(const [k,n] of [[4,bytes.length-8],[16,16],[24,24000],[28,48000],[40,bytes.length-44]])v.setUint32(k,n,true);
 for(const [k,n] of [[20,1],[22,1],[32,2],[34,16]])v.setUint16(k,n,true);
 return new Response(bytes,{headers:{'Content-Type':'audio/wav'}})
}
window.fetch=async(url,options={})=>{
 const p=new URL(url,location.href).pathname;
 if(mode==='pageError'&&p==='/v1/chats/two/messages')return Response.json({error:{message:'test'}},{status:503});
 if(mode==='roomError'&&p==='/v1/chats/two'||p.endsWith('/resync')||mode==='historyError'&&p.endsWith('/messages')&&!historyLoads++)return Response.json({error:{message:'Gemini DOM: responses=0'}},{status:503});
 if(p==='/v1/status')return Response.json({daemonConnected:true,extensionConnected:true,browserReady:true});
 if(p==='/v1/chats')return Response.json({chats:[{id:'one',name:'群一'},{id:'two',name:'群二'}]});
 if(p.endsWith('/activate'))return Response.json({});
 if(p.endsWith('/tts'))return wave();
 if(p.endsWith('/attachments/photo'))return send('/avatar-gpt.png');
 if(/^\/v1\/chats\/(one|two)$/.test(p)){
  const second=p.endsWith('two');if(second&&['race','sameRoles','differentRoles'].includes(mode))await sleep(560);
  return Response.json({id:second?'two':'one',name:second?'群二':'群一',roles:second?others:roles,lastSeq:second?1:list.length})
 }
 if(p.endsWith('/messages')){
  if(options.method==='POST'){
    const input=JSON.parse(options.body);posts.push({p,...input});postPending=true;
    if(mode==='timeout')return new Promise((_,reject)=>options.signal.addEventListener('abort',()=>reject(Error('timeout'))));
    if(mode==='typingError'){await sleep(380);throw Error('offline')}
    if(mode==='editRetry'&&posts.length===1)throw Error('offline');
    await sleep(mode==='typing'?600:120);postPending=false;
    if(disconnected)throw Error('模拟离线');
    if(mode!=='race')try{for(const id of input.targetRoleIds)requireRole(storeFixture,p.split('/')[3],id)}catch(e){checks.rejected=e.message;return Response.json({error:{code:'role_not_found',message:e.message}},{status:404})}
    if(!received.includes(input.clientMessageId))received.push(input.clientMessageId);
    if(mode==='retry'&&posts.length===1)throw Error('模拟服务器已接收但回执丢失');
    return Response.json({messageId:'posted'+posts.length,seq:list.length+1,deliveries:[]},{status:202});
  }
  historyLoads++;
  return Response.json({messages:p.includes('/two/')?[msg(1,'这是群二')]:list,hasMore:false})
 }
 return new Response(null,{status:404})
};
function draft(text){$('msgInput').value=text;$('msgInput').dispatchEvent(new Event('input',{bubbles:true}))}
const tap=id=>$(id).click(),shown=id=>!!$(id).getClientRects().length;
function chooseRoom(id){tap('orb');tap('btnChatPicker');q('[data-pick-chat="'+id+'"]').click()}
const fire=m=>socket.onmessage({data:JSON.stringify({chatId:'one',type:'message.created',data:m})});
const back=()=>window.starBack();
const rows=()=>document.querySelectorAll('.msg-wrap').length;
function touch(node,type,x,y){
 const e=new Event(type,{bubbles:true});Object.defineProperty(e,'touches',{value:type==='touchend'?[]:[{clientX:x,clientY:y}]});node.dispatchEvent(e)
}
async function pick(count){
 const data=new DataTransfer(),blob=await (await send('/avatar-gpt.png')).blob();
 for(let i=0;i<count;i++)data.items.add(new File([blob],'pic'+i+'.png',{type:'image/png'}));
 $('imageInput').files=data.files;$('imageInput').dispatchEvent(new Event('change',{bubbles:true}));await sleep(400)
}
function status(visibility){
 Object.defineProperty(document,'visibilityState',{configurable:true,value:visibility});
 document.dispatchEvent(new Event('visibilitychange'))
}
async function run(){
 for(let i=0;i<50&&!socket;i++)await sleep(20);
 await sleep(270);
 if(mode==='historyError'){
   checks.error=shown('historyProblem');checks.welcome=shown('emptyState');tap('retryHistory');await sleep(380);checks.recovered=rows()===6&&!shown('historyProblem');return true
 }
 if(!socket||rows()!==total||$('chatTitle').textContent!=='群一')throw Error('initial state '+rows()+' '+$('chatTitle').textContent);
 const input=$('msgInput'), t=$('timeline'), last=q('.msg-wrap:last-child .bubble');
 switch(mode){
 case 'night':
 case 'recover':
   if(mode==='night')document.documentElement.dataset.theme='dark';
   q('[data-message-action=resync]').click();await sleep(320);checks.toast=$('toast').textContent;checks.raw=document.body.innerText.includes('Gemini DOM');checks.enabled=!q('[data-message-action=resync]').disabled;break;
 case 'timeout':
  draft('别丢了');tap('btnSend');await sleep(380);checks.retained=input.value;checks.enabled=!$('btnSend').disabled;break;
 case 'editRetry':
  draft('修改前');tap('btnSend');await sleep(260);draft('修改后');tap('btnSend');await sleep(350);checks.distinct=posts[0]?.clientMessageId!==posts[1]?.clientMessageId;checks.received=received.length;break;
 case 'typingError':
  draft('晚安');tap('btnSend');await sleep(80);draft(input.value+'明天见');await sleep(450);checks.text=input.value;checks.enabled=!$('btnSend').disabled;break;
 case 'pageError':
 case 'roomError':
   draft('只发给群一');chooseRoom('two');await sleep(650);checks.title=$('chatTitle').textContent;checks.retained=input.value;checks.count=rows();checks.enabled=!$('btnSend').disabled;break;
 case 'typing':
  draft('第一条');tap('btnSend');tap('btnSend');await sleep(130);
  checks.pending=postPending;checks.editable=!input.disabled&&!input.readOnly;
  checks.empty=input.value==='';input.focus();for(const char of '下一条还没写完'){draft(input.value+char);await sleep(22)}await sleep(650);
  checks.posts=posts.length;checks.secondDraft=input.value;checks.firstDelivered=received.length;break;
 case 'retry':
  draft('只发送一次');tap('btnSend');await sleep(250);
  checks.failureRetains=input.value;tap('btnSend');await sleep(280);
  checks.attempts=posts.length;checks.uniqueIds=received.length;checks.visibleSent=rows()-total;break;
 case 'offline':
  disconnected=true;draft('先别丢掉我');await pick(1);tap('btnSend');await sleep(300);
  checks.savedText=input.value;checks.savedImages=document.querySelectorAll('.draft-image').length;
  disconnected=false;tap('btnSend');await sleep(320);
  checks.received=received.length;checks.imageCount=posts.at(-1)?.images?.length;checks.cleared=!shown('draftImages')&&input.value==='';break;
 case 'compose':
  draft('ni hao');input.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',isComposing:true,bubbles:true}));
  draft('你好');input.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',shiftKey:true,bubbles:true}));
  await sleep(200);checks.unwanted=posts.length;input.setSelectionRange(1,1);tap('smile');$('emojis').firstElementChild.click();
  checks.insert=input.value;tap('audience');q('[data-target="b"]').click();tap('audience');tap('btnNextVoice');tap('btnSend');await sleep(320);
  checks.targets=posts[0]?.targetRoleIds;checks.voice=posts[0]?.voiceRoleIds;checks.voiceReset=$('btnNextVoice').getAttribute('aria-pressed');break;
 case 'images':
  await pick(5);checks.selected=document.querySelectorAll('.draft-image').length;checks.notice=$('toast').textContent;
  q('[data-remove-image]').click();draft('请看图');tap('btnSend');await sleep(450);checks.sent=posts[0]?.images?.length;checks.text=posts[0]?.text;break;
 case 'switch':
  draft('仅群一可见的草稿');await pick(1);chooseRoom('two');await sleep(360);
  checks.room=$('chatTitle').textContent;checks.draftHere=input.value;checks.imagesHere=shown('draftImages');checks.canSend=!$('btnSend').disabled;
  draft('群二的草稿');chooseRoom('one');await sleep(360);checks.returnDraft=input.value;checks.returnImages=shown('draftImages');break;
 case 'longPress':{
  t.dispatchEvent(new WheelEvent('wheel',{deltaY:-100}));t.scrollTop-=820;await sleep(320);
  const bounds=last.getBoundingClientRect();checks.bounds=[bounds.top,bounds.bottom];checks.hit=last.contains(document.elementFromPoint(165,400));
  touch(last,'touchstart',165,400);await sleep(540);touch(last,'touchend');await sleep(220);
  const menu=$('bubbleMenu').getBoundingClientRect();checks.visible=shown('bubbleMenu');checks.menu=[menu.top,menu.bottom];checks.screen=innerHeight;checks.userSelect=getComputedStyle(last).userSelect;break}
 case 'photoFocus':
  input.focus();$('btnAddImage').focus();tap('btnAddImage');$('btnChoosePhotos').focus();$('imageInput').addEventListener('click',e=>e.preventDefault());tap('btnChoosePhotos');await pick(1);
  checks.photo=shown('draftImages');checks.focus=input===document.activeElement;break;
 case 'sameRoles':
 case 'differentRoles':
 case 'race':
  chooseRoom('two');await sleep(100);checks.title=$('chatTitle').textContent;checks.oldMessage=!!q('[data-msg-id=m6]');
  draft('看到的还是群一');tap('btnSend');await sleep(700);checks.destination=posts[0]?.p;checks.target=posts[0]?.targetRoleIds;checks.end=$('chatTitle').textContent;
  checks.retained=input.value;checks.accepted=received.length;
  if(checks.retained){tap('btnSend');await sleep(350);checks.resent=posts[1]?.text;checks.newTargets=posts[1]?.targetRoleIds;checks.acceptedAfterRetry=received.length}break;
 case 'refresh':
  if(!sessionStorage.getItem('reopening')){
    draft('等我回来继续写');sessionStorage.setItem('reopening','true');tap('orb');tap('btnActivate');return false
  }
  checks.reloaded=true;checks.draft=input.value;break;
 case 'small':
  draft('多行草稿\n'.repeat(8));tap('audience');window.frameElement.height='370';await sleep(340);
  const dock=q('footer').getBoundingClientRect();
  checks.dockInView=dock.top>=0&&dock.bottom<=innerHeight;checks.horizontal=$('targets').scrollWidth-$('targets').clientWidth;
  checks.back=back();checks.targetsClosed=!shown('targets');window.frameElement.height='700';await sleep(300);
  checks.draftPreserved=input.value.length>0;checks.bottomGap=Math.round(q('footer').getBoundingClientRect().top-last.getBoundingClientRect().bottom);break;
 case 'settings':
  tap('orb');checks.orbBack=back()&&!shown('chatPanel');tap('orb');tap('btnSettings');
  checks.settingsBack=back()&&!shown('settingsSheet');
  tap('orb');tap('btnSettings');tap('btnOpenPairing');checks.pairingVisible=shown('pairingModal');
  checks.pairBack=back();checks.pairRemaining=shown('pairingModal');break;
 case 'history':
  t.dispatchEvent(new WheelEvent('wheel',{deltaY:-100}));t.scrollTop=t.scrollHeight*.35;await sleep(400);
  const mark=t.scrollTop;await fire({...msg(49,'先别打断我'),type:'assistant',roleId:'a'});await sleep(310);
  checks.displacement=t.scrollTop-mark;checks.tip=shown('btnScrollBottom');tap('btnScrollBottom');await sleep(1250);
  checks.bottom=Math.round(t.scrollHeight-t.clientHeight-t.scrollTop);checks.tipGone=!shown('btnScrollBottom');break;
 case 'resume':
  draft('后台草稿');status('hidden');await sleep(180);
  const extra={...msg(49,'离线期间新消息'),type:'assistant',roleId:'a'};list.push(extra);
  status('visible');await sleep(380);await fire(extra);await sleep(200);
  checks.historyLoads=historyLoads;checks.count=rows();checks.matchingRows=document.querySelectorAll('[data-msg-id=m49]').length;checks.draft=input.value;break;
 case 'voice':
  q('[data-voice-play=m4]').click();await sleep(360);checks.playing=$('orb').classList.contains('on-air');
  q('[data-voice-text=m4]').click();checks.transcript=!!q('.voice-transcript-card');
  q('[data-voice-play=m6]').click();await sleep(320);checks.second=q('.voice-play.is-playing')?.dataset.voicePlay;checks.players=document.querySelectorAll('audio').length;
  const player=q('audio'),start=player?.currentTime;status('hidden');await sleep(510);
  checks.hiddenPlayback=!!player&&!player.paused&&player.currentTime>start;
  status('visible');await sleep(140);tap('orb');await sleep(130);checks.stopped=player?.paused;break;
 case 'quote':
  touch(last,'touchstart',80,120);touch(last,'touchmove',80,150);await sleep(450);checks.dragSuppresses=!shown('bubbleMenu');touch(last,'touchend');
  touch(last,'touchstart',80,120);await sleep(460);touch(last,'touchend');checks.longPress=shown('bubbleMenu');checks.returnHandled=back();checks.menuRemains=shown('bubbleMenu');
  if(!shown('bubbleMenu'))last.dispatchEvent(new MouseEvent('contextmenu',{bubbles:true}));
  tap('btnBubbleQuote');draft('这条');tap('btnSend');await sleep(320);checks.sentQuote=posts[0]?.replyToMessageId;break;
 case 'preview':
  q('[data-attachment-id=photo]').click();await sleep(220);checks.preview=$('imageLightbox').open;checks.back=back();checks.closed=!$('imageLightbox').open;
  tap('btnAddImage');checks.photo=shown('photoMenu');checks.photoBack=back()&&!shown('photoMenu');break;
 case 'arrival':
  draft('下一句');await fire({...msg(49,'正在打字时的新消息'),roleId:'a',type:'assistant'});await sleep(420);
  checks.draft=input.value;checks.gap=Math.round(t.scrollHeight-t.scrollTop-t.clientHeight);checks.count=rows();
  tap('orb');tap('btnNewChat');checks.confirm=$('newChatDialog').open;checks.cancel=back()&&!$('newChatDialog').open;checks.noLoss=rows()===49;break;
 }
 return true
}
window.addEventListener('load',async()=>{let report=true;try{report=await run()}catch(e){errors.push(String(e))}if(report)await send('/report',{method:'POST',body:JSON.stringify({mode,checks,errors})})});
