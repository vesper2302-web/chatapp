const mode=location.search.slice(1),cycle=performance.getEntriesByType('navigation')[0]?.type==='reload'?2:1;
const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms)), $=id=>document.getElementById(id);
const roles=[{id:'a',name:'甲',site:'chatgpt',state:'ready'},{id:'b',name:'乙',site:'gemini',state:'ready'}];
const count=mode==='short'?2:mode==='empty'?0:mode==='almost'?7:24;
const messages=Array.from({length:count},(_,i)=>({id:'m'+i,seq:i+1,roleId:'a',createdAt:Date.now()-(count-i)*12000,type:i%2?'assistant':'user',content:'第 '+(i+1)+' 条模拟消息，用于标记聊天位置。'}));
const send=window.fetch.bind(window),errors=[];
let done=false,readyAt,firstSeen,lastSeen;
window.addEventListener('error',e=>errors.push(e.message));
window.prompt=()=>'';
window.WebSocket=class{close(){}send(){}};
window.fetch=async url=>{
 const p=new URL(url,location.href).pathname;
 if(p==='/v1/status')return Response.json({daemonConnected:true,extensionConnected:mode!=='notice',browserReady:true})
 if(p==='/v1/chats')return Response.json({chats:[{id:'test',name:'隔离测试'},...(mode==='switch'?[{id:'other',name:'模拟房间'}]:[])]})
 if(p==='/v1/chats/test'||p==='/v1/chats/other')return Response.json({id:p.split('/').pop(),name:p.endsWith('other')?'模拟房间':'隔离测试',roles,lastSeq:count})
 if(p.endsWith('/messages')){
  await sleep(cycle===1?480:180);
  done=true;readyAt=performance.now();
  return mode==='failed'?Response.json({error:{message:'模拟加载失败'}},{status:503}):Response.json({messages,hasMore:false})
 }
 return new Response(null,{status:404})
}
function visible(){return !!$('emptyState')?.getClientRects().length}
function trace(){
 if(!done&&visible()){firstSeen??=performance.now();lastSeen=performance.now()}
 if(!done)requestAnimationFrame(trace)
}
requestAnimationFrame(trace);
window.addEventListener('load',async()=>{
 const t=$('timeline'),orb=$('orb'),k=mode==='keyboard';
 const until=Date.now()+1300;while(!done&&Date.now()<until)await sleep(15);
 await sleep(220);
 if(['history','notice','nearTop'].includes(mode)){
  t.dispatchEvent(new WheelEvent('wheel',{deltaY:-100}));
  t.scrollTop=mode==='nearTop'?12:Math.floor(t.scrollTop*.4);await sleep(310)
 }
 if(k){$('msgInput').focus();window.frameElement.height='533';await sleep(250)}
 const rows=[...document.querySelectorAll('.msg-wrap')];
 const anchor=rows.find(r=>{const y=r.getBoundingClientRect().top;return y>=230&&y<470})||rows.at(-1);
 const y=[],padding=[],pos=[],height=[],panel=[];
 function sample(){
  y.push(anchor?Math.round(anchor.getBoundingClientRect().top):null);
  padding.push(parseFloat(getComputedStyle(t).paddingTop));pos.push(Math.round(t.scrollTop));
  height.push(t.clientHeight);panel.push($('chatPanel').offsetHeight)
 }
 sample();
 let traceFrames=true,switched=null;
 const frames=[];
 function capture(){if(traceFrames&&anchor){frames.push(Math.round(anchor.getBoundingClientRect().top));requestAnimationFrame(capture)}}
 capture();
 if(k)window.frameElement.height='844';
 orb.click();
 await sleep(95);sample();await sleep(300);sample();
 orb.click();await sleep(390);sample();
 traceFrames=false;
 if(mode==='switch'){
  orb.click();$('btnChatPicker').click();
  document.querySelector('[data-pick-chat]:not(.active)').click();
  await sleep(100);switched={card:visible(),title:$('chatTitle').textContent};await sleep(500)
 }
 const range=frames.length?[Math.min(...frames),Math.max(...frames)]:null;
 const report={mode,cycle,firstSeen,readyAt,welcomeMs:Math.round((lastSeen||0)-(firstSeen||0)),welcomeAfter:visible(),y,padding,pos,height,panel,errors,rows:rows.length,range,switched};
 await send('/report',{method:'POST',body:JSON.stringify(report)});
 if(cycle===1)location.reload()
});
