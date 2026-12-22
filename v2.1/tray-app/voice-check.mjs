import { createMobileVoice } from '../work/openteam/packages/openteamcli/mobile-voice.mjs'
const voice = createMobileVoice()
await new Promise(resolve => setTimeout(resolve, 700))
for (const site of ['chatgpt','gemini']) {
  const bytes = await voice.speak('test', {type:'assistant',status:'received',id:site,content:'你好，星语。'}, {id:site,site})
  if (bytes.length < 500 || bytes.toString('ascii',0,4) !== 'RIFF') throw Error('Bad audio')
  console.log(site+' '+bytes.length)
}
console.log('audio-ready')
setInterval(()=>{}, 1000)
