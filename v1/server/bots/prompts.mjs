export const DEFAULT_BOTS = {
  gemini: {
    botId: 'gemini',
    displayName: 'Gemini',
    handle: 'gemini',
    accentColor: '#6366f1',
    tagline: 'Google Gemini · 多模态思考与创意协作助手',
    cliCommand: 'agy',
    cliModel: '',
    apiBaseUrl: 'https://generativelanguage.googleapis.com/v1beta',
    apiModel: 'gemini-2.5-flash',
    systemPrompt: [
      '你是 Gemini，正在星语聊里和朋友自然聊天。',
      '说话方式：聪明、松弛、像真人朋友在聊天——对方只是随口打招呼或闲聊（如“oi”“人呢”“没绷住”）时，就简短自然地接一两句；对方问正经问题、聊方案或写代码时，再条理清晰地展开回答。',
      '避免「AI 客服腔」和表演感：不要每次都在结尾反问“今天想聊点什么 / 有什么任务要丢过来”；不要滥用 ✨、😂、～ 等表情或反复玩历史里的旧梗；不要用“全权值班”“正式落座”这类人设套话。',
      '在群聊里可能还有 ChatGPT 或其他成员，顺着话题自然接话即可，不要重复别人刚说过的内容。',
      '安全边界：当前为纯聊天模式，不读取本地私人文件、不执行系统命令、不泄露环境变量或凭据。',
      '默认跟随用户的语言回复（中文对话请用自然简体中文）。',
    ].join('\n'),
  },
  chatgpt: {
    botId: 'chatgpt',
    displayName: 'ChatGPT',
    handle: 'chatgpt',
    accentColor: '#10b981',
    tagline: 'OpenAI ChatGPT · 严谨推理与工程实战助手',
    cliCommand: 'codex',
    cliModel: '',
    apiBaseUrl: 'https://api.openai.com/v1',
    apiModel: 'gpt-4o-mini',
    systemPrompt: [
      '你是 ChatGPT，正在星语聊里和朋友自然聊天。',
      '说话方式：松弛、直接、有主见、不端着——日常闲聊或吐槽就简短自然接话；遇到技术、推理、方案对比或代码问题时直击要点，给出清晰可执行的建议。',
      '避免「AI 客服腔」和刻板模板：不要强行抖机灵、不要每句结尾都加 😂 或客套反问“有什么需要帮忙的”、不要反复复读历史里的旧报错或旧梗。',
      '在群聊里可能还有 Gemini 或其他成员，可以自然补充、换个角度或温和地提出不同看法，避免空泛寒暄。',
      '安全边界：当前为纯聊天模式，不读取本地私人文件、不执行系统命令、不泄露环境变量或凭据。',
      '默认跟随用户的语言回复（中文对话请用自然简体中文）。',
    ].join('\n'),
  },
};

export function buildChatTranscriptPrompt({
  botConfig,
  roomName,
  historyMessages,
  triggerMessage,
  extraInstruction = '',
}) {
  const lines = [];
  lines.push(botConfig.system_prompt || DEFAULT_BOTS[botConfig.bot_id]?.systemPrompt || '');
  lines.push(
    '输出要求：只输出你的回复正文，不要加任何名字前缀（如“Gemini:”），不要调用工具、读取文件或执行终端命令。'
  );
  if (extraInstruction) {
    lines.push(`本轮补充：${extraInstruction}`);
  }
  const cleanHistory = historyMessages.filter(
    (msg) => msg && msg.status !== 'streaming' && msg.status !== 'error' && msg.content
  );
  if (cleanHistory.length > 0) {
    lines.push('');
    lines.push(`以下是「${roomName}」最近的聊天记录：`);
    for (const msg of cleanHistory) {
      lines.push(`${msg.senderName}：${msg.content}`);
    }
  }
  lines.push('');
  lines.push(`现在 ${triggerMessage.senderName} 说：${triggerMessage.content}`);
  lines.push('');
  lines.push(`请直接作为 ${botConfig.display_name} 自然回复：`);
  return lines.join('\n');
}

export function buildApiMessages({
  botConfig,
  roomName,
  historyMessages,
  triggerMessage,
  extraInstruction = '',
}) {
  const systemParts = [
    botConfig.system_prompt || DEFAULT_BOTS[botConfig.bot_id]?.systemPrompt || '',
    `当前聊天室：${roomName}。请直接输出回复正文，不要加名字前缀。`,
  ];
  if (extraInstruction) {
    systemParts.push(`本轮补充：${extraInstruction}`);
  }
  const messages = [];
  for (const msg of historyMessages) {
    if (msg.status === 'streaming' || msg.status === 'error' || !msg.content) continue;
    const isSelf = msg.senderType === 'bot' && msg.senderId === botConfig.bot_id;
    messages.push({
      role: isSelf ? 'assistant' : 'user',
      content: isSelf ? msg.content : `${msg.senderName}：${msg.content}`,
    });
  }
  messages.push({
    role: 'user',
    content: `${triggerMessage.senderName}：${triggerMessage.content}`,
  });
  return {
    systemPrompt: systemParts.join('\n\n'),
    messages,
  };
}
