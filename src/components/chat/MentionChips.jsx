import React from 'react';
import { mentionsForText, MENTION_ICONS } from '../../utils/mentionTokens.mjs';

export { mentionsForText }; // App.jsx takes both from here (it may not grow)

const KIND_TITLE = { folder: 'Folder', file: 'File', git: 'Git', chat: 'Past chat', docs: 'Docs', rule: 'Project rule', web: 'Web search', other: 'Mention' };

// The @-mentions of a sent message as chips (folder, file, git, past chat, web, docs, rule).
// `mentions` is what the message stored when it was sent (labels picked in the @ list); older
// messages are read from their text.
export function MentionChips({ text, mentions, Icon }) {
  const list = Array.isArray(mentions) && mentions.length ? mentions : mentionsForText(text);
  if (!list.length) return null;
  return (
    <div className="msg-files mention-chips" data-testid="mention-chips">
      {list.map((m) => (
        <span key={m.token} className={'attach-chip text mention-chip mention-' + m.kind} title={(KIND_TITLE[m.kind] || KIND_TITLE.other) + ' · ' + m.token} data-no-i18n="">
          {Icon ? <Icon name={MENTION_ICONS[m.kind] || 'File'} size={13} /> : null}
          <span className="attach-name">{m.label || m.token}</span>
        </span>
      ))}
    </div>
  );
}
