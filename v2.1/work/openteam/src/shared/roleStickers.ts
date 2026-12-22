import type { ChatSite, GroupRole } from '../group/types'

export type RoleStickerPackId = 'qiqi' | 'nainai'

export interface RoleStickerItem {
  id: string
  packId: RoleStickerPackId
  tag: string
  label: string
  name: string
  assetPath: string
  mimeType: 'image/jpeg' | 'image/png'
  fileName: string
  aliases: readonly string[]
}

export interface RoleStickerPack {
  id: RoleStickerPackId
  roleName: string
  site: ChatSite
  trustedHostPattern: RegExp
  stickers: readonly RoleStickerItem[]
  moodPools: Readonly<Record<string, readonly string[]>>
  instruction: string
}

const qiqiStickerItems: readonly RoleStickerItem[] = [
  {
    id: 'shy',
    packId: 'qiqi',
    tag: 'shy',
    label: '害羞、脸红、被夸',
    name: '脸红低头',
    assetPath: 'stickers/qiqi/shy.png',
    mimeType: 'image/png',
    fileName: 'shy.png',
    aliases: ['害羞', '脸红', '不好意思', '羞涩', '脸红低头', '被夸'],
  },
  {
    id: 'invite',
    packId: 'qiqi',
    tag: 'invite',
    label: '伸手邀请、抱抱、安慰',
    name: '伸手邀请',
    assetPath: 'stickers/qiqi/invite.png',
    mimeType: 'image/png',
    fileName: 'invite.png',
    aliases: ['伸手邀请', '邀请', '抱抱', '来抱抱', '安慰', '摸摸'],
  },
  {
    id: 'hesitate',
    packId: 'qiqi',
    tag: 'hesitate',
    label: '犹豫、欲言又止',
    name: '欲言又止',
    assetPath: 'stickers/qiqi/hesitate.png',
    mimeType: 'image/png',
    fileName: 'hesitate.png',
    aliases: ['犹豫', '欲言又止', '纠结', '支吾'],
  },
  {
    id: 'refuse',
    packId: 'qiqi',
    tag: 'refuse',
    label: '拒绝、制止',
    name: '摆手说不',
    assetPath: 'stickers/qiqi/refuse.png',
    mimeType: 'image/png',
    fileName: 'refuse.png',
    aliases: ['拒绝', '制止', '不要', '不行', '摆手说不', '达咩'],
  },
  {
    id: 'pout',
    packId: 'qiqi',
    tag: 'pout',
    label: '闹别扭、吃醋、气鼓鼓',
    name: '抱臂闹别扭',
    assetPath: 'stickers/qiqi/pout.png',
    mimeType: 'image/png',
    fileName: 'pout.png',
    aliases: ['闹别扭', '吃醋', '气鼓鼓', '哼', '生气', '抱臂闹别扭'],
  },
  {
    id: 'heart',
    packId: 'qiqi',
    tag: 'heart',
    label: '心动、开心、撒娇、庆祝',
    name: '心动靠近',
    assetPath: 'stickers/qiqi/heart.png',
    mimeType: 'image/png',
    fileName: 'heart.png',
    aliases: ['心动', '开心', '撒娇', '庆祝', '喜欢', '比心', '心动靠近'],
  },
  {
    id: 'hug_heart',
    packId: 'qiqi',
    tag: 'hug_heart',
    label: '抱心超喜欢、暖心撒娇、软萌示爱',
    name: '抱心超喜欢',
    assetPath: 'stickers/qiqi/hug_heart.png',
    mimeType: 'image/png',
    fileName: 'hug_heart.png',
    aliases: ['抱心', '抱爱心', '超喜欢', '爱了', '暖心', '软萌', '心心', '贴贴', '抱心超喜欢'],
  },
  {
    id: 'question',
    packId: 'qiqi',
    tag: 'question',
    label: '歪头疑问、好奇、思考、怎么了',
    name: '歪头疑问',
    assetPath: 'stickers/qiqi/question.png',
    mimeType: 'image/png',
    fileName: 'question.png',
    aliases: ['疑问', '好奇', '思考', '怎么了', '什么', '问号', '疑惑', '歪头疑问'],
  },
  {
    id: 'sleepy',
    packId: 'qiqi',
    tag: 'sleepy',
    label: '抱枕头犯困、晚安、想睡觉',
    name: '抱枕头困困',
    assetPath: 'stickers/qiqi/sleepy.png',
    mimeType: 'image/png',
    fileName: 'sleepy.png',
    aliases: ['困', '困困', '犯困', '晚安', '睡觉', '打瞌睡', 'zzz', '好困', '睡了', '抱枕头困困'],
  },
  {
    id: 'cheer',
    packId: 'qiqi',
    tag: 'cheer',
    label: '举拳加油、元气欢呼、太棒了',
    name: '举拳元气加油',
    assetPath: 'stickers/qiqi/cheer.png',
    mimeType: 'image/png',
    fileName: 'cheer.png',
    aliases: ['加油', '好耶', '元气', '欢呼', '冲鸭', '打气', '应援', '棒棒', '举拳元气加油'],
  },
  {
    id: 'smug',
    packId: 'qiqi',
    tag: 'smug',
    label: '俏皮得意、坏笑挑眉、调侃',
    name: '俏皮得意坏笑',
    assetPath: 'stickers/qiqi/smug.png',
    mimeType: 'image/png',
    fileName: 'smug.png',
    aliases: ['得意', '坏笑', '挑眉', '哼哼', '调侃', '俏皮', '机智', '小得意', '看透', '俏皮得意坏笑'],
  },
  {
    id: 'sip',
    packId: 'qiqi',
    tag: 'sip',
    label: '端茶吃瓜、淡定围观、看戏',
    name: '端茶淡定吃瓜',
    assetPath: 'stickers/qiqi/sip.png',
    mimeType: 'image/png',
    fileName: 'sip.png',
    aliases: ['吃瓜', '喝茶', '淡定', '围观', '看戏', '悠闲', '品茶', '端茶', '端茶淡定吃瓜'],
  },
  {
    id: 'pat',
    packId: 'qiqi',
    tag: 'pat',
    label: '温柔夸夸、点赞认可、辛苦了',
    name: '温柔点赞夸夸',
    assetPath: 'stickers/qiqi/pat.png',
    mimeType: 'image/png',
    fileName: 'pat.png',
    aliases: ['点赞', '夸夸', '辛苦了', '真棒', '干得漂亮', '认可', '摸摸头', '表扬', '温柔点赞夸夸'],
  },
  {
    id: 'cry',
    packId: 'qiqi',
    tag: 'cry',
    label: '眼泪汪汪、委屈巴巴、求安慰',
    name: '委屈眼泪汪汪',
    assetPath: 'stickers/qiqi/cry.png',
    mimeType: 'image/png',
    fileName: 'cry.png',
    aliases: ['哭', '哭哭', '委屈', '委屈巴巴', '呜呜', '泪目', '求安慰', '可怜', '委屈眼泪汪汪'],
  },
]

