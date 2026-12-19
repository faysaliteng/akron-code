import React from 'react';
import { Icon } from './Icon.jsx';
import { ModelLogo } from './ModelLogo.jsx';
import { CARD_LABEL } from '../utils/agentCards.js';
import { shortModel } from './sidebar/workspaceTree.js';

// Item 50: Orca-style notification cards in the corner for chats you are not
// looking at: an agent finished, failed or needs your approval. Click to open.
const ICON = { done: 'CheckCircle', failed: 'Warning', 'needs-you': 'Notification' };

export function AgentCardStack({ cards = [], onOpen, onDismiss, onHold }) {
  if (!cards.length) return null;
  return (
    <div className="agent-cards" role="region" aria-label="Agent updates" data-testid="agent-cards">
      {cards.map((k) => (
        <div key={k.id} className={'agent-card kind-' + k.kind} role="status" onMouseEnter={() => onHold && onHold(k.id)} onMouseLeave={() => onHold && onHold('')}>
          <button type="button" className="agent-card-main" onClick={() => onOpen && onOpen(k)}>
            <span className="agent-card-icon"><Icon name={ICON[k.kind] || 'Info'} size={14} /></span>
            <span className="agent-card-body">
              <span className="agent-card-kind">{CARD_LABEL[k.kind] || 'Update'}</span>
              <span className="agent-card-title">{k.title}</span>
              {k.detail && <span className="agent-card-detail">{k.detail}</span>}
            </span>
            {k.model && <span className="agent-card-model"><ModelLogo model={k.model} size={11} />{shortModel(k.model)}</span>}
          </button>
          <button type="button" className="agent-card-x" aria-label="Dismiss" onClick={() => onDismiss && onDismiss(k)}>
            <Icon name="X" size={11} />
          </button>
        </div>
      ))}
    </div>
  );
}
