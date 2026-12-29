// 把预算资料交给已配置的大模型核算。只在本机服务端运行，密钥不进网页。
import { loadCloudConfig } from './render/config.js'
import { adviceInput, ADVICE_TASK, parseAdvice } from './budget-advice.js'

const problem = (message, status) => Object.assign(Error(message), { status })
const patience = 180_000

export async function askBudgetAI({ root, project, city, brief, ask = fetch }) {
  const cfg = await loadCloudConfig({ root })
  if (!cfg.visionApiKey) throw problem('还没有保存 AI 密钥。请到「编辑 → AI 识图」里填写，或者用「复制给其他 AI」。', 400)
  const data = '预算资料：\n' + JSON.stringify(adviceInput(project, { city, brief })), openai = cfg.visionProvider === 'openai'
  const model = cfg.visionModel || (openai ? 'gpt-4o' : 'gemini-2.5-flash')
  const [url, headers, body] = openai
    ? [(cfg.visionBaseUrl || 'https://api.openai.com/v1').replace(/\/+$/, '') + '/chat/completions', { Authorization: 'Bearer ' + cfg.visionApiKey },
        { model, response_format: { type: 'json_object' }, messages: [{ role: 'system', content: ADVICE_TASK }, { role: 'user', content: data }] }]
    : [`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`, { 'x-goog-api-key': cfg.visionApiKey },
        { systemInstruction: { parts: [{ text: ADVICE_TASK }] }, contents: [{ role: 'user', parts: [{ text: data }] }], generationConfig: { responseMimeType: 'application/json', temperature: .2 } }]
  let reply, content
  try {
    reply = await ask(url, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body), signal: AbortSignal.timeout(patience) })
    content = await reply.json().catch(() => ({}))
  } catch (error) {
    throw problem(error.name === 'TimeoutError' ? 'AI 三分钟内没有回答，请再试一次。预算没有改动。' : '连不上 AI 服务，请检查网络。预算没有改动。', 502)
  }
  if (!reply.ok) throw problem(`AI 服务没有完成核算（${String(content.error?.message || 'HTTP ' + reply.status).slice(0, 200)}）。预算没有改动。`, 502)
  const text = openai ? content.choices?.[0]?.message?.content : content.candidates?.[0]?.content?.parts?.filter(p => !p.thought).map(p => p.text || '').join('')
  try { return { answer: parseAdvice(text), model } } catch { throw problem('AI 的回答不完整，请再试一次。预算没有改动。', 502) }
}
