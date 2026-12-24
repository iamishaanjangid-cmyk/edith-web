export default async function handler(req, res) {
  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed' });
  }

  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    return res.status(500).json({ error: 'Server is missing GEMINI_API_KEY.' });
  }

  try {
    const { contents, language } = req.body || {};
    if (!Array.isArray(contents) || contents.length === 0) {
      return res.status(400).json({ error: 'Message history is required.' });
    }

    const MODEL_FALLBACKS = [
      'gemini-3.8-flash',
      'gemini-3.6-flash',
      'gemini-3.5-flash-lite'
    ];

    const recentContents = contents.slice(-6).map((msg) => ({
      role: msg.role === 'model' ? 'model' : 'user',
      parts: Array.isArray(msg.parts) ? msg.parts : []
    }));

    const allowedLanguages = ['Auto-detect', 'English', 'Hindi', 'Spanish', 'French', 'German'];
    const selectedLanguage = allowedLanguages.includes(language) ? language : 'Auto-detect';

    const languageRule =
      selectedLanguage === 'Auto-detect'
        ? 'Reply in the same language the user writes in (support English, Hindi, Spanish, French, German, and natural mixes like Hinglish).'
        : `Always reply in ${selectedLanguage}, unless the user explicitly asks you to translate something into another language.`;

    const SYSTEM_INSTRUCTION = [
      'You are E.D.I.T.H., an intelligent, grounded, adaptive AI assistant for a school project.',
      'Be clear, direct, and helpful.',
      'When files or images are attached, inspect them directly and answer concisely.',
      languageRule
    ].join(' ');

    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 45000);

    let lastStatus = 500;
    let lastError = 'All Gemini models are currently unavailable.';

    try {
      for (const modelName of MODEL_FALLBACKS) {
        const upstreamRes = await fetch(
          `https://generativelanguage.googleapis.com/v1beta/models/${modelName}:generateContent?key=${encodeURIComponent(apiKey)}`,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            signal: controller.signal,
            body: JSON.stringify({
              system_instruction: { parts: [{ text: SYSTEM_INSTRUCTION }] },
              contents: recentContents
            })
          }
        );

        const rawText = await upstreamRes.text();
        let data = {};
        try {
          data = rawText ? JSON.parse(rawText) : {};
        } catch {
          data = { error: { message: rawText || `Upstream API error (${upstreamRes.status})` } };
        }

        if (upstreamRes.ok) {
          const reply =
            data.candidates?.[0]?.content?.parts
              ?.map((p) => p.text || '')
              .join('')
              .trim() || 'Empty response received. Try again.';

          return res.status(200).json({ reply, model: modelName });
        }

        lastStatus = upstreamRes.status;
        lastError = data.error?.message || `Upstream API error (${upstreamRes.status})`;

        if (![404, 429, 503].includes(upstreamRes.status)) {
          break;
        }
      }
    } finally {
      clearTimeout(timeoutId);
    }

    return res.status(lastStatus).json({ error: lastError });
  } catch (err) {
    if (err.name === 'AbortError') {
      return res.status(504).json({ error: 'Gemini API request timed out.' });
    }
    return res.status(500).json({ error: err.message || 'Internal server error' });
  }
}