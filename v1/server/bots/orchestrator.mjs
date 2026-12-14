import { buildApiMessages, buildChatTranscriptPrompt } from './prompts.mjs';
import { runGeminiApi, runOpenAiApi } from './api-runner.mjs';
import { detectLocalClis, runLocalCliBot } from './cli-runner.mjs';

export function parseBotTriggers({ content, room, explicitTargets = [] }) {
  const text = String(content || '').trim();
  const lower = text.toLowerCase();

  // Check special multi-bot orchestration slash commands first
  const debateMatch = text.match(/^\/(?:debate|辩论)\s+([\s\S]+)/i);
  if (debateMatch) {
    return {
      mode: 'debate',
      topic: debateMatch[1].trim(),
      bots: ['gemini', 'chatgpt'],
    };
  }
  const collabMatch = text.match(/^\/(?:collab|协作)\s+([\s\S]+)/i);
  if (collabMatch) {
    return {
      mode: 'collab',
      topic: collabMatch[1].trim(),
      bots: ['gemini', 'chatgpt'],
    };
  }
  if (/^\/(?:both|all)\b/i.test(text) || /@(?:both|all|全体)\b/i.test(lower)) {
    return { mode: 'parallel', bots: ['gemini', 'chatgpt'] };
  }

  if (Array.isArray(explicitTargets) && explicitTargets.length > 0) {
    const valid = [...new Set(explicitTargets.filter((b) => b === 'gemini' || b === 'chatgpt'))];
    if (valid.length > 0) {
      return { mode: 'parallel', bots: valid };
    }
  }

  const bots = [];
  if (/@gemini\b/i.test(lower) || /@双子/i.test(text)) bots.push('gemini');
  if (/@(?:chatgpt|gpt)\b/i.test(lower)) bots.push('chatgpt');

  if (bots.length > 0) {
    return { mode: 'parallel', bots };
  }

  if (room?.type === 'dm-bot' && (room.dm_bot_id === 'gemini' || room.dm_bot_id === 'chatgpt')) {
    return { mode: 'single', bots: [room.dm_bot_id] };
  }

  return { mode: 'none', bots: [] };
}

export class BotOrchestrator {
  constructor({ db, wsHub, bridgeRouter, config }) {
    this.db = db;
    this.wsHub = wsHub;
    this.bridgeRouter = bridgeRouter;
    this.config = config;
    this.activeControllers = new Map(); // messageId -> AbortController
  }

  getBotsStatus() {
    const localClis = this.config.enableLocalCli
      ? detectLocalClis()
      : {
          gemini: { command: 'agy', available: false, path: '', version: '' },
          chatgpt: { command: 'codex', available: false, path: '', version: '' },
        };
    const nodes = this.bridgeRouter.getNodesWithLiveStatus();

    return this.db.listBotConfigs().map((cfg) => {
      const onlineBridgeNodes = nodes.filter(
        (n) => n.online && !n.paused && n.capabilities?.[cfg.bot_id]?.available
      );
      const hasApi = Boolean(
        (cfg.api_key || '').trim() ||
          (cfg.bot_id === 'gemini' ? process.env.XINGYU_GEMINI_API_KEY : process.env.XINGYU_OPENAI_API_KEY)
      );
      const localCli = localClis[cfg.bot_id] || { available: false };

      let activeBackend = 'unconfigured';
      if (cfg.preferred_mode === 'bridge' && onlineBridgeNodes.length > 0) {
        activeBackend = 'bridge';
      } else if (cfg.preferred_mode === 'api' && hasApi) {
        activeBackend = 'api';
      } else if (cfg.preferred_mode === 'local-cli' && localCli.available) {
        activeBackend = 'local-cli';
      } else if (cfg.preferred_mode === 'auto') {
        if (onlineBridgeNodes.length > 0) activeBackend = 'bridge';
        else if (hasApi) activeBackend = 'api';
        else if (localCli.available) activeBackend = 'local-cli';
      }

      return {
        botId: cfg.bot_id,
        displayName: cfg.display_name,
        handle: cfg.handle,
        accentColor: cfg.accent_color,
        tagline: cfg.tagline,
        systemPrompt: cfg.system_prompt,
        enabled: Boolean(cfg.enabled),
        preferredMode: cfg.preferred_mode,
        hasApiKey: hasApi,
        apiBaseUrl: cfg.api_base_url,
        apiModel: cfg.api_model,
        cliCommand: cfg.cli_command,
        cliModel: cfg.cli_model,
        cliSandboxMode: cfg.cli_sandbox_mode,
        temperature: cfg.temperature,
        activeBackend,
        localCli,
        onlineBridgeCount: onlineBridgeNodes.length,
      };
    });
  }

  cancelGeneration(messageId) {
    const ctrl = this.activeControllers.get(messageId);
    if (!ctrl) return false;
    ctrl.abort(new Error('用户已停止生成'));
    return true;
  }