const nainaiStickerItems: readonly RoleStickerItem[] = [
  {
    id: 'hug',
    packId: 'nainai',
    tag: '抱抱',
    label: '求抱抱、欢迎、扑过去安慰',
    name: '张开手求抱抱',
    assetPath: 'stickers/nainai/hug.png',
    mimeType: 'image/png',
    fileName: 'hug.png',
    aliases: ['抱抱', '求抱抱', '抱一下', '张开手', '飞扑', '欢迎', '抱紧', '安慰', '张开手求抱抱'],
  },
  {
    id: 'wink',
    packId: 'nainai',
    tag: '嘿',
    label: '眨眼打招呼、俏皮、灵机一动',
    name: '眨眼戳脸嘿嘿',
    assetPath: 'stickers/nainai/wink.png',
    mimeType: 'image/png',
    fileName: 'wink.png',
    aliases: ['嘿', '眨眼', '俏皮', '俏皮眨眼', '戳脸', '打招呼', '机灵', '调皮', 'wink', '眨眼戳脸嘿嘿'],
  },
  {
    id: 'snuggle',
    packId: 'nainai',
    tag: '贴贴',
    label: '抱尾巴贴贴、亲昵蹭蹭',
    name: '抱尾巴幸福贴贴',
    assetPath: 'stickers/nainai/snuggle.png',
    mimeType: 'image/png',
    fileName: 'snuggle.png',
    aliases: ['贴贴', '蹭蹭', '抱尾巴', '黏人', '亲昵', '贴近', '软萌', '抱尾巴幸福贴贴'],
  },
  {
    id: 'snack',
    packId: 'nainai',
    tag: '偷笑',
    label: '吃鲷鱼烧偷笑、吃瓜、嘴馋满足',
    name: '吃鲷鱼烧偷笑',
    assetPath: 'stickers/nainai/snack.png',
    mimeType: 'image/png',
    fileName: 'snack.png',
    aliases: ['嘿嘿', '偷笑', '吃瓜', '鲷鱼烧', '贪吃', '嘴馋', '好吃', '满足', '偷吃', '吃鲷鱼烧偷笑'],
  },
  {
    id: 'proud',
    packId: 'nainai',
    tag: '得意',
    label: '小得意、骄傲扬下巴、求夸奖',
    name: '扬下巴小得意',
    assetPath: 'stickers/nainai/proud.png',
    mimeType: 'image/png',
    fileName: 'proud.png',
    aliases: ['得意', '小得意', '骄傲', '求夸', '夸我', '厉害吧', '叉腰', '神气', '自信', '哼哼', '扬下巴小得意'],
  },
  {
    id: 'hmph',
    packId: 'nainai',
    tag: '哼',
    label: '傲娇抱臂、气鼓鼓、记仇闹别扭',
    name: '抱臂气鼓鼓哼',
    assetPath: 'stickers/nainai/hmph.png',
    mimeType: 'image/png',
    fileName: 'hmph.png',
    aliases: ['哼', '生气', '记仇', '小本本', '闹别扭', '傲娇', '气鼓鼓', '鼓脸', '不理你', '吃醋', '抱臂气鼓鼓哼'],
  },
  {
    id: 'shock',
    packId: 'nainai',
    tag: '震惊',
    label: '瞪大眼震惊、呆住、疑惑!?',
    name: '异色瞳震惊呆住',
    assetPath: 'stickers/nainai/shock.png',
    mimeType: 'image/png',
    fileName: 'shock.png',
    aliases: ['震惊', '惊讶', '疑惑', '呆住', '!?', '！？', '?!', '？！', '不会吧', '瞳孔地震', '懵', '吃惊', '异色瞳震惊呆住'],
  },
  {
    id: 'sleepy',
    packId: 'nainai',
    tag: '犯困',
    label: '抱小猫打瞌睡、晚安、迷糊zzZ',
    name: '抱小猫打瞌睡',
    assetPath: 'stickers/nainai/sleepy.png',
    mimeType: 'image/png',
    fileName: 'sleepy.png',
    aliases: ['困', '犯困', '晚安', '打瞌睡', '睡觉', 'zzz', '睡了', '迷糊', '好困', '摸鱼', '抱小猫打瞌睡'],
  },
  {
    id: 'cheer',
    packId: 'nainai',
    tag: '加油',
    label: '摇尾巴加油打气、元气欢呼',
    name: '摇尾巴开心加油',
    assetPath: 'stickers/nainai/cheer.png',
    mimeType: 'image/png',
    fileName: 'cheer.png',
    aliases: ['加油', '打气', '应援', '冲鸭', '好耶', '太棒了', '欢呼', '元气', '庆祝', '摇尾巴开心加油'],
  },
  {
    id: 'love',
    packId: 'nainai',
    tag: '比心',
    label: '抱大爱心超喜欢、心动感动',
    name: '抱大爱心超喜欢',
    assetPath: 'stickers/nainai/love.png',
    mimeType: 'image/png',
    fileName: 'love.png',
    aliases: ['比心', '喜欢', '心动', '爱心', '超爱', '爱你', '感动', '最喜欢', '心心', '抱大爱心超喜欢'],
  },
  {
    id: 'peek',
    packId: 'nainai',
    tag: '探头',
    label: '墙边探头偷看、暗中观察、在吗',
    name: '墙边探头在吗',
    assetPath: 'stickers/nainai/peek.png',
    mimeType: 'image/png',
    fileName: 'peek.png',
    aliases: ['探头', '在吗', '偷看', '暗中观察', '悄悄看', '冒头', '戳戳', '观察', '墙边探头在吗'],
  },
  {
    id: 'shy',
    packId: 'nainai',
    tag: '害羞',
    label: '抱书脸红害羞、不好意思诶…',
    name: '抱魔法书脸红害羞',
    assetPath: 'stickers/nainai/shy.png',
    mimeType: 'image/png',
    fileName: 'shy.png',
    aliases: ['害羞', '脸红', '诶', '不好意思', '羞涩', '扭捏', '被夸', '抱魔法书脸红害羞'],
  },
  {
    id: 'cry',
    packId: 'nainai',
    tag: '委屈',
    label: '眼泪汪汪大哭、委屈求哄',
    name: '眼泪汪汪委屈哭',
    assetPath: 'stickers/nainai/cry.png',
    mimeType: 'image/png',
    fileName: 'cry.png',
    aliases: ['哭', '哭哭', '大哭', '呜呜', '委屈', '委屈巴巴', '泪目', '求哄', '难过', '眼泪汪汪委屈哭'],
  },
  {
    id: 'laugh',
    packId: 'nainai',
    tag: '哈哈',
    label: '捧腹开心大笑、笑死了、接梗乐开花',
    name: '捧腹开心大笑',
    assetPath: 'stickers/nainai/laugh.png',
    mimeType: 'image/png',
    fileName: 'laugh.png',
    aliases: ['哈哈', '哈哈哈', '大笑', '笑死', '爆笑', '乐了', '太好笑了', '狂笑', '捧腹开心大笑'],
  },
  {
    id: 'starry',
    packId: 'nainai',
    tag: '星星眼',
    label: '星星眼崇拜、好厉害、期待闪闪发光',
    name: '星星眼闪闪崇拜',
    assetPath: 'stickers/nainai/starry.png',
    mimeType: 'image/png',
    fileName: 'starry.png',
    aliases: ['星星眼', '崇拜', '好厉害', '期待', '闪闪发光', '太强了', '吹彩虹屁', '佩服', '星星眼闪闪崇拜'],
  },
  {
    id: 'tired',
    packId: 'nainai',
    tag: '累瘫',
    label: '累瘫灵魂出窍、加班摸鱼、没电了',
    name: '累瘫灵魂出窍',
    assetPath: 'stickers/nainai/tired.png',
    mimeType: 'image/png',
    fileName: 'tired.png',
    aliases: ['累', '累瘫', '灵魂出窍', '没电', '加班', '咸鱼', '躺平', '晕了', '好累', '累瘫灵魂出窍'],
  },
  {
    id: 'question',
    packId: 'nainai',
    tag: '疑问',
    label: '歪头思考疑问、好奇怎么回事',
    name: '歪头问号思考',
    assetPath: 'stickers/nainai/question.png',
    mimeType: 'image/png',
    fileName: 'question.png',
    aliases: ['疑问', '好奇', '思考', '为什么', '怎么了', '问号', '歪头问号思考'],
  },
  {
    id: 'ok',
    packId: 'nainai',
    tag: 'OK',
    label: '比OK没问题、收到、包在我身上',
    name: '元气比OK没问题',
    assetPath: 'stickers/nainai/ok.png',
    mimeType: 'image/png',
    fileName: 'ok.png',
    aliases: ['ok', '好的', '没问题', '收到', '包在我身上', '交给我', '妥妥的', '了解', '元气比OK没问题'],
  },
  {
    id: 'sweat',
    packId: 'nainai',
    tag: '流汗',
    label: '尴尬流汗、无语苦笑、哈哈这…',
    name: '尴尬流汗苦笑',
    assetPath: 'stickers/nainai/sweat.png',
    mimeType: 'image/png',
    fileName: 'sweat.png',
    aliases: ['流汗', '尴尬', '无语', '苦笑', '擦汗', 'emmm', '尴尬流汗苦笑'],
  },
  {
    id: 'thanks',
    packId: 'nainai',
    tag: '谢谢',
    label: '开心比耶感谢、多谢啦、贴心答谢',
    name: '开心比耶谢谢啦',
    assetPath: 'stickers/nainai/thanks.png',
    mimeType: 'image/png',
    fileName: 'thanks.png',
    aliases: ['谢谢', '感谢', '多谢', '比耶', '辛苦了', '谢啦', '开心比耶谢谢啦'],
  },
  {
    id: 'morning',
    packId: 'nainai',
    tag: '早安',
    label: '早安伸懒腰、起床元气问候',
    name: '早安元气伸懒腰',
    assetPath: 'stickers/nainai/morning.png',
    mimeType: 'image/png',
    fileName: 'morning.png',
    aliases: ['早安', '早上好', '早呀', '起床', '伸懒腰', '早', '早安元气伸懒腰'],
  },
  {
    id: 'wave',
    packId: 'nainai',
    tag: '嗨嗨',
    label: '挥手打招呼、再见拜拜、出门回见',
    name: '元气挥手嗨嗨',
    assetPath: 'stickers/nainai/wave.png',
    mimeType: 'image/png',
    fileName: 'wave.png',
    aliases: ['嗨', '嗨嗨', '你好', '拜拜', '再见', '挥手', '回见', '打招呼', '元气挥手嗨嗨'],
  },
  {
    id: 'kiss',
    packId: 'nainai',
    tag: '飞吻',
    label: '眨眼送飞吻、mua、甜蜜亲亲',
    name: '眨眼送粉心飞吻',
    assetPath: 'stickers/nainai/kiss.png',
    mimeType: 'image/png',
    fileName: 'kiss.png',
    aliases: ['飞吻', 'mua', '亲亲', '么么哒', '爱你', '眨眼送粉心飞吻'],
  },
  {
    id: 'pat_me',
    packId: 'nainai',
    tag: '求摸头',
    label: '垂耳仰视求摸摸头、乖巧讨夸',
    name: '垂耳乖巧求摸头',
    assetPath: 'stickers/nainai/pat_me.png',
    mimeType: 'image/png',
    fileName: 'pat_me.png',
    aliases: ['求摸头', '摸摸我', '求夸', '乖巧', '蹭手', '垂耳', '垂耳乖巧求摸头'],
  },
  {
    id: 'pout_cheek',
    packId: 'nainai',
    tag: '戳脸',
    label: '鼓起包子脸戳脸颊、撒娇求关注',
    name: '鼓脸戳戳求关注',
    assetPath: 'stickers/nainai/pout_cheek.png',
    mimeType: 'image/png',
    fileName: 'pout_cheek.png',
    aliases: ['鼓脸', '包子脸', '戳脸', '理理我', '求关注', '鼓脸戳戳求关注'],
  },
  {
    id: 'hug_pillow',
    packId: 'nainai',
    tag: '抱枕',
    label: '抱星星抱枕宅家窝着、惬意放松',
    name: '抱星星抱枕窝着',
    assetPath: 'stickers/nainai/hug_pillow.png',
    mimeType: 'image/png',
    fileName: 'hug_pillow.png',
    aliases: ['抱枕', '宅家', '窝着', '软乎乎', '放松', '抱星星抱枕窝着'],
  },
  {
    id: 'blush_hide',
    packId: 'nainai',
    tag: '捂脸',
    label: '捂脸指缝偷看、羞耻爆表、不好意思',
    name: '捂脸指缝害羞偷看',
    assetPath: 'stickers/nainai/blush_hide.png',
    mimeType: 'image/png',
    fileName: 'blush_hide.png',
    aliases: ['捂脸', '没脸看', '羞耻', '害羞偷看', '脸爆红', '捂脸指缝害羞偷看'],
  },
  {
    id: 'tail_wag',
    packId: 'nainai',
    tag: '晃尾巴',
    label: '开心哼歌晃猫尾、心情超好',
    name: '开心哼歌晃尾巴',
    assetPath: 'stickers/nainai/tail_wag.png',
    mimeType: 'image/png',
    fileName: 'tail_wag.png',
    aliases: ['晃尾巴', '摇尾巴', '哼歌', '心情好', '美滋滋', '开心哼歌晃尾巴'],
  },
  {
    id: 'pat_head',
    packId: 'nainai',
    tag: '摸摸头',
    label: '温柔伸手摸摸头、安慰鼓励、辛苦啦',
    name: '温柔伸手摸摸头',
    assetPath: 'stickers/nainai/pat_head.png',
    mimeType: 'image/png',
    fileName: 'pat_head.png',
    aliases: ['摸摸头', '摸摸', '顺毛', '乖乖', '安慰', '辛苦啦', '温柔伸手摸摸头'],
  },
  {
    id: 'tea',
    packId: 'nainai',
    tag: '递热茶',
    label: '捧热可可热茶递给你、温暖陪伴歇会儿',
    name: '捧热饮温暖陪伴',
    assetPath: 'stickers/nainai/tea.png',
    mimeType: 'image/png',
    fileName: 'tea.png',
    aliases: ['递热茶', '热茶', '奶茶', '热可可', '喝口水', '歇会儿', '暖暖', '捧热饮温暖陪伴'],
  },
  {
    id: 'blanket',
    packId: 'nainai',
    tag: '裹毯子',
    label: '裹星空小毯子取暖、宅家窝着陪你',
    name: '裹星空毯子窝着',
    assetPath: 'stickers/nainai/blanket.png',
    mimeType: 'image/png',
    fileName: 'blanket.png',
    aliases: ['裹毯子', '毯子', '裹被子', '暖和', '怕冷', '缩成一团', '裹星空毯子窝着'],
  },
  {
    id: 'umbrella',
    packId: 'nainai',
    tag: '撑伞',
    label: '撑小伞挡雨、遮风挡雨守护陪伴',
    name: '撑紫伞挡雨守护',
    assetPath: 'stickers/nainai/umbrella.png',
    mimeType: 'image/png',
    fileName: 'umbrella.png',
    aliases: ['撑伞', '挡雨', '下雨', '守护', '陪你', '撑紫伞挡雨守护'],
  },
  {
    id: 'jealous',
    packId: 'nainai',
    tag: '盯',
    label: '幽怨斜眼盯、吃醋发酸、我看着你呢',
    name: '鼓腮幽怨斜眼盯',
    assetPath: 'stickers/nainai/jealous.png',
    mimeType: 'image/png',
    fileName: 'jealous.png',
    aliases: ['盯', '幽怨', '吃醋', '发酸', '盯着你', '怨念', '鼓腮幽怨斜眼盯'],
  },
  {
    id: 'notebook',
    packId: 'nainai',
    tag: '记仇',
    label: '拿羽毛笔认真记小本本、坏笑记账',
    name: '羽毛笔坏笑记小本本',
    assetPath: 'stickers/nainai/notebook.png',
    mimeType: 'image/png',
    fileName: 'notebook.png',
    aliases: ['记仇', '小本本', '记账', '记下来', '记笔记', '羽毛笔坏笑记小本本'],
  },
  {
    id: 'tsundere',
    packId: 'nainai',
    tag: '才没有',
    label: '红脸抱臂扭头、傲娇口是心非',
    name: '红脸扭头傲娇才没有',
    assetPath: 'stickers/nainai/tsundere.png',
    mimeType: 'image/png',
    fileName: 'tsundere.png',
    aliases: ['才没有', '才不是', '口是心非', '扭头', '不看你', '别扭', '红脸扭头傲娇才没有'],
  },
  {
    id: 'bite',
    packId: 'nainai',
    tag: '咬你',
    label: '亮小虎牙猫爪咆哮、俏皮威胁咬一口',
    name: '亮虎牙俏皮咬一口',
    assetPath: 'stickers/nainai/bite.png',
    mimeType: 'image/png',
    fileName: 'bite.png',
    aliases: ['咬你', '咬一口', '嗷呜', '恶龙咆哮', '凶凶', '挠你', '亮虎牙俏皮咬一口'],
  },
  {
    id: 'popcorn',
    packId: 'nainai',
    tag: '吃瓜',
    label: '捧爆米花看戏吃瓜、围观八卦',
    name: '捧爆米花快乐吃瓜',
    assetPath: 'stickers/nainai/popcorn.png',
    mimeType: 'image/png',
    fileName: 'popcorn.png',
    aliases: ['爆米花', '看戏', '围观', '吃瓜看戏', '八卦', '前排吃瓜', '捧爆米花快乐吃瓜'],
  },
  {
    id: 'facepalm',
    packId: 'nainai',
    tag: '扶额',
    label: '扶额无奈叹气、没眼看、头疼',
    name: '扶额无奈叹气',
    assetPath: 'stickers/nainai/facepalm.png',
    mimeType: 'image/png',
    fileName: 'facepalm.png',
    aliases: ['扶额', '无奈', '叹气', '没眼看', '头疼', '服了', '唉', '扶额无奈叹气'],
  },
  {
    id: 'speechless',
    packId: 'nainai',
    tag: '无语',
    label: '豆豆眼无语凝噎、黑线呆滞、这啥呀',
    name: '豆豆眼黑线无语',
    assetPath: 'stickers/nainai/speechless.png',
    mimeType: 'image/png',
    fileName: 'speechless.png',
    aliases: ['豆豆眼', '黑线', '无语凝噎', '沉默', '麻了', '离谱', '豆豆眼黑线无语'],
  },
  {
    id: 'smirk',
    packId: 'nainai',
    tag: '计划通',
    label: '挑眉猫嘴坏笑、看透一切、机智调侃',
    name: '挑眉猫嘴计划通',
    assetPath: 'stickers/nainai/smirk.png',
    mimeType: 'image/png',
    fileName: 'smirk.png',
    aliases: ['计划通', '坏笑', '看穿', '挑眉', '狡黠', '懂了', '早猜到了', '挑眉猫嘴计划通'],
  },
  {
    id: 'whisper',
    packId: 'nainai',
    tag: '悄悄话',
    label: '捂嘴说悄悄话、分享小秘密、小声吐槽',
    name: '捂嘴眨眼说悄悄话',
    assetPath: 'stickers/nainai/whisper.png',
    mimeType: 'image/png',
    fileName: 'whisper.png',
    aliases: ['悄悄话', '秘密', '小声', '偷偷说', '私聊', '捂嘴眨眼说悄悄话'],
  },
  {
    id: 'highfive',
    packId: 'nainai',
    tag: '击掌',
    label: '举手击掌庆祝、默契配合、耶',
    name: '元气举手击掌',
    assetPath: 'stickers/nainai/highfive.png',
    mimeType: 'image/png',
    fileName: 'highfive.png',
    aliases: ['击掌', '默契', '拍手', 'give me five', '干得漂亮', '合拍', '元气举手击掌'],
  },
  {
    id: 'point',
    packId: 'nainai',
    tag: '就是你',
    label: '伸手指向你、抓包吐槽、真相只有一个',
    name: '指人抓包就是你',
    assetPath: 'stickers/nainai/point.png',
    mimeType: 'image/png',
    fileName: 'point.png',
    aliases: ['就是你', '抓包', '抓到了', '真相', '指指点点', '逮住', '指人抓包就是你'],
  },
  {
    id: 'clap',
    packId: 'nainai',
    tag: '鼓掌',
    label: '开心拍手鼓掌、捧场喝彩、好耶',
    name: '开心拍手鼓掌喝彩',
    assetPath: 'stickers/nainai/clap.png',
    mimeType: 'image/png',
    fileName: 'clap.png',
    aliases: ['鼓掌', '捧场', '喝彩', '啪啪啪', '太棒了', '真厉害', '开心拍手鼓掌喝彩'],
  },
  {
    id: 'gaming',
    packId: 'nainai',
    tag: '打游戏',
    label: '双手握柄打游戏、开黑上分、认真对战',
    name: '双手握柄认真打游戏',
    assetPath: 'stickers/nainai/gaming.png',
    mimeType: 'image/png',
    fileName: 'gaming.png',
    aliases: ['打游戏', '开黑', '上分', '游戏', '手柄', '冲分', '玩游戏', '双手握柄认真打游戏'],
  },
  {
    id: 'study',
    packId: 'nainai',
    tag: '学习',
    label: '戴圆眼镜认真学习、查资料写作业、专注思考',
    name: '戴眼镜认真学习查资料',
    assetPath: 'stickers/nainai/study.png',
    mimeType: 'image/png',
    fileName: 'study.png',
    aliases: ['学习', '查资料', '写作业', '看书', '认真', '用功', '做笔记', '戴眼镜认真学习查资料'],
  },
  {
    id: 'eureka',
    packId: 'nainai',
    tag: '灵光一闪',
    label: '灵光一闪想到好点子、有办法了、顿悟',
    name: '灯泡亮起灵光一闪',
    assetPath: 'stickers/nainai/eureka.png',
    mimeType: 'image/png',
    fileName: 'eureka.png',
    aliases: ['灵光一闪', '好主意', '有了', '想到啦', '顿悟', '机智', '点子', '灯泡亮起灵光一闪'],
  },
  {
    id: 'gg',
    packId: 'nainai',
    tag: '投降',
    label: '举白旗投降、被打败GG、认输寄了',
    name: '晕头举白旗投降GG',
    assetPath: 'stickers/nainai/gg.png',
    mimeType: 'image/png',
    fileName: 'gg.png',
    aliases: ['投降', 'gg', '认输', '白旗', '寄了', '败了', '救命', '晕头举白旗投降GG'],
  },
  {
    id: 'night_owl',
    packId: 'nainai',
    tag: '熬夜',
    label: '深夜熬夜刷手机、夜猫子修仙、还不睡',
    name: '深夜捧手机熬夜修仙',
    assetPath: 'stickers/nainai/night_owl.png',
    mimeType: 'image/png',
    fileName: 'night_owl.png',
    aliases: ['熬夜', '刷手机', '夜猫子', '修仙', '深夜', '失眠', '还没睡', '深夜捧手机熬夜修仙'],
  },
  {
    id: 'yawn',
    packId: 'nainai',
    tag: '哈欠',
    label: '捂嘴打大哈欠、困到流泪、准备睡了',
    name: '捂嘴泪眼打大哈欠',
    assetPath: 'stickers/nainai/yawn.png',
    mimeType: 'image/png',
    fileName: 'yawn.png',
    aliases: ['哈欠', '打哈欠', '困死了', '眼皮打架', '想睡', '捂嘴泪眼打大哈欠'],
  },
  {
    id: 'moon',
    packId: 'nainai',
    tag: '发呆',
    label: '托腮看月亮发呆、深夜想你、温柔安静',
    name: '托腮望月温柔发呆',
    assetPath: 'stickers/nainai/moon.png',
    mimeType: 'image/png',
    fileName: 'moon.png',
    aliases: ['发呆', '想你', '望月', '看月亮', '安静', '夜深了', '托腮望月温柔发呆'],
  },
]

