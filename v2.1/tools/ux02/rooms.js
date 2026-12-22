const names = {q:'琪琪', n:'奈奈', a:'Chat 5.6', b:'Chat 6.0', c:'Chat 6.2'}
function room(id,name,roles) {
  return {id,name,roles,draft:'',top:null,messages:[],lastSeq:0,unread:0,created:Date.now()}
}

// The mock transport keeps its own log. Never infer a destination from the open view.
function receive(r,m) {
  if (!r || m.chatId!==r.id || !(m.from==='me'||r.roles.includes(m.from)) ||
      !Number.isSafeInteger(m.seq) || m.seq<1 || !m.id ||
      r.messages.some(old=>old.id===m.id || old.seq===m.seq)) return false
  r.messages.push(m)
  r.messages.sort((a,b)=>a.seq-b.seq)
  while (r.messages[r.lastSeq]?.seq===r.lastSeq+1) r.lastSeq++
  if (m.from!=='me') r.unread++
  return true
}

function append(db,chatId,from,text,kind='text',time=Date.now()) {
  const log = db.logs[chatId] ??= []
  const seq = log.length+1
  const m = {chatId,id:String(seq),seq,from,text,kind,time}
  log.push(m)
  return m
}

function initial() {
  const db = {rooms:{},logs:{},pending:[],online:true}
  function seed(id,title,people,lines,minutes,unread=0) {
    const r = db.rooms[id] = room(id,title,people)
    lines.forEach(([from,text,kind],i)=>receive(r,append(db,id,from,text,kind,
      Date.now()-(minutes+lines.length-i-1)*60000)))
    r.unread=unread
  }
  const history = ['沿着河边慢慢走吧。','好呀，路上可以买点喝的。','我想喝柠檬茶！','那我带上小饼干。','今天的风好舒服。','看，桥上的灯亮了。','快看那朵云，像不像一只猫？','像，尾巴还是卷的。','等会儿去草地看星星吧。','我带了野餐垫。','给你们留了中间的位置。','今晚会有流星吗？','先想好愿望，万一呢。','那我可要认真想想了。','不许偷偷告诉我们哦。']
  seed('home','星语三人群聊',['q','n'],[
    ...history.map((s,i)=>[['q','n','me'][i%3],s]),
    ['q','今天的晚霞有点像草莓牛奶。'],['n','还撒了一点点金粉 ✨'],
    ['me','你俩怎么连看天空都能想到吃的'],['q','比心','heart'],
    ['n','嘘，第一颗星星出来啦。'],['q','快许愿，我帮你数到三！']
  ],1,2)
  seed('dm-n','奈奈',['n'],[['me','我准备睡啦。'],['n','Good night, sweet dreams.','voice']],8,1)
  seed('club','灵感放映室',['a','b','c'],[['a','周末拍什么？'],['c','把路过的每一盏灯剪成一部短片吧。']],23)
  seed('dm-q','琪琪',['q'],[['q','等你学完这章，我们就去散步。']],46)
  db.rooms['dm-q'].draft='还剩最后两页～'
  seed('reading','晚风读书会',['q','n','c'],[['n','今天读到哪一页了？'],['q','我把书签夹在第 42 页啦。']],68)
  seed('dm-a','Chat 5.6',['a'],[['a','明天一起复习二叉树吧。']],125)
  return db
}
if (typeof module!=='undefined') module.exports={room,receive,append,initial}
