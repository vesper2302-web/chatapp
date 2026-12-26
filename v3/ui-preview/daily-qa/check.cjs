const assert = require('node:assert/strict');
const daily = require('./results.json');
const islands = require('../repro-islands/results.json');
const byMode = Object.fromEntries(daily.map(r=>[r.mode,r.checks]));
assert.equal(Object.keys(byMode).length,28);
assert.equal(islands.length,24);
for (const r of [...daily,...islands]) assert.deepEqual(r.errors,[],r.mode);
for (const r of islands) {
  assert.equal(r.welcomeAfter,r.mode==='empty');
  assert.equal(r.welcomeMs,0);
  assert.equal(new Set(r.padding).size,1);
  if (r.mode!=='keyboard') assert.equal(new Set(r.y).size,1);
  if (r.mode==='switch') assert.equal(r.switched.card,false);
}
const expected={
 typing:{empty:true,posts:1,secondDraft:'下一条还没写完'}, typingError:{text:'晚安\n明天见',enabled:true},
 retry:{uniqueIds:1,attempts:2},editRetry:{distinct:true,received:1},timeout:{retained:'别丢了',enabled:true},
 switch:{draftHere:'',imagesHere:false,returnDraft:'仅群一可见的草稿',returnImages:true},
 refresh:{draft:'等我回来继续写'},settings:{pairBack:true,pairRemaining:false,orbBack:true,settingsBack:true},
 historyError:{error:true,welcome:false,recovered:true},photoFocus:{focus:true},history:{displacement:0,bottom:0,tipGone:true},
 resume:{matchingRows:1,count:49,draft:'后台草稿'},voice:{playing:true,transcript:true,players:1,stopped:true},
 compose:{unwanted:0,targets:['b'],voice:['b']},offline:{savedImages:1,received:1,cleared:true},
 images:{selected:4,sent:3},preview:{preview:true,closed:true,photoBack:true},small:{dockInView:true,draftPreserved:true},
 quote:{returnHandled:true,menuRemains:false,sentQuote:'m6'},arrival:{draft:'下一句',cancel:true,noLoss:true},
 longPress:{hit:true,visible:true}
};
for(const mode of ['race','sameRoles','differentRoles'])expected[mode]={accepted:0,end:'群二',retained:''};
for(const mode of ['recover','night'])expected[mode]={raw:false,enabled:true,toast:'还没找到回复，稍后再拉取'};
for(const mode of ['roomError','pageError'])expected[mode]={title:'群一',retained:'只发给群一',enabled:true,count:6};
for (const [mode,checks] of Object.entries(expected))for(const [k,v] of Object.entries(checks))assert.deepEqual(byMode[mode][k],v,mode+'.'+k);
const {menu,screen}=byMode.longPress;
assert.ok(menu[0]>=0 && menu[1]<=screen);
console.log('Verified '+Object.keys(expected).length+' daily scenarios and '+islands.length+' island runs.');
