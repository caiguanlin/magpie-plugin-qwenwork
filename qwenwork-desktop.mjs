// QwenWork 2.x designated models use the desktop catalogue and session-issued
// inference credentials, separate from the legacy agent_chat_generation API.
import { createHash, randomUUID } from 'node:crypto'

const fail = (status, message) => Object.assign(new Error(message), { status })
const formats = new Set(['openai/chat-completions', 'anthropic/messages'])

export function createDesktopModels({ openapi, name }) {
  // These keys are confined to one provider instance and never persisted.
  const sessions = new Map()
  const pending = new Map()
  const accountKey = a => `${a.uid}:${createHash('sha256').update(a.access).digest('hex')}`
  async function session(account) {
    const key = accountKey(account)
    const old = sessions.get(key)
    if (old && old.expires > Date.now() + 60_000) return old
    if (pending.has(key)) return pending.get(key)
    const work = (async () => {
      const res = await fetch(`${openapi}/api/desktop-sessions`, {
        method: 'POST', redirect: 'error', signal: AbortSignal.timeout(20_000),
        headers: { Authorization: `Bearer ${account.access}`, 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify(old ? { session_id: old.id } : {}),
      })
      if (!res.ok) {
        await res.body?.cancel()
        throw fail(res.status, `${name}: model session creation failed (HTTP ${res.status})`)
      }
      const data = await res.json()
      let base
      try { base = new URL(data.base_url) } catch { throw fail(502, `${name}: invalid model service address`) }
      if (base.protocol !== 'https:' || base.username || base.password || base.search || base.hash || !['/', '/v1', '/v1/'].includes(base.pathname))
        throw fail(502, `${name}: invalid model service address`)
      if (!data.access_token || !data.session_id || (old && old.id !== data.session_id))
        throw fail(502, `${name}: invalid model session response`)
      const expires = data.expires_at_ms === 0 ? Infinity : Number(data.expires_at_ms)
      if (!(expires > Date.now())) throw fail(502, `${name}: model session is already expired`)
      const next = { token: data.access_token, id: data.session_id, base: base.origin + '/v1', expires }
      for (const [k, s] of sessions) if (s.expires <= Date.now()) sessions.delete(k)
      if (sessions.size >= 64) sessions.delete(sessions.keys().next().value)
      sessions.set(key, next)
      return next
    })()
    pending.set(key, work)
    try { return await work } finally { pending.delete(key) }
  }

  return {
    async list(account) {
      const res = await fetch(`${openapi}/api/desktop/chat-modes`, {
        headers: { Authorization: `Bearer ${account.access}`, Accept: 'application/json' },
        redirect: 'error', signal: AbortSignal.timeout(15_000),
      })
      // Older deployments can keep serving their legacy catalogue.
      if (res.status === 404) { await res.body?.cancel(); return [] }
      if (!res.ok) { await res.body?.cancel(); throw fail(res.status, `${name}: desktop catalogue failed (HTTP ${res.status})`) }
      const data = await res.json()
      if (!Array.isArray(data.catalog)) throw fail(502, `${name}: invalid desktop catalogue`)
      const found = new Map()
      for (const m of data.catalog) {
        if (!m?.enable || m.frontier !== true || !formats.has(m.format) || !String(m.key ?? '').trim()) continue
        found.set(m.key, { ...m, display_name: m.i18n?.display_name?.zh ?? m.i18n?.display_name?.en ?? m.display_name ?? m.key, _desktop: true })
      }
      return [...found.values()]
    },
    async chat(chat, account, model, init = {}) {
      init.signal?.throwIfAborted()
      const anthropic = model.format === 'anthropic/messages'
      // Convert before creating a session so invalid input has no side effects.
      const body = anthropic ? anthropicRequest(chat) : { ...model.model_params, ...chat }
      const cred = await session(account)
      init.signal?.throwIfAborted()
      const controller = new AbortController()
      const signal = AbortSignal.any([controller.signal, init.signal ?? AbortSignal.timeout(180_000)])
      const res = await fetch(cred.base + (anthropic ? '/messages' : '/chat/completions'), {
        method: 'POST', redirect: 'error', signal,
        headers: { Authorization: `Bearer ${cred.token}`, 'Content-Type': 'application/json', ...(anthropic ? { 'anthropic-version': '2023-06-01' } : {}) },
        body: JSON.stringify(body),
      })
      if (!res.ok) {
        await res.body?.cancel()
        // Do not replay billable requests. A subsequent request can reauthorize.
        if (res.status === 401) sessions.delete(accountKey(account))
        throw fail(res.status, `${name}: ${res.status === 403 ? 'model access refused' : 'model request failed'} (HTTP ${res.status})`)
      }
      if (!anthropic) return new Response(res.body, { status: res.status, headers: { 'Content-Type': chat.stream ? 'text/event-stream' : 'application/json' } })
      if (chat.stream) return anthropicStream(res, chat.model, () => controller.abort())
      return Response.json(anthropicCompletion(await res.json(), chat.model))
    },
  }
}

function contentBlocks(content) {
  if (typeof content === 'string') return content ? [{ type: 'text', text: content }] : []
  if (content == null) return []
  if (!Array.isArray(content)) throw fail(400, 'Invalid message content')
  return content.filter(c => c.type !== 'text' || c.text !== '').map(c => {
    if (c.type === 'text') return { type: 'text', text: c.text }
    if (c.type === 'image_url') {
      const url = c.image_url?.url
      const data = typeof url === 'string' && /^data:(image\/[\w.+-]+);base64,([\s\S]+)$/.exec(url)
      if (data) return { type: 'image', source: { type: 'base64', media_type: data[1], data: data[2] } }
      if (typeof url === 'string' && /^https?:\/\//.test(url)) return { type: 'image', source: { type: 'url', url } }
    }
    throw fail(400, `Unsupported content type for this model: ${c.type}`)
  })
}

export function anthropicRequest(chat) {
  if (!Array.isArray(chat.messages)) throw fail(400, 'messages must be an array')
  if (chat.response_format && chat.response_format.type !== 'text') throw fail(400, 'response_format is not supported for this model')
  const system = [], messages = []
  const append = (role, content) => {
    if (!content.length) return
    const last = messages.at(-1)
    if (last?.role === role) last.content.push(...content)
    else messages.push({ role, content })
  }
  for (const message of chat.messages) {
    if (['system', 'developer'].includes(message.role)) {
      const blocks = contentBlocks(message.content)
      if (blocks.some(b => b.type !== 'text')) throw fail(400, 'System messages must contain text')
      system.push(...blocks)
    } else if (message.role === 'tool') {
      append('user', [{ type: 'tool_result', tool_use_id: message.tool_call_id, content: contentBlocks(message.content) }])
    } else if (['user', 'assistant'].includes(message.role)) {
      const content = contentBlocks(message.content)
      for (const call of message.tool_calls ?? []) {
        let input
        try { input = JSON.parse(call.function.arguments || '{}') } catch { throw fail(400, 'Invalid tool call arguments') }
        content.push({ type: 'tool_use', id: call.id, name: call.function.name, input })
      }
      append(message.role, content)
    } else throw fail(400, `Unsupported message role: ${message.role}`)
  }
  const body = { model: chat.model, messages, max_tokens: chat.max_completion_tokens ?? chat.max_tokens ?? 8192, stream: !!chat.stream }
  if (system.length) body.system = system
  for (const key of ['temperature', 'top_p']) if (chat[key] != null) body[key] = chat[key]
  if (chat.stop) body.stop_sequences = Array.isArray(chat.stop) ? chat.stop : [chat.stop]
  if (chat.tools?.length) {
    body.tools = chat.tools.map(t => ({ name: t.function.name, description: t.function.description ?? '', input_schema: t.function.parameters ?? { type: 'object', properties: {} } }))
    if (chat.tool_choice) body.tool_choice = typeof chat.tool_choice === 'string'
      ? { type: { required: 'any', auto: 'auto', none: 'none' }[chat.tool_choice] }
      : { type: 'tool', name: chat.tool_choice.function?.name }
    if (chat.parallel_tool_calls === false) body.tool_choice = { ...(body.tool_choice ?? { type: 'auto' }), disable_parallel_tool_use: true }
  }
  return body
}

const finishReason = reason => reason === 'tool_use' ? 'tool_calls' : reason === 'max_tokens' ? 'length' : 'stop'
const usage = u => {
  const cached = u?.cache_read_input_tokens ?? 0
  const prompt = (u?.input_tokens ?? 0) + cached + (u?.cache_creation_input_tokens ?? 0)
  const completion = u?.output_tokens ?? 0
  return { prompt_tokens: prompt, completion_tokens: completion, total_tokens: prompt + completion, ...(cached ? { prompt_tokens_details: { cached_tokens: cached } } : {}) }
}

function anthropicCompletion(data, model) {
  if (data.type === 'error' || !Array.isArray(data.content)) throw fail(502, 'Invalid model response')
  const text = data.content.filter(c => c.type === 'text').map(c => c.text).join('')
  const reasoning = data.content.filter(c => c.type === 'thinking').map(c => c.thinking).join('')
  const calls = data.content.filter(c => c.type === 'tool_use').map(c => ({ id: c.id, type: 'function', function: { name: c.name, arguments: JSON.stringify(c.input) } }))
  return {
    id: data.id, object: 'chat.completion', created: Math.floor(Date.now() / 1000), model,
    choices: [{ index: 0, message: { role: 'assistant', content: text || null, ...(reasoning ? { reasoning_content: reasoning } : {}), ...(calls.length ? { tool_calls: calls } : {}) }, finish_reason: finishReason(data.stop_reason) }],
    usage: usage(data.usage),
  }
}

// Parse fragmented UTF-8 and multi-line SSE without buffering the whole answer.
async function* eventData(body) {
  if (!body) throw fail(502, 'Missing model response stream')
  const reader = body.getReader(), decoder = new TextDecoder()
  let buffer = '', lines = []
  try {
    while (true) {
      const { value, done } = await reader.read()
      buffer += done ? decoder.decode() : decoder.decode(value, { stream: true })
      if (done) buffer += '\n\n'
      let end
      while ((end = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, end).replace(/\r$/, '')
        buffer = buffer.slice(end + 1)
        if (line.startsWith('data:')) lines.push(line.slice(5).replace(/^ /, ''))
        if (!line && lines.length) { yield JSON.parse(lines.join('\n')); lines = [] }
      }
      if (done) return
    }
  } finally { await reader.cancel().catch(() => {}); reader.releaseLock() }
}

function anthropicStream(response, model, abort) {
  const encoder = new TextEncoder()
  async function* chunks() {
    let id = `chatcmpl-${randomUUID()}`, tokenUsage = {}, reason = 'stop'
    const created = Math.floor(Date.now() / 1000), tools = new Map()
    const chunk = (delta, finish = null, extra = {}) => ({ id, object: 'chat.completion.chunk', created, model, choices: [{ index: 0, delta, finish_reason: finish }], ...extra })
    for await (const event of eventData(response.body)) {
      if (event.type === 'error') throw fail(502, 'QwenWork model stream failed')
      if (event.type === 'message_start') {
        id = event.message.id
        tokenUsage = { ...event.message.usage }
        yield chunk({ role: 'assistant', content: '' })
      } else if (event.type === 'content_block_start') {
        const b = event.content_block
        if (b.type === 'tool_use') {
          const tool = { index: tools.size, hasArgs: false }
          tools.set(event.index, tool)
          yield chunk({ tool_calls: [{ index: tool.index, id: b.id, type: 'function', function: { name: b.name, arguments: '' } }] })
          if (b.input && Object.keys(b.input).length) {
            tool.hasArgs = true
            yield chunk({ tool_calls: [{ index: tool.index, function: { arguments: JSON.stringify(b.input) } }] })
          }
        } else if (b.type === 'text' && b.text) yield chunk({ content: b.text })
        else if (b.type === 'thinking' && b.thinking) yield chunk({ reasoning_content: b.thinking })
      } else if (event.type === 'content_block_delta') {
        const d = event.delta
        if (d.type === 'text_delta') yield chunk({ content: d.text })
        else if (d.type === 'thinking_delta') yield chunk({ reasoning_content: d.thinking })
        else if (d.type === 'input_json_delta') {
          const t = tools.get(event.index)
          if (!t) throw fail(502, 'Invalid streamed tool call')
          if (d.partial_json) t.hasArgs = true
          yield chunk({ tool_calls: [{ index: t.index, function: { arguments: d.partial_json } }] })
        }
      } else if (event.type === 'content_block_stop') {
        const t = tools.get(event.index)
        if (t && !t.hasArgs) yield chunk({ tool_calls: [{ index: t.index, function: { arguments: '{}' } }] })
      } else if (event.type === 'message_delta') {
        reason = finishReason(event.delta?.stop_reason)
        tokenUsage = { ...tokenUsage, ...event.usage }
      } else if (event.type === 'message_stop') {
        yield chunk({}, reason, { usage: usage(tokenUsage) })
        return
      }
    }
    throw fail(502, 'QwenWork model stream ended before completion')
  }
  const iterator = chunks()
  return new Response(new ReadableStream({
    async pull(controller) {
      try {
        const { value, done } = await iterator.next()
        controller.enqueue(encoder.encode(done ? 'data: [DONE]\n\n' : `data: ${JSON.stringify(value)}\n\n`))
        if (done) controller.close()
      } catch { controller.error(new Error('QwenWork model stream failed')) }
    },
    async cancel() { abort(); await iterator.return() },
  }), { headers: { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' } })
}
