/**
 * server/services/conversationService.js
 * ------------------------------------------------------------------
 * Conversations = separate chat logs.
 *
 *  - Direct message (DM): id "dm:<a>:<b>" with the two usernames sorted,
 *    so alice→bob and bob→alice map to the SAME conversation. Created
 *    lazily the first time someone writes.
 *  - Group chat (ADDITIONAL FEATURE 2): id "g:<random hex>", any number
 *    of members, created explicitly with a name.
 *
 * Every SEND is checked here: you can only write to conversations you
 * belong to, which keeps each user's chat logs private and distinct.
 */
'use strict';

const crypto = require('crypto');

class ConversationError extends Error {
  constructor(code, message, status = 400) {
    super(message);
    this.code = code;
    this.status = status;
  }
}

function dmId(a, b) {
  const [x, y] = [a, b].sort();
  return `dm:${x}:${y}`;
}

function createConversationService(conversations, auth) {
  return {
    dmId,

    /**
     * Resolve a conversation id for a sender and make sure they may use it.
     * DMs are created on first use. Returns the list of member usernames.
     */
    resolveForSend(convId, sender) {
      if (typeof convId !== 'string') throw new ConversationError('BAD_CONV', 'Invalid conversation id');

      if (convId.startsWith('dm:')) {
        const parts = convId.split(':');
        if (parts.length !== 3) throw new ConversationError('BAD_CONV', 'Invalid DM id');
        const [, a, b] = parts;
        if (a === b) throw new ConversationError('BAD_CONV', 'Cannot message yourself');
        if (dmId(a, b) !== convId) throw new ConversationError('BAD_CONV', 'DM id must list usernames in sorted order');
        if (sender !== a && sender !== b) throw new ConversationError('NOT_MEMBER', 'You are not part of this conversation', 403);
        const other = sender === a ? b : a;
        if (!auth.userExists(other)) throw new ConversationError('UNKNOWN_USER', `User "${other}" does not exist`, 404);
        if (!conversations.find(convId)) conversations.create(convId, 'dm', null, sender, [a, b]);
        return [a, b];
      }

      if (convId.startsWith('g:')) {
        if (!conversations.find(convId)) throw new ConversationError('UNKNOWN_CONV', 'Group does not exist', 404);
        if (!conversations.isMember(convId, sender)) throw new ConversationError('NOT_MEMBER', 'You are not a member of this group', 403);
        return conversations.members(convId);
      }

      throw new ConversationError('BAD_CONV', 'Unknown conversation type');
    },

    members(convId) {
      return conversations.members(convId);
    },

    isMember(convId, username) {
      return conversations.isMember(convId, username);
    },

    /** Create a group. The creator is always a member. */
    createGroup(creator, rawName, rawMembers) {
      const name = String(rawName || '').trim();
      if (name.length < 1 || name.length > 40) throw new ConversationError('BAD_NAME', 'Group name must be 1-40 characters');
      const members = [...new Set([creator, ...(Array.isArray(rawMembers) ? rawMembers : [])].map((m) => String(m).toLowerCase()))];
      if (members.length < 2) throw new ConversationError('TOO_FEW_MEMBERS', 'A group needs at least 2 members');
      if (members.length > 50) throw new ConversationError('TOO_MANY_MEMBERS', 'A group can have at most 50 members');
      for (const m of members) {
        if (!auth.userExists(m)) throw new ConversationError('UNKNOWN_USER', `User "${m}" does not exist`, 404);
      }
      const id = `g:${crypto.randomBytes(6).toString('hex')}`;
      conversations.create(id, 'group', name, creator, members);
      return { id, kind: 'group', name, members: members.sort(), createdBy: creator };
    },

    /** Everything the sidebar needs for one user. */
    listForUser(username) {
      return conversations.listForUser(username).map((c) => ({
        id: c.id,
        kind: c.kind,
        name: c.name,
        members: conversations.members(c.id),
        createdBy: c.created_by,
        lastMsgId: c.last_msg_id || 0,
      }));
    },
  };
}

module.exports = { createConversationService, ConversationError, dmId };