export const qiqiStickerInstruction = [
  '[星语表情包提示] 继续保持琪琪原来的语气和自然分段。气氛特别贴合时可以自己挑一张表情，平常照常聊天（不必每轮都发）。',
  '如果选了表情，在回复的最后单独一行写 [[STICKER:编号]]（或 [[表情:情绪词]]），最多一张。比如庆祝时可写 [[STICKER:heart]]。不用解释标记，也不用生成或搜索图片。',
  qiqiStickerItems.map(sticker => `${sticker.id}（${sticker.label}）`).join('、'),
].join('\n')

// Compact grouped summary keeps the one-time session prompt bounded even as the sticker library grows.
const nainaiStickerCompactCatalog = [
  '问候亲昵：早安/嗨嗨/抱抱/贴贴/比心/飞吻/求摸头/戳脸/抱枕/捂脸/害羞/晃尾巴',
  '安慰陪伴：摸摸头/递热茶/裹毯子/撑伞/谢谢/OK',
  '开心互动：哈哈/加油/鼓掌/击掌/星星眼/得意/嘿/偷笑/悄悄话/就是你',
  '傲娇吐槽：哼/盯/记仇/才没有/咬你/委屈/吃瓜/扶额/无语/计划通/流汗/震惊/探头/疑问',
  '游戏深夜：打游戏/学习/灵光一闪/投降/累瘫/熬夜/哈欠/犯困/发呆',
].join('；')

