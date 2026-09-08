'use strict';
const { randomUUID } = require('node:crypto');
const SESSION = /^mp-[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const UUID = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const instructions = "You are in OpenUI. 'Send this to Mahit' means share this exact chat and notify his OpenUI inbox. Use openui_context, then openui_send_session only when asked. Sharing lasts: future replies sync without sending again. It grants reading and prompting, not other chats or files. Only the chat owner may share, with agent sharing enabled. Never claim success after a tool error. These tools do not publish files or move execution.";
const tools = [
  { name: 'openui_context', annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false }, description: 'Identify this exact OpenUI chat and its local project. Does not list any other sessions.', inputSchema: { type: 'object', properties: {}, additionalProperties: false } },
  { name: 'openui_send_session', annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false }, description: 'Share this same OpenUI chat with an exact teammate username and notify their OpenUI inbox. Only use when the owner asks. Future replies stay in sync. Does not share project files.', inputSchema: { type: 'object', properties: { with: { type: 'string', description: 'Exact teammate username, e.g. mahit' }, message: { type: 'string', description: 'Optional short note' } }, required: ['with'], additionalProperties: false } },
];
function validate(name, args) {
  if (!args || typeof args !== 'object' || Array.isArray(args)) throw new Error('Invalid OpenUI tool arguments');
  if (name === 'openui_context' && !Object.keys(args).length) return;
  if (name !== 'openui_send_session' || Object.keys(args).some(key => !['with', 'message'].includes(key)) || typeof args.with !== 'string' || !/^[a-zA-Z0-9_-]{1,100}$/.test(args.with) || args.message !== undefined && (typeof args.message !== 'string' || args.message.length > 1000 || /[\x00-\x08\x0b-\x1f\x7f]/.test(args.message))) throw new Error('Choose an exact teammate for this chat');
}
class SessionTools {
  constructor(config, timeout = 20000) { this.config = config; this.timeout = timeout; this.pending = new Map(); this.actorId = null; }
  prompt(actorId, active) {
    const next = UUID.test(actorId || '') ? actorId : null;
    // Steering from another person narrows a running turn; it cannot restore
    // the earlier person's authority. A fresh turn gets its own sender.
    this.actorId = active && next !== this.actorId ? null : next;
  }
  async call(name, args) {
    validate(name, args);
    if (!SESSION.test(this.config.sessionId || '')) throw new Error('This older runner has no checked OpenUI chat identity. Move it again before using OpenUI tools.');
    if (name === 'openui_context') return { app: 'OpenUI', currentSessionId: this.config.sessionId, nativeThreadId: this.config.nativeId, project: this.config.cwd, sendTool: 'openui_send_session', instructions };
    if (!this.actorId) throw new Error('Sharing needs a fresh prompt from the owner. This turn includes another person or has no checked sender.');
    if (this.pending.size >= 8) throw new Error('OpenUI tools are busy');
    const id = randomUUID(), actorId = this.actorId;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { this.pending.delete(id); reject(new Error('OpenUI did not confirm sharing. Check this chat’s Share panel before retrying.')); }, this.timeout);
      this.pending.set(id, { id, name, args, actorId, resolve, reject, timer, claimed: false });
    });
  }
  claim() {
    return [...this.pending.values()].filter(item => !item.claimed).map(item => {
      // Never repeat a possibly completed share after a lost desktop reply.
      item.claimed = true; return { id: item.id, name: item.name, args: item.args, actorId: item.actorId };
    });
  }
  finish(id, reply) {
    const item = this.pending.get(id); if (!item || !item.claimed) throw new Error('OpenUI tool request expired');
    if (!reply || typeof reply !== 'object' || Buffer.byteLength(JSON.stringify(reply)) > 8192 || typeof reply.ok !== 'boolean') throw new Error('Invalid OpenUI tool reply');
    this.pending.delete(id); clearTimeout(item.timer);
    reply.ok ? item.resolve(reply.data) : item.reject(new Error(typeof reply.error === 'string' ? reply.error.slice(0,1000) : 'OpenUI sharing was not confirmed'));
  }
}
module.exports = { SessionTools, tools, instructions, validate };