  async handleUserMessage({ room, userMessage, requesterUserId, explicitTargets = [] }) {
    const plan = parseBotTriggers({
      content: userMessage.content,
      room,
      explicitTargets,
    });
    if (plan.mode === 'none' || plan.bots.length === 0) return [];

    if (plan.mode === 'debate') {
      return this._runRelayFlow({
        room,
        userMessage,
        requesterUserId,
        steps: [
          {
            botId: 'gemini',
            instruction: `你正在和 ChatGPT 就话题「${plan.topic}」进行圆桌思辨。请作为正方/先手提出清晰、有创意的核心观点（控制在 250 字左右）。`,
          },
          {
            botId: 'chatgpt',
            instruction: `你正在和 Gemini 就话题「${plan.topic}」进行圆桌思辨。请针对上面 Gemini 刚刚给出的观点，给出建设性的补充、质疑或反方视角，并提出权衡建议（控制在 250 字左右）。`,
          },
        ],
      });
    }

    if (plan.mode === 'collab') {
      return this._runRelayFlow({
        room,
        userMessage,
        requesterUserId,
        steps: [
          {
            botId: 'gemini',
            instruction: `你正在和 ChatGPT 协作完成任务「${plan.topic}」。第一步由你提出整体构思、创意框架与关键亮点。`,
          },
          {
            botId: 'chatgpt',
            instruction: `你正在和 Gemini 协作完成任务「${plan.topic}」。请承接上面 Gemini 的构思，补充具体落地步骤、边界风险与可执行清单。`,
          },
        ],
      });
    }

    // Single or parallel multi-bot reply
    const promises = plan.bots.map((botId) =>
      this._invokeSingleBot({
        room,
        botId,
        userMessage,
        requesterUserId,
        extraInstruction:
          plan.bots.length > 1
            ? '群里同时艾特了你和另一位伙伴，自然接话即可，别刻意端着或强行抢戏。'
            : '',
      })
    );
    return Promise.all(promises);
  }

  async _runRelayFlow({ room, userMessage, requesterUserId, steps }) {
    const results = [];
    for (const step of steps) {
      const msg = await this._invokeSingleBot({
        room,
        botId: step.botId,
        userMessage,
        requesterUserId,
        extraInstruction: step.instruction,
      });
      results.push(msg);
    }
    return results;
  }

  async _invokeSingleBot({ room, botId, userMessage, requesterUserId, extraInstruction = '' }) {
    const botConfig = this.db.getBotConfig(botId);
    if (!botConfig || !botConfig.enabled) return null;

    const placeholder = this.db.createMessage({
      roomId: room.id,
      senderType: 'bot',
      senderId: botConfig.bot_id,
      senderName: botConfig.display_name,
      senderAvatar: botConfig.accent_color,
      content: '',
      replyToId: userMessage.id,
      status: 'streaming',
      metadata: { provider: 'pending', botId: botConfig.bot_id },
    });

    this.wsHub.broadcastToRoom(room.id, {
      type: 'message:new',
      roomId: room.id,
      message: placeholder,
    });

    const controller = new AbortController();
    this.activeControllers.set(placeholder.id, controller);
    const startedAt = Date.now();

    let accumulated = '';
    let lastPersistAt = 0;

    const onChunk = (delta) => {
      if (!delta) return;
      accumulated += delta;
      this.wsHub.broadcastToRoom(room.id, {
        type: 'message:delta',
        roomId: room.id,
        messageId: placeholder.id,
        delta,
      });
      const nowMs = Date.now();
      if (nowMs - lastPersistAt > 400) {
        lastPersistAt = nowMs;
        this.db.updateMessage(placeholder.id, { content: accumulated, status: 'streaming' });
      }
    };

    try {
      const recent = this.db
        .listMessages(room.id, { limit: this.config.maxHistoryMessages + 4 })
        .filter((m) => m.id !== placeholder.id && m.id !== userMessage.id)
        .slice(-this.config.maxHistoryMessages);

      const result = await this._executeWithFallback({
        botConfig,
        room,
        recent,
        userMessage,
        requesterUserId,
        extraInstruction,
        signal: controller.signal,
        onChunk,
      });

      const finalText = result.text || accumulated || '（无内容返回）';
      const updated = this.db.updateMessage(placeholder.id, {
        content: finalText,
        status: 'done',
        metadata: {
          botId: botConfig.bot_id,
          provider: result.provider,
          model: result.model,
          nodeName: result.nodeName || '',
          durationMs: Date.now() - startedAt,
        },
      });
      this.wsHub.broadcastToRoom(room.id, {
        type: 'message:update',
        roomId: room.id,
        message: updated,
      });
      return updated;
    } catch (err) {
      const aborted = controller.signal.aborted;
      const fallbackContent = aborted
        ? (accumulated ? `${accumulated}\n\n*[已停止生成]*` : '*[已停止生成]*')
        : `⚠️ **${botConfig.display_name} 暂时无法响应**\n\n原因：${err.message}\n\n你可以通过以下任一方式接入 **${botConfig.display_name}**：\n1. 点击左下角 **Bot 设置** 填入 ${botId === 'gemini' ? 'Gemini API Key' : 'OpenAI / 兼容 API Key'}（支持流式输出）\n2. 在宿主机安装并登录 \`${botConfig.cli_command}\` CLI（零 API 费用，与星语协作包同款模式）\n3. 点击 **节点中心** 生成配对码，在任意电脑运行 **XingyuChat Bridge**（\`Start.cmd\` / \`Start-Mac.command\`）接入远程算力节点。`;

      const updated = this.db.updateMessage(placeholder.id, {
        content: fallbackContent,
        status: aborted ? 'cancelled' : 'error',
        metadata: {
          botId: botConfig.bot_id,
          provider: 'error',
          error: err.message,
          durationMs: Date.now() - startedAt,
        },
      });
      this.wsHub.broadcastToRoom(room.id, {
        type: 'message:update',
        roomId: room.id,
        message: updated,
      });
      return updated;
    } finally {
      this.activeControllers.delete(placeholder.id);
    }
  }

