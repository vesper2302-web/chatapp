const fs = require('node:fs')
const path = require('node:path')
const {execFileSync} = require('node:child_process')
const root = path.resolve(__dirname,'../..')
const out = path.join(root,'ui-preview/ux02-v3')
fs.mkdirSync(out,{recursive:true})
const read = file => fs.readFileSync(path.join(__dirname,file),'utf8')
const mobile = '../../work/openteam/packages/openteamcli/mobile-web/'
const stickers = '../../work/openteam/public/stickers/'
const png = file => fs.existsSync(path.join(__dirname,file)) ? 'data:image/png;base64,' + fs.readFileSync(path.join(__dirname,file)).toString('base64') : 'data:image/svg+xml;base64,' + Buffer.from(read(mobile+'icon.svg')).toString('base64')
const knot = read(mobile+'index.html').match(/id="knot">(<svg.*?<\/svg>)/s)[1]
// Offline synthetic sample, never send text to a speech service.
const audio = execFileSync('powershell.exe',['-NoProfile','-Command',[
  "$ErrorActionPreference='Stop'",
  'Add-Type -AssemblyName System.Speech',
  '$s=New-Object System.Speech.Synthesis.SpeechSynthesizer',
  '$m=New-Object System.IO.MemoryStream',
  '$s.SetOutputToWaveStream($m)',
  "$s.Speak('Good night, sweet dreams.')",
  '$s.Dispose()',
  '[Convert]::ToBase64String($m.ToArray())'
].join(';')]).toString().trim()
if(!audio.startsWith('UklGR') || audio.length<1000)throw Error('Missing WAV sample')
const assets = {
  knot:'data:image/svg+xml;base64,'+Buffer.from(knot).toString('base64'),
  q:png(mobile+'avatar-gpt.png'), n:png(mobile+'avatar-gemini.png'),
  heart:png(stickers+'qiqi/heart.png'), blanket:png(stickers+'nainai/blanket.png'),
  voice:'data:audio/wav;base64,'+audio
}
fs.writeFileSync(path.join(out,'index.html'),read('index.html')
  .replace('/*styles*/',()=>read('style.css'))
  .replace('/*code*/',()=> 'const assets='+JSON.stringify(assets)+'\n'+read('rooms.js')+'\n'+read('app.js')+'\n'+read('orb.js')))
