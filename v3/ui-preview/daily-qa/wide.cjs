const fs=require('fs')
const test=`
 case 'wide':case 'small':case 'rest':{
 const width=()=>input.clientWidth-parseFloat(getComputedStyle(input).paddingLeft)-parseFloat(getComputedStyle(input).paddingRight);
 checks.idle=width();
 if(mode==='rest')break;
 input.focus();checks.active=input===document.activeElement;checks.pseudo=input.matches(':focus');checks.focus=width();await sleep(60);
 draft('今天想聊点什么呢？');tap('smile');q('#emojis button').click();
 checks.emoji=input.value.includes('🥰');input.blur();checks.blur=width();
 draft('长消息测试。'.repeat(30));await sleep(140);checks.long=input.clientHeight;
 draft('今天想聊点什么呢？🥰');await sleep(300);
 checks.overlap=last.getBoundingClientRect().bottom>q('.composer-dock').getBoundingClientRect().top;
 checks.fits=q('.input-row').scrollWidth<=q('.input-row').clientWidth;
 break;}
`
const probe=fs.readFileSync('probe.js','utf8').replace('switch(mode){','switch(mode){'+test)
const run=fs.readFileSync('run.cjs','utf8').replace("fs.readFileSync('probe.js','utf8')","probe").replace(/for\(const group of .*?\{/, "for(const group of ['rest,wide,small']){").replace('1590,844','1120,844').replace('isolated-edge','wide-edge').replace('results.json','wide-results.json').replace('!==28','!==3').replace("const fn=path.resolve('run-'", "const fn=path.resolve('wide-'")
eval(run)
