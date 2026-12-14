export async function runGeminiApi({
  botConfig,
  systemPrompt,
  messages,
  signal,
  timeoutMs = 120_000,
  onChunk,
}) {
  const apiKey = (botConfig.api_key || process.env.XINGYU_GEMINI_API_KEY || '').trim();
  if (!apiKey) {
    throw new Error('未配置 Gemini API Key');
  }
  const baseUrl = (botConfig.api_base_url || 'https://generativelanguage.googleapis.com/v1beta').replace(/\/+$/, '');
  const model = (botConfig.api_model || 'gemini-2.5-flash').trim();
  const url = `${baseUrl}/models/${encodeURIComponent(model)}:streamGenerateContent?alt=sse&key=${encodeURIComponent(apiKey)}`;

  const contents = messages.map((m) => ({
    role: m.role === 'assistant' ? 'model' : 'user',
    parts: [{ text: m.content }],
  }));

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new Error('Gemini API 请求超时')), timeoutMs);
  const onParentAbort = () => controller.abort(signal?.reason || new Error('已取消'));
  signal?.addEventListener('abort', onParentAbort, { once: true });

  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        system_instruction: { parts: [{ text: systemPrompt }] },
        contents,
        generationConfig: {
          temperature: Number(botConfig.temperature ?? 0.7),
        },
      }),
      signal: controller.signal,
    });

    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      throw new Error(`Gemini API HTTP ${res.status}: ${errText.slice(0, 300)}`);
    }

    const contentType = res.headers.get('content-type') || '';
    if (!contentType.includes('text/event-stream') && !res.body) {
      const json = await res.json();
      const text = extractGeminiText(json);
      if (text && onChunk) onChunk(text);
      return { text, provider: 'api', model };
    }

    let fullText = '';
    const reader = res.body.getReader();
    const decoder = new TextDecoder('utf-8');
    let buffer = '';

    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split(/\r?\n/);
      buffer = lines.pop() || '';
      for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed.startsWith('data:')) continue;
        const payload = trimmed.slice(5).trim();
        if (!payload || payload === '[DONE]') continue;
        try {
          const parsed = JSON.parse(payload);
          const piece = extractGeminiText(parsed);
          if (piece) {
            fullText += piece;
            onChunk?.(piece);
          }
        } catch {
          // ignore partial non-json line
        }
      }
    }

    if (!fullText && buffer.trim()) {
      try {
        const parsed = JSON.parse(buffer.trim());
        const piece = extractGeminiText(parsed);
        if (piece) {
          fullText += piece;
          onChunk?.(piece);
        }
      } catch {
        // ignore
      }
    }

    return { text: fullText.trim(), provider: 'api', model };
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', onParentAbort);
  }
}

function extractGeminiText(payload) {
  const candidates = Array.isArray(payload)
    ? payload.flatMap((p) => p?.candidates || [])
    : payload?.candidates || [];
  let text = '';
  for (const cand of candidates) {
    const parts = cand?.content?.parts || [];
    for (const part of parts) {
      if (typeof part?.text === 'string') text += part.text;
    }
  }
  return text;
}

export async function runOpenAiApi({
  botConfig,
  systemPrompt,
  messages,
  signal,
  timeoutMs = 120_000,
  onChunk,
}) {
  const apiKey = (botConfig.api_key || process.env.XINGYU_OPENAI_API_KEY || '').trim();
  if (!apiKey) {
    throw new Error('未配置 ChatGPT / OpenAI API Key');
  }
  const baseUrl = (botConfig.api_base_url || 'https://api.openai.com/v1').replace(/\/+$/, '');
  const model = (botConfig.api_model || 'gpt-4o-mini').trim();
  const url = `${baseUrl}/chat/completions`;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new Error('OpenAI API 请求超时')), timeoutMs);
  const onParentAbort = () => controller.abort(signal?.reason || new Error('已取消'));
  signal?.addEventListener('abort', onParentAbort, { once: true });

  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        model,
        stream: true,
        temperature: Number(botConfig.temperature ?? 0.7),
        messages: [
          { role: 'system', content: systemPrompt },
          ...messages.map((m) => ({ role: m.role, content: m.content })),
        ],
      }),
      signal: controller.signal,
    });

    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      throw new Error(`OpenAI API HTTP ${res.status}: ${errText.slice(0, 300)}`);
    }

    const contentType = res.headers.get('content-type') || '';
    if (!contentType.includes('text/event-stream')) {
      const json = await res.json();
      const text = json?.choices?.[0]?.message?.content || '';
      if (text && onChunk) onChunk(text);
      return { text: text.trim(), provider: 'api', model };
    }

    let fullText = '';
    const reader = res.body.getReader();
    const decoder = new TextDecoder('utf-8');
    let buffer = '';

    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split(/\r?\n/);
      buffer = lines.pop() || '';
      for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed.startsWith('data:')) continue;
        const payload = trimmed.slice(5).trim();
        if (!payload || payload === '[DONE]') continue;
        try {
          const parsed = JSON.parse(payload);
          const delta = parsed?.choices?.[0]?.delta?.content;
          if (typeof delta === 'string' && delta.length > 0) {
            fullText += delta;
            onChunk?.(delta);
          }
        } catch {
          // ignore
        }
      }
    }

    return { text: fullText.trim(), provider: 'api', model };
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', onParentAbort);
  }
}
