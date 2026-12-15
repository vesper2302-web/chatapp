const fs=require('fs');
const test=`
 case 'history': {
 const taps=[];window.starHaptic=k=>taps.push(k);
 const dock=q('.composer-dock'), rect=()=>dock.getBoundingClientRect().top;
 const gap=()=>Math.round(rect()-last.getBoundingClientRect().bottom);
 checks.initial=gap();checks.frames=[];
 input.focus();
 await sleep(65);checks.lift=dock.offsetHeight;
 frameElement.height=520;
 for(let i=0;i<9;i++){await sleep(36);checks.frames.push([Math.round(rect()),gap()])}
 draft('测试');await sleep(180);checks.typed=taps.slice();
 input.blur();frameElement.height=844;await sleep(380);checks.closed=gap();
 t.dispatchEvent(new WheelEvent('wheel',{deltaY:-80}));t.scrollTop-=750;await sleep(90);
 const y=t.scrollTop;input.focus();frameElement.height=520;await sleep(390);checks.history=t.scrollTop-y;
 tap('btnSend');await sleep(220);checks.taps=taps;
 if(checks.frames.some(([,gap])=>Math.abs(gap-checks.initial)>6) ||
    Math.abs(checks.closed-checks.initial)>3 || checks.history!==0 ||
    checks.typed.join()!=='open'||taps.join()!=='open,send' ||
    new Set(checks.frames.map(([y])=>y)).size<3) throw Error('Keyboard motion regression');
 break;
 }
`
const probe=fs.readFileSync('probe.js','utf8').replace('switch(mode){','switch(mode){'+test)
const run=fs.readFileSync('run.cjs','utf8').replace("fs.readFileSync('probe.js','utf8')","probe").replace(/for\(const group of .*?\{/, "for(const group of ['history']){").replace('1590,844','390,844').replace('isolated-edge','ime-edge').replace('results.json','ime-results.json').replace('!==28','!==1').replace("const fn=path.resolve('run-'", "const fn=path.resolve('ime-'")
eval(run)
