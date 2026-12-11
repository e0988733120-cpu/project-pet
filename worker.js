
const ALLOWED_ORIGIN = "https://e0988733120-cpu.github.io";

function corsHeaders(origin) {
  return {
    "Access-Control-Allow-Origin": origin,
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type",
    "Content-Type": "application/json; charset=utf-8",
    "Vary": "Origin"
  };
}

function json(data, status, headers) {
  return new Response(JSON.stringify(data), {
    status,
    headers
  });
}

export default {
  async fetch(request, env) {
    const origin = request.headers.get("Origin") || "";

    if (origin !== ALLOWED_ORIGIN) {
      return new Response("Forbidden", { status: 403 });
    }

    const headers = corsHeaders(origin);

    if (request.method === "OPTIONS") {
      return new Response(null, { headers });
    }

    if (request.method !== "POST") {
      return json({ error: "請使用 POST 方法" }, 405, headers);
    }

    if (!env.OPENAI_API_KEY) {
      return json({ error: "尚未設定 API Key" }, 500, headers);
    }

    if (!env.PET_MEMORY_DB) {
      return json({ error: "尚未連接記憶資料庫" }, 500, headers);
    }

    try {
      const body = await request.json();
      const message = String(body.message || "").trim();

      if (!message) {
        return json({ error: "請輸入訊息" }, 400, headers);
      }

      if (message.length > 4000) {
        return json({ error: "訊息過長，請縮短內容" }, 400, headers);
      }

      // 讀取長期記憶
      const memoryResult = await env.PET_MEMORY_DB.prepare(
        "SELECT category, content, importance FROM pet_memories ORDER BY importance DESC, updated_at DESC LIMIT 15"
      ).all();

      const memories = (memoryResult.results || [])
        .map(item => `[${item.category}] ${item.content}`)
        .join("\n");

      const memoryInstructions = memories
        ? `\n\n以下是你過去保存的長期記憶，回答時請適當參考：\n${memories}`
        : "\n\n目前還沒有保存的長期記憶。";

      const history = Array.isArray(body.history)
        ? body.history.slice(-20)
        : [{ role: "user", content: message }];

      const response = await fetch(
        "https://api.openai.com/v1/responses",
        {
          method: "POST",
          headers: {
            "Authorization": `Bearer ${env.OPENAI_API_KEY}`,
            "Content-Type": "application/json"
          },
          body: JSON.stringify({
            model: "gpt-4.1-mini",
            instructions:
              "你是 PROJECT PET，一位專屬的個人 AI 導航夥伴。請以清楚、自然、實用的方式協助使用者。" +
              memoryInstructions,
            input: history
          })
        }
      );

      if (!response.ok) {
        return json({
          error: "AI 服務暫時無法回應，請稍後再試。"
        }, 502, headers);
      }

      const result = await response.json();

      const answer = (result.output || [])
        .flatMap(item => item.content || [])
        .find(item => item.type === "output_text")?.text;

      if (!answer) {
        return json({ error: "AI 沒有回傳文字內容" }, 502, headers);
      }

      // 保存本次使用者訊息
      try {
        await env.PET_MEMORY_DB.prepare(
          "INSERT INTO pet_memories (category, content, importance) VALUES (?, ?, ?)"
        ).bind("conversation", message.slice(0, 1000), 3).run();
      } catch (memoryError) {
        // 記憶寫入失敗時，仍保留 AI 回覆功能
      }

      return json({ reply: answer }, 200, headers);

    } catch (error) {
      return json({
        error: "伺服器發生錯誤，請稍後再試。"
      }, 500, headers);
    }
  }
};