  async _executeWithFallback({
    botConfig,
    room,
    recent,
    userMessage,
    requesterUserId,
    extraInstruction,
    signal,
    onChunk,
  }) {
    const mode = botConfig.preferred_mode || 'auto';
    const order =
      mode === 'auto'
        ? ['bridge', 'api', 'local-cli']
        : [mode];

    const errors = [];

    for (const backend of order) {
      if (backend === 'bridge') {
        const node = this.bridgeRouter.pickEligibleNode({
          botId: botConfig.bot_id,
          requesterUserId,
        });
        if (!node) {
          if (mode === 'bridge') errors.push('当前没有在线且有权限的远程 Bridge 节点');
          continue;
        }
        const prompt = buildChatTranscriptPrompt({
          botConfig,
          roomName: room.name,
          historyMessages: recent,
          triggerMessage: userMessage,
          extraInstruction,
        });
        try {
          return await this.bridgeRouter.runOnNode({
            node,
            botId: botConfig.bot_id,
            botConfig,
            prompt,
            roomName: room.name,
            requesterName: userMessage.senderName,
            timeoutMs: this.config.botTimeoutMs,
            signal,
            onChunk,
          });
        } catch (err) {
          if (signal?.aborted || mode !== 'auto') throw err;
          errors.push(`远程节点失败(${err.message})`);
          continue;
        }
      }

      if (backend === 'api') {
        const hasKey = Boolean(
          (botConfig.api_key || '').trim() ||
            (botConfig.bot_id === 'gemini' ? process.env.XINGYU_GEMINI_API_KEY : process.env.XINGYU_OPENAI_API_KEY)
        );
        if (!hasKey) {
          if (mode === 'api') errors.push('尚未配置 API Key');
          continue;
        }
        const { systemPrompt, messages } = buildApiMessages({
          botConfig,
          roomName: room.name,
          historyMessages: recent,
          triggerMessage: userMessage,
          extraInstruction,
        });
        try {
          if (botConfig.bot_id === 'gemini') {
            return await runGeminiApi({
              botConfig,
              systemPrompt,
              messages,
              signal,
              timeoutMs: this.config.botTimeoutMs,
              onChunk,
            });
          }
          return await runOpenAiApi({
            botConfig,
            systemPrompt,
            messages,
            signal,
            timeoutMs: this.config.botTimeoutMs,
            onChunk,
          });
        } catch (err) {
          if (signal?.aborted || mode !== 'auto') throw err;
          errors.push(`云端 API 失败(${err.message})`);
          continue;
        }
      }

      if (backend === 'local-cli') {
        if (!this.config.enableLocalCli) {
          if (mode === 'local-cli') errors.push('服务端已禁用宿主机 CLI 模式');
          continue;
        }
        const detected = detectLocalClis();
        const cap = detected[botConfig.bot_id];
        if (!cap?.available) {
          if (mode === 'local-cli') errors.push(`宿主机未检测到 ${botConfig.cli_command} CLI`);
          continue;
        }
        const prompt = buildChatTranscriptPrompt({
          botConfig,
          roomName: room.name,
          historyMessages: recent,
          triggerMessage: userMessage,
          extraInstruction,
        });
        return await runLocalCliBot({
          botId: botConfig.bot_id,
          cliCommand: botConfig.cli_command,
          cliModel: botConfig.cli_model,
          prompt,
          runsDir: this.config.runsDir,
          timeoutMs: this.config.botTimeoutMs,
          signal,
          onChunk,
        });
      }
    }

    throw new Error(errors.join('；') || '未检测到可用的远程 Bridge 节点、云端 API Key 或宿主机 CLI');
  }
}
