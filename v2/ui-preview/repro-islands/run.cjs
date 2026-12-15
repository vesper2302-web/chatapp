const http=require('node:http'),fs=require('node:fs'),path=require('node:path'),{spawn}=require('node:child_process');
const base=path.resolve('../../work/openteam/packages/openteamcli/mobile-web');
const allowed=['index.html','app.js','styles.css','avatar-gemini.png','avatar-gpt.png','icon.svg','icon-192.png','manifest.webmanifest'];
const read=name=>fs.readFileSync(path.join(base,name));
const original=Object.fromEntries(allowed.map(n=>[n,read(n)]));
const results=[];
const server=http.createServer((req,res)=>{
  const u=new URL(req.url,'http://localhost'),name=u.pathname.slice(1);
  res.setHeader('Cache-Control','no-store');
  if(name==='hold')return setTimeout(()=>{res.writeHead(204);res.end()},6700);
  if(name==='report'&&req.method==='POST'){
    let s=''; req.on('data',v=>s+=v);req.on('end',()=>{results.push(JSON.parse(s));res.end('ok')});return;
  }
  if(name===''){
    const group=u.search.slice(1).split(',');
    res.setHeader('Content-Type','text/html;charset=utf-8');
    res.end('<style>body{margin:0;display:flex;gap:10px;background:#aea9cc}iframe{border:0;flex:none}</style>'+
      group.map(m=>'<iframe width="'+(m==='small'?320:390)+'" height="'+(m==='small'?700:844)+'" src="/index.html?'+m+'#token=testing-only"></iframe>').join('')+
      '<img hidden src="/hold">');return
  }
  if(!allowed.includes(name)){res.writeHead(404);res.end();return}
  res.setHeader('Content-Type',({'html':'text/html;charset=utf-8','js':'application/javascript;charset=utf-8','css':'text/css','png':'image/png','svg':'image/svg+xml','webmanifest':'application/manifest+json'})[name.split('.').pop()]);
  if(name!=='index.html')return res.end(original[name]);
  const test=fs.readFileSync('probe.js','utf8'),shell=fs.readFileSync('../../android-client/assets/shell.js','utf8');
  const html=original[name].toString().replace('<head>',()=>'<head><script>'+test+'</script>').replace('</body>',()=>'<script>if(mode!=="browser"){'+shell+';window.starInsets(0,36,0,19)}</script></body>');
  res.end(html)
});
const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms));
server.listen(0,'127.0.0.1',async()=>{
 try{
  for(const group of ['short,bottom,history,keyboard','small,browser,empty,failed','notice,switch,almost,nearTop']){
    const fn=path.resolve('run-'+Date.now()+'.png'), started=Date.now();
    const args=['--headless=new','--disable-gpu','--no-first-run','--disable-background-networking','--no-default-browser-check','--hide-scrollbars','--force-device-scale-factor=1','--window-size=1590,844','--user-data-dir='+path.resolve('isolated-edge'),'--screenshot='+fn,'http://127.0.0.1:'+server.address().port+'/?'+group];
    spawn('C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',args,{windowsHide:true,stdio:'ignore'});
    while(!fs.existsSync(fn)){if(Date.now()-started>18000)throw Error('timeout');await wait(250)}
    await wait(750)
  }
  fs.writeFileSync('results.json',JSON.stringify(results,null,2));
  for(const r of results)console.log(r.mode,r.cycle,r.welcomeMs,r.y,r.range,r.switched,r.errors);
  if(results.length!==24 || allowed.some(n=>!read(n).equals(original[n])))throw Error('Missing runs or source changed: '+results.length);
 }finally{server.close()}
});