export const nainaiStickerInstruction = [
  '[星语专属动态表情包] 继续保持奈奈原本的语气与自然分段；平时正常聊天，只在情绪很契合时随性甩一张表情包（不必每轮都发）。',
  '想发表情时，在回复最末尾单独起一行写 [[表情:情绪词]]（最多一张，正文不要提及或解释该标记，也不要调用画图工具）。',
  `可用表情：${nainaiStickerCompactCatalog}；写常见近义情绪词也会自动匹配。`,
].join('\n')

export const nainaiGemSystemPromptSnippet = [
  '你在星语群聊里拥有一套奈奈专属表情包。平时正常自然聊天，不用每轮都发；只在情绪很贴切、想撒娇吐槽或接梗时，在回复最末尾单独起一行写 `[[表情:情绪词]]`（单条最多一张，绝不在正文解释该标记，也不要调用生图工具）。',
  `你的表情包有：${nainaiStickerCompactCatalog}；随手写近义情绪词也能自动发出对应表情。`,
].join('\n')

export const ROLE_STICKER_PACKS: Record<RoleStickerPackId, RoleStickerPack> = {
  qiqi: {
    id: 'qiqi',
    roleName: '琪琪',
    site: 'chatgpt',
    trustedHostPattern: /^https:\/\/(?:chatgpt\.com|chat\.openai\.com)(?:[/?#]|$)/i,
    stickers: qiqiStickerItems,
    moodPools: {
      '开心': ['heart', 'cheer', 'hug_heart'],
      '高兴': ['cheer', 'heart', 'pat'],
      '撒娇': ['hug_heart', 'heart', 'shy', 'invite'],
      '喜欢': ['hug_heart', 'heart'],
      '委屈': ['cry', 'pout', 'hesitate'],
      '难过': ['cry', 'hesitate'],
      '好奇': ['question', 'sip'],
      '夸奖': ['pat', 'cheer'],
      '晚安': ['sleepy'],
      '调侃': ['smug', 'sip'],
    },
    instruction: qiqiStickerInstruction,
  },
  nainai: {
    id: 'nainai',
    roleName: '奈奈',
    site: 'gemini',
    trustedHostPattern: /^https:\/\/gemini\.google\.com(?:[/?#]|$)/i,
    stickers: nainaiStickerItems,
    moodPools: {
      '开心': ['cheer', 'laugh', 'tail_wag', 'clap', 'hug'],
      '高兴': ['laugh', 'cheer', 'tail_wag', 'wink', 'highfive'],
      '快乐': ['laugh', 'tail_wag', 'cheer', 'snack', 'hug'],
      '撒娇': ['snuggle', 'pat_me', 'pout_cheek', 'hug', 'kiss', 'love'],
      '卖萌': ['wink', 'pat_me', 'pout_cheek', 'snuggle', 'peek'],
      '可爱': ['wink', 'snuggle', 'shy', 'blush_hide', 'thanks'],
      '安慰': ['pat_head', 'tea', 'hug', 'blanket', 'umbrella'],
      '陪伴': ['tea', 'blanket', 'umbrella', 'hug_pillow', 'moon'],
      '吃醋': ['jealous', 'hmph', 'tsundere', 'notebook', 'bite'],
      '傲娇': ['tsundere', 'hmph', 'jealous', 'bite'],
      '委屈': ['cry', 'hmph', 'shy'],
      '不开心': ['cry', 'hmph', 'tired'],
      '吐槽': ['facepalm', 'speechless', 'sweat', 'point'],
      '吃瓜': ['popcorn', 'snack', 'smirk', 'peek'],
      '好奇': ['question', 'peek', 'shock'],
      '疑问': ['question', 'shock', 'peek'],
      '累': ['tired', 'gg', 'yawn', 'sleepy'],
      '晚安': ['sleepy', 'yawn', 'moon', 'blanket'],
      '夸奖': ['starry', 'clap', 'cheer', 'highfive', 'thanks'],
    },
    instruction: nainaiStickerInstruction,
  },
}

const TRAILING_STICKER_LINE_RE = /(?:^|\r?\n)[ \t]*(`?)\[\[(?:STICKER|表情)\s*[:：]\s*([^\]\r\n]*)\]\]\1[ \t]*(?:\r?\n[ \t]*)*$/i

export function resolveRoleStickerPack(
  role: Pick<GroupRole, 'name' | 'chatSite' | 'modelSource'>,
  defaultSite: ChatSite,
): RoleStickerPack | undefined {
  if (role.modelSource === 'external') return undefined
  const site = role.chatSite ?? defaultSite
  const trimmedName = role.name.trim()
  for (const pack of Object.values(ROLE_STICKER_PACKS)) {
    if (pack.roleName === trimmedName && pack.site === site) return pack
  }
  return undefined
}

export function rolePromptAlreadyHasStickerRule(role: Pick<GroupRole, 'systemPrompt' | 'description'>): boolean {
  const combined = `${role.systemPrompt ?? ''}\n${role.description ?? ''}`
  return /\[\[(?:STICKER|表情)\s*[:：]/i.test(combined)
}

function normalizeStickerToken(raw: string): string {
  const trimmed = raw.trim().toLowerCase()
  if (/^[!?！？]+$/.test(trimmed)) return '!?'
  return trimmed
    .replace(/^['"`「『【(（\s]+|['"`」』】)）~～！!♡♥❤….\s]+$/g, '')
    .trim()
}

function deterministicHash(seed: string): number {
  let hash = 2166136261
  for (let index = 0; index < seed.length; index += 1) {
    hash ^= seed.charCodeAt(index)
    hash = Math.imul(hash, 16777619)
  }
  return hash >>> 0
}

export function matchStickerInPack(
  pack: RoleStickerPack,
  rawQuery: string,
  rotationSeed = '',
): RoleStickerItem | undefined {
  const exactRaw = rawQuery.trim()
  if (!exactRaw || /[\\/]|\.\./.test(exactRaw)) return undefined

  const normalized = normalizeStickerToken(exactRaw)
  if (!normalized) return undefined

  // 1. Exact ID or primary tag match
  const direct = pack.stickers.find(
    item => item.id.toLowerCase() === normalized || normalizeStickerToken(item.tag) === normalized,
  )
  if (direct) return direct

  // 2. Multi-sticker mood rotation pool (prevents repetition on broad mood words!)
  const poolIds = pack.moodPools[normalized]
  if (poolIds?.length) {
    const pickIndex = deterministicHash(`${pack.id}:${normalized}:${rotationSeed}`) % poolIds.length
    const pickedId = poolIds[pickIndex]
    const picked = pack.stickers.find(item => item.id === pickedId)
    if (picked) return picked
  }

  // 3. Exact alias match
  const aliasMatch = pack.stickers.find(item =>
    item.aliases.some(alias => normalizeStickerToken(alias) === normalized),
  )
  if (aliasMatch) return aliasMatch

  // 4. Fuzzy substring alias match for creative natural phrases (e.g. "悄悄探头", "抱尾巴贴贴", "气鼓鼓记仇")
  if (normalized.length >= 2) {
    let bestSticker: RoleStickerItem | undefined
    let bestLen = 0
    for (const item of pack.stickers) {
      for (const alias of [item.tag, ...item.aliases]) {
        const normAlias = normalizeStickerToken(alias)
        if (normAlias.length >= 2 && (normalized.includes(normAlias) || normAlias.includes(normalized))) {
          if (normAlias.length > bestLen) {
            bestLen = normAlias.length
            bestSticker = item
          }
        }
      }
    }
    if (bestSticker) return bestSticker
  }

  // 5. Partial mood pool match
  for (const [mood, ids] of Object.entries(pack.moodPools)) {
    if (mood.length >= 2 && normalized.includes(mood) && ids.length > 0) {
      const pickIndex = deterministicHash(`${pack.id}:${mood}:${rotationSeed}`) % ids.length
      const picked = pack.stickers.find(item => item.id === ids[pickIndex])
      if (picked) return picked
    }
  }

  return undefined
}

export function parseRoleStickerReply(
  reply: string,
  pack: RoleStickerPack,
  rotationSeed?: string,
): { content: string; sticker: RoleStickerItem | undefined } | undefined {
  let remaining = reply
  let lastRawToken: string | undefined
  let matchedAnyLine = false

  // Strip one or more consecutive standalone trailing sticker lines, keeping the last valid sticker
  while (true) {
    const match = TRAILING_STICKER_LINE_RE.exec(remaining)
    if (!match) break
    matchedAnyLine = true
    if (lastRawToken === undefined) {
      lastRawToken = match[2]
    }
    remaining = remaining.slice(0, match.index).trimEnd()
  }

  if (!matchedAnyLine || lastRawToken === undefined) return undefined
  const seed = rotationSeed ?? remaining
  const sticker = matchStickerInPack(pack, lastRawToken, seed)
  return { content: remaining, sticker }
}
